use crate::{
    auth,
    errors::{ApiError, ApiResult},
    http::{App, json_body},
    library, ordinary_path, receipts,
    storage::{Principal, now},
};
use axum::{
    Extension, Json,
    extract::{Path, Request, State},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc};

/// Lease duration granted at claim or heartbeat.
pub const LEASE_MS: i64 = 30_000;
/// Total wall-clock budget for an assigned capture job.
pub const JOB_DEADLINE_MS: i64 = 60_000;
/// Worker heartbeat cadence documented by the capture contract.
pub const HEARTBEAT_INTERVAL_MS: i64 = 10_000;
const ACTIVE_LIMIT: i64 = 2;
const QUEUE_LIMIT: i64 = 32;
const VIEW_NAMES: &[&str] = &["front", "right", "back", "isometric", "image"];

pub fn millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Compute the lease deadline when a queued job is claimed at `at_ms`.
pub fn lease_after_claim(at_ms: i64) -> i64 {
    at_ms + LEASE_MS
}

/// Renew a lease at `at_ms`, never extending past the job's wall deadline.
pub fn lease_after_heartbeat(at_ms: i64, started_ms: i64) -> i64 {
    (at_ms + LEASE_MS).min(started_ms + JOB_DEADLINE_MS)
}

fn valid_scope_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Persist lease/deadline expiry at an explicit clock value.
pub fn expire_at(db: &Connection, at_ms: i64) -> ApiResult<()> {
    db.execute(
        "UPDATE captures SET status='failed', error_code='WORKER_LOST', scope_digest=NULL, manifest=NULL \
         WHERE status='running' AND (lease_ms IS NULL OR lease_ms<=?1 OR started_ms IS NULL OR started_ms<=?2)",
        params![at_ms, at_ms - JOB_DEADLINE_MS],
    )?;
    Ok(())
}

pub fn expire(db: &Connection) -> ApiResult<()> {
    expire_at(db, millis())
}

fn bundle_available(app: &App) -> bool {
    app.dist.as_ref().is_some_and(|directory| {
        ordinary_path(&directory.join("index.html")).is_ok_and(|index| index.is_file())
    })
}

