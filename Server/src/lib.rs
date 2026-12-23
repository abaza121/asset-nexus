use std::path::{Path, PathBuf};
pub type ResultError = Box<dyn std::error::Error + Send + Sync>;
pub type Result<T> = std::result::Result<T, ResultError>;

pub fn ordinary_path(path: &Path) -> Result<PathBuf> {
    let absolute = std::path::absolute(path)?;
    let mut current = PathBuf::new();
    for part in absolute.components() {
        current.push(part);
        if current.exists() {
            let metadata = std::fs::symlink_metadata(&current)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    return Err("Linked paths are not allowed.".into());
                }
            }
            if metadata.is_symlink() {
                return Err("Linked paths are not allowed.".into());
            }
        }
    }
    Ok(absolute)
}

pub fn validate_paths(root: &Path, state: &Path) -> Result<(PathBuf, PathBuf)> {
    let root = ordinary_path(root)?.canonicalize()?;
    if !root.is_dir() {
        return Err("Root must be an ordinary directory.".into());
    }
    let state = ordinary_path(state)?;
    // Canonicalize the existing parent as well as lexical components before containment checks.
    let mut parent = state.as_path();
    let mut tail = Vec::new();
    while !parent.exists() {
        tail.push(
            parent
                .file_name()
                .ok_or("Invalid state directory.")?
                .to_owned(),
        );
        parent = parent.parent().ok_or("Invalid state directory.")?;
    }
    let mut state = parent.canonicalize()?;
    for part in tail.iter().rev() {
        state.push(part);
    }
    if state.starts_with(&root) || root.starts_with(&state) {
        return Err("State and root must be separate directories.".into());
    }
    Ok((root, state))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_missing_root_and_nested_state_without_creating_directories() {
        let temp = tempfile::tempdir().unwrap();
        let missing = temp.path().join("missing");
        assert!(validate_paths(&missing, &temp.path().join("state")).is_err());
        assert!(!missing.exists());
        assert!(validate_paths(temp.path(), &temp.path().join("state")).is_err());
    }
}

pub mod storage;

pub mod auth;
pub mod errors;
pub mod http;

pub mod library;

pub mod dependencies;

pub mod files;

pub mod receipts;

pub mod static_files;

pub mod uploads;

pub mod rescans;

pub mod capture;

pub mod artifacts;

pub mod annotations;

pub mod provider;

pub mod thumbnails;

pub mod lifecycle;

pub mod agent;
