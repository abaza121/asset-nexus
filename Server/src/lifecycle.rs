//! Archive, restore and permanent delete.
//!
//! Archiving only sets `archived_at`. A delete first records `delete_requested_at`, then
//! removes the stored files, then sets `deleted_at` and resolves its receipts. Whatever
//! interrupts it, repeating the request or restarting the server finishes the remaining steps.
use crate::{
    auth, dependencies,
    errors::{ApiError, ApiResult},
    http::{App, json_body},
    library, ordinary_path,
    receipts::{self, Claim},
    storage::{Principal, now},
    thumbnails,
    uploads::{cleanup_optional_dir, cleanup_optional_file},
};
use axum::{
    Extension,
    extract::{Path, Request, State},
    response::Response,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::{Path as FsPath, PathBuf},
    sync::Arc,
};

fn delete_route(id: &str) -> String {
    format!("DELETE /api/v1/assets/{id}")
}

pub async fn archive(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    set_archived(app, actor, id, request, true).await
}

pub async fn restore(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    set_archived(app, actor, id, request, false).await
}

async fn set_archived(
    app: Arc<App>,
    actor: Principal,
    id: String,
    request: Request,
    archive: bool,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin"])?;
    let key = receipts::key(request.headers())?;
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    let _: Empty = json_body(request).await?;
    let action = if archive { "archive" } else { "restore" };
    let route = format!("POST /api/v1/assets/{id}/{action}");
    receipts::response(receipts::run(
        &app.store,
        &actor.id,
        &route,
        &key,
        &json!({}),
        |db| {
            let asset = library::get_in(db, &id)?.ok_or_else(ApiError::not_found)?;
            if !archive && delete_pending(db, &id)? {
                return Err(ApiError::new(
                    409,
                    "DELETE_PENDING",
                    "A permanent delete of this asset has started.",
                ));
            }
            if archive != asset.archived_at.is_some() {
                db.execute(
                    "UPDATE assets SET archived_at=?1 WHERE id=?2",
                    params![archive.then(now), id],
                )?;
                db.execute("UPDATE library SET generation=generation+1", [])?;
            }
            let mut asset = library::get_in(db, &id)?.ok_or_else(ApiError::not_found)?;
            thumbnails::attach(&app, db, &mut asset)?;
            let body = serde_json::to_value(asset).map_err(|_| ApiError::validation())?;
            Ok((200, body))
        },
    )?)
}

fn delete_pending(db: &Connection, id: &str) -> ApiResult<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM assets WHERE id=?1 AND delete_requested_at IS NOT NULL AND deleted_at IS NULL)",
        [id],
        |r| r.get(0),
    )?)
}

/// The files the server itself wrote for one uploaded asset.
struct StoredFiles {
    uploads: PathBuf,
    bundle: PathBuf,
    files: Vec<PathBuf>,
    directories: Vec<PathBuf>,
    stage: [PathBuf; 3],
}

fn not_deletable() -> ApiError {
    ApiError::new(
        409,
        "NOT_DELETABLE",
        "Only files stored by an upload can be deleted.",
    )
}

/// Returns false when nothing exists at `path`, and refuses links and anything that resolves
/// outside `boundary`.
fn contained(boundary: &FsPath, path: &FsPath, directory: bool) -> ApiResult<bool> {
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
        Ok(_) => {}
    }
    ordinary_path(path).map_err(|_| ApiError::forbidden())?;
    let canonical = path.canonicalize()?;
    if !canonical.starts_with(boundary.canonicalize()?) || canonical.is_dir() != directory {
        return Err(ApiError::forbidden());
    }
    Ok(true)
}

