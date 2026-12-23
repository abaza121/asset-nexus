use crate::{
    auth, capture,
    errors::{ApiError, ApiResult},
    http::{App, json_body},
    library, receipts,
    storage::{Principal, digest},
};
use axum::{
    Extension,
    extract::{Path, Request, State},
    http::{Method, header},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io::Write, sync::Arc};

/// Renderer identifier emitted by the Admin viewer for material-aware model captures.
pub const MODEL_MATERIALS_RENDERER_VERSION: &str = "three-187-materials-v1";

pub fn renderer_supports_model_materials(renderer_version: &str) -> bool {
    renderer_version == MODEL_MATERIALS_RENDERER_VERSION
}

pub const MAX_PNG_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_MODEL_EVIDENCE_BYTES: i64 = 8 * 1024 * 1024;

pub fn validate_png(bytes: &[u8]) -> ApiResult<()> {
    if bytes.len() > MAX_PNG_BYTES {
        return Err(ApiError::new(413, "TOO_LARGE", "Evidence exceeds 2 MiB."));
    }
    let mut decoder = png::Decoder::new_with_limits(
        std::io::Cursor::new(bytes),
        png::Limits {
            bytes: 8 * 1024 * 1024,
        },
    );
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let info = decoder
        .read_header_info()
        .map_err(|_| ApiError::validation())?;
    if info.width != 1024 || info.height != 1024 {
        return Err(ApiError::validation());
    }
    let mut reader = decoder.read_info().map_err(|_| ApiError::validation())?;
    let size = reader
        .output_buffer_size()
        .filter(|value| *value <= 8 * 1024 * 1024)
        .ok_or_else(ApiError::validation)?;
    let mut pixels = vec![0; size];
    reader
        .next_frame(&mut pixels)
        .map_err(|_| ApiError::validation())?;
    reader.finish().map_err(|_| ApiError::validation())?;
    Ok(())
}

fn expected_views(preset: &str) -> &'static [&'static str] {
    match preset {
        "model-v1" => &["front", "right", "back", "isometric"],
        "image-v1" => &["image"],
        _ => &[],
    }
}