pub fn artifact_path(app: &App, id: &str, view: &str) -> ApiResult<PathBuf> {
    if uuid::Uuid::parse_str(id).is_err() || !VIEW_NAMES.contains(&view) {
        return Err(ApiError::not_found());
    }
    let path = app
        .store
        .directory
        .join("captures")
        .join(id)
        .join(format!("{view}.png"));
    ordinary_path(&path)?;
    Ok(path)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CaptureRequest {
    asset_revision: String,
    preset: String,
}

pub fn job(db: &Connection, id: &str) -> ApiResult<Value> {
    let record = db
        .query_row(
            "SELECT asset_id,revision,preset,status,error_code,manifest,requester,worker FROM captures WHERE id=?1",
            [id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<String>>(7)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(ApiError::not_found)?;
    Ok(json!({
        "id": id,
        "assetId": record.0,
        "assetRevision": record.1,
        "preset": record.2,
        "status": record.3,
        "errorCode": record.4,
        "manifest": record.5.and_then(|value| serde_json::from_str::<Value>(&value).ok()),
        "requester": record.6,
        "worker": record.7,
        "statusUrl": format!("/api/v1/captures/{id}")
    }))
}

pub async fn create(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin", "agent"])?;
    let key = receipts::key(request.headers())?;
    let input: CaptureRequest = json_body(request).await?;
    let payload = json!({"assetRevision": input.asset_revision, "preset": input.preset});
    let route = format!("POST /api/v1/assets/{id}/captures");
    let now_ms = millis();
    expire_at(&app.store.connect()?, now_ms)?;
    let result = receipts::run(&app.store, &actor.id, &route, &key, &payload, |tx| {
        let asset = library::get(&app.store, &id)?
            .filter(|asset| asset.available || asset.archived_at.is_some())
            .ok_or_else(ApiError::not_found)?;
        if asset.archived_at.is_some() {
            return Err(ApiError::archived());
        }
        if asset.revision != input.asset_revision {
            return Err(ApiError::conflict());
        }
        let expected = match asset.extension.as_str() {
            "obj" | "fbx" => "model-v1",
            "png" | "jpg" | "jpeg" => "image-v1",
            _ => {
                return Err(ApiError::new(
                    422,
                    "UNSUPPORTED_CAPTURE",
                    "This asset has no supported visual capture.",
                ));
            }
        };
        if input.preset != expected {
            return Err(ApiError::validation());
        }
        let live: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM workers w JOIN tokens t ON t.id=w.principal \
                 WHERE w.last_seen_ms>?1 AND t.revoked=0)",
            [now_ms - LEASE_MS],
            |row| row.get(0),
        )?;
        if !live {
            return Err(ApiError::new(
                503,
                "WORKER_UNAVAILABLE",
                "The local capture worker is unavailable.",
            ));
        }
        if !bundle_available(&app) {
            return Err(ApiError::new(
                503,
                "WORKER_UNAVAILABLE",
                "The capture bundle is unavailable.",
            ));
        }
        let queued: i64 = tx.query_row(
            "SELECT count(*) FROM captures WHERE status='queued'",
            [],
            |row| row.get(0),
        )?;
        if queued >= QUEUE_LIMIT {
            return Err(ApiError::new(503, "BUSY", "Capture queue is full."));
        }
        let job_id = uuid::Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) \
                 VALUES (?1,?2,?3,?4,?5,'queued',?6)",
            params![job_id, id, asset.revision, input.preset, actor.id, now()],
        )?;
        let body = job(tx, &job_id)?;
        Ok((202, body))
    })?;
    if result.0 == 202
        && let Some(job_id) = result.1.get("id").and_then(Value::as_str)
    {
        // Replays keep the original job identity but report its current terminal state.
        let job_id = job_id.to_owned();
        let db = app.store.connect()?;
        expire(&db)?;
        if let Ok(current) = job(&db, &job_id) {
            return receipts::response((202, current));
        }
    }
    receipts::response(result)
}

pub async fn status(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["admin", "agent"])?;
    let db = app.store.connect()?;
    expire(&db)?;
    Ok(Json(job(&db, &id)?))
}

pub async fn cancel(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin", "agent"])?;
    let key = receipts::key(request.headers())?;
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    let _: Empty = json_body(request).await?;
    expire(&app.store.connect()?)?;
    let route = format!("POST /api/v1/captures/{id}/cancel");
    let result = receipts::run(&app.store, &actor.id, &route, &key, &json!({}), |tx| {
        let record = job(tx, &id)?;
        if actor.role != "admin" && record["requester"] != actor.id {
            return Err(ApiError::forbidden());
        }
        tx.execute(
                "UPDATE captures SET status='canceled', error_code=NULL, manifest=NULL, scope_digest=NULL \
                 WHERE id=?1 AND status IN ('queued','running')",
                [&id],
            )?;
        let body = job(tx, &id)?;
        Ok((200, body))
    })?;
    receipts::response(result)
}

