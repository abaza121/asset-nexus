use crate::{Result, library::ASSET_CAP, ordinary_path};
use std::{
    collections::HashSet,
    io::{BufReader, Read},
    path::{Component, Path, PathBuf},
};

pub const MAX_BUNDLE_FILES: usize = 64;
pub const MAX_BUNDLE_BYTES: u64 = ASSET_CAP;
pub const MAX_MATERIAL_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_LINE_BYTES: usize = 64 * 1024;

const TEXTURE_DIRECTIVES: &[&str] = &[
    "map_Ka", "map_Kd", "map_Ks", "map_Ke", "map_Ns", "map_d", "bump", "map_Bump", "norm", "disp",
    "decal", "refl",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Companion {
    pub relative_path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    /// An OBJ verified to contain no companion references.
    Standalone,
    /// A .blend model whose self-containment is validated during Unity
    /// conversion; the server never parses .blend bytes or scans companions.
    BlendStandalone,
    /// Resolved companions in discovery order; never empty.
    Resolved(Vec<Companion>),
    /// A model whose dependency status cannot be verified (for example FBX).
    Unverified,
}

impl Resolution {
    pub fn companions(&self) -> &[Companion] {
        match self {
            Self::Resolved(companions) => companions,
            Self::Standalone | Self::BlendStandalone | Self::Unverified => &[],
        }
    }
}

struct BundleState {
    visited: HashSet<String>,
    companions: Vec<Companion>,
    total_bytes: u64,
}

impl BundleState {
    fn add(&mut self, relative: String, size: u64) -> Result<bool> {
        let key = relative.to_lowercase();
        if self.visited.contains(&key) {
            return Ok(false);
        }
        for existing in &self.visited {
            if is_descendant(&key, existing) || is_descendant(existing, &key) {
                return Err("File/directory collision in bundle.".into());
            }
        }
        if self.visited.len() + 1 > MAX_BUNDLE_FILES {
            return Err("Too many dependency files.".into());
        }
        let next_total = self
            .total_bytes
            .checked_add(size)
            .ok_or("Bundle exceeds its byte budget.")?;
        if next_total > MAX_BUNDLE_BYTES {
            return Err("Bundle exceeds its 150 MiB byte budget.".into());
        }
        self.visited.insert(key);
        self.total_bytes = next_total;
        self.companions.push(Companion {
            relative_path: relative,
            size_bytes: size,
        });
        Ok(true)
    }
}

fn is_descendant(path: &str, ancestor: &str) -> bool {
    path.strip_prefix(ancestor)
        .is_some_and(|rest| rest.starts_with('/'))
}

struct ResolvedFile {
    canonical: PathBuf,
    relative: String,
    boundary_parts: Vec<String>,
    size: u64,
}

/// Resolves explicit OBJ -> MTL -> texture companions beneath the indexed
/// asset's directory using the same bounds as Unity's ObjDependencyResolver.
pub fn resolve(root: &Path, asset_relative_path: &str) -> Result<Resolution> {
    let extension = Path::new(asset_relative_path)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if extension.eq_ignore_ascii_case("blend") {
        return Ok(Resolution::BlendStandalone);
    }
    if !extension.eq_ignore_ascii_case("obj") {
        return Ok(Resolution::Unverified);
    }
    policy_validate(asset_relative_path)?;
    ordinary_path(root)?;
    let root = root.canonicalize()?;
    let boundary = asset_directory(&root, asset_relative_path)?;
    let primary_candidate = root.join(asset_relative_path);
    ordinary_path(&primary_candidate)?;
    let primary = match primary_candidate.canonicalize() {
        Ok(path) => path,
        Err(_) => return Err("Model file is missing.".into()),
    };
    if !primary.starts_with(&boundary) || !primary.is_file() {
        return Err("Model escapes its source directory.".into());
    }
    let primary_size = std::fs::metadata(&primary)?.len();
    if primary_size > MAX_BUNDLE_BYTES {
        return Err("Bundle exceeds its 150 MiB byte budget.".into());
    }
    let mut state = BundleState {
        visited: HashSet::new(),
        companions: Vec::new(),
        total_bytes: primary_size,
    };
    state.visited.insert(asset_relative_path.to_lowercase());
    visit_lines(&primary, None, &mut |line| {
        let tokens = tokens(line)?;
        if tokens.first().map(String::as_str) != Some("mtllib") {
            return Ok(());
        }
        if tokens.len() == 1 {
            return Err("Empty mtllib reference.".into());
        }
        for reference in &tokens[1..] {
            let mtl = resolve_reference(&root, &boundary, &[], reference)?;
            if extension_lower(&mtl.relative) != "mtl" {
                return Err(format!("Unsupported material library: {reference}").into());
            }
            add_material(&mut state, &root, &boundary, mtl)?;
        }
        Ok(())
    })?;
    if state.companions.is_empty() {
        Ok(Resolution::Standalone)
    } else {
        Ok(Resolution::Resolved(state.companions))
    }
}

/// Validates that a root-relative companion path stays beneath the indexed
/// asset's directory and resolves to an ordinary file without links.
pub fn companion_path(
    root: &Path,
    asset_relative_path: &str,
    companion_relative_path: &str,
) -> Result<PathBuf> {
    policy_validate(asset_relative_path)?;
    policy_validate(companion_relative_path)?;
    ordinary_path(root)?;
    let root = root.canonicalize()?;
    let boundary = asset_directory(&root, asset_relative_path)?;
    let primary_candidate = root.join(asset_relative_path);
    ordinary_path(&primary_candidate)?;
    let primary = primary_candidate.canonicalize()?;
    let candidate = root.join(companion_relative_path);
    ordinary_path(&candidate)?;
    let canonical = candidate.canonicalize()?;
    if !canonical.starts_with(&boundary) || !canonical.is_file() || canonical == primary {
        return Err("Companion escapes the asset directory.".into());
    }
    Ok(canonical)
}

/// Returns true when a path is a canonical root-relative path with no
/// traversal, drive, reserved-device, or unsafe characters.
pub fn is_valid_relative_path(path: &str) -> bool {
    policy_validate(path).is_ok()
}

fn asset_directory(root: &Path, asset_relative_path: &str) -> Result<PathBuf> {
    let candidate = match asset_relative_path.rsplit_once('/') {
        Some((directory, _)) => root.join(directory),
        None => root.to_path_buf(),
    };
    ordinary_path(&candidate)?;
    let boundary = candidate.canonicalize()?;
    if !boundary.starts_with(root) {
        return Err("Asset directory escapes root.".into());
    }
    Ok(boundary)
}

fn add_material(
    state: &mut BundleState,
    root: &Path,
    boundary: &Path,
    mtl: ResolvedFile,
) -> Result<()> {
    if mtl.size > MAX_MATERIAL_BYTES {
        return Err("Material library exceeds 2 MiB.".into());
    }
    let Some((_, base)) = mtl.boundary_parts.split_last() else {
        return Err("Invalid material path.".into());
    };
    let base_parts = base.to_vec();
    if !state.add(mtl.relative, mtl.size)? {
        return Ok(());
    }
    let canonical = mtl.canonical;
    visit_lines(&canonical, Some(MAX_MATERIAL_BYTES), &mut |line| {
        let material = tokens(line)?;
        let Some(directive) = material.first() else {
            return Ok(());
        };
        if !TEXTURE_DIRECTIVES.contains(&directive.as_str()) {
            if directive.to_ascii_lowercase().starts_with("map_") {
                return Err(format!("Unsupported texture directive: {directive}").into());
            }
            return Ok(());
        }
        let reference = texture_reference(&material)?;
        let texture = resolve_reference(root, boundary, &base_parts, reference)?;
        let extension = extension_lower(&texture.relative);
        if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "tga") {
            return Err(format!("Unsupported texture: {reference}").into());
        }
        state.add(texture.relative, texture.size)?;
        Ok(())
    })
}

