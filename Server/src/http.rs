use crate::{
    Result, auth,
    errors::{ApiError, ApiResult},
    storage::{Principal, Store},
    validate_paths,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    middleware,
    response::{IntoResponse, Response},
    routing::get,
};

use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio_util::sync::CancellationToken;
pub struct App {
    pub store: Store,
    pub root: PathBuf,
    pub dist: Option<PathBuf>,
    pub host: String,
    pub origin: String,
    pub shutdown: CancellationToken,
    pub catalog_lock: Arc<std::sync::Mutex<()>>,
    pub scan_slot: Arc<tokio::sync::Semaphore>,
    pub upload_slots: Arc<tokio::sync::Semaphore>,
    pub file_slots: Arc<tokio::sync::Semaphore>,
    _lease: std::fs::File,
}
#[cfg(test)]
impl App {
    /// An unserved application over an existing root and state, for projection tests.
    pub(crate) fn for_test(root: &Path, state: &Path) -> Self {
        let store = Store::open(state).unwrap();
        let lease = store.lock_server().unwrap();
        Self {
            store,
            root: root.to_path_buf(),
            dist: None,
            host: String::new(),
            origin: String::new(),
            shutdown: CancellationToken::new(),
            catalog_lock: Arc::new(std::sync::Mutex::new(())),
            scan_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            upload_slots: Arc::new(tokio::sync::Semaphore::new(2)),
            file_slots: Arc::new(tokio::sync::Semaphore::new(16)),
            _lease: lease,
        }
    }
}
pub struct RunningServer {
    pub address: SocketAddr,
    task: tokio::task::JoinHandle<()>,
    shutdown: CancellationToken,
}
impl RunningServer {
    pub fn origin(&self) -> String {
        format!("http://{}", self.address)
    }
    pub async fn start(
        root: &Path,
        state: &Path,
        port: u16,
        dist: Option<PathBuf>,
    ) -> Result<Self> {
        let (root, state) = validate_paths(root, state)?;
        let store = Store::open(&state)?;
        let lease = store.lock_server()?;
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
        let address = listener.local_addr()?;
        let shutdown = CancellationToken::new();
        let app = Arc::new(App {
            store,
            root,
            dist,
            host: address.to_string(),
            origin: format!("http://{address}"),
            shutdown: shutdown.clone(),
            catalog_lock: Arc::new(std::sync::Mutex::new(())),
            scan_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            upload_slots: Arc::new(tokio::sync::Semaphore::new(2)),
            file_slots: Arc::new(tokio::sync::Semaphore::new(16)),
            _lease: lease,
        });
        crate::lifecycle::recover(&app)?;
        crate::uploads::recover(&app)?;
        crate::capture::recover(&app)?;
        let scan_app = app.clone();
        tokio::task::spawn_blocking(move || {
            crate::library::scan(&scan_app.store, &scan_app.root, &scan_app.shutdown)
        })
        .await??;
        let router = routes(app);
        let signal = shutdown.clone();
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(signal.cancelled_owned())
                .await;
        });
        Ok(Self {
            address,
            task,
            shutdown,
        })
    }
    pub async fn stop(mut self) {
        self.shutdown.cancel();
        if tokio::time::timeout(std::time::Duration::from_secs(5), &mut self.task)
            .await
            .is_err()
        {
            self.task.abort();
            let _ = (&mut self.task).await;
        }
    }
}
impl Drop for RunningServer {
    fn drop(&mut self) {
        self.shutdown.cancel();
        self.task.abort();
    }
}
pub fn routes(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/v1/openapi.json", get(crate::agent::schema))
        .route("/catalog.json", get(crate::provider::catalog))
        .route("/previews/{id}/{name}", get(crate::provider::preview))
        .route(
            "/api/v1/suggestions/{id}/review",
            axum::routing::post(crate::annotations::review),
        )
        .route(
            "/api/v1/assets/{id}/suggestions",
            axum::routing::post(crate::annotations::suggest),
        )
        .route("/api/v1/suggestions", get(crate::annotations::suggestions))
        .route(
            "/api/v1/suggestions/{id}",
            get(crate::annotations::suggestion_detail),
        )
        .route(
            "/api/v1/assets/{id}/annotations",
            get(crate::annotations::read).patch(crate::annotations::edit),
        )
        .route(
            "/api/v1/assets/{id}/history",
            get(crate::annotations::history),
        )
        .route(
            "/api/v1/worker/jobs/{id}/artifacts/{view}",
            axum::routing::post(crate::artifacts::upload)
                .layer(axum::extract::DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .route(
            "/api/v1/worker/jobs/{id}/complete",
            axum::routing::post(crate::artifacts::complete),
        )
        .route(
            "/api/v1/captures/{id}/images/{name}",
            get(crate::artifacts::evidence),
        )
        .route("/capture/{id}", get(crate::capture::page))
        .route(
            "/api/v1/worker/claims",
            axum::routing::post(crate::capture::claim_work),
        )
        .route(
            "/api/v1/worker/jobs/{id}/heartbeat",
            axum::routing::post(crate::capture::heartbeat),
        )
        .route("/api/v1/worker/jobs/{id}", get(crate::capture::worker_info))
        .route(
            "/api/v1/assets/{id}/captures",
            axum::routing::post(crate::capture::create),
        )
        .route("/api/v1/captures/{id}", get(crate::capture::status))
        .route(
            "/api/v1/captures/{id}/cancel",
            axum::routing::post(crate::capture::cancel),
        )
        .route(
            "/api/v1/rescans",
            axum::routing::post(crate::rescans::create),
        )
        .route("/api/v1/rescans/{id}", get(crate::rescans::status))
        .route("/files/{name}", get(crate::files::serve))
        .route("/files/{id}/companions", get(crate::files::companions))
        .route(
            "/files/{id}/companions/{*path}",
            get(crate::files::companion),
        )
        .route(
            "/api/v1/assets",
            get(library_list).post(crate::uploads::upload).layer(
                axum::extract::DefaultBodyLimit::max(150 * 1024 * 1024 + 64 * 1024),
            ),
        )
        .route(
            "/api/v1/assets/{id}",
            get(library_detail).delete(crate::lifecycle::delete),
        )
        .route(
            "/api/v1/assets/{id}/archive",
            axum::routing::post(crate::lifecycle::archive),
        )
        .route(
            "/api/v1/assets/{id}/restore",
            axum::routing::post(crate::lifecycle::restore),
        )
        .route("/api/v1/assets/lookup", axum::routing::post(library_lookup))
        .fallback(crate::static_files::fallback)
        .method_not_allowed_fallback(|| async {
            ApiError::new(405, "METHOD_NOT_ALLOWED", "Method is not supported.")
        })
        .layer(middleware::from_fn_with_state(app.clone(), auth::boundary))
        .with_state(app)
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListQuery {
    q: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
    archived: Option<String>,
}
async fn library_list(
    State(app): State<Arc<App>>,
    Extension(principal): Extension<Principal>,
    query: std::result::Result<
        axum::extract::Query<ListQuery>,
        axum::extract::rejection::QueryRejection,
    >,
) -> ApiResult<Json<crate::library::Page>> {
    auth::require(&principal, &["admin", "agent"])?;
    let axum::extract::Query(query) = query.map_err(|_| ApiError::validation())?;
    let q = query.q.unwrap_or_default();
    let page = query.page.unwrap_or(1);
    let size = query.page_size.unwrap_or(50);
    if q.chars().count() > 256
        || page == 0
        || !(1..=100).contains(&size)
        || query
            .kind
            .as_ref()
            .is_some_and(|v| !["model", "image", "audio"].contains(&v.as_str()))
        || query
            .archived
            .as_ref()
            .is_some_and(|v| !["exclude", "only"].contains(&v.as_str()))
    {
        return Err(ApiError::validation());
    }
    // Agents only ever see assets that are not archived, whatever they ask for.
    let archived = principal.role == "admin" && query.archived.as_deref() == Some("only");
    let mut result =
        crate::library::list_scoped(&app.store, &q, query.kind.as_deref(), archived, page, size)?;
    let db = app.store.connect()?;
    for asset in &mut result.items {
        crate::thumbnails::attach(&app, &db, asset)?;
    }
    Ok(Json(result))
}
async fn library_detail(
    State(app): State<Arc<App>>,
    Extension(principal): Extension<Principal>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<crate::library::Asset>> {
    auth::require(&principal, &["admin", "agent"])?;
    let mut asset = crate::library::get(&app.store, &id)?.ok_or_else(ApiError::not_found)?;
    crate::thumbnails::attach(&app, &app.store.connect()?, &mut asset)?;
    Ok(Json(asset))
}
const LOOKUP_LIMIT: usize = 200;
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct LookupRequest {
    revisions: Vec<String>,
}
async fn library_lookup(
    State(app): State<Arc<App>>,
    Extension(principal): Extension<Principal>,
    request: axum::extract::Request,
) -> ApiResult<Json<serde_json::Value>> {
    auth::require(&principal, &["admin"])?;
    let input: LookupRequest = json_body(request).await?;
    let valid = |revision: &String| {
        revision.len() == 64
            && revision
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    };
    if !(1..=LOOKUP_LIMIT).contains(&input.revisions.len()) || !input.revisions.iter().all(valid) {
        return Err(ApiError::validation());
    }
    let matches = crate::library::lookup(&app.store, &input.revisions)?;
    Ok(Json(serde_json::json!({ "matches": matches })))
}
pub async fn json_body<T: serde::de::DeserializeOwned>(
    request: axum::extract::Request,
) -> ApiResult<T> {
    let content = request
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let media_type = content.split(';').next().unwrap_or("").trim();
    if !media_type.eq_ignore_ascii_case("application/json") {
        return Err(ApiError::new(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "JSON is required.",
        ));
    }
    let bytes = axum::body::to_bytes(request.into_body(), 64 * 1024)
        .await
        .map_err(|_| ApiError::new(413, "TOO_LARGE", "JSON exceeds 64 KiB."))?;
    serde_json::from_slice(&bytes).map_err(|_| ApiError::validation())
}
pub async fn invalid_path() -> Response {
    ApiError::not_found().into_response()
}
