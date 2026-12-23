use crate::{Result, ordinary_path};
use fs2::FileExt;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Clone)]
pub struct Store {
    pub directory: PathBuf,
}
#[derive(Clone, Debug)]
pub struct Principal {
    pub id: String,
    pub role: String,
}

pub fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}
impl Store {
    pub fn open(directory: &Path) -> Result<Self> {
        let directory = ordinary_path(directory)?;
        std::fs::create_dir_all(&directory)?;
        let store = Self {
            directory: directory.canonicalize()?,
        };
        ordinary_path(&store.directory.join("catalog.sqlite3"))?;
        let mut db = store.connect()?;
        let version: u32 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if version > 11 {
            return Err("Unsupported database schema.".into());
        }
        let check: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if check != "ok" {
            return Err("Invalid database; preserve it for recovery.".into());
        }
        if version == 0 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0001_state.sql"))?;
            tx.execute(
                "INSERT INTO library(id) VALUES (?1)",
                [Uuid::new_v4().to_string()],
            )?;
            tx.pragma_update(None, "user_version", 1)?;
            tx.commit()?;
        }
        if version < 2 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0002_assets.sql"))?;
            tx.pragma_update(None, "user_version", 2)?;
            tx.commit()?;
        }
        if version < 3 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0003_receipts.sql"))?;
            tx.pragma_update(None, "user_version", 3)?;
            tx.commit()?;
        }
        if version < 4 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0004_uploads.sql"))?;
            tx.pragma_update(None, "user_version", 4)?;
            tx.commit()?;
        }
        if version < 5 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0005_rescans.sql"))?;
            tx.pragma_update(None, "user_version", 5)?;
            tx.commit()?;
        }
        if version < 6 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0006_captures.sql"))?;
            tx.pragma_update(None, "user_version", 6)?;
            tx.commit()?;
        }
        if version < 7 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0007_annotations.sql"))?;
            tx.pragma_update(None, "user_version", 7)?;
            tx.commit()?;
        }
        if version < 8 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0008_suggestions.sql"))?;
            tx.pragma_update(None, "user_version", 8)?;
            tx.commit()?;
        }
        if version < 9 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0009_agent_rates.sql"))?;
            tx.pragma_update(None, "user_version", 9)?;
            tx.commit()?;
        }
        if version < 10 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0010_asset_companions.sql"))?;
            tx.pragma_update(None, "user_version", 10)?;
            tx.commit()?;
        }
        if version < 11 {
            let tx = db.transaction()?;
            tx.execute_batch(include_str!("../migrations/0011_asset_lifecycle.sql"))?;
            tx.pragma_update(None, "user_version", 11)?;
            tx.commit()?;
        }
        Ok(store)
    }
    pub fn connect(&self) -> Result<Connection> {
        ordinary_path(&self.directory.join("catalog.sqlite3"))?;
        let db = Connection::open(self.directory.join("catalog.sqlite3"))?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.pragma_update(None, "foreign_keys", true)?;
        Ok(db)
    }
    pub fn library_id(&self) -> Result<String> {
        Ok(self
            .connect()?
            .query_row("SELECT id FROM library", [], |r| r.get(0))?)
    }
    pub fn lock_server(&self) -> Result<File> {
        let path = self.directory.join("serve.lock");
        ordinary_path(&path)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        file.try_lock_exclusive()?;
        Ok(file)
    }
    pub fn authenticate(&self, secret: &str) -> Result<Option<Principal>> {
        if secret.len() != 64 || !secret.bytes().all(|v| v.is_ascii_hexdigit()) {
            return Ok(None);
        }
        Ok(self
            .connect()?
            .query_row(
                "SELECT id,role FROM tokens WHERE digest=?1 AND revoked=0",
                [digest(secret.as_bytes())],
                |r| {
                    Ok(Principal {
                        id: r.get(0)?,
                        role: r.get(1)?,
                    })
                },
            )
            .optional()?)
    }
}
pub fn create_token(state: &Path, role: &str, output: &Path) -> Result<String> {
    if !["admin", "agent", "capture-worker"].contains(&role) {
        return Err("Invalid role.".into());
    }
    ordinary_path(output)?;
    let store = Store::open(state)?;
    let mut file = private_file(output)?;
    let bytes: [u8; 32] = rand::random();
    let secret = bytes.iter().map(|v| format!("{v:02x}")).collect::<String>();
    let id = Uuid::new_v4().to_string();
    let mut db = store.connect()?;
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO tokens(id,digest,role,label) VALUES (?1,?2,?3,?4)",
        params![id, digest(secret.as_bytes()), role, role],
    )?;
    file.write_all(secret.as_bytes())?;
    file.sync_all()?;
    tx.commit()?;
    Ok(id)
}
pub fn revoke_token(state: &Path, id: &str) -> Result<()> {
    let store = Store::open(state)?;
    if store
        .connect()?
        .execute("UPDATE tokens SET revoked=1 WHERE id=?1", [id])?
        != 1
    {
        return Err("Token not found.".into());
    }
    Ok(())
}
#[cfg(unix)]
fn private_file(path: &Path) -> Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    Ok(OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?)
}
#[cfg(windows)]
fn private_file(path: &Path) -> Result<File> {
    use std::os::windows::{ffi::OsStrExt, io::FromRawHandle};
    use windows_sys::Win32::{
        Foundation::{GENERIC_WRITE, INVALID_HANDLE_VALUE, LocalFree},
        Security::{
            Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SECURITY_ATTRIBUTES,
        },
        Storage::FileSystem::{CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL},
    };
    let name: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let sddl: Vec<u16> = "D:P(A;;FA;;;OW)".encode_utf16().chain(Some(0)).collect();
    let mut descriptor = std::ptr::null_mut();
    // SAFETY: NUL-terminated UTF-16 input; Windows allocates descriptor, freed below.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            std::ptr::null_mut(),
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        let handle = CreateFileW(
            name.as_ptr(),
            GENERIC_WRITE,
            0,
            &attributes,
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        );
        let error = std::io::Error::last_os_error();
        LocalFree(descriptor);
        if handle == INVALID_HANDLE_VALUE {
            return Err(error.into());
        }
        Ok(File::from_raw_handle(handle))
    }
}