/// Lists what a delete would remove and checks every path before anything is touched.
fn stored_files(app: &App, db: &Connection, id: &str) -> ApiResult<StoredFiles> {
    let (relative, extension, uploaded): (String, String, bool) = db.query_row(
        "SELECT relative_path,extension,EXISTS(SELECT 1 FROM uploads u WHERE u.id=assets.id AND u.stage='done') FROM assets WHERE id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    if !uploaded
        || uuid::Uuid::parse_str(id).is_err()
        || library::asset_type(&extension).is_none()
        || relative != format!("uploads/{id}.{extension}")
    {
        return Err(not_deletable());
    }
    let recorded = db
        .prepare(
            "SELECT relative_path FROM asset_companions WHERE asset_id=?1 ORDER BY relative_path",
        )?
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if !recorded
        .iter()
        .all(|entry| dependencies::is_valid_relative_path(entry))
    {
        return Err(ApiError::forbidden());
    }
    let uploads = app.root.join("uploads");
    let companions = uploads.join(".companions");
    let bundle = companions.join(id);
    let mut files = Vec::new();
    let mut directories = BTreeSet::new();
    if contained(&app.root, &uploads, true)? {
        if contained(&uploads, &companions, true)? && contained(&companions, &bundle, true)? {
            for entry in &recorded {
                let path = bundle.join(entry);
                if contained(&bundle, &path, false)? {
                    files.push(path.clone());
                }
                let mut parent = path.parent();
                while let Some(directory) = parent.filter(|p| p.starts_with(&bundle)) {
                    if contained(&companions, directory, true)? {
                        directories.insert(directory.to_path_buf());
                    }
                    parent = directory.parent();
                }
            }
            directories.insert(bundle.clone());
        }
        // Removed after the companions, so a failure there leaves the model in place.
        let primary = uploads.join(format!("{id}.{extension}"));
        if contained(&uploads, &primary, false)? {
            files.push(primary);
        }
    }
    Ok(StoredFiles {
        stage: [
            uploads.join(format!(".stage-{id}")),
            uploads.join(format!(".stage-{id}.json")),
            uploads.join(format!(".stage-{id}.companions")),
        ],
        uploads,
        bundle,
        files,
        directories: directories.into_iter().collect(),
    })
}

fn remove(stored: &StoredFiles) -> ApiResult<()> {
    if !stored.uploads.exists() {
        return Ok(());
    }
    for path in &stored.files {
        let boundary = if path.starts_with(&stored.bundle) {
            &stored.bundle
        } else {
            &stored.uploads
        };
        cleanup_optional_file(boundary, path)?;
    }
    let [temporary, manifest, companions] = &stored.stage;
    cleanup_optional_file(&stored.uploads, temporary)?;
    cleanup_optional_file(&stored.uploads, manifest)?;
    cleanup_optional_dir(&stored.uploads, companions)?;
    // Deepest first. A directory holding a file the server did not record is kept.
    for directory in stored.directories.iter().rev() {
        let _ = std::fs::remove_dir(directory);
    }
    Ok(())
}

/// Removes the files of an accepted delete and completes it. The caller holds `catalog_lock`.
fn purge(app: &App, id: &str) -> ApiResult<Value> {
    let stored = stored_files(app, &app.store.connect()?, id)?;
    remove(&stored).map_err(|error| {
        if error.status == axum::http::StatusCode::FORBIDDEN {
            error
        } else {
            ApiError::new(
                503,
                "BUSY",
                "Stored files could not be removed. Close programs using them and retry.",
            )
        }
    })?;
    let timestamp = now();
    let body = json!({"id":id,"deletedAt":timestamp});
    let mut db = app.store.connect()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // The old path is released so that a file placed there later is indexed as a new asset.
    tx.execute(
        "UPDATE assets SET deleted_at=?1,available=0,relative_path='deleted:' || id WHERE id=?2 AND delete_requested_at IS NOT NULL AND deleted_at IS NULL",
        params![timestamp, id],
    )?;
    tx.execute("DELETE FROM asset_companions WHERE asset_id=?1", [id])?;
    tx.execute("UPDATE library SET generation=generation+1", [])?;
    tx.execute(
        "UPDATE receipts SET status=200,outcome=?1 WHERE route=?2 AND status IS NULL",
        params![body.to_string(), delete_route(id)],
    )?;
    tx.commit()?;
    Ok(body)
}

/// Validates a delete and records it, hiding the files before any of them is removed.
fn request_delete(app: &App, db: &Connection, id: &str) -> ApiResult<()> {
    let record: Option<(Option<String>, Option<String>)> = db
        .query_row(
            "SELECT archived_at,delete_requested_at FROM assets WHERE id=?1 AND deleted_at IS NULL",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (archived, requested) = record.ok_or_else(ApiError::not_found)?;
    if requested.is_some() {
        return Ok(());
    }
    if archived.is_none() {
        return Err(ApiError::new(
            409,
            "NOT_ARCHIVED",
            "Archive the asset before deleting it.",
        ));
    }
    stored_files(app, db, id)?;
    db.execute(
        "UPDATE assets SET delete_requested_at=?1,available=0 WHERE id=?2",
        params![now(), id],
    )?;
    db.execute(
        "UPDATE captures SET status='canceled',error_code=NULL,manifest=NULL,scope_digest=NULL WHERE asset_id=?1 AND status IN ('queued','running')",
        [id],
    )?;
    db.execute("UPDATE library SET generation=generation+1", [])?;
    Ok(())
}

fn run_delete(app: &App, principal: &str, id: &str, key: &str) -> ApiResult<(u16, Value)> {
    let _lock = app
        .catalog_lock
        .lock()
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Catalog is unavailable."))?;
    let route = delete_route(id);
    let mut db = app.store.connect()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match receipts::claim_in(&tx, principal, &route, key, &json!({})) {
        Ok(Claim::Replay(status, body)) => return Ok((status, body)),
        Ok(Claim::New) => {}
        // No delete is running while the lock is held, so an unresolved receipt is an
        // earlier attempt that stopped part way. Resume it.
        Err(error) if error.code == "IN_PROGRESS" => {}
        Err(error) => return Err(error),
    }
    if let Err(error) = request_delete(app, &tx, id) {
        // Keep answers about the asset's state; path and storage failures stay retryable.
        if !matches!(error.status.as_u16(), 404 | 409) {
            return Err(error);
        }
        let status = error.status.as_u16();
        let body = json!({"error":{"code":error.code,"message":error.message,"requestId":uuid::Uuid::new_v4().to_string()}});
        receipts::finish_in(&tx, principal, &route, key, status, &body)?;
        tx.commit()?;
        return Ok((status, body));
    }
    tx.commit()?;
    Ok((200, purge(app, id)?))
}

pub async fn delete(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin"])?;
    let key = receipts::key(request.headers())?;
    let result = tokio::task::spawn_blocking(move || run_delete(&app, &actor.id, &id, &key))
        .await
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Delete failed."))??;
    receipts::response(result)
}

/// Finishes deletes interrupted by a stop or a crash. One that still cannot finish stays
/// pending and retryable, and does not stop the server from starting.
pub fn recover(app: &App) -> ApiResult<()> {
    let db = app.store.connect()?;
    let pending = db
        .prepare(
            "SELECT id FROM assets WHERE delete_requested_at IS NOT NULL AND deleted_at IS NULL",
        )?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for id in pending {
        if let Err(error) = purge(app, &id) {
            eprintln!("A permanent delete is still pending ({}).", error.code);
        }
    }
    Ok(())
}
