use asset_nexus_server::{
    dependencies::{
        Companion, MAX_BUNDLE_BYTES, MAX_LINE_BYTES, MAX_MATERIAL_BYTES, Resolution, resolve,
    },
    http::RunningServer,
    storage::{create_token, digest},
};
use std::path::Path;

fn write_file(root: &Path, relative: &str, bytes: &[u8]) {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, bytes).unwrap();
}

fn companion(relative: &str, size: usize) -> Companion {
    Companion {
        relative_path: relative.to_owned(),
        size_bytes: size as u64,
    }
}

fn resolved(root: &Path, relative: &str) -> Vec<Companion> {
    match resolve(root, relative).unwrap() {
        Resolution::Resolved(companions) => companions,
        other => panic!("expected resolved bundle, got {other:?}"),
    }
}

#[test]
fn geometry_only_obj_has_no_companions_and_non_obj_models_are_unverified() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    write_file(
        &root,
        "plain/shape.obj",
        b"v 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl nothing\nf 1 2 3\n",
    );
    write_file(&root, "plain/model.fbx", b"binary-fbx-fixture");
    write_file(&root, "plain/scene.blend", b"BLENDER-unparsed-fixture");
    write_file(&root, "plain/base.png", b"sibling-image-is-not-scanned");
    write_file(&root, "plain/readme.txt", b"not a model");
    assert_eq!(
        resolve(&root, "plain/shape.obj").unwrap(),
        Resolution::Standalone
    );
    assert!(
        resolve(&root, "plain/shape.obj")
            .unwrap()
            .companions()
            .is_empty()
    );
    assert_eq!(
        resolve(&root, "plain/model.fbx").unwrap(),
        Resolution::Unverified
    );
    assert_eq!(
        resolve(&root, "plain/scene.blend").unwrap(),
        Resolution::BlendStandalone
    );
    assert!(
        resolve(&root, "plain/scene.blend")
            .unwrap()
            .companions()
            .is_empty()
    );
    assert_eq!(
        resolve(&root, "plain/readme.txt").unwrap(),
        Resolution::Unverified
    );
}

#[test]
fn textured_obj_resolves_exact_root_relative_companions_and_sizes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let basic = b"newmtl basic\nmap_Kd \"../textures/wood.png\"\nmap_Bump -bm 1.5 ../textures/normal.jpg\nmap_d ../textures/alpha.tga\nmap_Kd ../textures/wood.png\n";
    let extra = b"newmtl extra\nmap_Ka ../textures/wood.png\nmap_Ks ../textures/spec.jpeg\n";
    let wood = b"wood-texture-bytes";
    let normal = b"normal-map-content";
    let alpha = b"alpha-texture";
    let spec = b"specular-jpeg-content";
    write_file(
        &root,
        "models/chair.obj",
        b"mtllib materials/basic.mtl materials/extra.mtl\nv 0 0 0\nf 1 1 1\n",
    );
    write_file(&root, "models/materials/basic.mtl", basic);
    write_file(&root, "models/materials/extra.mtl", extra);
    write_file(&root, "models/textures/wood.png", wood);
    write_file(&root, "models/textures/normal.jpg", normal);
    write_file(&root, "models/textures/alpha.tga", alpha);
    write_file(&root, "models/textures/spec.jpeg", spec);
    assert_eq!(
        resolved(&root, "models/chair.obj"),
        vec![
            companion("models/materials/basic.mtl", basic.len()),
            companion("models/textures/wood.png", wood.len()),
            companion("models/textures/normal.jpg", normal.len()),
            companion("models/textures/alpha.tga", alpha.len()),
            companion("models/materials/extra.mtl", extra.len()),
            companion("models/textures/spec.jpeg", spec.len()),
        ]
    );
}

