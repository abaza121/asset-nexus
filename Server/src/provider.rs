use crate::{
    annotations,
    errors::{ApiError, ApiResult},
    http::App,
    library, ordinary_path, thumbnails,
};
use axum::{
    extract::{Path, State},
    http::{Method, header},
    response::{IntoResponse, Response},
};
use rusqlite::{OptionalExtension, params};
use serde_json::json;
use std::{io::Write, sync::Arc};
pub const CATALOG_CAP: usize = 5 * 1024 * 1024;
struct Capped(Vec<u8>);
impl Write for Capped {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if self.0.len() + bytes.len() > CATALOG_CAP {
            return Err(std::io::Error::other("Catalog exceeds budget."));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
fn serialize<T: serde::Serialize>(out: &mut Capped, value: &T) -> ApiResult<()> {
    serde_json::to_writer(out, value).map_err(|_| {
        ApiError::new(
            503,
            "CATALOG_TOO_LARGE",
            "Catalog exceeds Unity's 5 MiB JSON limit; use a smaller library.",
        )
    })
}
pub fn image_dimensions(bytes: &[u8], extension: &str) -> Option<(u32, u32)> {
    thumbnails::dimensions(
        &mut std::io::Cursor::new(bytes),
        bytes.len() as u64,
        extension,
    )
}

pub(crate) fn encode_relative_path(path: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~' | b'/') {
            encoded.push(byte as char);
        } else {
            encoded.push('%');
            encoded.push(HEX[(byte >> 4) as usize] as char);
            encoded.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    encoded
}

fn model_dependencies(
    root: &std::path::Path,
    id: &str,
    relative: &str,
) -> Option<serde_json::Value> {
    match crate::dependencies::resolve(root, relative) {
        Ok(crate::dependencies::Resolution::Resolved(companions)) => Some(json!(
            companions
                .into_iter()
                .map(|companion| json!({
                    "path": companion.relative_path,
                    "url": format!(
                        "files/{id}/companions/{}",
                        encode_relative_path(&companion.relative_path)
                    ),
                    "sizeBytes": companion.size_bytes,
                }))
                .collect::<Vec<_>>()
        )),
        Ok(crate::dependencies::Resolution::Standalone)
        | Ok(crate::dependencies::Resolution::BlendStandalone) => None,
        Ok(crate::dependencies::Resolution::Unverified) | Err(_) => {
            Some(json!(["unverified-companions"]))
        }
    }
}

fn uploaded_model_dependencies(
    root: &std::path::Path,
    relative: &str,
) -> Option<serde_json::Value> {
    match crate::dependencies::resolve(root, relative) {
        Ok(crate::dependencies::Resolution::Standalone)
        | Ok(crate::dependencies::Resolution::BlendStandalone) => None,
        _ => Some(json!(["unverified-companions"])),
    }
}

fn model_preview(app: &App, capture: &str) -> ApiResult<Vec<u8>> {
    let bytes =
        crate::artifacts::read(app, capture, "isometric").map_err(|_| ApiError::not_found())?;
    if image_dimensions(&bytes, "png").is_none() {
        return Err(ApiError::not_found());
    }
    Ok(bytes)
}

pub fn projection(app: &App) -> ApiResult<Vec<u8>> {
    let mut db = app.store.connect()?;
    let tx = db.transaction()?;
    let library: String = tx.query_row("SELECT id FROM library", [], |r| r.get(0))?;
    let mut output = Capped(Vec::new());
    output
        .write_all(b"{\"schemaVersion\":1,\"name\":\"Asset Nexus local library\",\"catalogId\":")?;
    serialize(&mut output, &library)?;
    output.write_all(b",\"assets\":[")?;
    let mut statement=tx.prepare("SELECT id,relative_path,name,asset_type,extension,size_bytes,revision FROM assets WHERE available=1 AND archived_at IS NULL AND deleted_at IS NULL ORDER BY id")?;
    let mut companion_statement = tx.prepare("SELECT relative_path,size_bytes FROM asset_companions WHERE asset_id=?1 ORDER BY relative_path")?;
    let mut rows = statement.query([])?;
    let mut first = true;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let relative: String = row.get(1)?;
        let name: String = row.get(2)?;
        let kind: String = row.get(3)?;
        let extension: String = row.get(4)?;
        let size: i64 = row.get(5)?;
        let revision: String = row.get(6)?;
        if library::asset_type(&extension).is_none() {
            continue;
        }
        let path = app.root.join(&relative);
        if ordinary_path(&path).is_err()
            || !path.is_file()
            || std::fs::metadata(&path)?.len() != size as u64
        {
            continue;
        }
        let annotation = annotations::current(&tx, &id, &revision, false)?;
        let mut download = json!({"id":"original","format":extension,"url":format!("files/{id}.{extension}"),"sizeBytes":size});
        if kind == "model" {
            let stored: Vec<(String, i64)> = companion_statement
                .query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            if !stored.is_empty() {
                download["dependencies"] = json!(
                    stored
                        .into_iter()
                        .map(|(path, size)| json!({
                            "path": path,
                            "url": format!("files/{id}/companions/{}", encode_relative_path(&path)),
                            "sizeBytes": size,
                        }))
                        .collect::<Vec<_>>()
                );
            } else {
                let uploaded = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM uploads WHERE id=?1 AND stage='done')",
                    params![id],
                    |r| r.get::<_, i64>(0),
                )? != 0;
                let dependencies = if uploaded {
                    uploaded_model_dependencies(&app.root, &relative)
                } else {
                    model_dependencies(&app.root, &id, &relative)
                };
                if let Some(dependencies) = dependencies {
                    download["dependencies"] = dependencies;
                }
            }
        }
        let mut asset = json!({"id":id,"name":name,"type":kind,"license":"unknown","tags":annotation["tags"],"description":annotation["description"],"downloads":[download]});
        if thumbnails::source_allowed(&path, size as u64, &extension) {
            asset["thumbnail"] = json!(format!("files/{id}.{extension}"));
        }
        if kind == "model" {
            let capture:Option<String>=tx.query_row("SELECT id FROM captures WHERE asset_id=?1 AND revision=?2 AND preset='model-v1' AND status='succeeded' ORDER BY created_at,id LIMIT 1",params![id,revision],|r|r.get(0)).optional()?;
            if let Some(capture) = capture
                && model_preview(app, &capture).is_ok()
            {
                asset["thumbnail"] = json!(format!("previews/{id}/{revision}.png"));
            }
        }
        if !first {
            output.write_all(b",").map_err(|_| {
                ApiError::new(503, "CATALOG_TOO_LARGE", "Catalog exceeds the 5 MiB limit.")
            })?;
        }
        first = false;
        serialize(&mut output, &asset)?;
    }
    output
        .write_all(b"]}")
        .map_err(|_| ApiError::new(503, "CATALOG_TOO_LARGE", "Catalog exceeds the 5 MiB limit."))?;
    Ok(output.0)
}
pub async fn catalog(State(app): State<Arc<App>>, method: Method) -> ApiResult<Response> {
    let bytes = tokio::task::spawn_blocking(move || projection(&app))
        .await
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Catalog projection failed."))??;
    let length = bytes.len();
    Ok((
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
pub async fn preview(
    State(app): State<Arc<App>>,
    Path((id, name)): Path<(String, String)>,
    method: Method,
) -> ApiResult<Response> {
    let revision = name.strip_suffix(".png").ok_or_else(ApiError::not_found)?;
    let asset = library::get(&app.store, &id)?
        .filter(|a| a.available && a.revision == revision)
        .ok_or_else(ApiError::not_found)?;
    let _permit = app
        .file_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::new(503, "BUSY", "File response capacity is busy."))?;
    let resource = library::resource_path(&app.root, &asset).map_err(|_| ApiError::not_found())?;
    let cancel = app.shutdown.clone();
    let expected = asset.revision.clone();
    let (hash, _) = tokio::task::spawn_blocking(move || library::hash_file(&resource, &cancel))
        .await
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Preview validation failed."))?
        .map_err(|error| match error {
            library::HashError::Canceled => ApiError::new(503, "BUSY", "Service is stopping."),
            _ => ApiError::not_found(),
        })?;
    if hash != expected {
        return Err(ApiError::not_found());
    }
    let capture:Option<String>=app.store.connect()?.query_row("SELECT id FROM captures WHERE asset_id=?1 AND revision=?2 AND preset='model-v1' AND status='succeeded' ORDER BY created_at,id LIMIT 1",params![asset.id,revision],|r|r.get(0)).optional()?;
    let bytes = model_preview(&app, &capture.ok_or_else(ApiError::not_found)?)?;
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