fn resolve_reference(
    root: &Path,
    boundary: &Path,
    base_parts: &[String],
    reference: &str,
) -> Result<ResolvedFile> {
    let normalized = reference.replace('\\', "/");
    if normalized.trim().is_empty() || normalized.starts_with('/') || normalized.contains(':') {
        return Err(format!("Unsafe reference: {reference}").into());
    }
    let mut parts = base_parts.to_vec();
    for part in normalized.split('/') {
        match part {
            "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err("Reference escapes the model directory.".into());
                }
            }
            other => {
                validate_component(other)?;
                parts.push(other.to_owned());
            }
        }
    }
    if parts.is_empty() {
        return Err("Invalid reference.".into());
    }
    let relative_to_boundary = parts.join("/");
    policy_validate(&relative_to_boundary)?;
    let candidate = boundary.join(&relative_to_boundary);
    ordinary_path(&candidate)?;
    let canonical = match candidate.canonicalize() {
        Ok(path) => path,
        Err(_) => return Err(format!("Required reference is missing: {reference}").into()),
    };
    if !canonical.starts_with(boundary) || !canonical.is_file() {
        return Err("Reference escapes the model directory.".into());
    }
    let from_root = canonical
        .strip_prefix(root)
        .map_err(|_| "Reference escapes root.")?;
    let boundary_parts = portable_components(
        canonical
            .strip_prefix(boundary)
            .map_err(|_| "Reference escapes the model directory.")?,
    )?;
    let root_parts = portable_components(from_root)?;
    let relative = root_parts.join("/");
    let size = std::fs::metadata(&canonical)?.len();
    Ok(ResolvedFile {
        canonical,
        relative,
        boundary_parts,
        size,
    })
}

