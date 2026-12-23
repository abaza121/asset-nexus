use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token},
};
use rusqlite::params;
use serde_json::json;
#[tokio::test]
async fn suggestions_are_pending_scoped_deduplicated_and_require_matching_evidence() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    let mut principals = Vec::new();
    for role in ["admin", "agent", "agent"] {
        let file = t.path().join(uuid::Uuid::new_v4().to_string());
        principals.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let asset = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let capture = uuid::Uuid::new_v4().to_string();
    // Synthetic durable capture record tests validation only; real browser evidence is covered by integration journeys.
    store.connect().unwrap().execute("INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded','fixture')",params![capture,asset.id,asset.revision,principals[1]]).unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/assets/{}/suggestions", server.origin(), asset.id);
    let body = json!({"assetRevision":asset.revision,"expectedAnnotationVersion":0,"captureIds":[capture],"model":"supplied-tags fixture; no inference","tags":["draft-only"],"description":"pending suggestion","confidence":0.5});
    let post = |actor: usize, key: &str, payload: serde_json::Value| {
        c.post(&url)
            .bearer_auth(&tokens[actor])
            .header("Idempotency-Key", key)
            .json(&payload)
    };
    assert_eq!(
        post(0, "admin-denied", body.clone())
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let r = post(1, "intent", body.clone()).send().await.unwrap();
    assert_eq!(r.status(), 201);
    let saved: serde_json::Value = r.json().await.unwrap();
    assert_eq!(saved["status"], "pending");
    assert_eq!(saved["agent"], principals[1]);
    assert_eq!(
        post(1, "intent", body.clone())
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap(),
        saved
    );
    let id = saved["id"].as_str().unwrap();
    assert_eq!(
        c.get(format!("{}/api/v1/suggestions/{id}", server.origin()))
            .bearer_auth(&tokens[2])
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    let annotation: serde_json::Value = c
        .get(format!(
            "{}/api/v1/assets/{}/annotations",
            server.origin(),
            asset.id
        ))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(annotation["version"], 0);
    assert_eq!(annotation["tags"], json!([]));
    for (key, value) in [
        ("missing-evidence", json!([])),
        (
            "foreign-evidence",
            json!([uuid::Uuid::new_v4().to_string()]),
        ),
    ] {
        let mut invalid = body.clone();
        invalid["captureIds"] = value;
        assert_eq!(post(1, key, invalid).send().await.unwrap().status(), 422);
    }
    let mut spoof = body.clone();
    spoof["agent"] = json!(principals[0]);
    assert_eq!(post(1, "spoof", spoof).send().await.unwrap().status(), 422);
    let list: serde_json::Value = c
        .get(format!("{}/api/v1/suggestions", server.origin()))
        .bearer_auth(&tokens[2])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list["totalItems"], 0);
    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let result: serde_json::Value = c
        .get(format!("{}/api/v1/suggestions/{id}", server.origin()))
        .bearer_auth(&tokens[1])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(result["status"], "pending");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn suggestion_schema_evidence_versions_and_concurrent_receipt_replay_are_strict() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("b.obj"), b"v 0 0 1").unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    let mut principals = Vec::new();
    for role in ["admin", "agent", "agent"] {
        let file = t.path().join(uuid::Uuid::new_v4().to_string());
        principals.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let assets = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items;
    let asset_a = assets
        .iter()
        .find(|asset| asset.relative_path == "a.obj")
        .unwrap()
        .clone();
    let asset_b = assets
        .iter()
        .find(|asset| asset.relative_path == "b.obj")
        .unwrap()
        .clone();
    let good_one = uuid::Uuid::new_v4().to_string();
    let good_two = uuid::Uuid::new_v4().to_string();
    let stale = uuid::Uuid::new_v4().to_string();
    let failed = uuid::Uuid::new_v4().to_string();
    let queued = uuid::Uuid::new_v4().to_string();
    let foreign = uuid::Uuid::new_v4().to_string();
    let insert = |id: &str, asset_id: &str, revision: &str, status: &str| {
        store
            .connect()
            .unwrap()
            .execute(
                "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) \
                 VALUES (?1,?2,?3,'model-v1',?4,?5,'fixture')",
                params![id, asset_id, revision, principals[1], status],
            )
            .unwrap();
    };
    insert(&good_one, &asset_a.id, &asset_a.revision, "succeeded");
    insert(&good_two, &asset_a.id, &asset_a.revision, "succeeded");
    insert(&stale, &asset_a.id, &"0".repeat(64), "succeeded");
    insert(&failed, &asset_a.id, &asset_a.revision, "failed");
    insert(&queued, &asset_a.id, &asset_a.revision, "queued");
    insert(&foreign, &asset_b.id, &asset_b.revision, "succeeded");
    let c = reqwest::Client::new();
    let url = format!(
        "{}/api/v1/assets/{}/suggestions",
        server.origin(),
        asset_a.id
    );
    let post = |actor: usize, key: &str, payload: serde_json::Value| {
        c.post(&url)
            .bearer_auth(&tokens[actor])
            .header("Idempotency-Key", key)
            .json(&payload)
    };
    let valid = json!({
        "assetRevision": asset_a.revision,
        "expectedAnnotationVersion": 0,
        "captureIds": [good_one],
        "model": "supplied-tags fixture; no inference",
        "tags": ["draft-only"],
        "description": "pending suggestion",
        "confidence": 0.5
    });
    let mut cases: Vec<(String, serde_json::Value, u16)> = Vec::new();
    let mut add = |name: &str, body: serde_json::Value, expected: u16| {
        cases.push((name.to_owned(), body, expected));
    };
    let mut body = valid.clone();
    body["actor"] = json!(principals[0]);
    add("spoof-actor", body, 422);
    let mut body = valid.clone();
    body["status"] = json!("accepted");
    add("unknown-field", body, 422);
    let mut body = valid.clone();
    body.as_object_mut().unwrap().remove("captureIds");
    add("missing-captures", body, 422);
    let mut body = valid.clone();
    body["captureIds"] = json!([]);
    add("empty-captures", body, 422);
    let mut body = valid.clone();
    body["captureIds"] = json!([good_one, good_one]);
    add("duplicate-captures", body, 422);
    let mut body = valid.clone();
    body["captureIds"] = json!(vec![good_one.clone(); 9]);
    add("too-many-captures", body, 422);
    let mut body = valid.clone();
    body["captureIds"] = json!([uuid::Uuid::new_v4().to_string()]);
    add("missing-evidence", body, 422);
    for (name, capture) in [
        ("stale-capture", &stale),
        ("failed-capture", &failed),
        ("queued-capture", &queued),
        ("foreign-capture", &foreign),
    ] {
        let mut body = valid.clone();
        body["captureIds"] = json!([capture]);
        add(name, body, 422);
    }
    let mut body = valid.clone();
    body["assetRevision"] = json!("0".repeat(64));
    add("wrong-revision", body, 409);
    let mut body = valid.clone();
    body["expectedAnnotationVersion"] = json!(1);
    add("wrong-version", body, 409);
    let mut body = valid.clone();
    body["expectedAnnotationVersion"] = json!(-1);
    add("negative-version", body, 422);
    for (name, model) in [
        ("empty-model", json!("")),
        ("blank-model", json!("   ")),
        ("long-model", json!("m".repeat(129))),
        ("control-model", json!("bad\nmodel")),
    ] {
        let mut body = valid.clone();
        body["model"] = model;
        add(name, body, 422);
    }
    let mut body = valid.clone();
    body.as_object_mut().unwrap().remove("model");
    add("missing-model", body, 422);
    for (name, confidence) in [
        ("negative-confidence", json!(-0.01)),
        ("high-confidence", json!(1.01)),
        ("string-confidence", json!("high")),
    ] {
        let mut body = valid.clone();
        body["confidence"] = confidence;
        add(name, body, 422);
    }
    for (name, tags) in [
        ("empty-tag", json!([""])),
        ("blank-tag", json!(["   "])),
        ("long-tag", json!(["x".repeat(65)])),
        (
            "many-tags",
            json!((0..33).map(|index| format!("t{index}")).collect::<Vec<_>>()),
        ),
        ("null-tags", json!(null)),
    ] {
        let mut body = valid.clone();
        body["tags"] = tags;
        add(name, body, 422);
    }
    let mut body = valid.clone();
    body["description"] = json!("bad\u{0000}text");
    add("control-description", body, 422);
    let mut body = valid.clone();
    body["description"] = json!("x".repeat(4001));
    add("long-description", body, 422);
    for (index, (name, body, expected)) in cases.into_iter().enumerate() {
        let response = post(1, &format!("invalid-{index}-{name}"), body)
            .send()
            .await
            .unwrap();
        let status = response.status().as_u16();
        let error: serde_json::Value = response.json().await.unwrap();
        assert_eq!(status, expected, "{name}");
        assert_eq!(
            error["error"]["code"],
            if expected == 409 {
                "REVISION_CONFLICT"
            } else {
                "VALIDATION_ERROR"
            },
            "{name}"
        );
    }
    let db = store.connect().unwrap();
    let suggestion_count: i64 = db
        .query_row("SELECT count(*) FROM suggestions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(suggestion_count, 0);
    let annotation: serde_json::Value = c
        .get(format!(
            "{}/api/v1/assets/{}/annotations",
            server.origin(),
            asset_a.id
        ))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(annotation["version"], 0);
    assert_eq!(annotation["tags"], json!([]));

    let mut tasks = Vec::new();
    for _ in 0..8 {
        let c = c.clone();
        let token = tokens[1].clone();
        let url = url.clone();
        let body = valid.clone();
        tasks.push(tokio::spawn(async move {
            let response = c
                .post(&url)
                .bearer_auth(&token)
                .header("Idempotency-Key", "concurrent")
                .json(&body)
                .send()
                .await
                .unwrap();
            let status = response.status().as_u16();
            let body: serde_json::Value = response.json().await.unwrap();
            (status, body)
        }));
    }
    let mut results = Vec::new();
    for task in tasks {
        results.push(task.await.unwrap());
    }
    for (status, body) in &results {
        assert_eq!(*status, 201);
        assert_eq!(body["id"], results[0].1["id"]);
        assert_eq!(body["status"], "pending");
    }
    let suggestion_id = results[0].1["id"].as_str().unwrap().to_owned();
    let db = store.connect().unwrap();
    let suggestion_count: i64 = db
        .query_row("SELECT count(*) FROM suggestions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(suggestion_count, 1);
    let capture_count: i64 = db
        .query_row("SELECT count(*) FROM suggestion_captures", [], |r| r.get(0))
        .unwrap();
    assert_eq!(capture_count, 1);
    let mut changed = valid.clone();
    changed["tags"] = json!(["changed-payload"]);
    let conflict = post(1, "concurrent", changed).send().await.unwrap();
    assert_eq!(conflict.status(), 409);
    assert_eq!(
        conflict.json::<serde_json::Value>().await.unwrap()["error"]["code"],
        "IDEMPOTENCY_CONFLICT"
    );
    let mut two = valid.clone();
    two["captureIds"] = json!([good_one, good_two]);
    let response = post(1, "two-captures", two).send().await.unwrap();
    assert_eq!(response.status(), 201);
    let response: serde_json::Value = response.json().await.unwrap();
    assert_eq!(response["captureIds"].as_array().unwrap().len(), 2);
    let catalog = c
        .get(format!("{}/catalog.json", server.origin()))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!catalog.contains("draft-only"));
    assert!(!catalog.contains("pending suggestion"));
    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let own: serde_json::Value = c
        .get(format!(
            "{}/api/v1/suggestions/{suggestion_id}",
            server.origin()
        ))
        .bearer_auth(&tokens[1])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(own["status"], "pending");
    assert_eq!(
        c.get(format!(
            "{}/api/v1/suggestions/{suggestion_id}",
            server.origin()
        ))
        .bearer_auth(&tokens[2])
        .send()
        .await
        .unwrap()
        .status(),
        404
    );
    let admin_list: serde_json::Value = c
        .get(format!("{}/api/v1/suggestions", server.origin()))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(admin_list["totalItems"], 2);
    server.stop().await;
}

#[tokio::test]
async fn old_renderer_model_capture_is_rejected_as_new_suggestion_evidence() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("picture.png"), b"not needed for model test").unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    let mut principals = Vec::new();
    for role in ["admin", "agent"] {
        let file = t.path().join(uuid::Uuid::new_v4().to_string());
        principals.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let asset = asset_nexus_server::library::list(&store, "", Some("model"), 1, 50)
        .unwrap()
        .items
        .remove(0);
    let old_id = uuid::Uuid::new_v4().to_string();
    let new_id = uuid::Uuid::new_v4().to_string();
    let insert = |id: &str, renderer: &str| {
        store
            .connect()
            .unwrap()
            .execute(
                "INSERT INTO captures(id,asset_id,revision,preset,requester,status,manifest,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded',?5,'fixture')",
                params![id, asset.id, asset.revision, principals[1], json!({"rendererVersion": renderer}).to_string()],
            )
            .unwrap();
    };
    insert(&old_id, "three-187");
    insert(&new_id, "three-187-materials-v1");
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/assets/{}/suggestions", server.origin(), asset.id);
    let body = |capture: &str| {
        json!({
            "assetRevision": asset.revision,
            "expectedAnnotationVersion": 0,
            "captureIds": [capture],
            "model": "supplied-tags; no inference",
            "tags": ["draft-only"],
            "description": "pending suggestion"
        })
    };
    let post = |key: &str, payload: serde_json::Value| {
        c.post(&url)
            .bearer_auth(&tokens[1])
            .header("Idempotency-Key", key)
            .json(&payload)
    };
    let old = post("old-renderer", body(&old_id)).send().await.unwrap();
    assert_eq!(old.status(), 422);
    let old_body: serde_json::Value = old.json().await.unwrap();
    assert_eq!(old_body["error"]["code"], "VALIDATION_ERROR");
    assert!(
        old_body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("outdated renderer")
    );
    assert!(
        store
            .connect()
            .unwrap()
            .query_row("SELECT count(*) FROM suggestions", [], |r| r
                .get::<_, i64>(0))
            .unwrap()
            == 0
    );
    assert_eq!(
        post("new-renderer", body(&new_id))
            .send()
            .await
            .unwrap()
            .status(),
        201
    );
    server.stop().await;
}
