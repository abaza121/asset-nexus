use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token, digest},
};
use rusqlite::params;
use std::io::Write;
fn png(size: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, size, size);
        encoder.set_color(png::ColorType::Rgb);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&vec![128; (size * size * 3) as usize])
            .unwrap();
    }
    bytes
}
#[tokio::test]
async fn preview_urls_are_current_bounded_and_never_html() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("image.png"), png(32)).unwrap();
    std::fs::write(root.join("model.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let admin = create_token(&state, "admin", &t.path().join("admin")).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let model = asset_nexus_server::library::list(&store, "model", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let capture = uuid::Uuid::new_v4().to_string();
    let bytes = png(1024);
    let directory = state.join("captures").join(&capture);
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::File::create(directory.join("isometric.png"))
        .unwrap()
        .write_all(&bytes)
        .unwrap();
    let db = store.connect().unwrap();
    db.execute("INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded','synthetic-preview-fixture')",params![capture,model.id,model.revision,admin]).unwrap();
    db.execute(
        "INSERT INTO artifacts VALUES (?1,'isometric',?2,?3)",
        params![capture, digest(&bytes), bytes.len() as i64],
    )
    .unwrap();
    let c = reqwest::Client::new();
    let catalog: serde_json::Value = c
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    for asset in catalog["assets"].as_array().unwrap() {
        let url = format!(
            "{}/{}",
            server.origin(),
            asset["thumbnail"].as_str().unwrap()
        );
        let response = c.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "image/png");
        assert!(response.bytes().await.unwrap().len() <= 2 * 1024 * 1024);
    }
    let url = format!(
        "{}/previews/{}/{}.png",
        server.origin(),
        model.id,
        model.revision
    );
    std::fs::remove_file(root.join("model.obj")).unwrap();
    assert_eq!(c.get(&url).send().await.unwrap().status(), 404);
    server.stop().await;
}
#[test]
fn decoded_dimensions_remain_bounded() {
    use asset_nexus_server::provider::image_dimensions;
    assert_eq!(image_dimensions(&png(32), "png"), Some((32, 32)));
    let mut bytes = png(32);
    bytes[16..20].copy_from_slice(&4097u32.to_be_bytes());
    assert!(image_dimensions(&bytes, "png").is_none());
    assert!(image_dimensions(b"not-image", "jpeg").is_none());
}

fn jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08];
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&[0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00]);
    bytes.extend_from_slice(&[0xFF, 0xD9]);
    bytes
}