fn portable_components(path: &Path) -> Result<Vec<String>> {
    let mut parts = Vec::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                parts.push(part.to_str().ok_or("Invalid path encoding.")?.to_owned());
            }
            _ => return Err("Invalid relative path.".into()),
        }
    }
    Ok(parts)
}

fn policy_validate(path: &str) -> Result<()> {
    if path.is_empty() || path.contains('\\') || path.starts_with('/') {
        return Err("Path must be a canonical relative path.".into());
    }
    for part in path.split('/') {
        validate_component(part)?;
    }
    Ok(())
}

fn validate_component(part: &str) -> Result<()> {
    if part.is_empty() || part == "." || part == ".." || part.ends_with('.') || part.ends_with(' ')
    {
        return Err("Unsafe path component.".into());
    }
    for ch in part.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
            return Err("Unsafe path character.".into());
        }
    }
    let stem = part.split('.').next().unwrap_or(part).trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.chars().count() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && matches!(upper.chars().nth(3), Some('1'..='9' | '¹' | '²' | '³')));
    if reserved {
        return Err("Reserved path component.".into());
    }
    Ok(())
}

fn extension_lower(relative: &str) -> String {
    Path::new(relative)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn visit_lines(
    path: &Path,
    max_file_bytes: Option<u64>,
    visit: &mut dyn FnMut(&str) -> Result<()>,
) -> Result<()> {
    if let Some(limit) = max_file_bytes
        && std::fs::metadata(path)?.len() > limit
    {
        return Err("Material library exceeds 2 MiB.".into());
    }
    let mut reader = BufReader::with_capacity(8192, std::fs::File::open(path)?);
    let mut line = Vec::new();
    let mut first = true;
    let mut byte = [0u8; 1];
    loop {
        let n = reader.read(&mut byte)?;
        if n == 0 {
            if !line.is_empty() {
                emit_line(&line, first, visit)?;
            }
            return Ok(());
        }
        if byte[0] == b'\n' {
            emit_line(&line, first, visit)?;
            first = false;
            line.clear();
        } else {
            if line.len() > MAX_LINE_BYTES + 1 {
                return Err("OBJ/MTL line exceeds 64 KiB.".into());
            }
            line.push(byte[0]);
        }
    }
}

fn emit_line(bytes: &[u8], first: bool, visit: &mut dyn FnMut(&str) -> Result<()>) -> Result<()> {
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    if bytes.len() > MAX_LINE_BYTES {
        return Err("OBJ/MTL line exceeds 64 KiB.".into());
    }
    let mut text = std::str::from_utf8(bytes).map_err(|_| "OBJ/MTL line is not valid UTF-8.")?;
    if first && let Some(stripped) = text.strip_prefix('\u{feff}') {
        text = stripped;
    }
    visit(text)
}

fn tokens(text: &str) -> Result<Vec<String>> {
    let mut output = Vec::new();
    let mut token = String::new();
    let mut quoted = false;
    let mut started = false;
    for ch in text.chars() {
        if ch == '"' {
            quoted = !quoted;
            started = true;
            continue;
        }
        if !quoted && ch == '#' {
            break;
        }
        if !quoted && ch.is_whitespace() {
            if started {
                output.push(std::mem::take(&mut token));
                started = false;
            }
        } else {
            token.push(ch);
            started = true;
        }
    }
    if quoted {
        return Err("Unterminated quoted reference.".into());
    }
    if started {
        output.push(token);
    }
    Ok(output)
}

fn texture_reference(tokens: &[String]) -> Result<&str> {
    let mut index = 1;
    while index < tokens.len() && tokens[index].starts_with('-') {
        let option = tokens[index].as_str();
        index += 1;
        let count = match option {
            "-mm" => 2,
            "-blendu" | "-blendv" | "-cc" | "-clamp" | "-imfchan" | "-type" | "-bm" | "-boost"
            | "-texres" => 1,
            _ => 0,
        };
        if matches!(option, "-o" | "-s" | "-t") {
            let mut numeric = 0;
            while index < tokens.len() && numeric < 3 {
                match tokens[index].parse::<f64>() {
                    Ok(value) => {
                        if !value.is_finite() {
                            return Err(format!("Invalid numeric texture option: {option}").into());
                        }
                        index += 1;
                        numeric += 1;
                    }
                    Err(_) => break,
                }
            }
            if numeric == 0 {
                return Err(format!("Missing numeric option values: {option}").into());
            }
        } else {
            if count == 0 || index + count >= tokens.len() {
                return Err(format!("Unsupported or incomplete texture option: {option}").into());
            }
            if matches!(option, "-mm" | "-bm" | "-boost" | "-texres") {
                for value in &tokens[index..index + count] {
                    let parsed = value
                        .parse::<f64>()
                        .map_err(|_| format!("Invalid numeric texture option: {option}"))?;
                    if !parsed.is_finite() {
                        return Err(format!("Invalid numeric texture option: {option}").into());
                    }
                }
            }
            index += count;
        }
    }
    if tokens.is_empty() || index + 1 != tokens.len() || tokens[index].is_empty() {
        return Err("Ambiguous texture reference.".into());
    }
    Ok(&tokens[index])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_path_policy_rejects_traversal_and_reserved_names() {
        assert!(is_valid_relative_path("models/textures/a.png"));
        assert!(!is_valid_relative_path("../a.png"));
        assert!(!is_valid_relative_path("a/./b.png"));
        assert!(!is_valid_relative_path("a//b.png"));
        assert!(!is_valid_relative_path("/a.png"));
        assert!(!is_valid_relative_path("a\\b.png"));
        assert!(!is_valid_relative_path("C:/a.png"));
        assert!(!is_valid_relative_path("CON.png"));
        assert!(!is_valid_relative_path("a/COM1.mtl"));
        assert!(!is_valid_relative_path("trailing.png."));
    }

    #[test]
    fn texture_reference_parses_options_like_unity() {
        let parsed = tokens("map_Kd -s 1 1 1 -clamp on \"textures/my map.png\" # comment").unwrap();
        assert_eq!(texture_reference(&parsed).unwrap(), "textures/my map.png");
        let parsed = tokens("map_Bump -bm 1.5 normal.jpg").unwrap();
        assert_eq!(texture_reference(&parsed).unwrap(), "normal.jpg");
        assert!(texture_reference(&tokens("map_Kd").unwrap()).is_err());
        assert!(texture_reference(&tokens("map_Kd -s a b.png").unwrap()).is_err());
        assert!(texture_reference(&tokens("map_Kd one.png two.png").unwrap()).is_err());
        assert!(texture_reference(&tokens("map_Kd -unknown value.png").unwrap()).is_err());
    }
}
