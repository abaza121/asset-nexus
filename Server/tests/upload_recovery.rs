use asset_nexus_server::{
    http::RunningServer,
    library,
    receipts::{self, Claim},
    storage::{Store, create_token, digest},
    uploads::CompanionEntry,
};
use reqwest::multipart::{Form, Part};
use rusqlite::params;
use serde_json::{Value, json};
use std::path::Path;

async fn upload_existing(server: &RunningServer, secret: &str) -> Value {
    reqwest::Client::new()
        .post(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(secret)
        .header("Idempotency-Key", "existing")
        .multipart(Form::new().part(
            "file",
            Part::bytes(b"existing bytes".to_vec()).file_name("existing.obj"),
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

fn stage_files(root: &Path) -> Vec<String> {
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

#[tokio::test]
async fn staged_and_published_uploads_reconcile_once_without_touching_unrelated_files() {
    for published in [false, true] {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("root");
        std::fs::create_dir_all(root.join("uploads")).unwrap();
        let state = t.path().join("state");
        let store = Store::open(&state).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let bytes = b"v 0 0 0";
        let revision = digest(bytes);
        let payload = json!({"name":"fixture.obj","extension":"obj","revision":revision,"sizeBytes":bytes.len()});
        assert!(matches!(
            receipts::claim(&store, "fixture", "POST /api/v1/assets", "intent", &payload).unwrap(),
            Claim::New
        ));
        store.connect().unwrap().execute("INSERT INTO uploads VALUES (?1,'fixture','POST /api/v1/assets','intent','fixture.obj','obj',?2,?3,'staged')",params![id,revision,bytes.len() as i64]).unwrap();
        let temporary = root.join("uploads").join(format!(".stage-{id}"));
        let final_path = root.join("uploads").join(format!("{id}.obj"));
        std::fs::write(&temporary, bytes).unwrap();
        if published {
            std::fs::hard_link(&temporary, &final_path).unwrap();
        }
        std::fs::write(root.join("uploads/.unrelated"), b"preserve").unwrap();
        let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
        server.stop().await;
        let asset = library::get(&store, &id).unwrap().unwrap();
        assert_eq!(asset.revision, revision);
        assert!(!temporary.exists());
        assert_eq!(std::fs::read(&final_path).unwrap(), bytes);
        assert_eq!(
            std::fs::read(root.join("uploads/.unrelated")).unwrap(),
            b"preserve"
        );
        assert!(stage_files(&root).is_empty());
        let page = library::list(&store, "", None, 1, 100).unwrap();
        assert_eq!(page.total_items, 1);
        assert_eq!(page.generation, 2);
        match receipts::claim(&store, "fixture", "POST /api/v1/assets", "intent", &payload).unwrap()
        {
            Claim::Replay(status, body) => {
                assert_eq!(status, 201);
                assert_eq!(body["id"], id);
            }
            _ => panic!("recovery must finalize receipt"),
        }
        let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
        server.stop().await;
        let page = library::list(&store, "", None, 1, 100).unwrap();
        assert_eq!(page.total_items, 1);
        assert_eq!(page.generation, 3);
        assert_eq!(std::fs::read(&final_path).unwrap(), bytes);
        match receipts::claim(&store, "fixture", "POST /api/v1/assets", "intent", &payload).unwrap()
        {
            Claim::Replay(status, body) => {
                assert_eq!(status, 201);
                assert_eq!(body["id"], id);
            }
            _ => panic!("second restart must not publish again"),
        }
    }
}

#[tokio::test]
async fn receiving_done_unrecorded_and_corrupt_states_preserve_evidence() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let token_path = t.path().join("admin");
    create_token(&state, "admin", &token_path).unwrap();
    let secret = std::fs::read_to_string(&token_path).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let first = upload_existing(&server, &secret).await;
    let existing_id = first["id"].as_str().unwrap().to_owned();
    let existing_revision = first["revision"].as_str().unwrap().to_owned();
    server.stop().await;
    let store = Store::open(&state).unwrap();
    let principal: String = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT id FROM tokens WHERE role='admin' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let receiving_id = uuid::Uuid::new_v4().to_string();
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,?2,'POST /api/v1/assets','partial','partial.obj','obj',NULL,NULL,'receiving')",
            params![receiving_id, principal],
        )
        .unwrap();
    let receiving_temp = root.join("uploads").join(format!(".stage-{receiving_id}"));
    std::fs::write(&receiving_temp, b"partial").unwrap();
    let final_path = root.join("uploads").join(format!("{existing_id}.obj"));
    let done_temp = root.join("uploads").join(format!(".stage-{existing_id}"));
    std::fs::copy(&final_path, &done_temp).unwrap();
    std::fs::write(root.join("uploads/.stage-unrecorded"), b"preserve").unwrap();
    std::fs::write(root.join("uploads/.unrelated"), b"preserve").unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    assert!(!receiving_temp.exists());
    assert!(!done_temp.exists());
    let receiving_stage: String = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT stage FROM uploads WHERE id=?1",
            [&receiving_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(receiving_stage, "failed");
    assert_eq!(
        std::fs::read(root.join("uploads/.stage-unrecorded")).unwrap(),
        b"preserve"
    );
    assert_eq!(
        std::fs::read(root.join("uploads/.unrelated")).unwrap(),
        b"preserve"
    );
    assert_eq!(std::fs::read(&final_path).unwrap(), b"existing bytes");
    let page = library::list(&store, "", None, 1, 100).unwrap();
    assert_eq!(page.total_items, 1);
    assert_eq!(page.items[0].id, existing_id);
    let existing_payload = json!({"name":"existing.obj","extension":"obj","revision":existing_revision,"sizeBytes":b"existing bytes".len()});
    match receipts::claim(
        &store,
        &principal,
        "POST /api/v1/assets",
        "existing",
        &existing_payload,
    )
    .unwrap()
    {
        Claim::Replay(201, body) => assert_eq!(body["id"], existing_id),
        _ => panic!("existing receipt must replay"),
    }

    // An uncertain staged publication refuses startup and preserves files, assets and receipts.
    let bad_id = uuid::Uuid::new_v4().to_string();
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,?2,'POST /api/v1/assets','bad','bad.obj','obj','wrong',5,'staged')",
            params![bad_id, principal],
        )
        .unwrap();
    let bad_temp = root.join("uploads").join(format!(".stage-{bad_id}"));
    std::fs::write(&bad_temp, b"private").unwrap();
    assert!(RunningServer::start(&root, &state, 0, None).await.is_err());
    assert_eq!(std::fs::read(&bad_temp).unwrap(), b"private");
    assert_eq!(std::fs::read(&final_path).unwrap(), b"existing bytes");
    assert_eq!(
        std::fs::read(root.join("uploads/.stage-unrecorded")).unwrap(),
        b"preserve"
    );
    assert_eq!(
        std::fs::read(root.join("uploads/.unrelated")).unwrap(),
        b"preserve"
    );
    assert_eq!(
        library::list(&store, "", None, 1, 100).unwrap().total_items,
        1
    );
    assert!(library::get(&store, &bad_id).unwrap().is_none());
    let bad_stage: String = store
        .connect()
        .unwrap()
        .query_row("SELECT stage FROM uploads WHERE id=?1", [&bad_id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(bad_stage, "staged");
    match receipts::claim(
        &store,
        &principal,
        "POST /api/v1/assets",
        "existing",
        &existing_payload,
    )
    .unwrap()
    {
        Claim::Replay(201, body) => assert_eq!(body["id"], existing_id),
        _ => panic!("existing receipt must survive corrupt recovery"),
    }
}

#[tokio::test]
async fn invalid_durable_upload_identifier_refuses_startup_without_touching_files() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir_all(root.join("uploads")).unwrap();
    let state = t.path().join("state");
    let store = Store::open(&state).unwrap();
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES ('not-a-uuid','fixture','POST /api/v1/assets','intent','fixture.obj','obj','rev',3,'receiving')",
            [],
        )
        .unwrap();
    let temp = root.join("uploads/.stage-not-a-uuid");
    std::fs::write(&temp, b"private").unwrap();
    assert!(RunningServer::start(&root, &state, 0, None).await.is_err());
    assert_eq!(std::fs::read(&temp).unwrap(), b"private");
    assert_eq!(stage_files(&root), vec![".stage-not-a-uuid"]);
    assert_eq!(
        library::list(&store, "", None, 1, 100).unwrap().total_items,
        0
    );
}

#[tokio::test]
async fn pending_receipts_become_visible_uncertainty_without_repeating_side_effects() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir_all(root.join("uploads")).unwrap();
    let state = t.path().join("state");
    let token_path = t.path().join("admin");
    create_token(&state, "admin", &token_path).unwrap();
    let store = Store::open(&state).unwrap();
    let principal: String = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT id FROM tokens WHERE role='admin' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let payload = json!({"name":"lost.obj","extension":"obj","revision":digest(b"lost bytes"),"sizeBytes":10});
    let request_hash = digest(serde_json::to_string(&payload).unwrap().as_bytes());
    let receiving_id = uuid::Uuid::new_v4().to_string();
    {
        let db = store.connect().unwrap();
        for key in ["unknown", "receiving-key"] {
            db.execute(
                "INSERT INTO receipts(principal,route,key,request_hash) VALUES (?1,'POST /api/v1/assets',?2,?3)",
                params![principal, key, request_hash],
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO uploads VALUES (?1,?2,'POST /api/v1/assets','receiving-key','lost.obj','obj',?3,10,'receiving')",
            params![receiving_id, principal, digest(b"lost bytes")],
        )
        .unwrap();
    }
    let temp = root.join("uploads").join(format!(".stage-{receiving_id}"));
    std::fs::write(&temp, b"partial").unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    assert!(!temp.exists());
    let db = store.connect().unwrap();
    let mut outcomes = std::collections::BTreeMap::new();
    for key in ["unknown", "receiving-key"] {
        let (status, outcome): (i64, String) = db
            .query_row(
                "SELECT status,outcome FROM receipts WHERE principal=?1 AND route='POST /api/v1/assets' AND key=?2",
                params![principal, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, 500);
        let parsed: Value = serde_json::from_str(&outcome).unwrap();
        assert_eq!(parsed["error"]["code"], "INTERNAL_ERROR");
        assert!(
            parsed["error"]["message"]
                .as_str()
                .unwrap()
                .contains("interrupted")
        );
        assert!(parsed["error"]["requestId"].is_string());
        outcomes.insert(key, (outcome, parsed["error"]["requestId"].clone()));
        match receipts::claim(&store, &principal, "POST /api/v1/assets", key, &payload).unwrap() {
            Claim::Replay(500, body) => {
                assert_eq!(body["error"]["requestId"], parsed["error"]["requestId"]);
            }
            _ => panic!("interrupted receipt must replay visibly"),
        }
    }
    assert_ne!(
        outcomes["unknown"].1, outcomes["receiving-key"].1,
        "each interrupted receipt must keep its own request id"
    );
    let receiving_stage: String = db
        .query_row(
            "SELECT stage FROM uploads WHERE id=?1",
            [&receiving_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(receiving_stage, "failed");
    drop(db);
    assert_eq!(
        library::list(&store, "", None, 1, 100).unwrap().total_items,
        0
    );
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    let db = store.connect().unwrap();
    for key in ["unknown", "receiving-key"] {
        let outcome: String = db
            .query_row(
                "SELECT outcome FROM receipts WHERE principal=?1 AND route='POST /api/v1/assets' AND key=?2",
                params![principal, key],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(outcome, outcomes[key].0);
    }
}

#[tokio::test]
async fn staged_bundle_publishes_on_startup_with_companions_and_replays_receipt() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir_all(root.join("uploads")).unwrap();
    let state = t.path().join("state");
    let store = Store::open(&state).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let primary = b"staged-fbx-primary";
    let revision = digest(primary);
    let wood = b"staged-wood-texture";
    let companions = vec![CompanionEntry {
        path: "textures/wood.png".to_owned(),
        size_bytes: wood.len() as u64,
        revision: digest(wood),
    }];
    let payload = json!({
        "name": "model.fbx",
        "extension": "fbx",
        "revision": revision,
        "sizeBytes": primary.len(),
        "companions": companions.clone(),
    });
    assert!(matches!(
        receipts::claim(
            &store,
            "fixture",
            "POST /api/v1/assets",
            "bundle-intent",
            &payload,
        )
        .unwrap(),
        Claim::New
    ));
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,'fixture','POST /api/v1/assets','bundle-intent','model.fbx','fbx',?2,?3,'staged')",
            params![id, revision, primary.len() as i64],
        )
        .unwrap();
    let temporary = root.join("uploads").join(format!(".stage-{id}"));
    std::fs::write(&temporary, primary).unwrap();
    let manifest = root.join("uploads").join(format!(".stage-{id}.json"));
    std::fs::write(&manifest, serde_json::to_vec(&companions).unwrap()).unwrap();
    let staged_companions = root.join("uploads").join(format!(".stage-{id}.companions"));
    std::fs::create_dir_all(staged_companions.join("textures")).unwrap();
    std::fs::write(staged_companions.join("textures/wood.png"), wood).unwrap();
    std::fs::write(root.join("uploads/.unrelated"), b"preserve").unwrap();

    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    let asset = library::get(&store, &id).unwrap().unwrap();
    assert_eq!(asset.relative_path, format!("uploads/{id}.fbx"));
    assert_eq!(asset.extension, "fbx");
    assert_eq!(asset.revision, revision);
    assert_eq!(asset.size_bytes, primary.len() as u64);
    assert!(asset.available);
    assert_eq!(
        std::fs::read(root.join("uploads").join(format!("{id}.fbx"))).unwrap(),
        primary
    );
    let hidden = root
        .join("uploads/.companions")
        .join(&id)
        .join("textures/wood.png");
    assert_eq!(std::fs::read(&hidden).unwrap(), wood);
    assert!(stage_files(&root).is_empty(), "{:?}", stage_files(&root));
    let stored: (String, i64, String) = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT relative_path,size_bytes,revision FROM asset_companions WHERE asset_id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        stored,
        (
            "textures/wood.png".to_owned(),
            wood.len() as i64,
            digest(wood),
        )
    );
    assert_eq!(
        std::fs::read(root.join("uploads/.unrelated")).unwrap(),
        b"preserve"
    );
    match receipts::claim(
        &store,
        "fixture",
        "POST /api/v1/assets",
        "bundle-intent",
        &payload,
    )
    .unwrap()
    {
        Claim::Replay(status, body) => {
            assert_eq!(status, 201);
            assert_eq!(body["id"], id);
        }
        _ => panic!("recovered bundle receipt must replay"),
    }
    let page = library::list(&store, "", None, 1, 100).unwrap();
    assert_eq!(page.total_items, 1);
    assert_eq!(page.items[0].id, id);

    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    let page = library::list(&store, "", None, 1, 100).unwrap();
    assert_eq!(page.total_items, 1);
    assert_eq!(page.items[0].id, id);
    assert_eq!(std::fs::read(&hidden).unwrap(), wood);
    assert!(stage_files(&root).is_empty(), "{:?}", stage_files(&root));
}

#[tokio::test]
async fn receiving_and_done_recovery_cleans_staged_companion_artifacts() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let token_path = t.path().join("admin");
    create_token(&state, "admin", &token_path).unwrap();
    let secret = std::fs::read_to_string(&token_path).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let wood = b"done-wood-texture";
    let response = reqwest::Client::new()
        .post(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .header("Idempotency-Key", "done-bundle")
        .multipart(
            Form::new()
                .part(
                    "file",
                    Part::bytes(b"done-fbx-primary".to_vec()).file_name("model.fbx".to_owned()),
                )
                .part(
                    "companion",
                    Part::bytes(wood.to_vec()).file_name("textures/wood.png".to_owned()),
                ),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 201);
    let done_asset: Value = response.json().await.unwrap();
    let done_id = done_asset["id"].as_str().unwrap().to_owned();
    server.stop().await;
    let final_path = root.join("uploads").join(format!("{done_id}.fbx"));
    let done_temp = root.join("uploads").join(format!(".stage-{done_id}"));
    std::fs::copy(&final_path, &done_temp).unwrap();
    let hidden = root
        .join("uploads/.companions")
        .join(&done_id)
        .join("textures/wood.png");
    let manifest = root.join("uploads").join(format!(".stage-{done_id}.json"));
    let entries = vec![CompanionEntry {
        path: "textures/wood.png".to_owned(),
        size_bytes: wood.len() as u64,
        revision: digest(wood),
    }];
    std::fs::write(&manifest, serde_json::to_vec(&entries).unwrap()).unwrap();
    let staged_companions = root
        .join("uploads")
        .join(format!(".stage-{done_id}.companions"));
    std::fs::create_dir_all(staged_companions.join("textures")).unwrap();
    std::fs::write(staged_companions.join("textures/wood.png"), wood).unwrap();

    let store = Store::open(&state).unwrap();
    let receiving_id = uuid::Uuid::new_v4().to_string();
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,'fixture','POST /api/v1/assets','receiving-bundle','partial.fbx','fbx',NULL,NULL,'receiving')",
            params![receiving_id],
        )
        .unwrap();
    let receiving_temp = root.join("uploads").join(format!(".stage-{receiving_id}"));
    std::fs::write(&receiving_temp, b"partial").unwrap();
    let receiving_manifest = root
        .join("uploads")
        .join(format!(".stage-{receiving_id}.json"));
    std::fs::write(&receiving_manifest, b"[]").unwrap();
    let receiving_dir = root
        .join("uploads")
        .join(format!(".stage-{receiving_id}.companions"));
    std::fs::create_dir_all(receiving_dir.join("textures")).unwrap();
    std::fs::write(receiving_dir.join("textures/partial.png"), b"partial").unwrap();

    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    assert!(!done_temp.exists());
    assert!(!manifest.exists());
    assert!(!staged_companions.exists());
    assert!(!receiving_temp.exists());
    assert!(!receiving_manifest.exists());
    assert!(!receiving_dir.exists());
    assert!(stage_files(&root).is_empty(), "{:?}", stage_files(&root));
    assert_eq!(std::fs::read(&final_path).unwrap(), b"done-fbx-primary");
    assert_eq!(std::fs::read(&hidden).unwrap(), wood);
    assert!(library::get(&store, &done_id).unwrap().is_some());
    assert!(library::get(&store, &receiving_id).unwrap().is_none());
    let receiving_stage: String = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT stage FROM uploads WHERE id=?1",
            [&receiving_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(receiving_stage, "failed");
    let companion_rows: i64 = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM asset_companions WHERE asset_id=?1",
            [&done_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(companion_rows, 1);
}

#[tokio::test]
async fn corrupt_staged_companion_refuses_startup_without_partial_asset() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir_all(root.join("uploads")).unwrap();
    let state = t.path().join("state");
    let store = Store::open(&state).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let primary = b"staged-good-primary";
    let revision = digest(primary);
    let expected_wood = b"good-wood!";
    let corrupt_wood = b"bad-wood!!";
    assert_eq!(expected_wood.len(), corrupt_wood.len());
    let companions = vec![CompanionEntry {
        path: "textures/wood.png".to_owned(),
        size_bytes: expected_wood.len() as u64,
        revision: digest(expected_wood),
    }];
    let payload = json!({
        "name": "model.fbx",
        "extension": "fbx",
        "revision": revision,
        "sizeBytes": primary.len(),
        "companions": companions.clone(),
    });
    assert!(matches!(
        receipts::claim(
            &store,
            "fixture",
            "POST /api/v1/assets",
            "corrupt-bundle",
            &payload,
        )
        .unwrap(),
        Claim::New
    ));
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,'fixture','POST /api/v1/assets','corrupt-bundle','model.fbx','fbx',?2,?3,'staged')",
            params![id, revision, primary.len() as i64],
        )
        .unwrap();
    let temporary = root.join("uploads").join(format!(".stage-{id}"));
    std::fs::write(&temporary, primary).unwrap();
    let manifest = root.join("uploads").join(format!(".stage-{id}.json"));
    std::fs::write(&manifest, serde_json::to_vec(&companions).unwrap()).unwrap();
    let staged_companions = root.join("uploads").join(format!(".stage-{id}.companions"));
    std::fs::create_dir_all(staged_companions.join("textures")).unwrap();
    let staged_wood = staged_companions.join("textures/wood.png");
    std::fs::write(&staged_wood, corrupt_wood).unwrap();

    assert!(RunningServer::start(&root, &state, 0, None).await.is_err());
    assert!(library::get(&store, &id).unwrap().is_none());
    assert_eq!(
        library::list(&store, "", None, 1, 100).unwrap().total_items,
        0
    );
    let stage: String = store
        .connect()
        .unwrap()
        .query_row("SELECT stage FROM uploads WHERE id=?1", [&id], |r| r.get(0))
        .unwrap();
    assert_eq!(stage, "staged");
    assert_eq!(std::fs::read(&temporary).unwrap(), primary);
    assert_eq!(
        std::fs::read(&manifest).unwrap(),
        serde_json::to_vec(&companions).unwrap()
    );
    assert_eq!(std::fs::read(&staged_wood).unwrap(), corrupt_wood);
    let final_primary = root.join("uploads").join(format!("{id}.fbx"));
    assert!(!final_primary.exists());
    let final_companion = root
        .join("uploads/.companions")
        .join(&id)
        .join("textures/wood.png");
    assert!(!final_companion.exists());
    let uploaded_count: i64 = store
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM uploads WHERE stage='done'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(uploaded_count, 0);
}

