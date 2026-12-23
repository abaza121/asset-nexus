use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token},
};
use serde_json::json;
#[tokio::test]
async fn provider_projects_only_current_reviewed_metadata_and_preserves_download_policy() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("model.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let file = t.path().join("admin");
    create_token(&state, "admin", &file).unwrap();
    let token = std::fs::read_to_string(file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/catalog.json", server.origin());
    let r = c.get(&url).send().await.unwrap();
    assert_eq!(r.status(), 200);
    let length = r.headers()["content-length"].clone();
    let catalog: serde_json::Value = r.json().await.unwrap();
    assert_eq!(catalog["schemaVersion"], 1);
    assert_eq!(
        catalog["catalogId"],
        Store::open(&state).unwrap().library_id().unwrap()
    );
    let model = &catalog["assets"][0];
    let id = model["id"].as_str().unwrap();
    assert_eq!(model["license"], "unknown");
    assert!(model["downloads"][0].get("dependencies").is_none());
    assert_eq!(model["downloads"][0]["url"], format!("files/{id}.obj"));
    assert!(model.get("sourceUrl").is_none());
    assert_eq!(model["tags"], json!([]));
    let head = c.head(&url).send().await.unwrap();
    assert_eq!(head.headers()["content-length"], length);
    assert!(head.bytes().await.unwrap().is_empty());
    let assets: serde_json::Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let a = &assets["items"][0];
    let response=c.patch(format!("{}/api/v1/assets/{id}/annotations",server.origin())).bearer_auth(&token).header("Idempotency-Key","human").json(&json!({"assetRevision":a["revision"],"expectedVersion":0,"tags":["reviewed-search"],"description":"human"})).send().await.unwrap();
    assert_eq!(response.status(), 200);
    let published: serde_json::Value = c.get(&url).send().await.unwrap().json().await.unwrap();
    assert_eq!(published["assets"][0]["tags"], json!(["reviewed-search"]));
    let result: serde_json::Value = c
        .get(format!(
            "{}/api/v1/assets?q=reviewed-search",
            server.origin()
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(result["totalItems"], 1);
    std::fs::write(root.join("model.obj"), b"v 1 0 0").unwrap();
    asset_nexus_server::library::scan(
        &Store::open(&state).unwrap(),
        &root,
        &tokio_util::sync::CancellationToken::new(),
    )
    .unwrap();
    let stale: serde_json::Value = c.get(&url).send().await.unwrap().json().await.unwrap();
    assert_eq!(stale["assets"][0]["tags"], json!([]));
    server.stop().await;
}

#[tokio::test]
async fn projection_emits_structured_dependencies_for_resolved_obj_and_marks_unresolved_models() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let write = |relative: &str, bytes: &[u8]| {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, bytes).unwrap();
    };
    let standalone = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    let fbx = b"binary-fbx-fixture";
    let broken = b"mtllib missing.mtl\n";
    let material =
        b"newmtl basic\nmap_Kd ../textures/wood.png\nmap_Bump -bm 1.5 ../textures/normal.jpg\n";
    let wood = b"wood-texture-bytes";
    let normal = b"normal-map-bytes";
    write("standalone.obj", standalone);
    write("triangle.fbx", fbx);
    write("broken.obj", broken);
    write(
        "models/chair.obj",
        b"mtllib materials/basic.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
    );
    write("models/materials/basic.mtl", material);
    write("models/textures/wood.png", wood);
    write("models/textures/normal.jpg", normal);
    let state = t.path().join("state");
    let admin_file = t.path().join("admin");
    create_token(&state, "admin", &admin_file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let catalog: serde_json::Value = c
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let find = |catalog: &serde_json::Value, name: &str| {
        catalog["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|asset| asset["name"] == name)
            .cloned()
            .unwrap()
    };
    let chair = find(&catalog, "chair.obj");
    let chair_id = chair["id"].as_str().unwrap();
    let dependencies = vec![
        (
            "models/materials/basic.mtl",
            material.as_slice(),
            "text/plain; charset=utf-8",
        ),
        ("models/textures/wood.png", wood.as_slice(), "image/png"),
        (
            "models/textures/normal.jpg",
            normal.as_slice(),
            "image/jpeg",
        ),
    ];
    assert_eq!(
        chair["downloads"][0]["dependencies"],
        json!(
            dependencies
                .iter()
                .map(|(path, bytes, _)| json!({
                    "path": path,
                    "url": format!("files/{chair_id}/companions/{path}"),
                    "sizeBytes": bytes.len(),
                }))
                .collect::<Vec<_>>()
        )
    );
    for (path, bytes, content_type) in dependencies {
        let response = c
            .get(format!(
                "{}/files/{chair_id}/companions/{path}",
                server.origin()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{path}");
        assert_eq!(response.headers()["content-type"], content_type, "{path}");
        assert_eq!(response.bytes().await.unwrap().as_ref(), bytes, "{path}");
    }
    assert!(
        find(&catalog, "standalone.obj")["downloads"][0]
            .get("dependencies")
            .is_none()
    );
    for name in ["triangle.fbx", "broken.obj"] {
        assert_eq!(
            find(&catalog, name)["downloads"][0]["dependencies"],
            json!(["unverified-companions"]),
            "{name}"
        );
    }
    server.stop().await;
}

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
async fn manifest_is_sorted_stable_bounded_and_excludes_private_drafts_and_unsupported_assets() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let image_bytes = png(32);
    std::fs::write(root.join("a-image.png"), &image_bytes).unwrap();
    std::fs::write(root.join("z-model.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("m-sound.wav"), b"riff").unwrap();
    std::fs::write(root.join("t-texture.tga"), b"tga").unwrap();
    std::fs::write(root.join("notes.txt"), b"ignored").unwrap();
    let state = t.path().join("state");
    let admin_file = t.path().join("admin");
    let admin_id = create_token(&state, "admin", &admin_file).unwrap();
    let admin = std::fs::read_to_string(admin_file).unwrap();
    let agent_file = t.path().join("agent");
    let agent_id = create_token(&state, "agent", &agent_file).unwrap();
    let _agent = std::fs::read_to_string(agent_file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let catalog_url = format!("{}/catalog.json", server.origin());
    let response = c.get(&catalog_url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "application/json");
    let length = response.headers()["content-length"].clone();
    let catalog: serde_json::Value = response.json().await.unwrap();
    assert_eq!(catalog["schemaVersion"], 1);
    let catalog_id = catalog["catalogId"].as_str().unwrap().to_owned();
    let assets = catalog["assets"].as_array().unwrap();
    assert_eq!(assets.len(), 4);
    let ids: Vec<String> = assets
        .iter()
        .map(|asset| asset["id"].as_str().unwrap().to_owned())
        .collect();
    let mut sorted = ids.clone();
    sorted.sort();
    assert_eq!(ids, sorted);
    let allowed = [
        "id",
        "name",
        "type",
        "license",
        "tags",
        "description",
        "downloads",
        "thumbnail",
    ];
    for asset in assets {
        for key in asset.as_object().unwrap().keys() {
            assert!(allowed.contains(&key.as_str()), "unexpected key {key}");
        }
        assert_eq!(asset["license"], "unknown");
        assert_eq!(asset["downloads"].as_array().unwrap().len(), 1);
        let extension = asset["downloads"][0]["format"].as_str().unwrap();
        assert_eq!(
            asset["downloads"][0]["url"],
            format!("files/{}.{extension}", asset["id"].as_str().unwrap())
        );
        assert!(asset["downloads"][0].get("dependencies").is_none());
        assert!(asset.get("sourceUrl").is_none());
    }
    let find = |catalog: &serde_json::Value, name: &str| {
        catalog["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|asset| asset["name"] == name)
            .cloned()
            .unwrap()
    };
    let image = find(&catalog, "a-image.png");
    let image_id = image["id"].as_str().unwrap().to_owned();
    let image_revision = asset_nexus_server::library::get(&Store::open(&state).unwrap(), &image_id)
        .unwrap()
        .unwrap()
        .revision;
    assert_eq!(image["thumbnail"], format!("files/{image_id}.png"));
    assert!(find(&catalog, "t-texture.tga").get("thumbnail").is_none());
    assert!(find(&catalog, "m-sound.wav").get("thumbnail").is_none());
    assert!(find(&catalog, "z-model.obj").get("thumbnail").is_none());
    let model_id = find(&catalog, "z-model.obj")["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let head = c.head(&catalog_url).send().await.unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["content-length"], length);
    assert_eq!(head.headers()["content-type"], "application/json");
    assert!(head.bytes().await.unwrap().is_empty());
    let download = c
        .get(format!("{}/files/{image_id}.png", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(download.status(), 200);
    assert_eq!(download.headers()["content-type"], "image/png");
    assert!(download.headers().get("location").is_none());
    assert_eq!(
        download.bytes().await.unwrap().as_ref(),
        image_bytes.as_slice()
    );

    let db = Store::open(&state).unwrap().connect().unwrap();
    for (status, tags, description) in [
        ("pending", json!(["pending-secret"]), "pending draft"),
        ("rejected", json!(["rejected-secret"]), "rejected draft"),
        (
            "accepted",
            json!(["accepted-suggestion-secret"]),
            "accepted suggestion still not human metadata",
        ),
    ] {
        let reviewer = (status != "pending").then_some(admin_id.as_str());
        let reviewed_at = (status != "pending").then_some("2026-11-15T00:00:00Z");
        db.execute(
            "INSERT INTO suggestions VALUES (?1,?2,?3,0,?4,'fixture model',?5,?6,NULL,?7,'2026-11-15T00:00:00Z',?8,?9)",
            rusqlite::params![
                uuid::Uuid::new_v4().to_string(),
                image_id,
                image_revision,
                agent_id,
                tags.to_string(),
                description,
                status,
                reviewer,
                reviewed_at
            ],
        )
        .unwrap();
    }
    let response = c
        .patch(format!(
            "{}/api/v1/assets/{image_id}/annotations",
            server.origin()
        ))
        .bearer_auth(&admin)
        .header("Idempotency-Key", "reviewed")
        .json(&json!({
            "assetRevision": image_revision,
            "expectedVersion": 0,
            "tags": ["reviewed-live"],
            "description": "human-reviewed"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let catalog_text = c
        .get(&catalog_url)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    for secret in [
        "pending-secret",
        "rejected-secret",
        "accepted-suggestion-secret",
        "pending draft",
    ] {
        assert!(!catalog_text.contains(secret), "{secret}");
    }
    let published: serde_json::Value = serde_json::from_str(&catalog_text).unwrap();
    let image = find(&published, "a-image.png");
    assert_eq!(image["tags"], json!(["reviewed-live"]));
    assert_eq!(image["description"], "human-reviewed");
    assert_eq!(image["license"], "unknown");
    let search: serde_json::Value = c
        .get(format!(
            "{}/api/v1/assets?q=pending-secret",
            server.origin()
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(search["totalItems"], 0);

    std::fs::remove_file(root.join("z-model.obj")).unwrap();
    let after_delete: serde_json::Value = c
        .get(&catalog_url)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after_delete["assets"].as_array().unwrap().len(), 3);
    asset_nexus_server::library::scan(
        &Store::open(&state).unwrap(),
        &root,
        &tokio_util::sync::CancellationToken::new(),
    )
    .unwrap();
    let after_scan: serde_json::Value = c
        .get(&catalog_url)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after_scan["assets"].as_array().unwrap().len(), 3);
    assert!(
        after_scan["assets"]
            .as_array()
            .unwrap()
            .iter()
            .all(|asset| asset["name"] != "z-model.obj")
    );
    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let restarted: serde_json::Value = c
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restarted["catalogId"], catalog_id);
    let restarted_ids: Vec<String> = restarted["assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|asset| asset["id"].as_str().unwrap().to_owned())
        .collect();
    let expected_ids: Vec<String> = ids.into_iter().filter(|id| id != &model_id).collect();
    assert_eq!(restarted_ids, expected_ids);
    let mut restarted_sorted = restarted_ids.clone();
    restarted_sorted.sort();
    assert_eq!(restarted_ids, restarted_sorted);
    let image = find(&restarted, "a-image.png");
    assert_eq!(image["tags"], json!(["reviewed-live"]));
    assert_eq!(image["description"], "human-reviewed");
    assert_eq!(image["license"], "unknown");
    server.stop().await;
}

#[tokio::test]
async fn a_library_larger_than_one_page_is_served_in_full_across_linked_pages() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    for index in 0..1300 {
        std::fs::write(
            root.join(format!("file-{index:04}.obj")),
            format!("v 0 0 {index}"),
        )
        .unwrap();
    }
    let state = t.path().join("state");
    let admin_file = t.path().join("admin");
    let admin_id = create_token(&state, "admin", &admin_file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/catalog.json", server.origin());
    let response = c.get(&url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    let catalog: serde_json::Value = response.json().await.unwrap();
    assert_eq!(catalog["assets"].as_array().unwrap().len(), 1300);
    let store = Store::open(&state).unwrap();
    let mut conn = store.connect().unwrap();
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT id,revision FROM assets")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let description = "x".repeat(4000);
    {
        let tx = conn.transaction().unwrap();
        for (id, revision) in rows {
            tx.execute(
                "INSERT INTO annotations VALUES (?1,?2,1,'[]',?3,?4,'2026-11-15T00:00:00Z')",
                rusqlite::params![id, revision, description, admin_id],
            )
            .unwrap();
        }
        tx.commit().unwrap();
    }
    let mut next = "catalog.json".to_owned();
    let mut found = Vec::new();
    let mut pages = 0;
    loop {
        let url = format!("{}/{next}", server.origin());
        let response = c.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 200);
        let length = response.headers()["content-length"].clone();
        let head = c.head(&url).send().await.unwrap();
        assert_eq!(head.headers()["content-length"], length);
        assert!(head.bytes().await.unwrap().is_empty());
        let bytes = response.bytes().await.unwrap();
        assert!(bytes.len() <= 4 * 1024 * 1024);
        let page: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        found.extend(
            page["assets"]
                .as_array()
                .unwrap()
                .iter()
                .map(|asset| asset["id"].as_str().unwrap().to_owned()),
        );
        pages += 1;
        match page.get("next") {
            Some(link) => next = link.as_str().unwrap().to_owned(),
            None => break,
        }
    }
    assert_eq!(pages, 2);
    assert_eq!(found.len(), 1300);
    assert!(found.windows(2).all(|pair| pair[0] < pair[1]));
    for invalid in ["x", "", "00000000-0000-0000-0000-00000000000A"] {
        let response = c
            .get(format!("{url}?after={invalid}"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 422, "{invalid}");
    }
    server.stop().await;
}