#[test]
fn rejects_missing_escaping_and_malformed_references() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    write_file(&root, "missing_mtl/model.obj", b"mtllib missing.mtl\n");
    write_file(&root, "missing_texture/model.obj", b"mtllib material.mtl\n");
    write_file(
        &root,
        "missing_texture/material.mtl",
        b"map_Kd missing.png\n",
    );
    write_file(&root, "secret.mtl", b"newmtl secret\n");
    write_file(&root, "escape_obj/model.obj", b"mtllib ../secret.mtl\n");
    write_file(
        &root,
        "escape_texture/model.obj",
        b"mtllib materials/material.mtl\n",
    );
    write_file(
        &root,
        "escape_texture/materials/material.mtl",
        b"map_Kd ../../outside.png\n",
    );
    write_file(&root, "outside.png", b"outside-texture");
    write_file(&root, "absolute/model.obj", b"mtllib /secret.mtl\n");
    write_file(&root, "drive/model.obj", b"mtllib C:\\secret.mtl\n");
    write_file(&root, "empty_mtllib/model.obj", b"mtllib\n");
    write_file(&root, "unterminated/model.obj", b"mtllib \"material.mtl\n");
    write_file(
        &root,
        "unsupported_directive/model.obj",
        b"mtllib material.mtl\n",
    );
    write_file(
        &root,
        "unsupported_directive/material.mtl",
        b"newmtl x\nmap_Foo texture.png\n",
    );
    write_file(&root, "unsupported_directive/texture.png", b"unused");
    write_file(
        &root,
        "unsupported_texture/model.obj",
        b"mtllib material.mtl\n",
    );
    write_file(
        &root,
        "unsupported_texture/material.mtl",
        b"newmtl x\nmap_Kd texture.bmp\n",
    );
    write_file(&root, "unsupported_texture/texture.bmp", b"bitmap");
    write_file(
        &root,
        "unsupported_material/model.obj",
        b"mtllib notes.txt\n",
    );
    write_file(&root, "unsupported_material/notes.txt", b"not a material");
    write_file(
        &root,
        "missing_folder/model.obj",
        b"mtllib folder/file.mtl\n",
    );
    write_file(
        &root,
        "directory_reference/model.obj",
        b"mtllib folder.mtl\n",
    );
    std::fs::create_dir_all(root.join("directory_reference/folder.mtl")).unwrap();
    let mut long_obj = vec![b'#'];
    long_obj.extend(std::iter::repeat_n(b'a', MAX_LINE_BYTES));
    long_obj.push(b'\n');
    write_file(&root, "long_line/model.obj", &long_obj);
    write_file(&root, "long_mtl_line/model.obj", b"mtllib material.mtl\n");
    let mut long_mtl = vec![b'#'];
    long_mtl.extend(std::iter::repeat_n(b'a', MAX_LINE_BYTES));
    long_mtl.push(b'\n');
    write_file(&root, "long_mtl_line/material.mtl", &long_mtl);
    write_file(&root, "large_mtl/model.obj", b"mtllib material.mtl\n");
    let large_mtl = root.join("large_mtl/material.mtl");
    std::fs::File::create(&large_mtl)
        .unwrap()
        .set_len(MAX_MATERIAL_BYTES + 1)
        .unwrap();
    write_file(&root, "invalid_utf8/model.obj", b"mtllib \xff\xfe.mtl\n");
    write_file(&root, "reserved/model.obj", b"mtllib CON.mtl\n");
    let cases = [
        "missing_mtl/model.obj",
        "missing_texture/model.obj",
        "escape_obj/model.obj",
        "escape_texture/model.obj",
        "absolute/model.obj",
        "drive/model.obj",
        "empty_mtllib/model.obj",
        "unterminated/model.obj",
        "unsupported_directive/model.obj",
        "unsupported_texture/model.obj",
        "unsupported_material/model.obj",
        "missing_folder/model.obj",
        "directory_reference/model.obj",
        "long_line/model.obj",
        "long_mtl_line/model.obj",
        "large_mtl/model.obj",
        "invalid_utf8/model.obj",
        "reserved/model.obj",
    ];
    for case in cases {
        assert!(resolve(&root, case).is_err(), "expected failure for {case}");
    }
}

#[cfg(any(windows, unix))]
fn link_directory(target: &Path, link: &Path) {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("cmd.exe")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "mklink {link:?} -> {target:?} failed: {:?}",
            output
        );
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).unwrap();
    }
}

#[cfg(any(windows, unix))]
#[test]
fn rejects_linked_companion_routes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    let outside = t.path().join("outside");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    write_file(&outside, "basic.mtl", b"newmtl linked\n");
    write_file(&outside, "wood.png", b"linked-texture");
    write_file(&root, "models/model.obj", b"mtllib linked/basic.mtl\n");
    std::fs::create_dir_all(root.join("models")).unwrap();
    link_directory(&outside, &root.join("models").join("linked"));
    assert!(resolve(&root, "models/model.obj").is_err());

    write_file(&root, "models2/model.obj", b"mtllib materials/basic.mtl\n");
    write_file(
        &root,
        "models2/materials/basic.mtl",
        b"map_Kd ../textures/wood.png\n",
    );
    std::fs::create_dir_all(root.join("models2")).unwrap();
    link_directory(&outside, &root.join("models2").join("textures"));
    assert!(resolve(&root, "models2/model.obj").is_err());
}

