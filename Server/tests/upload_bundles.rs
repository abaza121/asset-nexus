use asset_nexus_server::{
    http::RunningServer,
    library,
    storage::{Store, create_token},
};
use reqwest::multipart::{Form, Part};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

async fn start_fixture() -> (tempfile::TempDir, PathBuf, PathBuf, String, RunningServer) {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let token = t.path().join("admin");
    create_token(&state, "admin", &token).unwrap();
    let secret = std::fs::read_to_string(token).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    (t, root, state, secret, server)
}

fn stage_entries(root: &Path) -> Vec<String> {
    std::fs::read_dir(root.join("uploads"))
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok())
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .filter(|name| name.starts_with(".stage-"))
                .collect()
        })
        .unwrap_or_default()
}

async fn wait_for_no_stage(root: &Path) {
    for _ in 0..300 {
        if stage_entries(root).is_empty() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!(
        "timed out waiting for staged upload cleanup: {:?}",
        stage_entries(root)
    );
}

fn multipart_upload(name: &str, bytes: &[u8], companions: &[(&str, &[u8])]) -> Form {
    let mut form = Form::new().part(
        "file",
        Part::bytes(bytes.to_vec()).file_name(name.to_owned()),
    );
    for (path, companion) in companions {
        form = form.part(
            "companion",
            Part::bytes((*companion).to_vec()).file_name((*path).to_owned()),
        );
    }
    form
}

async fn send_upload_form(
    client: &reqwest::Client,
    server: &RunningServer,
    secret: &str,
    key: &str,
    form: Form,
) -> (u16, String) {
    let response = client
        .post(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(secret)
        .header("Idempotency-Key", key)
        .multipart(form)
        .send()
        .await
        .unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

async fn upload_ok(
    client: &reqwest::Client,
    server: &RunningServer,
    secret: &str,
    key: &str,
    form: Form,
) -> Value {
    let (status, body) = send_upload_form(client, server, secret, key, form).await;
    assert_eq!(status, 201, "{key}: {body}");
    serde_json::from_str(&body).unwrap()
}

async fn assert_rejected(
    root: &Path,
    client: &reqwest::Client,
    server: &RunningServer,
    secret: &str,
    key: &str,
    form: Form,
    expected: u16,
) -> String {
    let (status, body) = send_upload_form(client, server, secret, key, form).await;
    assert_eq!(status, expected, "{key}: {body}");
    wait_for_no_stage(root).await;
    assert!(
        stage_entries(root).is_empty(),
        "{key}: {:?}",
        stage_entries(root)
    );
    body
}

async fn companion_manifest(client: &reqwest::Client, server: &RunningServer, id: &str) -> Value {
    let response = client
        .get(format!("{}/files/{id}/companions", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn catalog_asset(
    client: &reqwest::Client,
    server: &RunningServer,
    id: &str,
) -> Option<Value> {
    let catalog: Value = client
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    catalog["assets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|asset| asset["id"] == id)
        .cloned()
}

async fn raw_bundle_status(
    server: &RunningServer,
    token: &str,
    key: &str,
    primary_name: &str,
    primary_bytes: u64,
    companion_name: &str,
    companion_bytes: u64,
) -> u16 {
    let boundary = "c04bundleboundary";
    let heading = |field: &str, filename: &str| {
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
    };
    let prefix = heading("file", primary_name);
    let middle = format!("\r\n{}", heading("companion", companion_name));
    let suffix = format!("\r\n--{boundary}--\r\n");
    let total = prefix.len() as u64
        + primary_bytes
        + middle.len() as u64
        + companion_bytes
        + suffix.len() as u64;
    let request = format!(
        "POST /api/v1/assets HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {token}\r\nIdempotency-Key: {key}\r\nContent-Type: multipart/form-data; boundary={boundary}\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n",
        server.address
    );
    let stream = TcpStream::connect(server.address).await.unwrap();
    let (mut reader, mut writer) = stream.into_split();
    let writer_task = tokio::spawn(async move {
        if writer.write_all(request.as_bytes()).await.is_err() {
            return;
        }
        if writer.write_all(prefix.as_bytes()).await.is_err() {
            return;
        }
        let chunk_x = vec![b'x'; 64 * 1024];
        let mut remaining = primary_bytes;
        while remaining > 0 {
            let n = remaining.min(chunk_x.len() as u64) as usize;
            if writer.write_all(&chunk_x[..n]).await.is_err() {
                return;
            }
            remaining -= n as u64;
        }
        if writer.write_all(middle.as_bytes()).await.is_err() {
            return;
        }
        let chunk_y = vec![b'y'; 64 * 1024];
        let mut remaining = companion_bytes;
        while remaining > 0 {
            let n = remaining.min(chunk_y.len() as u64) as usize;
            if writer.write_all(&chunk_y[..n]).await.is_err() {
                return;
            }
            remaining -= n as u64;
        }
        let _ = writer.write_all(suffix.as_bytes()).await;
        writer.forget();
    });
    let mut response = Vec::new();
    let mut buffer = [0u8; 1024];
    tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            let n = reader.read(&mut buffer).await.unwrap();
            if n == 0 {
                break;
            }
            response.extend_from_slice(&buffer[..n]);
            if response.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
    })
    .await
    .expect("bundle upload response timed out");
    writer_task.abort();
    let text = String::from_utf8_lossy(&response);
    text.lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or_else(|| panic!("HTTP status line missing in {:?}", text))
}

#[tokio::test]
async fn fbx_bundle_upload_projects_and_serves_companions_exactly() {
    let (_temp, root, _state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let primary = b"binary-fbx-fixture-bytes";
    let material = b"newmtl basic\nmap_Kd textures/base color.png\n";
    let base = b"PNG-base-texture-bytes";
    let normal = b"JPG-normal-texture-bytes";
    let form = multipart_upload(
        "aegis.fbx",
        primary,
        &[
            ("textures/normal.jpg", normal.as_slice()),
            ("materials/basic.mtl", material.as_slice()),
            ("textures/base color.png", base.as_slice()),
        ],
    );
    let asset = upload_ok(&client, &server, &secret, "fbx-bundle", form).await;
    let id = asset["id"].as_str().unwrap().to_owned();
    assert_eq!(asset["name"], "aegis.fbx");
    assert_eq!(asset["type"], "model");
    assert_eq!(asset["extension"], "fbx");
    assert_eq!(asset["sizeBytes"], primary.len());
    assert_eq!(asset["available"], true);
    assert!(
        stage_entries(&root).is_empty(),
        "{:?}",
        stage_entries(&root)
    );
    assert_eq!(
        std::fs::read(
            root.join("uploads/.companions")
                .join(&id)
                .join("textures/base color.png")
        )
        .unwrap(),
        base
    );

    let manifest = companion_manifest(&client, &server, &id).await;
    let items = manifest["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    let expected = [
        (
            "materials/basic.mtl",
            material.as_slice(),
            "text/plain; charset=utf-8",
            "materials/basic.mtl",
        ),
        (
            "textures/base color.png",
            base.as_slice(),
            "image/png",
            "textures/base%20color.png",
        ),
        (
            "textures/normal.jpg",
            normal.as_slice(),
            "image/jpeg",
            "textures/normal.jpg",
        ),
    ];
    for (item, &(path, bytes, media_type, encoded)) in items.iter().zip(expected.iter()) {
        assert_eq!(item["path"], path);
        assert_eq!(item["sizeBytes"], bytes.len());
        let url = format!("files/{id}/companions/{encoded}");
        assert_eq!(item["url"], url);
        let response = client
            .get(format!("{}/{}", server.origin(), url))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{path}");
        assert_eq!(response.headers()["content-type"], media_type, "{path}");
        assert_eq!(
            response.headers()["content-length"],
            bytes.len().to_string(),
            "{path}"
        );
        assert_eq!(response.bytes().await.unwrap().as_ref(), bytes, "{path}");
        let head = client
            .head(format!("{}/{}", server.origin(), url))
            .send()
            .await
            .unwrap();
        assert_eq!(head.status(), 200, "{path}");
        assert_eq!(head.headers()["content-type"], media_type, "{path}");
        assert_eq!(
            head.headers()["content-length"],
            bytes.len().to_string(),
            "{path}"
        );
        assert!(head.bytes().await.unwrap().is_empty(), "{path}");
    }

    let catalog_entry = catalog_asset(&client, &server, &id).await.unwrap();
    let expected_dependencies: Vec<Value> = expected
        .iter()
        .map(|(path, bytes, _, encoded)| {
            json!({
                "path": path,
                "url": format!("files/{id}/companions/{encoded}"),
                "sizeBytes": bytes.len(),
            })
        })
        .collect();
    assert_eq!(
        catalog_entry["downloads"][0]["dependencies"],
        json!(expected_dependencies)
    );

    let standalone_obj = upload_ok(
        &client,
        &server,
        &secret,
        "standalone-obj",
        multipart_upload("plain.obj", b"v 0 0 0\nf 1 1 1\n", &[]),
    )
    .await;
    let standalone_obj_id = standalone_obj["id"].as_str().unwrap();
    assert_eq!(
        companion_manifest(&client, &server, standalone_obj_id).await,
        json!({"items": []})
    );
    let standalone_fbx = upload_ok(
        &client,
        &server,
        &secret,
        "standalone-fbx",
        multipart_upload("alone.fbx", b"standalone-fbx-bytes", &[]),
    )
    .await;
    let standalone_fbx_id = standalone_fbx["id"].as_str().unwrap();
    assert_eq!(
        companion_manifest(&client, &server, standalone_fbx_id).await,
        json!({"items": []})
    );
    assert_eq!(
        catalog_asset(&client, &server, standalone_fbx_id)
            .await
            .unwrap()["downloads"][0]["dependencies"],
        json!(["unverified-companions"])
    );
    server.stop().await;
}

#[tokio::test]
async fn obj_bundle_upload_stores_and_projects_structured_dependencies() {
    let (_temp, root, _state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let primary = b"mtllib materials/basic.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    let material = b"newmtl basic\nmap_Kd ../textures/wood.png\n";
    let texture = b"PNG-wood-texture-bytes";
    let asset = upload_ok(
        &client,
        &server,
        &secret,
        "obj-bundle",
        multipart_upload(
            "chair.obj",
            primary,
            &[
                ("textures/wood.png", texture.as_slice()),
                ("materials/basic.mtl", material.as_slice()),
            ],
        ),
    )
    .await;
    let id = asset["id"].as_str().unwrap().to_owned();
    assert_eq!(asset["type"], "model");
    assert_eq!(asset["extension"], "obj");
    assert!(
        stage_entries(&root).is_empty(),
        "{:?}",
        stage_entries(&root)
    );

    let manifest = companion_manifest(&client, &server, &id).await;
    let items = manifest["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["path"], "materials/basic.mtl");
    assert_eq!(items[0]["sizeBytes"], material.len());
    assert_eq!(
        items[0]["url"],
        format!("files/{id}/companions/materials/basic.mtl")
    );
    assert_eq!(items[1]["path"], "textures/wood.png");
    assert_eq!(items[1]["sizeBytes"], texture.len());
    assert_eq!(
        items[1]["url"],
        format!("files/{id}/companions/textures/wood.png")
    );

    let response = client
        .get(format!(
            "{}/files/{id}/companions/materials/basic.mtl",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-type"],
        "text/plain; charset=utf-8"
    );
    assert_eq!(response.bytes().await.unwrap().as_ref(), material);
    let response = client
        .get(format!(
            "{}/files/{id}/companions/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "image/png");
    assert_eq!(
        response.headers()["content-length"],
        texture.len().to_string()
    );
    assert_eq!(response.bytes().await.unwrap().as_ref(), texture);

    let catalog_entry = catalog_asset(&client, &server, &id).await.unwrap();
    assert_eq!(
        catalog_entry["downloads"][0]["dependencies"],
        json!([
            {
                "path": "materials/basic.mtl",
                "url": format!("files/{id}/companions/materials/basic.mtl"),
                "sizeBytes": material.len(),
            },
            {
                "path": "textures/wood.png",
                "url": format!("files/{id}/companions/textures/wood.png"),
                "sizeBytes": texture.len(),
            }
        ])
    );
    server.stop().await;
}

#[tokio::test]
async fn bundle_idempotency_replays_conflicts_and_cleans_staged_files() {
    let (_temp, root, _state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let primary = b"model-primary-bytes";
    let base = b"base-texture-one";
    let normal = b"normal-texture-one";
    let first = upload_ok(
        &client,
        &server,
        &secret,
        "bundle-key",
        multipart_upload(
            "model.fbx",
            primary,
            &[
                ("base.png", base.as_slice()),
                ("normal.png", normal.as_slice()),
            ],
        ),
    )
    .await;
    let id = first["id"].as_str().unwrap().to_owned();
    assert!(stage_entries(&root).is_empty());

    let replay = upload_ok(
        &client,
        &server,
        &secret,
        "bundle-key",
        multipart_upload(
            "model.fbx",
            primary,
            &[
                ("base.png", base.as_slice()),
                ("normal.png", normal.as_slice()),
            ],
        ),
    )
    .await;
    assert_eq!(replay, first);
    assert!(stage_entries(&root).is_empty());
    let reordered = upload_ok(
        &client,
        &server,
        &secret,
        "bundle-key",
        multipart_upload(
            "model.fbx",
            primary,
            &[
                ("normal.png", normal.as_slice()),
                ("base.png", base.as_slice()),
            ],
        ),
    )
    .await;
    assert_eq!(reordered, first);
    assert_eq!(
        companion_manifest(&client, &server, &id).await["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let (status, body) = send_upload_form(
        &client,
        &server,
        &secret,
        "bundle-key",
        multipart_upload(
            "model.fbx",
            primary,
            &[
                ("base.png", b"base-texture-two".as_slice()),
                ("normal.png", normal.as_slice()),
            ],
        ),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    let error: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(error["error"]["code"], "IDEMPOTENCY_CONFLICT");
    assert!(
        stage_entries(&root).is_empty(),
        "{:?}",
        stage_entries(&root)
    );

    let manifest = companion_manifest(&client, &server, &id).await;
    assert_eq!(manifest["items"].as_array().unwrap().len(), 2);
    assert_eq!(manifest["items"][0]["sizeBytes"], base.len());
    let response = client
        .get(format!(
            "{}/files/{id}/companions/base.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.bytes().await.unwrap().as_ref(), base);
    assert_eq!(
        upload_ok(
            &client,
            &server,
            &secret,
            "bundle-key",
            multipart_upload(
                "model.fbx",
                primary,
                &[
                    ("base.png", base.as_slice()),
                    ("normal.png", normal.as_slice())
                ],
            ),
        )
        .await,
        first
    );
    server.stop().await;
}

#[tokio::test]
async fn bundle_validation_rejects_invalid_companions_and_cleans_stage() {
    let (temp, root, _state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let primary = b"fbx-primary";

    for (key, path) in [
        ("traversal", "../escape.png"),
        ("nested-traversal", "textures/../../escape.png"),
        ("absolute", "/absolute.png"),
        ("backslash", "textures\\tex.png"),
        ("unsupported", "textures/tex.bmp"),
    ] {
        assert_rejected(
            &root,
            &client,
            &server,
            &secret,
            key,
            multipart_upload("model.fbx", primary, &[(path, b"x")]),
            422,
        )
        .await;
    }
    assert!(!root.join("escape.png").exists());
    assert!(!root.join("uploads/escape.png").exists());
    assert!(!temp.path().join("escape.png").exists());

    for (key, companions) in [
        (
            "duplicate",
            vec![
                ("textures/a.png", b"a".as_slice()),
                ("textures/a.png", b"b".as_slice()),
            ],
        ),
        (
            "case-duplicate",
            vec![
                ("textures/Tex.png", b"a".as_slice()),
                ("textures/tex.png", b"b".as_slice()),
            ],
        ),
        (
            "descendant-collision",
            vec![
                ("folder.png", b"a".as_slice()),
                ("folder.png/inner.jpg", b"b".as_slice()),
            ],
        ),
    ] {
        assert_rejected(
            &root,
            &client,
            &server,
            &secret,
            key,
            multipart_upload("model.fbx", primary, &companions),
            422,
        )
        .await;
    }

    assert_rejected(
        &root,
        &client,
        &server,
        &secret,
        "image-primary",
        multipart_upload("image.png", b"PNG-image", &[("tex.png", b"texture")]),
        422,
    )
    .await;
    assert_rejected(
        &root,
        &client,
        &server,
        &secret,
        "companion-before-image",
        Form::new()
            .part(
                "companion",
                Part::bytes(b"texture".to_vec()).file_name("tex.png".to_owned()),
            )
            .part(
                "file",
                Part::bytes(b"PNG-image".to_vec()).file_name("image.png".to_owned()),
            ),
        422,
    )
    .await;
    assert_rejected(
        &root,
        &client,
        &server,
        &secret,
        "companions-only",
        Form::new().part(
            "companion",
            Part::bytes(b"texture".to_vec()).file_name("tex.png".to_owned()),
        ),
        422,
    )
    .await;
    assert_rejected(
        &root,
        &client,
        &server,
        &secret,
        "unknown-field",
        multipart_upload("model.fbx", primary, &[("tex.png", b"x")])
            .part("extra", Part::text("unexpected")),
        422,
    )
    .await;

    let mut too_many = Form::new().part(
        "file",
        Part::bytes(b"v 0 0 0".to_vec()).file_name("many.obj".to_owned()),
    );
    for index in 0..64 {
        too_many = too_many.part(
            "companion",
            Part::bytes(vec![b'x']).file_name(format!("textures/t{index:02}.png")),
        );
    }
    assert_rejected(&root, &client, &server, &secret, "too-many", too_many, 422).await;

    let items: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 0);

    let mut allowed = Form::new().part(
        "file",
        Part::bytes(b"v 0 0 0".to_vec()).file_name("many.obj".to_owned()),
    );
    for index in 0..63 {
        allowed = allowed.part(
            "companion",
            Part::bytes(vec![b'x']).file_name(format!("textures/t{index:02}.png")),
        );
    }
    let asset = upload_ok(&client, &server, &secret, "max-companions", allowed).await;
    let id = asset["id"].as_str().unwrap();
    assert_eq!(
        companion_manifest(&client, &server, id).await["items"]
            .as_array()
            .unwrap()
            .len(),
        63
    );
    assert!(
        stage_entries(&root).is_empty(),
        "{:?}",
        stage_entries(&root)
    );
    server.stop().await;
}

#[tokio::test]
async fn bundle_aggregate_over_150_mib_is_rejected_and_cleaned() {
    let (_temp, root, state, secret, server) = start_fixture().await;
    let status = raw_bundle_status(
        &server,
        &secret,
        "aggregate-over",
        "big.fbx",
        75 * 1024 * 1024,
        "big.png",
        75 * 1024 * 1024 + 1,
    )
    .await;
    assert_eq!(status, 413);
    wait_for_no_stage(&root).await;
    let items: Value = reqwest::Client::new()
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 0);
    let store = Store::open(&state).unwrap();
    let db = store.connect().unwrap();
    let receiving: i64 = db
        .query_row(
            "SELECT count(*) FROM uploads WHERE stage='receiving'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(receiving, 0);
    let done: i64 = db
        .query_row("SELECT count(*) FROM uploads WHERE stage='done'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(done, 0);
    server.stop().await;
}

#[tokio::test]
async fn companion_route_rejects_traversal_unlisted_missing_and_unavailable_assets() {
    let (_temp, root, state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let material = b"newmtl basic\nmap_Kd ../textures/wood.png\n";
    let wood = b"WOOD-COMPANION-SECRET";
    let asset = upload_ok(
        &client,
        &server,
        &secret,
        "route-target",
        multipart_upload(
            "target.fbx",
            b"target-fbx",
            &[
                ("materials/basic.mtl", material.as_slice()),
                ("textures/wood.png", wood.as_slice()),
            ],
        ),
    )
    .await;
    let id = asset["id"].as_str().unwrap().to_owned();
    let companion_dir = root.join("uploads/.companions").join(&id);
    std::fs::write(
        companion_dir.join("textures/unlisted.png"),
        b"UNLISTED-SECRET",
    )
    .unwrap();
    std::fs::write(root.join("secret.png"), b"OUTSIDE-SECRET").unwrap();
    std::fs::write(root.join("uploads/secret.png"), b"UPLOADS-SECRET").unwrap();

    for malformed in [
        "%2e%2e%2fsecret.png",
        "textures%2F%2e%2e%2Fsecret.png",
        "textures%2F..%5C..%5Csecret.png",
        "%2Fetc%2Fpasswd",
        "textures%2F%2Fwood.png",
        "textures%2Fwood.png%2E",
    ] {
        let response = client
            .get(format!(
                "{}/files/{id}/companions/{malformed}",
                server.origin()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 400, "{malformed}");
        let body = response.text().await.unwrap();
        assert!(!body.contains("SECRET"), "{malformed}: {body}");
    }
    for (path, secret_text) in [
        ("textures/unlisted.png", "UNLISTED-SECRET"),
        ("secret.png", "UPLOADS-SECRET"),
        ("materials/missing.mtl", "MISSING-SECRET"),
    ] {
        let response = client
            .get(format!("{}/files/{id}/companions/{path}", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 404, "{path}");
        let body = response.text().await.unwrap();
        assert!(!body.contains(secret_text), "{path}: {body}");
    }
    for (other_id, path) in [
        ("00000000-0000-0000-0000-000000000000", "textures/wood.png"),
        ("not-a-uuid", "textures/wood.png"),
    ] {
        let response = client
            .get(format!(
                "{}/files/{other_id}/companions/{path}",
                server.origin()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 404, "{other_id} {path}");
    }
    let response = client
        .get(format!("{}/files/not-a-uuid/companions", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    let response = client
        .head(format!(
            "{}/files/{id}/companions/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert!(response.bytes().await.unwrap().is_empty());

    // A standalone uploaded OBJ must not resolve hidden sibling companions through OBJ inference.
    let malicious_primary = format!("mtllib .companions/{id}/materials/basic.mtl\n");
    let malicious = upload_ok(
        &client,
        &server,
        &secret,
        "malicious-obj",
        multipart_upload("malicious.obj", malicious_primary.as_bytes(), &[]),
    )
    .await;
    let malicious_id = malicious["id"].as_str().unwrap().to_owned();
    assert_eq!(
        companion_manifest(&client, &server, &malicious_id).await,
        json!({"items": []})
    );
    let response = client
        .get(format!(
            "{}/files/{malicious_id}/companions/uploads/.companions/{id}/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    let body = response.text().await.unwrap();
    assert!(!body.contains("WOOD-COMPANION-SECRET"), "{body}");
    let catalog_entry = catalog_asset(&client, &server, &malicious_id)
        .await
        .unwrap();
    assert_eq!(
        catalog_entry["downloads"][0]["dependencies"],
        json!(["unverified-companions"])
    );

    std::fs::remove_file(companion_dir.join("textures/wood.png")).unwrap();
    let response = client
        .get(format!(
            "{}/files/{id}/companions/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    let body = response.text().await.unwrap();
    assert!(!body.contains("SECRET"), "{body}");

    std::fs::remove_file(root.join("uploads").join(format!("{id}.fbx"))).unwrap();
    library::scan(
        &Store::open(&state).unwrap(),
        &root,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(
        client
            .get(format!("{}/files/{id}/companions", server.origin()))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        client
            .get(format!(
                "{}/files/{id}/companions/materials/basic.mtl",
                server.origin()
            ))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    server.stop().await;
}

#[tokio::test]
async fn rescan_preserves_uploaded_asset_ids_and_hides_companion_files() {
    let (_temp, root, state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let wood = b"rescan-wood-bytes";
    let asset = upload_ok(
        &client,
        &server,
        &secret,
        "rescan-bundle",
        multipart_upload(
            "model.fbx",
            b"rescan-fbx-bytes",
            &[("textures/wood.png", wood.as_slice())],
        ),
    )
    .await;
    let id = asset["id"].as_str().unwrap().to_owned();
    let revision = asset["revision"].as_str().unwrap().to_owned();
    let page: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page["totalItems"], 1);

    let store = Store::open(&state).unwrap();
    library::scan(&store, &root, &CancellationToken::new()).unwrap();
    let page: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page["totalItems"], 1);
    assert_eq!(page["items"][0]["id"], id);
    assert_eq!(
        page["items"][0]["relativePath"],
        format!("uploads/{id}.fbx")
    );
    assert_eq!(page["items"][0]["revision"], revision);
    assert_eq!(page["items"][0]["available"], true);
    assert!(page["items"].as_array().unwrap().iter().all(|item| {
        !item["relativePath"]
            .as_str()
            .unwrap()
            .contains(".companions")
    }));
    let db = store.connect().unwrap();
    let assets: i64 = db
        .query_row("SELECT count(*) FROM assets", [], |r| r.get(0))
        .unwrap();
    assert_eq!(assets, 1);
    let companions: i64 = db
        .query_row("SELECT count(*) FROM asset_companions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(companions, 1);

    assert_eq!(
        companion_manifest(&client, &server, &id).await,
        json!({"items": [
            {
                "path": "textures/wood.png",
                "url": format!("files/{id}/companions/textures/wood.png"),
                "sizeBytes": wood.len(),
            }
        ]})
    );
    let response = client
        .get(format!(
            "{}/files/{id}/companions/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.bytes().await.unwrap().as_ref(), wood);
    let catalog_entry = catalog_asset(&client, &server, &id).await.unwrap();
    assert_eq!(
        catalog_entry["downloads"][0]["dependencies"],
        json!([
            {
                "path": "textures/wood.png",
                "url": format!("files/{id}/companions/textures/wood.png"),
                "sizeBytes": wood.len(),
            }
        ])
    );

    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let page: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page["totalItems"], 1);
    assert_eq!(page["items"][0]["id"], id);
    assert_eq!(page["items"][0]["available"], true);
    server.stop().await;
}

#[tokio::test]
async fn blend_bundle_upload_preserves_original_projects_images_and_serves_exact_bytes() {
    let (_temp, root, state, secret, server) = start_fixture().await;
    let client = reqwest::Client::new();
    let primary = b"BLENDER-v300-original-upload-bytes\x00\x01fixture";
    let base = b"PNG-blend-base";
    let normal = b"JPG-blend-normal";
    let alpha = b"TGA-blend-alpha";
    let spec = b"JPEG-blend-spec";
    let asset = upload_ok(
        &client,
        &server,
        &secret,
        "blend-bundle",
        multipart_upload(
            "scene.blend",
            primary,
            &[
                ("textures/base color.png", base.as_slice()),
                ("textures/normal.jpg", normal.as_slice()),
                ("textures/alpha.tga", alpha.as_slice()),
                ("textures/spec.jpeg", spec.as_slice()),
            ],
        ),
    )
    .await;
    let id = asset["id"].as_str().unwrap().to_owned();
    assert_eq!(asset["name"], "scene.blend");
    assert_eq!(asset["type"], "model");
    assert_eq!(asset["extension"], "blend");
    assert_eq!(asset["sizeBytes"], primary.len());
    assert_eq!(asset["available"], true);
    wait_for_no_stage(&root).await;
    assert!(stage_entries(&root).is_empty());

    let stored = root.join(format!("uploads/{id}.blend"));
    assert_eq!(std::fs::read(&stored).unwrap(), primary);
    assert!(!root.join(format!("uploads/{id}.fbx")).exists());

    let original_url = format!("{}/files/{id}.blend", server.origin());
    let response = client.get(&original_url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-type"],
        "application/octet-stream"
    );
    assert_eq!(
        response.headers()["content-length"],
        primary.len().to_string()
    );
    assert_eq!(response.bytes().await.unwrap().as_ref(), primary);
    let head = client.head(&original_url).send().await.unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["content-length"], primary.len().to_string());
    assert!(head.bytes().await.unwrap().is_empty());

    let capture = client
        .post(format!("{}/api/v1/assets/{id}/captures", server.origin()))
        .bearer_auth(&secret)
        .header("Idempotency-Key", "blend-capture")
        .json(&json!({"assetRevision": asset["revision"], "preset": "model-v1"}))
        .send()
        .await
        .unwrap();
    assert_eq!(capture.status(), 422);
    let capture_body: Value = capture.json().await.unwrap();
    assert_eq!(capture_body["error"]["code"], "UNSUPPORTED_CAPTURE");

    let manifest = companion_manifest(&client, &server, &id).await;
    let items = manifest["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    let expected = [
        (
            "textures/alpha.tga",
            alpha.as_slice(),
            "image/x-tga",
            "textures/alpha.tga",
        ),
        (
            "textures/base color.png",
            base.as_slice(),
            "image/png",
            "textures/base%20color.png",
        ),
        (
            "textures/normal.jpg",
            normal.as_slice(),
            "image/jpeg",
            "textures/normal.jpg",
        ),
        (
            "textures/spec.jpeg",
            spec.as_slice(),
            "image/jpeg",
            "textures/spec.jpeg",
        ),
    ];
    for (item, &(path, bytes, media_type, encoded)) in items.iter().zip(expected.iter()) {
        assert_eq!(item["path"], path);
        assert_eq!(item["sizeBytes"], bytes.len());
        let url = format!("files/{id}/companions/{encoded}");
        assert_eq!(item["url"], url);
        let response = client
            .get(format!("{}/{}", server.origin(), url))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{path}");
        assert_eq!(response.headers()["content-type"], media_type, "{path}");
        assert_eq!(
            response.headers()["content-length"],
            bytes.len().to_string(),
            "{path}"
        );
        assert_eq!(response.bytes().await.unwrap().as_ref(), bytes, "{path}");
        let head = client
            .head(format!("{}/{}", server.origin(), url))
            .send()
            .await
            .unwrap();
        assert_eq!(head.status(), 200, "{path}");
        assert_eq!(head.headers()["content-type"], media_type, "{path}");
        assert_eq!(
            head.headers()["content-length"],
            bytes.len().to_string(),
            "{path}"
        );
        assert!(head.bytes().await.unwrap().is_empty(), "{path}");
    }

    let expected_dependencies: Vec<Value> = expected
        .iter()
        .map(|(path, bytes, _, encoded)| {
            json!({
                "path": path,
                "url": format!("files/{id}/companions/{encoded}"),
                "sizeBytes": bytes.len(),
            })
        })
        .collect();
    let catalog_entry = catalog_asset(&client, &server, &id).await.unwrap();
    assert_eq!(
        catalog_entry["downloads"][0]["url"],
        format!("files/{id}.blend")
    );
    assert_eq!(
        catalog_entry["downloads"][0]["dependencies"],
        json!(expected_dependencies)
    );

    std::fs::write(
        root.join(format!("uploads/.companions/{id}/textures/unlisted.png")),
        b"UNLISTED-BLEND-SECRET",
    )
    .unwrap();
    let response = client
        .get(format!(
            "{}/files/{id}/companions/textures/unlisted.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    let body = response.text().await.unwrap();
    assert!(!body.contains("UNLISTED-BLEND-SECRET"), "{body}");
    for malformed in [
        "%2e%2e%2fsecret.png",
        "textures%2F%2e%2e%2Fsecret.png",
        "%2Fetc%2Fpasswd",
        "textures%2F%2Falpha.tga",
    ] {
        let response = client
            .get(format!(
                "{}/files/{id}/companions/{malformed}",
                server.origin()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 400, "{malformed}");
        let body = response.text().await.unwrap();
        assert!(!body.contains("SECRET"), "{malformed}: {body}");
    }

    let replay = upload_ok(
        &client,
        &server,
        &secret,
        "blend-bundle",
        multipart_upload(
            "scene.blend",
            primary,
            &[
                ("textures/base color.png", base.as_slice()),
                ("textures/normal.jpg", normal.as_slice()),
                ("textures/alpha.tga", alpha.as_slice()),
                ("textures/spec.jpeg", spec.as_slice()),
            ],
        ),
    )
    .await;
    assert_eq!(replay, asset);
    assert_eq!(std::fs::read(&stored).unwrap(), primary);

    let standalone_bytes = b"BLENDER-v300-standalone-no-companions";
    let standalone = upload_ok(
        &client,
        &server,
        &secret,
        "blend-standalone",
        multipart_upload("standalone.blend", standalone_bytes, &[]),
    )
    .await;
    let standalone_id = standalone["id"].as_str().unwrap().to_owned();
    assert_eq!(standalone["type"], "model");
    assert_eq!(standalone["extension"], "blend");
    assert_eq!(
        companion_manifest(&client, &server, &standalone_id).await,
        json!({"items": []})
    );
    let standalone_entry = catalog_asset(&client, &server, &standalone_id)
        .await
        .unwrap();
    assert!(
        standalone_entry["downloads"][0]
            .get("dependencies")
            .is_none()
    );
    let standalone_stored = root.join(format!("uploads/{standalone_id}.blend"));
    assert_eq!(std::fs::read(&standalone_stored).unwrap(), standalone_bytes);
    let response = client
        .get(format!("{}/files/{standalone_id}.blend", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.bytes().await.unwrap().as_ref(), standalone_bytes);

    let edited_bytes = b"BLENDER-v300-edited-reupload-bytes";
    let edited = upload_ok(
        &client,
        &server,
        &secret,
        "blend-edited-reupload",
        multipart_upload("scene.blend", edited_bytes, &[]),
    )
    .await;
    let edited_id = edited["id"].as_str().unwrap().to_owned();
    assert_ne!(edited_id, id);
    let edited_stored = root.join(format!("uploads/{edited_id}.blend"));
    assert_eq!(std::fs::read(&stored).unwrap(), primary);
    assert_eq!(std::fs::read(&edited_stored).unwrap(), edited_bytes);
    let original_response = client
        .get(format!("{}/files/{id}.blend", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(original_response.status(), 200);
    assert_eq!(original_response.bytes().await.unwrap().as_ref(), primary);
    let edited_response = client
        .get(format!("{}/files/{edited_id}.blend", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(edited_response.status(), 200);
    assert_eq!(
        edited_response.bytes().await.unwrap().as_ref(),
        edited_bytes
    );

    assert_rejected(
        &root,
        &client,
        &server,
        &secret,
        "blend-mtl",
        multipart_upload(
            "scene.blend",
            primary,
            &[("materials/basic.mtl", b"newmtl x\n".as_slice())],
        ),
        422,
    )
    .await;
    assert_rejected(
        &root,
        &client,
        &server,
        &secret,
        "blend-mtl-before",
        Form::new()
            .part(
                "companion",
                Part::bytes(b"newmtl x\n".to_vec()).file_name("materials/basic.mtl".to_owned()),
            )
            .part(
                "file",
                Part::bytes(primary.to_vec()).file_name("scene.blend".to_owned()),
            ),
        422,
    )
    .await;
    let items: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 3);

    server.stop().await;
    assert_eq!(std::fs::read(&stored).unwrap(), primary);
    assert_eq!(std::fs::read(&standalone_stored).unwrap(), standalone_bytes);
    assert_eq!(std::fs::read(&edited_stored).unwrap(), edited_bytes);
    assert!(!root.join(format!("uploads/{id}.fbx")).exists());
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let page: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page["totalItems"], 3);
    assert_eq!(std::fs::read(&stored).unwrap(), primary);
    assert_eq!(std::fs::read(&standalone_stored).unwrap(), standalone_bytes);
    assert_eq!(std::fs::read(&edited_stored).unwrap(), edited_bytes);
    for (asset_id, bytes) in [
        (&id, primary.as_slice()),
        (&standalone_id, standalone_bytes.as_slice()),
        (&edited_id, edited_bytes.as_slice()),
    ] {
        let response = client
            .get(format!("{}/files/{asset_id}.blend", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{asset_id}");
        assert_eq!(
            response.bytes().await.unwrap().as_ref(),
            bytes,
            "{asset_id}"
        );
    }
    let reloaded_catalog = catalog_asset(&client, &server, &id).await.unwrap();
    assert_eq!(
        reloaded_catalog["downloads"][0]["dependencies"],
        json!(expected_dependencies)
    );
    let reloaded_standalone = catalog_asset(&client, &server, &standalone_id)
        .await
        .unwrap();
    assert!(
        reloaded_standalone["downloads"][0]
            .get("dependencies")
            .is_none()
    );
    let reloaded_edited = catalog_asset(&client, &server, &edited_id).await.unwrap();
    assert!(
        reloaded_edited["downloads"][0]
            .get("dependencies")
            .is_none()
    );
    server.stop().await;
}
