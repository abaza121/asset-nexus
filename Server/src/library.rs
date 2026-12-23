use crate::{
    Result, ordinary_path,
    storage::{Store, now},
};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::{Path, PathBuf},
};
use tokio_util::sync::CancellationToken;
pub const ASSET_CAP: u64 = 150 * 1024 * 1024;
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub relative_path: String,
    pub name: String,
    #[serde(rename = "type")]
    pub asset_type: String,
    pub extension: String,
    pub size_bytes: u64,
    pub revision: String,
    pub available: bool,
    pub discovered_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
    /// `upload` for files the server stored itself, `scan` for files the user placed.
    pub origin: &'static str,
    /// Root-relative public URL; filled by the HTTP layer through `thumbnails`.
    pub thumbnail_url: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Asset>,
    pub page: u32,
    pub page_size: u32,
    pub total_items: u64,
    pub generation: u64,
}
pub fn asset_type(extension: &str) -> Option<&'static str> {
    match extension {
        "obj" | "fbx" | "blend" => Some("model"),
        "png" | "jpg" | "jpeg" | "tga" => Some("image"),
        "wav" | "mp3" | "ogg" => Some("audio"),
        _ => None,
    }
}
// Columns are named so that a later migration cannot shift what a row means.
const COLUMNS: &str = "a.id,a.relative_path,a.name,a.asset_type,a.extension,a.size_bytes,a.revision,a.available,a.discovered_at,a.updated_at,a.archived_at,EXISTS(SELECT 1 FROM uploads u WHERE u.id=a.id AND u.stage='done')";
fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Asset> {
    Ok(Asset {
        id: r.get(0)?,
        relative_path: r.get(1)?,
        name: r.get(2)?,
        asset_type: r.get(3)?,
        extension: r.get(4)?,
        size_bytes: u64::from(r.get::<_, u32>(5)?),
        revision: r.get(6)?,
        available: r.get(7)?,
        discovered_at: r.get(8)?,
        updated_at: r.get(9)?,
        archived_at: r.get(10)?,
        origin: if r.get(11)? { "upload" } else { "scan" },
        thumbnail_url: None,
    })
}
/// Returns the record unless it has been permanently deleted. Archived assets are included.
pub fn get(store: &Store, id: &str) -> Result<Option<Asset>> {
    get_in(&store.connect()?, id)
}
pub fn get_in(db: &rusqlite::Connection, id: &str) -> Result<Option<Asset>> {
    Ok(db
        .query_row(
            &format!("SELECT {COLUMNS} FROM assets a WHERE a.id=?1 AND a.deleted_at IS NULL"),
            [id],
            row,
        )
        .optional()?)
}
/// Lists assets that are not archived.
pub fn list(store: &Store, q: &str, kind: Option<&str>, page: u32, page_size: u32) -> Result<Page> {
    list_scoped(store, q, kind, false, page, page_size)
}
/// Lists either the archived assets or all the others.
pub fn list_scoped(
    store: &Store,
    q: &str,
    kind: Option<&str>,
    archived: bool,
    page: u32,
    page_size: u32,
) -> Result<Page> {
    let mut db = store.connect()?;
    let tx = db.transaction()?;
    let (all, generation) = {
        let mut stmt = tx.prepare(&format!("SELECT {COLUMNS} FROM assets a LEFT JOIN annotations n ON n.asset_id=a.id AND n.revision=a.revision WHERE a.deleted_at IS NULL AND (a.archived_at IS NOT NULL)=?3 AND (?1='' OR instr(lower(a.name || ' ' || coalesce(n.description,'') || ' ' || coalesce(n.tags,'')),lower(?1))>0) AND (?2 IS NULL OR a.asset_type=?2) ORDER BY a.relative_path COLLATE NOCASE,a.id"))?;
        let all = stmt
            .query_map(params![q, kind, archived], row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let generation =
            tx.query_row("SELECT generation FROM library", [], |r| r.get::<_, i64>(0))? as u64;
        (all, generation)
    };
    tx.commit()?;
    let total_items = all.len() as u64;
    let items = all
        .into_iter()
        .skip((u64::from(page - 1) * u64::from(page_size)) as usize)
        .take(page_size as usize)
        .collect();
    Ok(Page {
        items,
        page,
        page_size,
        total_items,
        generation,
    })
}
#[derive(Serialize)]
pub struct Match {
    pub id: String,
    pub name: String,
    pub archived: bool,
}
#[derive(Serialize)]
pub struct RevisionMatches {
    pub revision: String,
    pub assets: Vec<Match>,
}
/// Finds assets whose primary file is present and has one of the given SHA-256 revisions.
/// Results follow the request order; repeated and unmatched revisions are left out.
pub fn lookup(store: &Store, revisions: &[String]) -> Result<Vec<RevisionMatches>> {
    let mut db = store.connect()?;
    let tx = db.transaction()?;
    let mut statement = tx.prepare("SELECT id,name,archived_at IS NOT NULL FROM assets WHERE revision=?1 AND available=1 AND deleted_at IS NULL ORDER BY id")?;
    let mut seen = std::collections::HashSet::new();
    let mut matches = Vec::new();
    for revision in revisions {
        if !seen.insert(revision) {
            continue;
        }
        let assets = statement
            .query_map([revision], |r| {
                Ok(Match {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    archived: r.get(2)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if !assets.is_empty() {
            matches.push(RevisionMatches {
                revision: revision.clone(),
                assets,
            });
        }
    }
    Ok(matches)
}
#[derive(Debug)]
pub enum HashError {
    Io(std::io::Error),
    TooLarge,
    Canceled,
}
impl std::fmt::Display for HashError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(f, "{error}"),
            Self::TooLarge => f.write_str("Asset exceeds byte budget."),
            Self::Canceled => f.write_str("Canceled."),
        }
    }
}
impl std::error::Error for HashError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::TooLarge | Self::Canceled => None,
        }
    }
}
impl From<std::io::Error> for HashError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}
pub fn hash_file(
    path: &Path,
    cancel: &CancellationToken,
) -> std::result::Result<(String, u64), HashError> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut count = 0u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        if cancel.is_cancelled() {
            return Err(HashError::Canceled);
        }
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > ASSET_CAP {
            return Err(HashError::TooLarge);
        }
        hasher.update(&buffer[..n]);
    }
    Ok((format!("{:x}", hasher.finalize()), count))
}
pub const SCAN_ENTRY_CAP: u64 = 100_000;
pub const SCAN_DEPTH_CAP: u32 = 64;
pub fn scan(store: &Store, root: &Path, cancel: &CancellationToken) -> Result<u64> {
    scan_with_limits(store, root, cancel, SCAN_ENTRY_CAP, SCAN_DEPTH_CAP)
}
fn scan_with_limits(
    store: &Store,
    root: &Path,
    cancel: &CancellationToken,
    entry_cap: u64,
    depth_cap: u32,
) -> Result<u64> {
    ordinary_path(root)?;
    let root = root.canonicalize()?;
    let mut found = Vec::new();
    let mut pending = vec![(root.clone(), 0u32)];
    let mut entries = 0u64;
    let mut aliases = std::collections::HashSet::new();
    while let Some((directory, depth)) = pending.pop() {
        if cancel.is_cancelled() {
            return Err("Canceled.".into());
        }
        if depth > depth_cap {
            return Err("Directory depth budget exceeded.".into());
        }
        for entry in std::fs::read_dir(directory)? {
            if cancel.is_cancelled() {
                return Err("Canceled.".into());
            }
            let entry = entry?;
            entries += 1;
            if entries > entry_cap {
                return Err("Entry budget exceeded.".into());
            }
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & (0x400 | 0x2) != 0 {
                    continue;
                }
            }
            if meta.is_symlink() || entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if meta.is_dir() {
                pending.push((path, depth + 1));
                continue;
            }
            if !meta.is_file() || meta.len() > ASSET_CAP {
                continue;
            }
            let extension = path
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let Some(kind) = asset_type(&extension) else {
                continue;
            };
            let relative = path
                .strip_prefix(&root)?
                .to_str()
                .ok_or("Invalid path encoding.")?
                .replace('\\', "/");
            if relative.contains(':') || relative.split('/').any(|v| v == ".." || v == ".") {
                return Err("Invalid relative path.".into());
            }
            let alias = if cfg!(windows) {
                relative.to_lowercase()
            } else {
                relative.clone()
            };
            if !aliases.insert(alias) {
                return Err("Conflicting path aliases.".into());
            }
            let (revision, size) = hash_file(&path, cancel)?;
            found.push((
                relative,
                entry.file_name().to_string_lossy().to_string(),
                kind.to_owned(),
                extension,
                size,
                revision,
            ));
        }
    }
    if cancel.is_cancelled() {
        return Err("Canceled.".into());
    }
    let mut db = store.connect()?;
    let tx = db.transaction()?;
    tx.execute("UPDATE assets SET available=0", [])?;
    for (relative, name, kind, extension, size, revision) in found {
        let timestamp = now();
        tx.execute("INSERT INTO assets(id,relative_path,name,asset_type,extension,size_bytes,revision,available,discovered_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,1,?8,?8) ON CONFLICT(relative_path) DO UPDATE SET size_bytes=excluded.size_bytes,revision=excluded.revision,available=assets.delete_requested_at IS NULL,updated_at=CASE WHEN assets.revision<>excluded.revision OR assets.available=0 THEN excluded.updated_at ELSE assets.updated_at END",params![uuid::Uuid::new_v4().to_string(),relative,name,kind,extension,size as i64,revision,timestamp])?;
    }
    tx.execute("UPDATE library SET generation=generation+1", [])?;
    let generation =
        tx.query_row("SELECT generation FROM library", [], |r| r.get::<_, i64>(0))? as u64;
    tx.commit()?;
    Ok(generation)
}
pub fn resource_path(root: &Path, asset: &Asset) -> Result<PathBuf> {
    let path = root.join(&asset.relative_path);
    ordinary_path(&path)?;
    let canonical = path.canonicalize()?;
    if !canonical.starts_with(root.canonicalize()?) || !canonical.is_file() {
        return Err("Unavailable resource.".into());
    }
    Ok(canonical)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn entry_budget_failure_preserves_previous_generation_and_assets() {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("root");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("a.png"), b"fixture-one").unwrap();
        let store = Store::open(&t.path().join("state")).unwrap();
        let first = scan(&store, &root, &CancellationToken::new()).unwrap();
        let before = list(&store, "", None, 1, 50).unwrap();
        for index in 0..5 {
            std::fs::write(root.join(format!("f{index}.png")), b"extra").unwrap();
        }
        // One previous entry plus five new files exceeds a five-entry budget.
        assert!(scan_with_limits(&store, &root, &CancellationToken::new(), 5, 64).is_err());
        let after = list(&store, "", None, 1, 50).unwrap();
        assert_eq!(after.generation, first);
        assert_eq!(after.total_items, 1);
        assert_eq!(after.items[0].id, before.items[0].id);
        assert_eq!(after.items[0].revision, before.items[0].revision);
    }
}