#[test]
fn accepts_lines_at_the_64_kib_limit_and_crlf() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let mut obj = vec![b'#'];
    obj.extend(std::iter::repeat_n(b'a', MAX_LINE_BYTES - 1));
    obj.extend_from_slice(b"\r\nmtllib material.mtl\r\n");
    write_file(&root, "model.obj", &obj);
    write_file(&root, "material.mtl", b"newmtl x\r\nmap_Kd texture.png\r\n");
    write_file(&root, "texture.png", b"texture");
    assert_eq!(
        resolved(&root, "model.obj"),
        vec![
            companion("material.mtl", b"newmtl x\r\nmap_Kd texture.png\r\n".len()),
            companion("texture.png", b"texture".len()),
        ]
    );
}

#[test]
fn enforces_64_file_budget_including_primary() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    write_file(&root, "model.obj", b"mtllib many.mtl\n");
    let mut material = String::from("newmtl many\n");
    for index in 0..62 {
        let name = format!("t{index:02}.png");
        write_file(&root, &name, b"x");
        material.push_str(&format!("map_Kd {name}\n"));
    }
    write_file(&root, "many.mtl", material.as_bytes());
    let allowed = resolved(&root, "model.obj");
    assert_eq!(allowed.len(), 63);
    assert_eq!(allowed[0].relative_path, "many.mtl");

    write_file(&root, "t62.png", b"x");
    material.push_str("map_Kd t62.png\n");
    write_file(&root, "many.mtl", material.as_bytes());
    assert!(resolve(&root, "model.obj").is_err());
}

#[test]
fn enforces_150_mib_aggregate_and_2_mib_material_limits() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let obj = b"mtllib big.mtl\n";
    let mtl = b"newmtl big\nmap_Kd big.png\n";
    write_file(&root, "big/model.obj", obj);
    write_file(&root, "big/big.mtl", mtl);
    let room = MAX_BUNDLE_BYTES - obj.len() as u64 - mtl.len() as u64;
    let texture = root.join("big/big.png");
    let file = std::fs::File::create(&texture).unwrap();
    file.set_len(room).unwrap();
    drop(file);
    assert_eq!(resolved(&root, "big/model.obj").len(), 2);
    std::fs::OpenOptions::new()
        .write(true)
        .open(&texture)
        .unwrap()
        .set_len(room + 1)
        .unwrap();
    assert!(resolve(&root, "big/model.obj").is_err());

    let exact = MAX_MATERIAL_BYTES as usize;
    let mut material = Vec::with_capacity(exact);
    while exact - material.len() > MAX_LINE_BYTES {
        material.push(b'#');
        material.extend(std::iter::repeat_n(b'a', MAX_LINE_BYTES - 1));
        material.push(b'\n');
    }
    let remainder = exact - material.len();
    if remainder > 0 {
        material.push(b'#');
        material.extend(std::iter::repeat_n(b'a', remainder - 2));
        material.push(b'\n');
    }
    assert_eq!(material.len(), exact);
    write_file(&root, "limit/model.obj", b"mtllib material.mtl\n");
    write_file(&root, "limit/material.mtl", &material);
    assert_eq!(
        resolved(&root, "limit/model.obj"),
        vec![companion("limit/material.mtl", exact)]
    );
    let mut oversized = material;
    oversized.extend_from_slice(b"\n");
    write_file(&root, "limit/material.mtl", &oversized);
    assert!(resolve(&root, "limit/model.obj").is_err());
}

async fn start_fixture(root: &Path, state: &Path) -> (RunningServer, String) {
    let token_path = root.parent().unwrap().join("fixture-admin-token");
    create_token(state, "admin", &token_path).unwrap();
    let secret = std::fs::read_to_string(token_path).unwrap();
    let server = RunningServer::start(root, state, 0, None).await.unwrap();
    (server, secret)
}

