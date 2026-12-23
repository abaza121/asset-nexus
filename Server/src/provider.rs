use crate::{
    annotations,
    errors::{ApiError, ApiResult},
    http::App,
    library, ordinary_path, thumbnails,
};
use axum::{
    extract::{Path, Query, State},
    http::{Method, header},
    response::{IntoResponse, Response},
};
use rusqlite::{OptionalExtension, params};
use serde_json::json;
use std::{io::Write, sync::Arc};
/// The most one catalog response may hold: Unity's JSON limit.
pub const CATALOG_CAP: usize = 5 * 1024 * 1024;
/// The size at which a page ends and links to the next one.
pub const CATALOG_PAGE_TARGET: usize = 4 * 1024 * 1024;
/// Room for the end of a page that has a `next` link.
const PAGE_END: usize =
    r#"],"next":"catalog.json?after=00000000-0000-0000-0000-000000000000"}"#.len();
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
            "A catalog entry exceeds Unity's 5 MiB JSON limit.",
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

/// One page of the catalog: assets in ID order after `after`, up to `target` bytes.
/// A single entry larger than `target` is returned on its own.
fn projection_page(app: &App, after: Option<&str>, target: usize) -> ApiResult<Vec<u8>> {
    let mut db = app.store.connect()?;
    let tx = db.transaction()?;
    let library: String = tx.query_row("SELECT id FROM library", [], |r| r.get(0))?;
    let mut output = Capped(Vec::new());
    output
        .write_all(b"{\"schemaVersion\":1,\"name\":\"Asset Nexus local library\",\"catalogId\":")?;
    serialize(&mut output, &library)?;
    output.write_all(b",\"assets\":[")?;
    let mut statement=tx.prepare("SELECT id,relative_path,name,asset_type,extension,size_bytes,revision FROM assets WHERE available=1 AND archived_at IS NULL AND deleted_at IS NULL AND id>?1 ORDER BY id")?;
    let mut companion_statement = tx.prepare("SELECT relative_path,size_bytes FROM asset_companions WHERE asset_id=?1 ORDER BY relative_path")?;
    let mut rows = statement.query([after.unwrap_or("")])?;
    let mut last: Option<String> = None;
    let mut more = false;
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
        let mut entry = Capped(Vec::new());
        serialize(&mut entry, &asset)?;
        if last.is_some() {
            if output.0.len() + 1 + entry.0.len() + PAGE_END > target {
                more = true;
                break;
            }
            output.write_all(b",").map_err(too_large)?;
        }
        output.write_all(&entry.0).map_err(too_large)?;
        last = Some(id);
    }
    output.write_all(b"]").map_err(too_large)?;
    if let Some(last) = last.filter(|_| more) {
        output.write_all(b",\"next\":").map_err(too_large)?;
        serialize(&mut output, &format!("catalog.json?after={last}"))?;
    }
    output.write_all(b"}").map_err(too_large)?;
    Ok(output.0)
}
fn too_large(_: std::io::Error) -> ApiError {
    ApiError::new(503, "CATALOG_TOO_LARGE", "Catalog exceeds the 5 MiB limit.")
}
#[derive(serde::Deserialize)]
pub struct CatalogQuery {
    after: Option<String>,
}
pub async fn catalog(
    State(app): State<Arc<App>>,
    query: std::result::Result<Query<CatalogQuery>, axum::extract::rejection::QueryRejection>,
    method: Method,
) -> ApiResult<Response> {
    let Query(CatalogQuery { after }) = query.map_err(|_| ApiError::validation())?;
    // Only the canonical form the server links to, so that it orders like the stored IDs.
    if after
        .as_deref()
        .is_some_and(|value| !uuid::Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value))
    {
        return Err(ApiError::validation());
    }
    let bytes = tokio::task::spawn_blocking(move || {
        projection_page(&app, after.as_deref(), CATALOG_PAGE_TARGET)
    })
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
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn library(count: usize) -> (tempfile::TempDir, App, Vec<String>) {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("root");
        std::fs::create_dir(&root).unwrap();
        for index in 0..count {
            std::fs::write(root.join(format!("{index:03}.wav")), format!("{index}")).unwrap();
        }
        let app = App::for_test(&root.canonicalize().unwrap(), &t.path().join("state"));
        library::scan(&app.store, &app.root, &app.shutdown).unwrap();
        let db = app.store.connect().unwrap();
        let ids = db
            .prepare("SELECT id FROM assets ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<Vec<String>, _>>()
            .unwrap();
        (t, app, ids)
    }

    /// Follows `next` links and returns the IDs on each page.
    fn pages(app: &App, target: usize) -> Vec<Vec<String>> {
        let mut after: Option<String> = None;
        let mut pages = Vec::new();
        loop {
            let bytes = projection_page(app, after.as_deref(), target).unwrap();
            let page: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(page["schemaVersion"], 1);
            assert!(page["catalogId"].is_string());
            let ids: Vec<String> = page["assets"]
                .as_array()
                .unwrap()
                .iter()
                .map(|asset| asset["id"].as_str().unwrap().to_owned())
                .collect();
            assert!(bytes.len() <= target || ids.len() <= 1, "{}", bytes.len());
            pages.push(ids.clone());
            let Some(next) = page.get("next") else {
                return pages;
            };
            let next = next.as_str().unwrap();
            assert_eq!(next, format!("catalog.json?after={}", ids.last().unwrap()));
            after = next.strip_prefix("catalog.json?after=").map(str::to_owned);
        }
    }

    #[test]
    fn pages_hold_every_available_asset_exactly_once_in_id_order() {
        let (_t, app, mut ids) = library(30);
        let db = app.store.connect().unwrap();
        db.execute("UPDATE assets SET archived_at='now' WHERE id=?1", [&ids[3]])
            .unwrap();
        db.execute("UPDATE assets SET available=0 WHERE id=?1", [&ids[7]])
            .unwrap();
        db.execute("UPDATE assets SET deleted_at='now' WHERE id=?1", [&ids[11]])
            .unwrap();
        for index in [11, 7, 3] {
            ids.remove(index);
        }
        for target in [800, 1500, 4000] {
            let found = pages(&app, target);
            assert!(found.len() > 1, "{target}");
            assert_eq!(found.concat(), ids, "{target}");
        }
        assert_eq!(pages(&app, CATALOG_PAGE_TARGET), [ids]);
    }

    #[test]
    fn an_entry_above_the_target_is_returned_alone() {
        let (_t, app, ids) = library(3);
        let found = pages(&app, 10);
        assert_eq!(found.len(), 3);
        assert_eq!(found.concat(), ids);
    }

    #[test]
    fn an_empty_library_is_one_page_without_a_next_link() {
        let (_t, app, _) = library(0);
        assert_eq!(pages(&app, 10), [Vec::<String>::new()]);
    }
}
