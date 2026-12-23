use crate::{
    dependencies,
    errors::{ApiError, ApiResult},
    http::App,
    library::{self, ASSET_CAP},
    provider::encode_relative_path,
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use rusqlite::OptionalExtension;
use serde_json::json;
use std::{
    path::{Path as FsPath, PathBuf},
    sync::Arc,
};
use tokio::io::AsyncReadExt;
pub async fn serve(
    State(app): State<Arc<App>>,
    Path(name): Path<String>,
    method: Method,
) -> ApiResult<Response> {
    let (id, extension) = name.rsplit_once('.').ok_or_else(ApiError::not_found)?;
    if uuid::Uuid::parse_str(id).is_err() || library::asset_type(extension).is_none() {
        return Err(ApiError::not_found());
    }
    let asset = library::get(&app.store, id)?
        .filter(|a| a.available && a.extension == extension)
        .ok_or_else(ApiError::not_found)?;
    let permit = app
        .file_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::new(503, "BUSY", "File response capacity is busy."))?;
    let path = library::resource_path(&app.root, &asset).map_err(|_| ApiError::not_found())?;
    let hash_path = path.clone();
    let cancel = app.shutdown.clone();
    let validated = tokio::task::spawn_blocking(move || library::hash_file(&hash_path, &cancel))
        .await
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Resource could not be validated."))?;
    let (revision, size) = match validated {
        Ok(value) => value,
        Err(library::HashError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(ApiError::not_found());
        }
        Err(library::HashError::Io(_)) => {
            return Err(ApiError::new(
                500,
                "INTERNAL_ERROR",
                "Local resource read failed.",
            ));
        }
        Err(library::HashError::Canceled) => {
            return Err(ApiError::new(503, "BUSY", "Service is stopping."));
        }
        Err(library::HashError::TooLarge) => return Err(ApiError::conflict()),
    };
    if revision != asset.revision || size != asset.size_bytes {
        return Err(ApiError::conflict());
    }
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| ApiError::not_found())?;
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let stream = futures_util::stream::try_unfold(
            (file, 0u64, permit),
            move |(mut file, count, permit)| async move {
                let mut buffer = vec![0u8; 64 * 1024];
                let n = file.read(&mut buffer).await?;
                if n == 0 {
                    if count != size {
                        return Err(std::io::Error::other("Resource changed during delivery."));
                    }
                    return Ok(None);
                }
                let count = count + n as u64;
                if count > ASSET_CAP || count > size {
                    return Err(std::io::Error::other(
                        "Resource exceeded its delivery budget.",
                    ));
                }
                buffer.truncate(n);
                Ok(Some((buffer, (file, count, permit))))
            },
        );
        Body::from_stream(stream)
    };
    let content_type = match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        _ => "application/octet-stream",
    };
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_owned()),
            (header::CONTENT_LENGTH, size.to_string()),
        ],
        body,
    )
        .into_response())
}

fn is_uploaded(store: &crate::storage::Store, id: &str) -> ApiResult<bool> {
    Ok(store.connect()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM uploads WHERE id=?1 AND stage='done')",
        [id],
        |r| r.get::<_, i64>(0),
    )? != 0)
}

fn companion_content_type(relative: &str) -> Option<&'static str> {
    let extension = FsPath::new(relative)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "mtl" => Some("text/plain; charset=utf-8"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "tga" => Some("image/x-tga"),
        _ => None,
    }
}

fn stored_companion_path(root: &std::path::Path, id: &str, relative: &str) -> ApiResult<PathBuf> {
    let uploads = root.join("uploads");
    let companions = uploads.join(".companions");
    let asset_dir = companions.join(id);
    ordinary_contained(root, &uploads).map_err(|_| ApiError::not_found())?;
    ordinary_contained(root, &companions).map_err(|_| ApiError::not_found())?;
    ordinary_contained(root, &asset_dir).map_err(|_| ApiError::not_found())?;
    let asset_canonical = asset_dir
        .canonicalize()
        .map_err(|_| ApiError::not_found())?;
    if !asset_canonical.is_dir() {
        return Err(ApiError::not_found());
    }
    let candidate = asset_canonical.join(relative);
    let candidate =
        ordinary_contained(&asset_canonical, &candidate).map_err(|_| ApiError::not_found())?;
    if !candidate.is_file() {
        return Err(ApiError::not_found());
    }
    Ok(candidate)
}

fn ordinary_contained(
    boundary: &std::path::Path,
    path: &std::path::Path,
) -> crate::Result<PathBuf> {
    crate::ordinary_path(path)?;
    let canonical = path.canonicalize()?;
    let boundary = boundary.canonicalize()?;
    if !canonical.starts_with(boundary) {
        return Err("Path escapes its boundary.".into());
    }
    Ok(canonical)
}

async fn stream_companion(
    app: &Arc<App>,
    path: &std::path::Path,
    size: u64,
    relative: &str,
    method: Method,
) -> ApiResult<Response> {
    let content_type = companion_content_type(relative).ok_or_else(ApiError::not_found)?;
    let permit = app
        .file_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::new(503, "BUSY", "File response capacity is busy."))?;
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| ApiError::not_found())?;
    let metadata = file.metadata().await.map_err(|_| ApiError::not_found())?;
    if !metadata.is_file() || metadata.len() != size {
        return Err(ApiError::not_found());
    }
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let stream = futures_util::stream::try_unfold(
            (file, 0u64, permit),
            move |(mut file, count, permit)| async move {
                let mut buffer = vec![0u8; 64 * 1024];
                let n = file.read(&mut buffer).await?;
                if n == 0 {
                    if count != size {
                        return Err(std::io::Error::other("Companion changed during delivery."));
                    }
                    return Ok(None);
                }
                let count = count + n as u64;
                if count > ASSET_CAP || count > size {
                    return Err(std::io::Error::other(
                        "Companion exceeded its delivery budget.",
                    ));
                }
                buffer.truncate(n);
                Ok(Some((buffer, (file, count, permit))))
            },
        );
        Body::from_stream(stream)
    };
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type.to_owned()),
            (header::CONTENT_LENGTH, size.to_string()),
        ],
        body,
    )
        .into_response())
}