pub fn recover(app: &App) -> ApiResult<()> {
    let mut db = app.store.connect()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute(
        "UPDATE captures SET status='failed', error_code='WORKER_LOST', scope_digest=NULL, manifest=NULL \
         WHERE status IN ('queued','running')",
        [],
    )?;
    tx.execute("DELETE FROM workers", [])?;
    let incomplete = {
        let mut statement = tx.prepare(
            "SELECT a.job_id,a.view FROM artifacts a LEFT JOIN captures c ON c.id=a.job_id \
             WHERE c.id IS NULL OR c.status<>'succeeded' ORDER BY a.job_id,a.view",
        )?;
        statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    tx.commit()?;
    let mut first_error = None;
    for (job_id, view) in incomplete {
        let cleanup = (|| -> ApiResult<()> {
            let path = artifact_path(app, &job_id, &view)?;
            match std::fs::symlink_metadata(&path) {
                Ok(metadata) => {
                    if !metadata.is_file() {
                        return Err(ApiError::forbidden());
                    }
                    std::fs::remove_file(&path)?;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            app.store.connect()?.execute(
                "DELETE FROM artifacts WHERE job_id=?1 AND view=?2",
                params![job_id, view],
            )?;
            Ok(())
        })();
        if let Err(error) = cleanup
            && first_error.is_none()
        {
            first_error = Some(error);
        }
    }
    match first_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClaimRequest {
    scope_digest: String,
}

pub async fn claim_work(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["capture-worker"])?;
    let key = receipts::key(request.headers())?;
    let input: ClaimRequest = json_body(request).await?;
    if !valid_scope_digest(&input.scope_digest) {
        return Err(ApiError::validation());
    }
    let result = receipts::run(
        &app.store,
        &actor.id,
        "POST /api/v1/worker/claims",
        &key,
        &json!({"scopeDigest": input.scope_digest}),
        |db| {
            let now_ms = millis();
            expire_at(db, now_ms)?;
            db.execute(
                "INSERT INTO workers VALUES (?1,?2) \
                 ON CONFLICT(principal) DO UPDATE SET last_seen_ms=excluded.last_seen_ms",
                params![actor.id, now_ms],
            )?;
            let active: i64 = db.query_row(
                "SELECT count(*) FROM captures WHERE status='running'",
                [],
                |row| row.get(0),
            )?;
            if active >= ACTIVE_LIMIT {
                return Ok((200, json!({"job": null})));
            }
            let id: Option<String> = db
                .query_row(
                    "SELECT id FROM captures WHERE status='queued' ORDER BY created_at,id LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(id) = id else {
                return Ok((200, json!({"job": null})));
            };
            let updated = db.execute(
                "UPDATE captures SET status='running', worker=?1, scope_digest=?2, \
                 started_ms=?3, lease_ms=?4, error_code=NULL, manifest=NULL \
                 WHERE id=?5 AND status='queued'",
                params![
                    actor.id,
                    input.scope_digest,
                    now_ms,
                    lease_after_claim(now_ms),
                    id
                ],
            )?;
            if updated != 1 {
                return Ok((200, json!({"job": null})));
            }
            Ok((200, json!({"job": job(db, &id)?})))
        },
    )?;
    receipts::response(result)
}

fn assigned_at(db: &Connection, id: &str, actor: &Principal, at_ms: i64) -> ApiResult<Value> {
    expire_at(db, at_ms)?;
    let record = job(db, id)?;
    if record["status"] != "running" {
        return Err(ApiError::forbidden());
    }
    match actor.role.as_str() {
        "capture-worker" if record["worker"] == actor.id => Ok(record),
        "capture-page" if actor.id == id => Ok(record),
        _ => Err(ApiError::forbidden()),
    }
}

pub fn assigned(db: &Connection, id: &str, actor: &Principal) -> ApiResult<Value> {
    assigned_at(db, id, actor, millis())
}

/// Check an assigned worker's job at a caller-provided clock value.
pub fn assigned_now(db: &Connection, id: &str, actor: &Principal, at_ms: i64) -> ApiResult<Value> {
    assigned_at(db, id, actor, at_ms)
}

pub async fn heartbeat(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["capture-worker"])?;
    let key = receipts::key(request.headers())?;
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    let _: Empty = json_body(request).await?;
    let now_ms = millis();
    expire_at(&app.store.connect()?, now_ms)?;
    let route = format!("POST /api/v1/worker/jobs/{id}/heartbeat");
    let result = receipts::run(&app.store, &actor.id, &route, &key, &json!({}), |db| {
        assigned_at(db, &id, &actor, now_ms)?;
        let started: i64 = db.query_row(
            "SELECT started_ms FROM captures WHERE id=?1",
            [&id],
            |row| row.get(0),
        )?;
        let lease = lease_after_heartbeat(now_ms, started);
        db.execute(
            "UPDATE captures SET lease_ms=?1 WHERE id=?2 AND status='running'",
            params![lease, id],
        )?;
        db.execute(
            "UPDATE workers SET last_seen_ms=?1 WHERE principal=?2",
            params![now_ms, actor.id],
        )?;
        Ok((200, job(db, &id)?))
    })?;
    receipts::response(result)
}

pub fn scoped_principal(app: &App, secret: &str) -> ApiResult<Option<Principal>> {
    if secret.len() != 64 || !secret.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(None);
    }
    let db = app.store.connect()?;
    let now_ms = millis();
    expire_at(&db, now_ms)?;
    let id: Option<String> = db
        .query_row(
            "SELECT c.id FROM captures c JOIN tokens t ON t.id=c.worker \
             WHERE c.scope_digest=?1 AND c.status='running' AND c.lease_ms>?2 \
             AND c.started_ms>?3 AND t.revoked=0 LIMIT 1",
            params![
                crate::storage::digest(secret.as_bytes()),
                now_ms,
                now_ms - JOB_DEADLINE_MS
            ],
            |row| row.get(0),
        )
        .optional()?;
    Ok(id.map(|id| Principal {
        id,
        role: "capture-page".into(),
    }))
}

fn assigned_with_asset(
    app: &App,
    id: &str,
    actor: &Principal,
) -> ApiResult<(Value, library::Asset)> {
    let db = app.store.connect()?;
    let record = assigned(&db, id, actor)?;
    let asset_id = record["assetId"]
        .as_str()
        .ok_or_else(ApiError::validation)?;
    let Some(asset) = library::get(&app.store, asset_id)? else {
        db.execute(
            "UPDATE captures SET status='failed', error_code='REVISION_CONFLICT', \
             scope_digest=NULL, manifest=NULL WHERE id=?1 AND status='running'",
            [id],
        )?;
        return Err(ApiError::conflict());
    };
    if !asset.available || record["assetRevision"] != asset.revision {
        db.execute(
            "UPDATE captures SET status='failed', error_code='REVISION_CONFLICT', \
             scope_digest=NULL, manifest=NULL WHERE id=?1 AND status='running'",
            [id],
        )?;
        return Err(ApiError::conflict());
    }
    Ok((record, asset))
}

pub async fn worker_info(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["capture-worker", "capture-page"])?;
    let (record, asset) = assigned_with_asset(&app, &id, &actor)?;
    let mut asset = asset;
    crate::thumbnails::attach(&app, &app.store.connect()?, &mut asset)?;
    Ok(Json(json!({"job": record, "asset": asset})))
}

