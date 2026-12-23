use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token},
};
use serde_json::json;
#[tokio::test]
async fn human_annotations_are_versioned_private_reviewed_and_revision_bound() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    for role in ["admin", "agent"] {
        let file = t.path().join(role);
        create_token(&state, role, &file).unwrap();
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let assets: serde_json::Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let a = &assets["items"][0];
    let id = a["id"].as_str().unwrap();
    let url = format!("{}/api/v1/assets/{id}/annotations", server.origin());
    let initial: serde_json::Value = c
        .get(&url)
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(initial["version"], 0);
    let body = json!({"assetRevision":a["revision"],"expectedVersion":0,"tags":["  Wood ","wood","Box"],"description":"<script>data only</script>"});
    let patch = |token: &str, key: &str, payload: serde_json::Value| {
        c.patch(&url)
            .bearer_auth(token)
            .header("Idempotency-Key", key)
            .json(&payload)
    };
    assert_eq!(
        patch(&tokens[1], "agent", body.clone())
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let response = patch(&tokens[0], "first", body.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let saved: serde_json::Value = response.json().await.unwrap();
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["tags"], json!(["Wood", "Box"]));
    let conflict = patch(&tokens[0], "conflict", body.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(conflict.status(), 409);
    assert_eq!(
        patch(&tokens[0], "first", body.clone())
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap(),
        saved
    );
    for invalid in [
        json!({"assetRevision":a["revision"],"expectedVersion":1,"tags":["bad\ncontrol"],"description":""}),
        json!({"assetRevision":a["revision"],"expectedVersion":1,"tags":["x".repeat(65)],"description":""}),
        json!({"assetRevision":a["revision"],"expectedVersion":1,"tags":[],"description":"x".repeat(4001)}),
        json!({"assetRevision":a["revision"],"expectedVersion":1,"tags":[],"description":"","actor":"spoof"}),
    ] {
        assert_eq!(
            patch(&tokens[0], &uuid::Uuid::new_v4().to_string(), invalid)
                .send()
                .await
                .unwrap()
                .status(),
            422
        );
    }
    let public: serde_json::Value = c
        .get(&url)
        .bearer_auth(&tokens[1])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(public.get("reviewer").is_none());
    assert_eq!(public["tags"], saved["tags"]);
    assert_eq!(
        c.get(format!("{}/api/v1/assets/{id}/history", server.origin()))
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    std::fs::write(root.join("a.obj"), b"v 1 0 0").unwrap();
    asset_nexus_server::library::scan(
        &Store::open(&state).unwrap(),
        &root,
        &tokio_util::sync::CancellationToken::new(),
    )
    .unwrap();
    let stale: serde_json::Value = c
        .get(&url)
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(stale["stale"], true);
    let public: serde_json::Value = c
        .get(&url)
        .bearer_auth(&tokens[1])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(public["tags"], json!([]));
    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let history: serde_json::Value = c
        .get(format!("{}/api/v1/assets/{id}/history", server.origin()))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(history["totalItems"], 1);
    assert_eq!(history["items"][0]["action"], "human-edit");
    server.stop().await;
}

#[tokio::test]
async fn annotation_budgets_history_pagination_and_transactional_rollback_hold() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let admin_file = t.path().join("admin");
    let admin_id = create_token(&state, "admin", &admin_file).unwrap();
    let admin = std::fs::read_to_string(admin_file).unwrap();
    let agent_file = t.path().join("agent");
    create_token(&state, "agent", &agent_file).unwrap();
    let agent = std::fs::read_to_string(agent_file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let assets: serde_json::Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let asset = assets["items"][0].clone();
    let id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    let url = format!("{}/api/v1/assets/{id}/annotations", server.origin());
    let patch = |token: &str, key: Option<&str>, body: serde_json::Value| {
        let mut request = c.patch(&url).bearer_auth(token).json(&body);
        if let Some(key) = key {
            request = request.header("Idempotency-Key", key);
        }
        request
    };
    let initial: serde_json::Value = c
        .get(&url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(initial["version"], 0);
    assert_eq!(initial["tags"], json!([]));
    assert_eq!(initial["description"], "");
    assert_eq!(initial["stale"], false);
    let too_many_tags: Vec<String> = (0..33).map(|index| format!("tag-{index}")).collect();
    let mut invalid_bodies = vec![
        json!({"assetRevision":revision,"expectedVersion":0,"tags":too_many_tags,"description":""}),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":[""],"description":""}),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":["   "],"description":""}),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":["bad\u{0000}tag"],"description":""}),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":[],"description":"bad\u{0000}text"}),
        json!({"assetRevision":revision,"expectedVersion":-1,"tags":[],"description":""}),
        json!({"assetRevision":revision,"tags":[],"description":""}),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":null,"description":""}),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":[],"description":"","license":"MIT"}),
    ];
    for (index, body) in invalid_bodies.drain(..).enumerate() {
        let response = patch(&admin, Some(&format!("invalid-{index}")), body)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 422, "invalid case {index}");
    }
    assert_eq!(
        patch(
            &admin,
            None,
            json!({"assetRevision":revision,"expectedVersion":0,"tags":[],"description":""})
        )
        .send()
        .await
        .unwrap()
        .status(),
        422
    );
    let unchanged: serde_json::Value = c
        .get(&url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(unchanged["version"], 0);
    let first = patch(
        &admin,
        Some("first"),
        json!({"assetRevision":revision,"expectedVersion":0,"tags":["first"],"description":"first revision"}),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(first.status(), 200);
    let first: serde_json::Value = first.json().await.unwrap();
    assert_eq!(first["version"], 1);
    assert_eq!(first["reviewer"], admin_id);
    let second = patch(
        &admin,
        Some("second"),
        json!({"assetRevision":revision,"expectedVersion":1,"tags":["second"],"description":"second revision"}),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(second.status(), 200);
    let second: serde_json::Value = second.json().await.unwrap();
    assert_eq!(second["version"], 2);
    let history_url = format!("{}/api/v1/assets/{id}/history", server.origin());
    let page_one: serde_json::Value = c
        .get(format!("{history_url}?page=1&pageSize=1"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page_one["page"], 1);
    assert_eq!(page_one["pageSize"], 1);
    assert_eq!(page_one["totalItems"], 2);
    assert_eq!(page_one["items"].as_array().unwrap().len(), 1);
    assert_eq!(page_one["items"][0]["action"], "human-edit");
    assert_eq!(page_one["items"][0]["actor"], admin_id);
    assert_eq!(page_one["items"][0]["oldValue"]["version"], 0);
    assert_eq!(page_one["items"][0]["newValue"]["version"], 1);
    let page_two: serde_json::Value = c
        .get(format!("{history_url}?page=2&pageSize=1"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page_two["items"].as_array().unwrap().len(), 1);
    assert_eq!(page_two["items"][0]["oldValue"]["version"], 1);
    assert_eq!(page_two["items"][0]["newValue"]["version"], 2);
    let page_three: serde_json::Value = c
        .get(format!("{history_url}?page=3&pageSize=1"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page_three["items"].as_array().unwrap().len(), 0);
    for query in ["page=0", "pageSize=0", "pageSize=101", "unknown=1"] {
        assert_eq!(
            c.get(format!("{history_url}?{query}"))
                .bearer_auth(&admin)
                .send()
                .await
                .unwrap()
                .status(),
            422,
            "{query}"
        );
    }
    let public: serde_json::Value = c
        .get(&url)
        .bearer_auth(&agent)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(public["version"], 2);
    assert_eq!(public["tags"], json!(["second"]));
    assert!(public.get("reviewer").is_none());
    assert!(public.get("updatedAt").is_none());
    assert!(public.get("stale").is_none());
    assert!(public.get("history").is_none());
    let store = Store::open(&state).unwrap();
    store
        .connect()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_history BEFORE INSERT ON history \
             BEGIN SELECT RAISE(ABORT,'injected'); END;",
        )
        .unwrap();
    let failed = patch(
        &admin,
        Some("rollback"),
        json!({"assetRevision":revision,"expectedVersion":2,"tags":["rolled-back"],"description":"must not persist"}),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(failed.status(), 500);
    let current: serde_json::Value = c
        .get(&url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(current["version"], 2);
    assert_eq!(current["tags"], json!(["second"]));
    assert_eq!(current["description"], "second revision");
    let history: serde_json::Value = c
        .get(&history_url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(history["totalItems"], 2);
    let receipt_status: Option<i64> = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT status FROM receipts WHERE key='rollback'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(receipt_status, Some(500));
    store
        .connect()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_history;")
        .unwrap();
    let third = patch(
        &admin,
        Some("third"),
        json!({"assetRevision":revision,"expectedVersion":2,"tags":["third"],"description":"third revision"}),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(third.status(), 200);
    let third: serde_json::Value = third.json().await.unwrap();
    assert_eq!(third["version"], 3);
    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let url = format!("{}/api/v1/assets/{id}/annotations", server.origin());
    let history_url = format!("{}/api/v1/assets/{id}/history", server.origin());
    let persisted: serde_json::Value = c
        .get(&url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(persisted["version"], 3);
    assert_eq!(persisted["tags"], json!(["third"]));
    let history: serde_json::Value = c
        .get(&history_url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(history["totalItems"], 3);
    assert_eq!(history["items"][2]["actor"], admin_id);
    server.stop().await;
}
