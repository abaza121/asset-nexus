//! Public thumbnail URLs and the header-only image checks behind them.
use crate::{capture, errors::ApiResult, http::App, library, ordinary_path};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    io::{BufReader, Read, Seek},
    path::Path,
};

pub const SOURCE_CAP: u64 = 2 * 1024 * 1024;

/// Reads PNG or JPEG dimensions by seeking between headers, without reading pixel data,
/// and returns them only when they are within the thumbnail limits.
pub fn dimensions<R: Read + Seek>(
    reader: &mut R,
    length: u64,
    extension: &str,
) -> Option<(u32, u32)> {
    let found = match extension {
        "png" => {
            let mut header = [0u8; 24];
            reader.read_exact(&mut header).ok()?;
            (header[..8] == [137, 80, 78, 71, 13, 10, 26, 10]).then_some((
                u32::from_be_bytes(header[16..20].try_into().ok()?),
                u32::from_be_bytes(header[20..24].try_into().ok()?),
            ))
        }
        "jpg" | "jpeg" => jpeg_dimensions(reader, length),
        _ => None,
    };
    found.filter(|(w, h)| {
        *w > 0 && *h > 0 && *w <= 4096 && *h <= 4096 && u64::from(*w) * u64::from(*h) <= 16_000_000
    })
}

fn jpeg_dimensions<R: Read + Seek>(reader: &mut R, length: u64) -> Option<(u32, u32)> {
    let mut start = [0u8; 2];
    reader.read_exact(&mut start).ok()?;
    if start != [255, 216] {
        return None;
    }
    let mut position = 2u64;
    while position + 4 <= length {
        let mut segment = [0u8; 4];
        reader.read_exact(&mut segment).ok()?;
        let size = u64::from(u16::from_be_bytes([segment[2], segment[3]]));
        if segment[0] != 255 || size < 2 || position + 2 + size > length {
            break;
        }
        if matches!(segment[1], 192..=195 | 197..=199 | 201..=203 | 205..=207) && size >= 7 {
            let mut frame = [0u8; 5];
            reader.read_exact(&mut frame).ok()?;
            return Some((
                u32::from(u16::from_be_bytes([frame[3], frame[4]])),
                u32::from(u16::from_be_bytes([frame[1], frame[2]])),
            ));
        }
        // The marker and length are already consumed.
        reader.seek_relative(i64::try_from(size - 2).ok()?).ok()?;
        position += 2 + size;
    }
    None
}

fn file_has_size(path: &Path, size: u64) -> bool {
    ordinary_path(path).is_ok()
        && std::fs::metadata(path).is_ok_and(|data| data.is_file() && data.len() == size)
}

/// Whether the catalog may offer the source image itself as its thumbnail.
pub fn source_allowed(path: &Path, size: u64, extension: &str) -> bool {
    if !["png", "jpg", "jpeg"].contains(&extension)
        || size == 0
        || size > SOURCE_CAP
        || !file_has_size(path, size)
    {
        return false;
    }
    std::fs::File::open(path)
        .is_ok_and(|file| dimensions(&mut BufReader::new(file), size, extension).is_some())
}

/// Latest succeeded model capture with its validated isometric artifact.
pub(crate) struct PreviewCandidate {
    pub capture_id: String,
    pub size: u64,
}

pub(crate) fn preview_candidate(
    db: &Connection,
    asset_id: &str,
    revision: &str,
) -> ApiResult<Option<PreviewCandidate>> {
    let row: Option<(String, Option<i64>)> = db
        .query_row(
            "SELECT c.id,f.size_bytes FROM captures c LEFT JOIN artifacts f ON f.job_id=c.id AND f.view='isometric' WHERE c.asset_id=?1 AND c.revision=?2 AND c.preset='model-v1' AND c.status='succeeded' ORDER BY c.created_at DESC,c.id DESC LIMIT 1",
            params![asset_id, revision],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((capture_id, Some(size))) = row else {
        return Ok(None);
    };
    let Ok(size) = u64::try_from(size) else {
        return Ok(None);
    };
    if size == 0 || size > crate::artifacts::MAX_PNG_BYTES as u64 {
        return Ok(None);
    }
    Ok(Some(PreviewCandidate { capture_id, size }))
}

/// Returns the capture identity when the preview route has a capture to serve. Only metadata
/// is read here; the route verifies the evidence and the source hashes when requested.
fn preview_exists(app: &App, db: &Connection, asset: &library::Asset) -> ApiResult<Option<String>> {
    let Some(candidate) = preview_candidate(db, &asset.id, &asset.revision)? else {
        return Ok(None);
    };
    let exists = capture::artifact_path(app, &candidate.capture_id, "isometric")
        .is_ok_and(|path| file_has_size(&path, candidate.size))
        && file_has_size(&app.root.join(&asset.relative_path), asset.size_bytes);
    Ok(exists.then_some(candidate.capture_id))
}

/// Sets `thumbnail_url` to an existing public route, or leaves it empty. The authenticated asset
/// API carries the preview capture identity in a query value so clients reload only on change;
/// the public catalog projection keeps its capture-free URL.
pub fn attach(app: &App, db: &Connection, asset: &mut library::Asset) -> ApiResult<()> {
    asset.thumbnail_url = if !asset.available {
        None
    } else if asset.asset_type == "model" {
        preview_exists(app, db, asset)?.map(|capture| {
            format!(
                "/previews/{}/{}.png?capture={}",
                asset.id, asset.revision, capture
            )
        })
    } else {
        source_allowed(
            &app.root.join(&asset.relative_path),
            asset.size_bytes,
            &asset.extension,
        )
        .then(|| format!("/files/{}.{}", asset.id, asset.extension))
    };
    Ok(())
}