#[tokio::test]
async fn source_and_model_previews_are_current_bounded_and_never_leak_evidence() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let small_bytes = png(16);
    let jpeg_bytes = jpeg(640, 480);
    let mut wide_bytes = png(16);
    wide_bytes[16..20].copy_from_slice(&4097u32.to_be_bytes());
    let mut huge_bytes = png(16);
    huge_bytes.resize(2 * 1024 * 1024 + 1, 0);
    std::fs::write(root.join("small.png"), &small_bytes).unwrap();
    std::fs::write(root.join("photo.jpg"), &jpeg_bytes).unwrap();
    std::fs::write(root.join("texture.tga"), b"tga").unwrap();
    std::fs::write(root.join("wide.png"), &wide_bytes).unwrap();
    std::fs::write(root.join("huge.png"), &huge_bytes).unwrap();
    std::fs::write(root.join("model.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("nocap.obj"), b"v 0 0 1").unwrap();
    std::fs::write(root.join("badpreview.obj"), b"v 0 0 2").unwrap();
    let state = t.path().join("state");
    let admin = create_token(&state, "admin", &t.path().join("admin")).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let list = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items;
    let by_path = |path: &str| {
        list.iter()
            .find(|asset| asset.relative_path == path)
            .unwrap()
            .clone()
    };
    let model = by_path("model.obj");
    let bad_model = by_path("badpreview.obj");
    let isometric = png(1024);
    let add_capture = |asset_id: &str, revision: &str, bytes: &[u8]| {
        let capture = uuid::Uuid::new_v4().to_string();
        let directory = state.join("captures").join(&capture);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join("isometric.png"), bytes).unwrap();
        let db = store.connect().unwrap();
        db.execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) \
             VALUES (?1,?2,?3,'model-v1',?4,'succeeded','synthetic-preview-fixture')",
            params![capture, asset_id, revision, admin],
        )
        .unwrap();
        db.execute(
            "INSERT INTO artifacts VALUES (?1,'isometric',?2,?3)",
            params![capture, digest(bytes), bytes.len() as i64],
        )
        .unwrap();
        capture
    };
    let model_capture = add_capture(&model.id, &model.revision, &isometric);
    let _bad_capture = add_capture(
        &bad_model.id,
        &bad_model.revision,
        b"<html>not a png preview</html>",
    );
    let c = reqwest::Client::new();
    let catalog_url = format!("{}/catalog.json", server.origin());
    let catalog_text = c
        .get(&catalog_url)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!catalog_text.contains(&model_capture));
    assert!(!catalog_text.contains("manifest"));
    assert!(!catalog_text.contains("reviewer"));
    assert!(!catalog_text.contains("history"));
    let catalog: serde_json::Value = serde_json::from_str(&catalog_text).unwrap();
    let find = |catalog: &serde_json::Value, name: &str| {
        catalog["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|asset| asset["name"] == name)
            .cloned()
            .unwrap()
    };
    let small = find(&catalog, "small.png");
    assert_eq!(
        small["thumbnail"],
        format!("files/{}.png", small["id"].as_str().unwrap())
    );
    let photo = find(&catalog, "photo.jpg");
    assert_eq!(
        photo["thumbnail"],
        format!("files/{}.jpg", photo["id"].as_str().unwrap())
    );
    for name in [
        "texture.tga",
        "wide.png",
        "huge.png",
        "nocap.obj",
        "badpreview.obj",
    ] {
        assert!(
            find(&catalog, name).get("thumbnail").is_none(),
            "{name} should not be projected as a thumbnail"
        );
    }
    let model_entry = find(&catalog, "model.obj");
    assert_eq!(model_entry["license"], "unknown");
    assert!(model_entry["downloads"][0].get("dependencies").is_none());
    assert_eq!(
        model_entry["thumbnail"],
        format!("previews/{}/{}.png", model.id, model.revision)
    );
    for (name, bytes, content_type) in [
        ("small.png", small_bytes.as_slice(), "image/png"),
        ("photo.jpg", jpeg_bytes.as_slice(), "image/jpeg"),
    ] {
        let asset = find(&catalog, name);
        let url = format!(
            "{}/files/{}.{}",
            server.origin(),
            asset["id"].as_str().unwrap(),
            asset["downloads"][0]["format"].as_str().unwrap()
        );
        let response = c.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 200, "{name}");
        assert_eq!(response.headers()["content-type"], content_type);
        assert!(response.headers().get("location").is_none());
        assert_eq!(response.bytes().await.unwrap().as_ref(), bytes);
        let head = c.head(&url).send().await.unwrap();
        assert_eq!(head.headers()["content-length"], bytes.len().to_string());
        assert!(head.bytes().await.unwrap().is_empty());
        let preview = c
            .get(format!(
                "{}/previews/{}/{}.png",
                server.origin(),
                asset["id"].as_str().unwrap(),
                asset_nexus_server::library::get(&store, asset["id"].as_str().unwrap())
                    .unwrap()
                    .unwrap()
                    .revision
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(preview.status(), 404);
        assert_eq!(preview.headers()["content-type"], "application/json");
        assert!(preview.headers().get("location").is_none());
        let body: serde_json::Value = preview.json().await.unwrap();
        assert_eq!(body["error"]["code"], "NOT_FOUND");
        assert!(!format!("{body}").contains("<html"));
    }
    let preview_url = format!(
        "{}/previews/{}/{}.png",
        server.origin(),
        model.id,
        model.revision
    );
    let preview = c.get(&preview_url).send().await.unwrap();
    assert_eq!(preview.status(), 200);
    assert_eq!(preview.headers()["content-type"], "image/png");
    assert!(preview.headers().get("location").is_none());
    assert_eq!(
        preview.bytes().await.unwrap().as_ref(),
        isometric.as_slice()
    );
    let head = c.head(&preview_url).send().await.unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(
        head.headers()["content-length"],
        isometric.len().to_string()
    );
    assert_eq!(head.headers()["content-type"], "image/png");
    assert!(head.bytes().await.unwrap().is_empty());
    for name in ["nocap.obj", "badpreview.obj"] {
        let asset = find(&catalog, name);
        let url = format!(
            "{}/previews/{}/{}.png",
            server.origin(),
            asset["id"].as_str().unwrap(),
            asset_nexus_server::library::get(&store, asset["id"].as_str().unwrap())
                .unwrap()
                .unwrap()
                .revision
        );
        let response = c.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 404, "{name}");
        assert_eq!(response.headers()["content-type"], "application/json");
        assert!(response.headers().get("location").is_none());
        assert!(response.bytes().await.unwrap().starts_with(b"{"));
    }
    // Same-length content change invalidates the preview before any rescan.
    std::fs::write(root.join("model.obj"), b"v 1 0 0").unwrap();
    let stale = c.get(&preview_url).send().await.unwrap();
    assert_eq!(stale.status(), 404);
    assert_eq!(stale.headers()["content-type"], "application/json");
    asset_nexus_server::library::scan(&store, &root, &tokio_util::sync::CancellationToken::new())
        .unwrap();
    let current = asset_nexus_server::library::get(&store, &model.id)
        .unwrap()
        .unwrap();
    assert_ne!(current.revision, model.revision);
    let catalog: serde_json::Value = c
        .get(&catalog_url)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let model_entry = find(&catalog, "model.obj");
    assert!(model_entry.get("thumbnail").is_none());
    assert_eq!(c.get(&preview_url).send().await.unwrap().status(), 404);
    let new_preview = format!(
        "{}/previews/{}/{}.png",
        server.origin(),
        model.id,
        current.revision
    );
    assert_eq!(c.get(&new_preview).send().await.unwrap().status(), 404);
    server.stop().await;
}

