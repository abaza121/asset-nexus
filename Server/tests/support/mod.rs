#![allow(dead_code)]

use serde_json::{Value, json};
use std::path::Path;

pub fn png(seed: u8) -> Vec<u8> {
    png_sized(1024, 1024, seed)
}

pub fn png_sized(width: u32, height: u32, seed: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgb);
        let mut writer = encoder.write_header().unwrap();
        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 3];
        for y in 0..height as usize {
            let shade = (y / 4) as u8;
            for x in 0..width as usize {
                let index = (y * width as usize + x) * 3;
                pixels[index] = shade.wrapping_add(seed);
                pixels[index + 1] = shade;
                pixels[index + 2] = 255u8.wrapping_sub(shade);
            }
        }
        writer.write_image_data(&pixels).unwrap();
    }
    bytes
}

pub fn camera(view: &str) -> Value {
    let position = match view {
        "front" | "image" => json!([0, 0, 4]),
        "right" => json!([4, 0, 0]),
        "back" => json!([0, 0, -4]),
        "isometric" => json!([3, 2, 3]),
        _ => panic!("unknown fixture view"),
    };
    json!({"position": position, "target": [0, 0, 0], "fov": 35})
}

pub fn manifest(asset_id: &str, revision: &str, preset: &str, evidence: &[(&str, &[u8])]) -> Value {
    let views: Vec<Value> = evidence
        .iter()
        .map(|(name, bytes)| {
            json!({
                "name": name,
                "sha256": asset_nexus_server::storage::digest(bytes),
                "camera": camera(name)
            })
        })
        .collect();
    json!({
        "assetId": asset_id,
        "assetRevision": revision,
        "preset": preset,
        "rendererVersion": "three-187-materials-v1",
        "browserVersion": "159.0.8154.6",
        "views": views,
        "warnings": if preset == "model-v1" { json!(["materialsIncomplete"]) } else { json!([]) },
        "capturedAt": "2026-11-15T00:00:00Z"
    })
}

pub fn dist(directory: &Path) {
    std::fs::create_dir_all(directory).unwrap();
    std::fs::write(
        directory.join("index.html"),
        "<!doctype html><title>Fixture capture shell</title>",
    )
    .unwrap();
}