pub async fn companions(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    method: Method,
) -> ApiResult<Response> {
    if uuid::Uuid::parse_str(&id).is_err() {
        return Err(ApiError::not_found());
    }
    let asset = library::get(&app.store, &id)?
        .filter(|asset| asset.available)
        .ok_or_else(ApiError::not_found)?;
    let stored: Vec<(String, i64)> = {
        let db = app.store.connect()?;
        let mut statement = db.prepare(
            "SELECT relative_path,size_bytes FROM asset_companions WHERE asset_id=?1 ORDER BY relative_path",
        )?;
        statement
            .query_map([&id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    let items: Vec<serde_json::Value> = if !stored.is_empty() {
        stored
            .into_iter()
            .map(|(path, size_bytes)| {
                json!({
                    "path": path,
                    "url": format!("files/{id}/companions/{}", encode_relative_path(&path)),
                    "sizeBytes": size_bytes,
                })
            })
            .collect()
    } else if asset.extension == "obj" && !is_uploaded(&app.store, &id)? {
        let root = app.root.clone();
        let relative = asset.relative_path.clone();
        let asset_id = id.clone();
        let resolved = tokio::task::spawn_blocking(move || dependencies::resolve(&root, &relative))
            .await
            .map_err(|_| {
                ApiError::new(
                    500,
                    "INTERNAL_ERROR",
                    "Companion directory could not be resolved.",
                )
            })?;
        match resolved {
            Ok(dependencies::Resolution::Resolved(companions)) => companions
                .into_iter()
                .map(|companion| {
                    json!({
                        "path": companion.relative_path,
                        "url": format!("files/{asset_id}/companions/{}", encode_relative_path(&companion.relative_path)),
                        "sizeBytes": companion.size_bytes,
                    })
                })
                .collect(),
            _ => Vec::new(),
        }
    } else {
        Vec::new()
    };
    let bytes = serde_json::to_vec(&json!({ "items": items }))
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Companion list failed."))?;
    let length = bytes.len();
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json".to_owned()),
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

pub async fn companion(
    State(app): State<Arc<App>>,
    Path((id, relative)): Path<(String, String)>,
    method: Method,
) -> ApiResult<Response> {
    if uuid::Uuid::parse_str(&id).is_err() {
        return Err(ApiError::not_found());
    }
    if !dependencies::is_valid_relative_path(&relative) {
        return Err(ApiError::new(
            400,
            "VALIDATION_ERROR",
            "Invalid companion path.",
        ));
    }
    let asset = library::get(&app.store, &id)?
        .filter(|asset| asset.available)
        .ok_or_else(ApiError::not_found)?;
    let stored: Option<(i64, String)> = app
        .store
        .connect()?
        .query_row(
            "SELECT size_bytes,revision FROM asset_companions WHERE asset_id=?1 AND relative_path=?2",
            rusqlite::params![id, relative],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((size_bytes, revision)) = stored {
        if size_bytes < 0
            || size_bytes as u64 > ASSET_CAP
            || revision.len() != 64
            || !revision
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(ApiError::not_found());
        }
        let root = app.root.clone();
        let asset_id = id.clone();
        let path_relative = relative.clone();
        let cancel = app.shutdown.clone();
        let (path, hash, bytes) = tokio::task::spawn_blocking(move || {
            let path = stored_companion_path(&root, &asset_id, &path_relative)?;
            let (hash, bytes) =
                library::hash_file(&path, &cancel).map_err(|error| match error {
                    library::HashError::Io(error)
                        if error.kind() == std::io::ErrorKind::NotFound =>
                    {
                        ApiError::not_found()
                    }
                    library::HashError::Io(_) => {
                        ApiError::new(500, "INTERNAL_ERROR", "Local resource read failed.")
                    }
                    library::HashError::Canceled => {
                        ApiError::new(503, "BUSY", "Service is stopping.")
                    }
                    library::HashError::TooLarge => ApiError::conflict(),
                })?;
            Ok::<_, ApiError>((path, hash, bytes))
        })
        .await
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Companion validation failed."))??;
        if hash != revision || bytes != size_bytes as u64 {
            return Err(ApiError::conflict());
        }
        return stream_companion(&app, &path, size_bytes as u64, &relative, method).await;
    }
    if is_uploaded(&app.store, &id)? || asset.extension != "obj" {
        return Err(ApiError::not_found());
    }
    let root = app.root.clone();
    let asset_relative = asset.relative_path.clone();
    let requested = relative.clone();
    let resolved = tokio::task::spawn_blocking(move || {
        let resolution = dependencies::resolve(&root, &asset_relative)?;
        let companion = resolution
            .companions()
            .iter()
            .find(|companion| companion.relative_path == requested)
            .cloned()
            .ok_or("Requested file is not a resolved companion.")?;
        let path = dependencies::companion_path(&root, &asset_relative, &companion.relative_path)?;
        Ok::<_, crate::ResultError>((path, companion))
    })
    .await
    .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Companion validation failed."))?;
    let (path, companion) = resolved.map_err(|_| ApiError::not_found())?;
    if companion_content_type(&companion.relative_path).is_none() {
        return Err(ApiError::not_found());
    }
    stream_companion(
        &app,
        &path,
        companion.size_bytes,
        &companion.relative_path,
        method,
    )
    .await
}