#[tokio::test]
async fn staged_blend_bundle_recovers_original_bytes_and_rejects_mtl_companions() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir_all(root.join("uploads")).unwrap();
    let state = t.path().join("state");
    let store = Store::open(&state).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let primary = b"BLENDER-v300-recovered-original";
    let revision = digest(primary);
    let base = b"recovered-png-base";
    let companions = vec![CompanionEntry {
        path: "textures/base.png".to_owned(),
        size_bytes: base.len() as u64,
        revision: digest(base),
    }];
    let payload = json!({
        "name": "scene.blend",
        "extension": "blend",
        "revision": revision,
        "sizeBytes": primary.len(),
        "companions": companions.clone(),
    });
    assert!(matches!(
        receipts::claim(
            &store,
            "fixture",
            "POST /api/v1/assets",
            "blend-bundle-intent",
            &payload,
        )
        .unwrap(),
        Claim::New
    ));
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,'fixture','POST /api/v1/assets','blend-bundle-intent','scene.blend','blend',?2,?3,'staged')",
            params![id, revision, primary.len() as i64],
        )
        .unwrap();
    let temporary = root.join("uploads").join(format!(".stage-{id}"));
    std::fs::write(&temporary, primary).unwrap();
    let manifest = root.join("uploads").join(format!(".stage-{id}.json"));
    std::fs::write(&manifest, serde_json::to_vec(&companions).unwrap()).unwrap();
    let staged_companions = root.join("uploads").join(format!(".stage-{id}.companions"));
    std::fs::create_dir_all(staged_companions.join("textures")).unwrap();
    std::fs::write(staged_companions.join("textures/base.png"), base).unwrap();

    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    let asset = library::get(&store, &id).unwrap().unwrap();
    assert_eq!(asset.relative_path, format!("uploads/{id}.blend"));
    assert_eq!(asset.extension, "blend");
    assert_eq!(asset.asset_type, "model");
    assert_eq!(asset.revision, revision);
    assert_eq!(
        std::fs::read(root.join("uploads").join(format!("{id}.blend"))).unwrap(),
        primary
    );
    assert_eq!(
        std::fs::read(
            root.join("uploads/.companions")
                .join(&id)
                .join("textures/base.png")
        )
        .unwrap(),
        base
    );
    assert!(stage_files(&root).is_empty(), "{:?}", stage_files(&root));
    match receipts::claim(
        &store,
        "fixture",
        "POST /api/v1/assets",
        "blend-bundle-intent",
        &payload,
    )
    .unwrap()
    {
        Claim::Replay(status, body) => {
            assert_eq!(status, 201);
            assert_eq!(body["id"], id);
        }
        _ => panic!("recovered blend bundle receipt must replay"),
    }

    let bad_id = uuid::Uuid::new_v4().to_string();
    let bad_bytes = b"BLENDER-v300-tampered-mtl";
    let bad_revision = digest(bad_bytes);
    let material = b"newmtl x\n";
    let bad_companions = vec![CompanionEntry {
        path: "materials/basic.mtl".to_owned(),
        size_bytes: material.len() as u64,
        revision: digest(material),
    }];
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO uploads VALUES (?1,'fixture','POST /api/v1/assets','bad-blend','scene2.blend','blend',?2,?3,'staged')",
            params![bad_id, bad_revision, bad_bytes.len() as i64],
        )
        .unwrap();
    let bad_temp = root.join("uploads").join(format!(".stage-{bad_id}"));
    std::fs::write(&bad_temp, bad_bytes).unwrap();
    let bad_manifest = root.join("uploads").join(format!(".stage-{bad_id}.json"));
    std::fs::write(&bad_manifest, serde_json::to_vec(&bad_companions).unwrap()).unwrap();
    let bad_stage_companions = root
        .join("uploads")
        .join(format!(".stage-{bad_id}.companions"));
    std::fs::create_dir_all(bad_stage_companions.join("materials")).unwrap();
    std::fs::write(bad_stage_companions.join("materials/basic.mtl"), material).unwrap();
    assert!(RunningServer::start(&root, &state, 0, None).await.is_err());
    assert_eq!(std::fs::read(&bad_temp).unwrap(), bad_bytes);
    assert_eq!(
        std::fs::read(root.join("uploads").join(format!("{id}.blend"))).unwrap(),
        primary
    );
    assert!(library::get(&store, &bad_id).unwrap().is_none());
}
