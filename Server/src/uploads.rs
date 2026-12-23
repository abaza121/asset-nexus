use crate::{
    auth, dependencies,
    errors::{ApiError, ApiResult},
    http::App,
    library, ordinary_path,
    receipts::{self, Claim},
    storage::{Principal, now},
};
use axum::{
    Extension, Json,
    extract::{FromRequest, Multipart, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::io::AsyncWriteExt;
const MAX_COMPANIONS: usize = 63;
const MANIFEST_CAP: u64 = 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionEntry {
    pub path: String,
    pub size_bytes: u64,
    pub revision: String,
}

struct StagedUpload {
    primary: PathBuf,
    companions: PathBuf,
    manifest: PathBuf,
    armed: bool,
    record: Option<(crate::storage::Store, String)>,
}
impl Drop for StagedUpload {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.primary);
            let _ = std::fs::remove_dir_all(&self.companions);
            let _ = std::fs::remove_file(&self.manifest);
        }
        if let Some((store, id)) = &self.record {
            let _ = store.connect().and_then(|db| {
                Ok(db.execute(
                    "UPDATE uploads SET stage='failed' WHERE id=?1 AND stage='receiving'",
                    [id],
                )?)
            });
        }
    }
}
fn multipart_error(error: axum::extract::multipart::MultipartError) -> ApiError {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::new(
            413,
            "TOO_LARGE",
            "Multipart body is invalid or exceeds its budget.",
        )
    } else {
        ApiError::validation()
    }
}
fn folder(root: &Path) -> ApiResult<PathBuf> {
    let directory = root.join("uploads");
    ordinary_path(&directory)?;
    std::fs::create_dir_all(&directory)?;
    if !directory.canonicalize()?.starts_with(root.canonicalize()?) {
        return Err(ApiError::forbidden());
    }
    Ok(directory)
}
fn is_descendant(path: &str, ancestor: &str) -> bool {
    path.strip_prefix(ancestor)
        .is_some_and(|rest| rest.starts_with('/'))
}
fn companion_extension(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
fn companion_extension_allowed(path: &str) -> bool {
    matches!(
        companion_extension(path).as_str(),
        "png" | "jpg" | "jpeg" | "tga" | "mtl"
    )
}
fn companion_allowed_for(primary_extension: &str, path: &str) -> bool {
    let extension = companion_extension(path);
    match primary_extension {
        "obj" | "fbx" => matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "tga" | "mtl"),
        "blend" => matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "tga"),
        _ => false,
    }
}
fn companions_allowed_for(primary_extension: &str, companions: &[CompanionEntry]) -> bool {
    companions
        .iter()
        .all(|companion| companion_allowed_for(primary_extension, &companion.path))
}
fn invalid_companion_path(path: &str) -> bool {
    path.chars().count() > 512
        || path.chars().any(char::is_control)
        || !dependencies::is_valid_relative_path(path)
        || !companion_extension_allowed(path)
}
fn manifest_path(directory: &Path, id: &str) -> PathBuf {
    directory.join(format!(".stage-{id}.json"))
}
fn stage_companions_path(directory: &Path, id: &str) -> PathBuf {
    directory.join(format!(".stage-{id}.companions"))
}
fn read_manifest(path: &Path, directory: &Path) -> ApiResult<Vec<CompanionEntry>> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    ordinary_path(path)?;
    let canonical = path.canonicalize()?;
    let directory = directory.canonicalize()?;
    if !metadata.is_file()
        || !canonical.starts_with(&directory)
        || metadata.len() > MANIFEST_CAP
        || metadata.len() != std::fs::metadata(&canonical)?.len()
    {
        return Err(ApiError::conflict());
    }
    let bytes = std::fs::read(&canonical)?;
    let mut entries: Vec<CompanionEntry> =
        serde_json::from_slice(&bytes).map_err(|_| ApiError::conflict())?;
    if entries.len() > MAX_COMPANIONS {
        return Err(ApiError::conflict());
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for entry in &entries {
        if invalid_companion_path(&entry.path)
            || entry.size_bytes > library::ASSET_CAP
            || entry.revision.len() != 64
            || !entry
                .revision
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(ApiError::conflict());
        }
        let key = entry.path.to_lowercase();
        if seen.contains(&key)
            || seen.iter().any(|existing: &String| {
                is_descendant(&key, existing) || is_descendant(existing, &key)
            })
        {
            return Err(ApiError::conflict());
        }
        seen.insert(key);
        total = total
            .checked_add(entry.size_bytes)
            .ok_or_else(ApiError::conflict)?;
        if total > library::ASSET_CAP {
            return Err(ApiError::conflict());
        }
    }
    Ok(entries)
}
pub(crate) fn cleanup_optional_file(directory: &Path, path: &Path) -> ApiResult<()> {
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
        Ok(_) => {}
    }
    ordinary_path(path)?;
    let canonical = path.canonicalize()?;
    let boundary = directory.canonicalize()?;
    if !canonical.starts_with(&boundary) || !canonical.is_file() {
        return Err(ApiError::forbidden());
    }
    std::fs::remove_file(canonical)?;
    Ok(())
}
pub(crate) fn cleanup_optional_dir(directory: &Path, path: &Path) -> ApiResult<()> {
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
        Ok(_) => {}
    }
    ordinary_path(path)?;
    let canonical = path.canonicalize()?;
    let boundary = directory.canonicalize()?;
    if !canonical.starts_with(&boundary) || !canonical.is_dir() {
        return Err(ApiError::forbidden());
    }
    std::fs::remove_dir_all(canonical)?;
    Ok(())
}
fn ensure_safe_directory(base: &Path, components: &[&str], boundary: &Path) -> ApiResult<PathBuf> {
    let mut current = base.to_path_buf();
    for component in components {
        current.push(component);
        match std::fs::symlink_metadata(&current) {
            Ok(metadata) => {
                ordinary_path(&current)?;
                if !metadata.is_dir() {
                    return Err(ApiError::forbidden());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&current)?;
            }
            Err(error) => return Err(error.into()),
        }
        if !current.canonicalize()?.starts_with(boundary) {
            return Err(ApiError::forbidden());
        }
    }
    Ok(current)
}
fn copy_new(source: &Path, destination: &Path) -> ApiResult<()> {
    let mut input = std::fs::File::open(source)?;
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)?;
    std::io::copy(&mut input, &mut output)?;
    output.sync_all()?;
    Ok(())
}