async fn asset_id(
    client: &reqwest::Client,
    server: &RunningServer,
    secret: &str,
    relative_path: &str,
) -> String {
    let assets: serde_json::Value = client
        .get(format!("{}/api/v1/assets?pageSize=100", server.origin()))
        .bearer_auth(secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assets["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["relativePath"] == relative_path)
        .unwrap_or_else(|| panic!("missing indexed asset {relative_path}"))["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[tokio::test]
async fn companion_route_serves_bundle_and_rejects_unsafe_or_unindexed_requests() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let basic = b"newmtl basic\nmap_Kd ../textures/wood.png\nmap_Bump ../textures/normal.jpg\nmap_d ../textures/alpha.tga\n";
    let wood = b"PNGDATA-wood";
    let normal = b"JPGDATA-normal";
    let alpha = b"TGADATA-alpha";
    let outside = b"SECRET-OUTSIDE-MATERIAL";
    write_file(
        &root,
        "models/chair.obj",
        b"mtllib materials/basic.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
    );
    write_file(&root, "models/materials/basic.mtl", basic);
    write_file(&root, "models/textures/wood.png", wood);
    write_file(&root, "models/textures/normal.jpg", normal);
    write_file(&root, "models/textures/alpha.tga", alpha);
    write_file(&root, "models/unrelated.png", b"UNRELATED-INDEXED");
    write_file(&root, "models/plain.obj", b"v 0 0 0\nf 1 1 1\n");
    write_file(&root, "models/broken.obj", b"mtllib missing.mtl\n");
    write_file(&root, "models/escape.obj", b"mtllib ../outside.mtl\n");
    write_file(&root, "outside.mtl", outside);
    write_file(&root, "secret.png", b"SECRET-OUTSIDE-TEXTURE");
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let client = reqwest::Client::new();
    let chair_id = asset_id(&client, &server, &secret, "models/chair.obj").await;
    let wood_id = asset_id(&client, &server, &secret, "models/textures/wood.png").await;

    let mtl_url = format!(
        "{}/files/{chair_id}/companions/models/materials/basic.mtl",
        server.origin()
    );
    let response = client.get(&mtl_url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-type"],
        "text/plain; charset=utf-8"
    );
    assert_eq!(
        response.headers()["content-length"],
        basic.len().to_string()
    );
    assert_eq!(digest(&response.bytes().await.unwrap()), digest(basic));

    for (relative, bytes, media_type) in [
        ("models/textures/wood.png", wood.as_slice(), "image/png"),
        (
            "models/textures/normal.jpg",
            normal.as_slice(),
            "image/jpeg",
        ),
        ("models/textures/alpha.tga", alpha.as_slice(), "image/x-tga"),
    ] {
        let url = format!("{}/files/{chair_id}/companions/{relative}", server.origin());
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 200, "{relative}");
        assert_eq!(response.headers()["content-type"], media_type, "{relative}");
        assert_eq!(
            response.headers()["content-length"],
            bytes.len().to_string(),
            "{relative}"
        );
        assert_eq!(
            digest(&response.bytes().await.unwrap()),
            digest(bytes),
            "{relative}"
        );
    }
    let head = client.head(&mtl_url).send().await.unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["content-length"], basic.len().to_string());
    assert!(head.bytes().await.unwrap().is_empty());

    for forbidden in [
        "models/chair.obj".to_owned(),
        "models/unrelated.png".to_owned(),
        "models/missing.mtl".to_owned(),
    ] {
        let response = client
            .get(format!(
                "{}/files/{chair_id}/companions/{forbidden}",
                server.origin()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 404, "{forbidden}");
    }
    let plain_id = asset_id(&client, &server, &secret, "models/plain.obj").await;
    let broken_id = asset_id(&client, &server, &secret, "models/broken.obj").await;
    let escape_id = asset_id(&client, &server, &secret, "models/escape.obj").await;
    for (id, path, expected) in [
        (plain_id.as_str(), "models/plain.obj", 404),
        (broken_id.as_str(), "models/missing.mtl", 404),
        (escape_id.as_str(), "models/outside.mtl", 404),
        (wood_id.as_str(), "models/textures/wood.png", 404),
        (
            "00000000-0000-0000-0000-000000000000",
            "models/materials/basic.mtl",
            404,
        ),
        ("not-a-uuid", "models/materials/basic.mtl", 404),
    ] {
        let response = client
            .get(format!("{}/files/{id}/companions/{path}", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), expected, "{id} {path}");
    }
    for malformed in [
        "%2e%2e%2fsecret.png",
        "models%2F%2e%2e%2F%2e%2e%2Fsecret.png",
        "models%2F..%5C..%5Csecret.png",
        "%2Fetc%2Fpasswd",
        "models%2F%2Fchair.obj",
        "models%2Fchair.obj%2E",
    ] {
        let response = client
            .get(format!(
                "{}/files/{chair_id}/companions/{malformed}",
                server.origin()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 400, "{malformed}");
        let body = response.text().await.unwrap();
        assert!(!body.contains("SECRET"), "{malformed}");
    }
    let response = client
        .get(format!(
            "{}/files/{chair_id}/companions/models/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    std::fs::remove_file(root.join("models/textures/wood.png")).unwrap();
    let response = client
        .get(format!(
            "{}/files/{chair_id}/companions/models/textures/wood.png",
            server.origin()
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 404);
    server.stop().await;
}

#[tokio::test]
async fn scanned_blend_is_model_served_unchanged_and_omits_catalog_dependencies() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let blend = b"BLENDER-v300-original-scanned-bytes\x00\x01\x02";
    write_file(&root, "models/scene.blend", blend);
    write_file(&root, "models/base.png", b"sibling-image");
    write_file(&root, "plain.fbx", b"binary-fbx-fixture");
    write_file(&root, "plain.obj", b"v 0 0 0\nf 1 1 1\n");
    write_file(&root, "broken.obj", b"mtllib missing.mtl\n");
    let state = t.path().join("state");
    let token_path = t.path().join("admin");
    create_token(&state, "admin", &token_path).unwrap();
    let secret = std::fs::read_to_string(token_path).unwrap();
    let client = reqwest::Client::new();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();

    let models: serde_json::Value = client
        .get(format!(
            "{}/api/v1/assets?type=model&pageSize=100",
            server.origin()
        ))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(models["totalItems"], 4);
    let blend_asset = models["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["name"] == "scene.blend")
        .unwrap()
        .clone();
    let blend_id = blend_asset["id"].as_str().unwrap().to_owned();
    assert_eq!(blend_asset["type"], "model");
    assert_eq!(blend_asset["extension"], "blend");
    assert_eq!(blend_asset["sizeBytes"], blend.len());

    let catalog: serde_json::Value = client
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let find = |name: &str| {
        catalog["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|asset| asset["name"] == name)
            .unwrap_or_else(|| panic!("missing catalog asset {name}"))
            .clone()
    };
    let blend_catalog = find("scene.blend");
    assert_eq!(blend_catalog["id"], blend_id.as_str());
    assert_eq!(blend_catalog["type"], "model");
    assert_eq!(
        blend_catalog["downloads"][0]["url"],
        format!("files/{blend_id}.blend")
    );
    assert_eq!(blend_catalog["downloads"][0]["sizeBytes"], blend.len());
    assert!(blend_catalog["downloads"][0].get("dependencies").is_none());
    assert_eq!(
        find("plain.fbx")["downloads"][0]["dependencies"],
        serde_json::json!(["unverified-companions"])
    );
    assert!(
        find("plain.obj")["downloads"][0]
            .get("dependencies")
            .is_none()
    );
    assert_eq!(
        find("broken.obj")["downloads"][0]["dependencies"],
        serde_json::json!(["unverified-companions"])
    );

    let file_url = format!("{}/files/{blend_id}.blend", server.origin());
    let response = client.get(&file_url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-type"],
        "application/octet-stream"
    );
    assert_eq!(
        response.headers()["content-length"],
        blend.len().to_string()
    );
    assert_eq!(response.bytes().await.unwrap().as_ref(), blend);
    let head = client.head(&file_url).send().await.unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["content-length"], blend.len().to_string());
    assert!(head.bytes().await.unwrap().is_empty());

    let created = client
        .post(format!("{}/api/v1/rescans", server.origin()))
        .bearer_auth(&secret)
        .header("Idempotency-Key", "blend-rescan")
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(created.status(), 202);
    let status_url = created.json::<serde_json::Value>().await.unwrap()["statusUrl"]
        .as_str()
        .unwrap()
        .to_owned();
    loop {
        let status: serde_json::Value = client
            .get(format!("{}{}", server.origin(), status_url))
            .bearer_auth(&secret)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if status["status"] == "succeeded" {
            break;
        }
        assert_ne!(status["status"], "failed");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(
        std::fs::read(root.join("models/scene.blend")).unwrap(),
        blend
    );
    assert!(!root.join("models/scene.fbx").exists());
    let after_rescan: serde_json::Value = client
        .get(format!("{}/api/v1/assets/{blend_id}", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after_rescan["id"], blend_id.as_str());
    assert_eq!(after_rescan["available"], true);
    assert_eq!(
        std::fs::read(root.join("models/scene.blend")).unwrap(),
        blend
    );
    assert_eq!(
        client
            .get(&file_url)
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap()
            .as_ref(),
        blend
    );
    server.stop().await;

    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    assert_eq!(
        std::fs::read(root.join("models/scene.blend")).unwrap(),
        blend
    );
    assert!(!root.join("models/scene.fbx").exists());
    let response = client
        .get(format!("{}/files/{blend_id}.blend", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.bytes().await.unwrap().as_ref(), blend);
    let catalog: serde_json::Value = client
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let blend_catalog = catalog["assets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|asset| asset["name"] == "scene.blend")
        .unwrap();
    assert!(blend_catalog["downloads"][0].get("dependencies").is_none());
    server.stop().await;
}