pub async fn page(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    auth::require(&actor, &["capture-page"])?;
    let _ = assigned_with_asset(&app, &id, &actor)?;
    let dist = app.dist.as_ref().ok_or_else(ApiError::not_found)?;
    let index = dist.join("index.html");
    ordinary_path(&index)?;
    let bytes = tokio::fs::read(index)
        .await
        .map_err(|_| ApiError::not_found())?;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lease_valid(at_ms: i64, started_ms: i64, lease_ms: i64) -> bool {
        lease_ms > at_ms && started_ms > at_ms - JOB_DEADLINE_MS
    }

    #[test]
    fn lease_timeline_enforces_thirty_second_lease_ten_second_cadence_and_sixty_second_deadline() {
        let start = 1_000_000;
        let lease = lease_after_claim(start);
        assert_eq!(lease, start + LEASE_MS);
        assert!(lease_valid(start + LEASE_MS - 1, start, lease));
        assert!(!lease_valid(start + LEASE_MS, start, lease));

        let mut lease = lease_after_claim(start);
        for step in [10_000, 20_000, 30_000, 40_000, 50_000, 59_000] {
            let at = start + step;
            assert!(lease_valid(at, start, lease));
            lease = lease_after_heartbeat(at, start);
            assert!(lease <= start + JOB_DEADLINE_MS);
        }
        assert_eq!(lease, start + JOB_DEADLINE_MS);
        assert!(!lease_valid(start + JOB_DEADLINE_MS, start, lease));
        assert!(!lease_valid(start + JOB_DEADLINE_MS + 1, start, lease));
        assert_eq!(HEARTBEAT_INTERVAL_MS, 10_000);
    }
}