#[tokio::test]
async fn latest_model_capture_refreshes_preview_bytes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("model.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let admin = create_token(&state, "admin", &t.path().join("admin")).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let model = asset_nexus_server::library::list(&store, "model", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let old = png(32);
    let fresh = png(64);
    let add = |id: &str, bytes: &[u8], created: &str| {
        let directory = state.join("captures").join(id);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join("isometric.png"), bytes).unwrap();
        let db = store.connect().unwrap();
        db.execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded',?5)",
            params![id, model.id, model.revision, admin, created],
        )
        .unwrap();
        db.execute(
            "INSERT INTO artifacts VALUES (?1,'isometric',?2,?3)",
            params![id, digest(bytes), bytes.len() as i64],
        )
        .unwrap();
    };
    let old_id = uuid::Uuid::new_v4().to_string();
    let fresh_id = uuid::Uuid::new_v4().to_string();
    add(&old_id, &old, "2026-01-01T00:00:00Z");
    add(&fresh_id, &fresh, "2026-01-02T00:00:00Z");
    let c = reqwest::Client::new();
    let catalog: serde_json::Value = c
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let expected_thumbnail = format!("previews/{}/{}.png", model.id, model.revision);
    assert_eq!(catalog["assets"][0]["thumbnail"], expected_thumbnail);
    let preview = c
        .get(format!("{}/{}", server.origin(), expected_thumbnail))
        .send()
        .await
        .unwrap();
    assert_eq!(preview.status(), 200);
    assert_eq!(preview.headers()["cache-control"], "no-store");
    assert_eq!(preview.bytes().await.unwrap().as_ref(), fresh.as_slice());
    server.stop().await;
}