pub async fn upload(
    State(app): State<Arc<App>>,
    Extension(principal): Extension<Principal>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&principal, &["admin"])?;
    let key = receipts::key(request.headers())?;
    let _permit = app
        .upload_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::new(503, "BUSY", "Upload capacity is busy."))?;
    let mut multipart = Multipart::from_request(request, &app)
        .await
        .map_err(|_| ApiError::validation())?;
    let id = uuid::Uuid::new_v4().to_string();
    let directory = folder(&app.root)?;
    let directory_canonical = directory.canonicalize()?;
    let temporary = directory.join(format!(".stage-{id}"));
    let stage_companions = stage_companions_path(&directory, &id);
    let manifest = manifest_path(&directory, &id);
    let mut guard = StagedUpload {
        primary: temporary.clone(),
        companions: stage_companions.clone(),
        manifest: manifest.clone(),
        armed: true,
        record: None,
    };
    let mut primary: Option<(String, String, String, u64)> = None;
    let mut companions: Vec<CompanionEntry> = Vec::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    let mut total_size = 0u64;
    while let Some(mut field) = multipart.next_field().await.map_err(multipart_error)? {
        let field_name = field.name().map(str::to_owned);
        match field_name.as_deref() {
            Some("file") => {
                if primary.is_some() {
                    return Err(ApiError::validation());
                }
                let name = field
                    .file_name()
                    .ok_or_else(ApiError::validation)?
                    .to_string();
                if name.chars().count() > 255 || name.chars().any(char::is_control) {
                    return Err(ApiError::validation());
                }
                let extension = Path::new(&name)
                    .extension()
                    .and_then(|value| value.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if library::asset_type(&extension).is_none() {
                    return Err(ApiError::new(
                        415,
                        "UNSUPPORTED_MEDIA_TYPE",
                        "Unsupported asset extension.",
                    ));
                }
                if !companions.is_empty() && !companions_allowed_for(&extension, &companions) {
                    return Err(ApiError::validation());
                }
                app.store.connect()?.execute("INSERT INTO uploads(id,principal,route,receipt_key,name,extension,stage) VALUES (?1,?2,'POST /api/v1/assets',?3,?4,?5,'receiving')",params![id,principal.id,key,name,extension])?;
                guard.record = Some((app.store.clone(), id.clone()));
                let mut file = tokio::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&temporary)
                    .await?;
                let mut size = 0u64;
                let mut hash = Sha256::new();
                while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
                    if app.shutdown.is_cancelled() {
                        return Err(ApiError::new(503, "BUSY", "Service is stopping."));
                    }
                    size += chunk.len() as u64;
                    if size > library::ASSET_CAP {
                        return Err(ApiError::new(413, "TOO_LARGE", "Asset exceeds 150 MiB."));
                    }
                    total_size += chunk.len() as u64;
                    if total_size > library::ASSET_CAP {
                        return Err(ApiError::new(413, "TOO_LARGE", "Bundle exceeds 150 MiB."));
                    }
                    hash.update(&chunk);
                    file.write_all(&chunk).await?;
                }
                drop(field);
                file.sync_all().await?;
                drop(file);
                let revision = format!("{:x}", hash.finalize());
                primary = Some((name, extension, revision, size));
            }
            Some("companion") => {
                let path = field
                    .file_name()
                    .ok_or_else(ApiError::validation)?
                    .to_string();
                if invalid_companion_path(&path) {
                    return Err(ApiError::validation());
                }
                if companions.len() >= MAX_COMPANIONS {
                    return Err(ApiError::validation());
                }
                if let Some((_, extension, _, _)) = &primary
                    && !companion_allowed_for(extension, &path)
                {
                    return Err(ApiError::validation());
                }
                let path_key = path.to_lowercase();
                if seen_paths.contains(&path_key)
                    || seen_paths.iter().any(|existing| {
                        is_descendant(&path_key, existing) || is_descendant(existing, &path_key)
                    })
                {
                    return Err(ApiError::validation());
                }
                let target = stage_companions.join(&path);
                if let Some(parent) = target.parent() {
                    tokio::fs::create_dir_all(parent).await?;
                    ordinary_path(parent)?;
                    if !parent.canonicalize()?.starts_with(&directory_canonical) {
                        return Err(ApiError::forbidden());
                    }
                }
                let mut file = tokio::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)
                    .await?;
                let mut size = 0u64;
                let mut hash = Sha256::new();
                while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
                    if app.shutdown.is_cancelled() {
                        return Err(ApiError::new(503, "BUSY", "Service is stopping."));
                    }
                    size += chunk.len() as u64;
                    if size > library::ASSET_CAP {
                        return Err(ApiError::new(
                            413,
                            "TOO_LARGE",
                            "Companion exceeds 150 MiB.",
                        ));
                    }
                    total_size += chunk.len() as u64;
                    if total_size > library::ASSET_CAP {
                        return Err(ApiError::new(413, "TOO_LARGE", "Bundle exceeds 150 MiB."));
                    }
                    hash.update(&chunk);
                    file.write_all(&chunk).await?;
                }
                drop(field);
                file.sync_all().await?;
                drop(file);
                let revision = format!("{:x}", hash.finalize());
                seen_paths.insert(path_key);
                companions.push(CompanionEntry {
                    path,
                    size_bytes: size,
                    revision,
                });
            }
            _ => return Err(ApiError::validation()),
        }
    }
    let (name, extension, revision, size) = primary.ok_or_else(ApiError::validation)?;
    if !companions.is_empty() && !companions_allowed_for(&extension, &companions) {
        return Err(ApiError::validation());
    }
    companions.sort_by(|a, b| a.path.cmp(&b.path));
    if !companions.is_empty() {
        let bytes = serde_json::to_vec(&companions).map_err(|_| ApiError::validation())?;
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&manifest)
            .await?;
        file.write_all(&bytes).await?;
        file.sync_all().await?;
        drop(file);
    }
    let payload = if companions.is_empty() {
        json!({"name":name,"extension":extension,"revision":revision,"sizeBytes":size})
    } else {
        json!({"name":name,"extension":extension,"revision":revision,"sizeBytes":size,"companions":companions})
    };
    match receipts::claim(
        &app.store,
        &principal.id,
        "POST /api/v1/assets",
        &key,
        &payload,
    )? {
        Claim::Replay(status, mut body) => {
            if status == 201 {
                complete_stored_asset(&mut body);
            }
            return Ok((
                StatusCode::from_u16(status).map_err(|_| ApiError::validation())?,
                Json(body),
            )
                .into_response());
        }
        Claim::New => {}
    }
    app.store.connect()?.execute(
        "UPDATE uploads SET revision=?1,size_bytes=?2,stage='staged' WHERE id=?3",
        params![revision, size as i64, id],
    )?;
    guard.armed = false;
    guard.record = None;
    let publish_app = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _lock = publish_app
            .catalog_lock
            .lock()
            .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Catalog is unavailable."))?;
        publish(&publish_app, &id)
    })
    .await
    .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Publication failed."))??;
    Ok((StatusCode::CREATED, Json(result)).into_response())
}
/// Receipts written before schema 11 hold an asset without the fields added since.
fn complete_stored_asset(body: &mut serde_json::Value) {
    if let Some(asset) = body.as_object_mut() {
        for (field, value) in [
            ("archivedAt", serde_json::Value::Null),
            ("origin", json!("upload")),
            ("thumbnailUrl", serde_json::Value::Null),
        ] {
            asset.entry(field).or_insert(value);
        }
    }
}
pub fn publish(app: &App, id: &str) -> ApiResult<serde_json::Value> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err(ApiError::validation());
    }
    let db = app.store.connect()?;
    let (principal,key,name,extension,revision,size):(String,String,String,String,String,i64)=db.query_row("SELECT principal,receipt_key,name,extension,revision,size_bytes FROM uploads WHERE id=?1 AND stage='staged'",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
    if library::asset_type(&extension).is_none() {
        return Err(ApiError::validation());
    }
    if size < 0 {
        return Err(ApiError::conflict());
    }
    let directory = folder(&app.root)?;
    let directory_canonical = directory.canonicalize()?;
    let temporary = directory.join(format!(".stage-{id}"));
    let final_path = directory.join(format!("{id}.{extension}"));
    let manifest = manifest_path(&directory, id);
    let stage_companions = stage_companions_path(&directory, id);
    let entries = read_manifest(&manifest, &directory)?;
    if !entries.is_empty() && !companions_allowed_for(&extension, &entries) {
        return Err(ApiError::conflict());
    }
    let aggregate = entries.iter().try_fold(size as u64, |total, entry| {
        total.checked_add(entry.size_bytes)
    });
    if aggregate.is_none_or(|total| total > library::ASSET_CAP) {
        return Err(ApiError::conflict());
    }
    ordinary_path(&final_path)?;
    let primary_needs_link = !final_path.exists();
    if primary_needs_link {
        ordinary_path(&temporary)?;
        let temporary_canonical = temporary.canonicalize()?;
        if !temporary_canonical.starts_with(&directory_canonical) || !temporary_canonical.is_file()
        {
            return Err(ApiError::conflict());
        }
        let (hash, bytes) = library::hash_file(&temporary, &app.shutdown)?;
        if hash != revision || bytes != size as u64 {
            return Err(ApiError::conflict());
        }
    }
    let companions_root = directory.join(".companions");
    let final_dir = companions_root.join(id);
    for entry in &entries {
        let final_file = final_dir.join(&entry.path);
        let final_exists = match std::fs::symlink_metadata(&final_file) {
            Ok(_) => true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        if !final_exists {
            let stage_file = stage_companions.join(&entry.path);
            ordinary_path(&stage_file)?;
            let stage_canonical = stage_file.canonicalize()?;
            if !stage_canonical.starts_with(&directory_canonical) || !stage_canonical.is_file() {
                return Err(ApiError::conflict());
            }
            let (hash, bytes) = library::hash_file(&stage_file, &app.shutdown)?;
            if hash != entry.revision || bytes != entry.size_bytes {
                return Err(ApiError::conflict());
            }
        }
    }
    if primary_needs_link {
        std::fs::hard_link(&temporary, &final_path)?;
    }
    let (hash, bytes) = library::hash_file(&final_path, &app.shutdown)?;
    if hash != revision || bytes != size as u64 {
        return Err(ApiError::conflict());
    }
    if !entries.is_empty() {
        ensure_safe_directory(&directory, &[".companions", id], &directory_canonical)?;
    }
    for entry in &entries {
        let final_file = final_dir.join(&entry.path);
        let final_exists = match std::fs::symlink_metadata(&final_file) {
            Ok(_) => true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        if !final_exists {
            let parts: Vec<&str> = entry.path.split('/').collect();
            let (filename, parents) = parts.split_last().ok_or_else(ApiError::conflict)?;
            if parents.is_empty() {
                ensure_safe_directory(&final_dir, &[], &directory_canonical)?;
            } else {
                ensure_safe_directory(&final_dir, parents, &directory_canonical)?;
            }
            let stage_file = stage_companions.join(&entry.path);
            let destination = final_file
                .parent()
                .ok_or_else(ApiError::conflict)?
                .join(filename);
            match std::fs::hard_link(&stage_file, &destination) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(_) => copy_new(&stage_file, &destination)?,
            }
        }
        ordinary_path(&final_file)?;
        let final_canonical = final_file.canonicalize()?;
        if !final_canonical.starts_with(&directory_canonical) || !final_canonical.is_file() {
            return Err(ApiError::conflict());
        }
        let (hash, bytes) = library::hash_file(&final_file, &app.shutdown)?;
        if hash != entry.revision || bytes != entry.size_bytes {
            return Err(ApiError::conflict());
        }
    }
    let mut db = app.store.connect()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let timestamp = now();
    tx.execute(
        "INSERT INTO assets(id,relative_path,name,asset_type,extension,size_bytes,revision,available,discovered_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,1,?8,?8) ON CONFLICT(id) DO NOTHING",
        params![
            id,
            format!("uploads/{id}.{extension}"),
            name,
            library::asset_type(&extension),
            extension,
            size,
            revision,
            timestamp
        ],
    )?;
    tx.execute("DELETE FROM asset_companions WHERE asset_id=?1", [id])?;
    for entry in &entries {
        tx.execute(
            "INSERT INTO asset_companions(asset_id,relative_path,size_bytes,revision) VALUES (?1,?2,?3,?4)",
            params![id, entry.path, entry.size_bytes as i64, entry.revision],
        )?;
    }
    tx.execute("UPDATE library SET generation=generation+1", [])?;
    tx.execute("UPDATE uploads SET stage='done' WHERE id=?1", [id])?;
    let mut asset = library::get_in(&tx, id)?.ok_or_else(ApiError::conflict)?;
    crate::thumbnails::attach(app, &tx, &mut asset)?;
    let body = serde_json::to_value(asset).map_err(|_| ApiError::validation())?;
    receipts::finish_in(&tx, &principal, "POST /api/v1/assets", &key, 201, &body)?;
    tx.commit()?;
    cleanup_optional_file(&directory, &temporary)?;
    cleanup_optional_file(&directory, &manifest)?;
    cleanup_optional_dir(&directory, &stage_companions)?;
    Ok(body)
}

pub fn recover(app: &App) -> ApiResult<()> {
    let db = app.store.connect()?;
    let mut statement =
        db.prepare("SELECT id,stage,revision FROM uploads WHERE stage<>'failed'")?;
    let entries = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (id, stage, revision) in entries {
        if uuid::Uuid::parse_str(&id).is_err() {
            return Err(ApiError::validation());
        }
        if stage == "staged" {
            publish(app, &id)?;
            continue;
        }
        let directory = app.root.join("uploads");
        let temporary = directory.join(format!(".stage-{id}"));
        if temporary.exists() {
            ordinary_path(&temporary)?;
            if !temporary
                .canonicalize()?
                .starts_with(app.root.canonicalize()?)
                || !temporary.is_file()
            {
                return Err(ApiError::forbidden());
            }
            if stage == "done" {
                let (hash, _) = library::hash_file(&temporary, &app.shutdown)?;
                if Some(hash) != revision {
                    return Err(ApiError::conflict());
                }
            }
            std::fs::remove_file(temporary)?;
        }
        let manifest = manifest_path(&directory, &id);
        let stage_companions = stage_companions_path(&directory, &id);
        let manifest_exists = std::fs::symlink_metadata(&manifest).is_ok();
        let companions_exists = std::fs::symlink_metadata(&stage_companions).is_ok();
        if stage == "done" && (manifest_exists || companions_exists) {
            if !manifest_exists {
                return Err(ApiError::conflict());
            }
            let entries = read_manifest(&manifest, &directory)?;
            if companions_exists || !entries.is_empty() {
                if !companions_exists {
                    return Err(ApiError::conflict());
                }
                ordinary_path(&stage_companions)?;
                let boundary = directory.canonicalize()?;
                let companions_canonical = stage_companions.canonicalize()?;
                if !companions_canonical.starts_with(&boundary) || !companions_canonical.is_dir() {
                    return Err(ApiError::forbidden());
                }
                for entry in &entries {
                    let staged = stage_companions.join(&entry.path);
                    match std::fs::symlink_metadata(&staged) {
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                            return Err(ApiError::conflict());
                        }
                        Err(error) => return Err(error.into()),
                        Ok(_) => {}
                    }
                    ordinary_path(&staged)?;
                    let canonical = staged.canonicalize()?;
                    if !canonical.starts_with(&companions_canonical) || !canonical.is_file() {
                        return Err(ApiError::conflict());
                    }
                    let (hash, bytes) = library::hash_file(&staged, &app.shutdown)?;
                    if hash != entry.revision || bytes != entry.size_bytes {
                        return Err(ApiError::conflict());
                    }
                }
            }
            cleanup_optional_file(&directory, &manifest)?;
            cleanup_optional_dir(&directory, &stage_companions)?;
        } else if stage == "receiving" {
            cleanup_optional_file(&directory, &manifest)?;
            cleanup_optional_dir(&directory, &stage_companions)?;
        }
        if stage == "receiving" {
            db.execute("UPDATE uploads SET stage='failed' WHERE id=?1", [id])?;
        }
    }
    db.execute("UPDATE rescans SET status='failed',error_code='INTERRUPTED' WHERE status IN ('queued','running')",[])?;
    // Unresolved DB-only claims have no committed effect; keep each receipt and report uncertainty.
    let pending = {
        let mut statement = db.prepare(
            "SELECT principal,route,key FROM receipts WHERE (status IS NULL OR outcome IS NULL) AND route NOT IN (SELECT 'DELETE /api/v1/assets/' || id FROM assets WHERE delete_requested_at IS NOT NULL AND deleted_at IS NULL)",
        )?;
        statement
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?
    };
    for (principal, route, key) in pending {
        let body = json!({"error":{"code":"INTERNAL_ERROR","message":"The original operation was interrupted; its receipt was retained.","requestId":uuid::Uuid::new_v4().to_string()}});
        db.execute(
            "UPDATE receipts SET status=500,outcome=?1 WHERE principal=?2 AND route=?3 AND key=?4 AND (status IS NULL OR outcome IS NULL)",
            params![body.to_string(), principal, route, key],
        )?;
    }
    Ok(())
}