pub fn views(preset: &str) -> &'static [&'static str] {
    expected_views(preset)
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn camera_position(view: &str) -> Option<[f64; 3]> {
    match view {
        "front" | "image" => Some([0.0, 0.0, 4.0]),
        "right" => Some([4.0, 0.0, 0.0]),
        "back" => Some([0.0, 0.0, -4.0]),
        "isometric" => Some([3.0, 2.0, 3.0]),
        _ => None,
    }
}

pub async fn upload(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path((id, view)): Path<(String, String)>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["capture-worker"])?;
    let key = receipts::key(request.headers())?;
    if request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        != Some("image/png")
    {
        return Err(ApiError::new(
            415,
            "UNSUPPORTED_MEDIA_TYPE",
            "PNG evidence is required.",
        ));
    }
    capture::assigned(&app.store.connect()?, &id, &actor)?;
    let bytes = axum::body::to_bytes(request.into_body(), MAX_PNG_BYTES)
        .await
        .map_err(|_| ApiError::new(413, "TOO_LARGE", "Evidence exceeds 2 MiB."))?
        .to_vec();
    let result = tokio::task::spawn_blocking(move || -> ApiResult<(u16, Value)> {
        validate_png(&bytes)?;
        let hash = digest(&bytes);
        let size = bytes.len() as i64;
        let now_ms = capture::millis();
        capture::expire_at(&app.store.connect()?, now_ms)?;
        let route = format!("POST /api/v1/worker/jobs/{id}/artifacts/{view}");
        receipts::run(
            &app.store,
            &actor.id,
            &route,
            &key,
            &json!({"sha256": hash, "sizeBytes": size}),
            |db| {
                let job = capture::assigned_now(db, &id, &actor, now_ms)?;
                let expected =
                    expected_views(job["preset"].as_str().ok_or_else(ApiError::validation)?);
                if expected.is_empty() || !expected.contains(&view.as_str()) {
                    return Err(ApiError::validation());
                }
                let existing: Option<String> = db
                    .query_row(
                        "SELECT sha256 FROM artifacts WHERE job_id=?1 AND view=?2",
                        params![id, view],
                        |row| row.get(0),
                    )
                    .optional()?;
                if existing.as_ref().is_some_and(|value| value != &hash) {
                    return Err(ApiError::conflict());
                }
                let path = capture::artifact_path(&app, &id, &view)?;
                let directory = path.parent().ok_or_else(ApiError::validation)?;
                std::fs::create_dir_all(directory)?;
                capture::artifact_path(&app, &id, &view)?;
                let mut created = false;
                if path.exists() {
                    if digest(&std::fs::read(&path)?) != hash {
                        return Err(ApiError::conflict());
                    }
                } else {
                    let mut file = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&path)?;
                    created = true;
                    if let Err(error) = file
                        .write_all(&bytes)
                        .and_then(|_| file.sync_all())
                        .map_err(ApiError::from)
                    {
                        drop(file);
                        let _ = std::fs::remove_file(&path);
                        return Err(error);
                    }
                }
                if let Err(error) = db.execute(
                    "INSERT INTO artifacts VALUES (?1,?2,?3,?4) ON CONFLICT DO NOTHING",
                    params![id, view, hash, size],
                ) {
                    if created {
                        let _ = std::fs::remove_file(&path);
                    }
                    return Err(error.into());
                }
                Ok((
                    201,
                    json!({"view": view, "sha256": hash, "sizeBytes": size}),
                ))
            },
        )
    })
    .await
    .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Evidence operation failed."))??;
    receipts::response(result)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Camera {
    position: [f64; 3],
    target: [f64; 3],
    fov: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct View {
    name: String,
    sha256: String,
    camera: Camera,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    asset_id: String,
    asset_revision: String,
    preset: String,
    renderer_version: String,
    browser_version: String,
    views: Vec<View>,
    warnings: Vec<String>,
    captured_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Completion {
    status: String,
    manifest: Option<Manifest>,
    error_code: Option<String>,
}

fn validate_completion_shape(value: &Value, input: &Completion) -> ApiResult<()> {
    let object = value.as_object().ok_or_else(ApiError::validation)?;
    match input.status.as_str() {
        "failed" => {
            if object.contains_key("manifest")
                || input.manifest.is_some()
                || input.error_code.as_deref() != Some("RENDER_FAILED")
            {
                return Err(ApiError::validation());
            }
            Ok(())
        }
        "succeeded" => {
            if object.contains_key("errorCode")
                || input.error_code.is_some()
                || input.manifest.is_none()
            {
                return Err(ApiError::validation());
            }
            Ok(())
        }
        _ => Err(ApiError::validation()),
    }
}

fn validate_manifest_shape(manifest: &Manifest) -> ApiResult<()> {
    if uuid::Uuid::parse_str(&manifest.asset_id).is_err()
        || !valid_hash(&manifest.asset_revision)
        || !["model-v1", "image-v1"].contains(&manifest.preset.as_str())
        || manifest.renderer_version.is_empty()
        || manifest.renderer_version.chars().count() > 64
        || manifest.renderer_version.chars().any(char::is_control)
        || manifest.browser_version.is_empty()
        || manifest.browser_version.chars().count() > 128
        || manifest.browser_version.chars().any(char::is_control)
        || chrono::DateTime::parse_from_rfc3339(&manifest.captured_at).is_err()
    {
        return Err(ApiError::validation());
    }
    let mut warning_seen = std::collections::HashSet::new();
    if manifest
        .warnings
        .iter()
        .any(|warning| warning != "materialsIncomplete" || !warning_seen.insert(warning))
    {
        return Err(ApiError::validation());
    }
    let expected = expected_views(&manifest.preset);
    if expected.is_empty() || manifest.views.len() != expected.len() {
        return Err(ApiError::validation());
    }
    let mut seen = std::collections::HashSet::new();
    for view in &manifest.views {
        let Some(position) = camera_position(&view.name) else {
            return Err(ApiError::validation());
        };
        if !expected.contains(&view.name.as_str())
            || !seen.insert(&view.name)
            || !valid_hash(&view.sha256)
            || view.camera.position != position
            || view.camera.target != [0.0; 3]
            || view.camera.fov != 35.0
            || view
                .camera
                .position
                .iter()
                .chain(view.camera.target.iter())
                .any(|value| !value.is_finite())
        {
            return Err(ApiError::validation());
        }
    }
    Ok(())
}

fn error_outcome(error: ApiError) -> (u16, Value) {
    let status = error.status.as_u16();
    let body = json!({
        "error": {
            "code": error.code,
            "message": error.message,
            "requestId": uuid::Uuid::new_v4().to_string()
        }
    });
    (status, body)
}

fn fail_revision_conflict(db: &Connection, id: &str) -> ApiResult<(u16, Value)> {
    let updated = db.execute(
        "UPDATE captures SET status='failed', error_code='REVISION_CONFLICT', \
         scope_digest=NULL, manifest=NULL WHERE id=?1 AND status='running'",
        [id],
    )?;
    if updated != 1 {
        return Err(ApiError::forbidden());
    }
    Ok(error_outcome(ApiError::conflict()))
}

fn complete_in(
    app: &App,
    db: &Connection,
    actor: &Principal,
    id: &str,
    input: Completion,
    raw_manifest: Option<Value>,
    now_ms: i64,
) -> ApiResult<(u16, Value)> {
    let record = capture::assigned_now(db, id, actor, now_ms)?;
    if input.status == "failed" {
        db.execute(
            "UPDATE captures SET status='failed', error_code='RENDER_FAILED', \
             scope_digest=NULL, manifest=NULL WHERE id=?1 AND status='running'",
            [id],
        )?;
        return Ok((200, capture::job(db, id)?));
    }
    let manifest = input.manifest.ok_or_else(ApiError::validation)?;
    validate_manifest_shape(&manifest)?;
    if record["assetId"] != manifest.asset_id
        || record["assetRevision"] != manifest.asset_revision
        || record["preset"] != manifest.preset
    {
        return Err(ApiError::conflict());
    }
    let Some(asset) = library::get(&app.store, &manifest.asset_id)?.filter(|asset| asset.available)
    else {
        return fail_revision_conflict(db, id);
    };
    if asset.revision != manifest.asset_revision || record["assetRevision"] != asset.revision {
        return fail_revision_conflict(db, id);
    }
    let Ok(resource) = library::resource_path(&app.root, &asset) else {
        return fail_revision_conflict(db, id);
    };
    let cancel = app.shutdown.clone();
    let revision = match library::hash_file(&resource, &cancel) {
        Ok((revision, _)) => revision,
        Err(library::HashError::Canceled) => {
            return Err(ApiError::new(503, "BUSY", "Service is stopping."));
        }
        Err(_) => return fail_revision_conflict(db, id),
    };
    if revision != asset.revision || asset.revision != manifest.asset_revision {
        return fail_revision_conflict(db, id);
    }
    let mut total_bytes = 0i64;
    for view in &manifest.views {
        let Some((hash, size)) = db
            .query_row(
                "SELECT sha256,size_bytes FROM artifacts WHERE job_id=?1 AND view=?2",
                params![id, view.name],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()?
        else {
            return Err(ApiError::validation());
        };
        if hash != view.sha256 || size <= 0 || size > MAX_PNG_BYTES as i64 {
            return Err(ApiError::validation());
        }
        total_bytes = total_bytes
            .checked_add(size)
            .ok_or_else(ApiError::validation)?;
        if total_bytes > MAX_MODEL_EVIDENCE_BYTES {
            return Err(ApiError::validation());
        }
        let path = capture::artifact_path(app, id, &view.name)?;
        let metadata = std::fs::symlink_metadata(&path).map_err(|_| ApiError::validation())?;
        if !metadata.is_file() || metadata.len() != size as u64 {
            return Err(ApiError::validation());
        }
        let bytes = std::fs::read(&path)?;
        if bytes.len() as i64 != size || digest(&bytes) != hash {
            return Err(ApiError::conflict());
        }
        validate_png(&bytes)?;
    }
    let serialized = raw_manifest
        .map(|value| value.to_string())
        .ok_or_else(ApiError::validation)?;
    let updated = db.execute(
        "UPDATE captures SET status='succeeded', manifest=?1, error_code=NULL, \
         scope_digest=NULL WHERE id=?2 AND status='running'",
        params![serialized, id],
    )?;
    if updated != 1 {
        return Err(ApiError::forbidden());
    }
    Ok((200, capture::job(db, id)?))
}

pub async fn complete(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["capture-worker"])?;
    let key = receipts::key(request.headers())?;
    let value: Value = json_body(request).await?;
    let raw_manifest = value.get("manifest").cloned();
    let input: Completion =
        serde_json::from_value(value.clone()).map_err(|_| ApiError::validation())?;
    validate_completion_shape(&value, &input)?;
    let result = tokio::task::spawn_blocking(move || -> ApiResult<(u16, Value)> {
        let now_ms = capture::millis();
        capture::expire_at(&app.store.connect()?, now_ms)?;
        let route = format!("POST /api/v1/worker/jobs/{id}/complete");
        receipts::run(&app.store, &actor.id, &route, &key, &value, |db| {
            complete_in(&app, db, &actor, &id, input, raw_manifest, now_ms)
        })
    })
    .await
    .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Capture completion failed."))??;
    receipts::response(result)
}

pub fn read(app: &App, id: &str, view: &str) -> ApiResult<Vec<u8>> {
    let record = capture::job(&app.store.connect()?, id)?;
    if record["status"] != "succeeded" {
        return Err(ApiError::not_found());
    }
    let asset_id = record["assetId"].as_str().ok_or_else(ApiError::not_found)?;
    let asset = library::get(&app.store, asset_id)?
        .filter(|asset| asset.available)
        .ok_or_else(ApiError::not_found)?;
    if record["assetRevision"].as_str() != Some(asset.revision.as_str()) {
        return Err(ApiError::not_found());
    }
    let path = capture::artifact_path(app, id, view)?;
    let metadata = std::fs::symlink_metadata(&path).map_err(|_| ApiError::not_found())?;
    if !metadata.is_file() {
        return Err(ApiError::not_found());
    }
    if metadata.len() > MAX_PNG_BYTES as u64 {
        return Err(ApiError::new(413, "TOO_LARGE", "Evidence exceeds 2 MiB."));
    }
    let bytes = std::fs::read(path).map_err(|_| ApiError::not_found())?;
    let hash: String = app
        .store
        .connect()?
        .query_row(
            "SELECT sha256 FROM artifacts WHERE job_id=?1 AND view=?2",
            params![id, view],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(ApiError::not_found)?;
    if digest(&bytes) != hash {
        return Err(ApiError::conflict());
    }
    Ok(bytes)
}

pub async fn evidence(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path((id, name)): Path<(String, String)>,
    method: Method,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin", "agent"])?;
    let view = name.strip_suffix(".png").ok_or_else(ApiError::not_found)?;
    let bytes = read(&app, &id, view)?;
    let length = bytes.len();
    Ok((
        [
            (header::CONTENT_TYPE, "image/png".to_owned()),
            (header::CONTENT_LENGTH, length.to_string()),
        ],
        if method == Method::HEAD {
            Vec::new()
        } else {
            bytes
        },
    )
        .into_response())
}
