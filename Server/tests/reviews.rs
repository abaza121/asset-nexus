use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token},
};
use rusqlite::params;
use serde_json::json;
#[tokio::test]
async fn reviews_require_humans_current_versions_and_explicit_final_fields() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    let mut principals = Vec::new();
    for role in ["admin", "agent"] {
        let file = t.path().join(role);
        principals.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let a = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let capture = uuid::Uuid::new_v4().to_string();
    store.connect().unwrap().execute("INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded','synthetic-validation-fixture')",params![capture,a.id,a.revision,principals[1]]).unwrap();
    let c = reqwest::Client::new();
    let post = |path: String, actor: usize, key: &str, payload: serde_json::Value| {
        c.post(format!("{}{path}", server.origin()))
            .bearer_auth(&tokens[actor])
            .header("Idempotency-Key", key)
            .json(&payload)
    };
    let draft = |version: i64| json!({"assetRevision":a.revision,"expectedAnnotationVersion":version,"captureIds":[capture],"model":"supplied-tags; no inference","tags":["draft"],"description":"pending"});
    let first: serde_json::Value = post(
        format!("/api/v1/assets/{}/suggestions", a.id),
        1,
        "draft-0",
        draft(0),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let review = format!(
        "/api/v1/suggestions/{}/review",
        first["id"].as_str().unwrap()
    );
    let accept = |version: i64| json!({"decision":"accept","assetRevision":a.revision,"expectedAnnotationVersion":version,"tags":["final-reviewed"],"description":"explicit human result"});
    assert_eq!(
        post(review.clone(), 1, "agent-approval", accept(0))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let edit=c.patch(format!("{}/api/v1/assets/{}/annotations",server.origin(),a.id)).bearer_auth(&tokens[0]).header("Idempotency-Key","human").json(&json!({"assetRevision":a.revision,"expectedVersion":0,"tags":["human-newer"],"description":"human"})).send().await.unwrap();
    assert_eq!(edit.status(), 200);
    let conflict = post(review, 0, "stale", accept(0)).send().await.unwrap();
    assert_eq!(conflict.status(), 409);
    let second: serde_json::Value = post(
        format!("/api/v1/assets/{}/suggestions", a.id),
        1,
        "draft-1",
        draft(1),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let review = format!(
        "/api/v1/suggestions/{}/review",
        second["id"].as_str().unwrap()
    );
    let mut wrong_revision = accept(1);
    wrong_revision["assetRevision"] = json!("0".repeat(64));
    assert_eq!(
        post(review.clone(), 0, "wrong-revision", wrong_revision)
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    let accepted = post(review.clone(), 0, "accept", accept(1))
        .send()
        .await
        .unwrap();
    assert_eq!(accepted.status(), 200);
    let accepted: serde_json::Value = accepted.json().await.unwrap();
    assert_eq!(accepted["status"], "accepted");
    assert_eq!(
        post(review.clone(), 0, "accept", accept(1))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap(),
        accepted
    );
    assert_eq!(
        post(
            review,
            0,
            "opposite",
            json!({"decision":"reject","assetRevision":a.revision,"expectedAnnotationVersion":2})
        )
        .send()
        .await
        .unwrap()
        .status(),
        409
    );
    let annotation: serde_json::Value = c
        .get(format!(
            "{}/api/v1/assets/{}/annotations",
            server.origin(),
            a.id
        ))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(annotation["version"], 2);
    assert_eq!(annotation["tags"], json!(["final-reviewed"]));
    assert_eq!(annotation["description"], "explicit human result");
    let third: serde_json::Value = post(
        format!("/api/v1/assets/{}/suggestions", a.id),
        1,
        "draft-2",
        draft(2),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let review = format!(
        "/api/v1/suggestions/{}/review",
        third["id"].as_str().unwrap()
    );
    assert_eq!(post(review.clone(),0,"bad-reject",json!({"decision":"reject","assetRevision":a.revision,"expectedAnnotationVersion":2,"tags":null})).send().await.unwrap().status(),422);
    assert_eq!(
        post(
            review,
            0,
            "reject",
            json!({"decision":"reject","assetRevision":a.revision,"expectedAnnotationVersion":2})
        )
        .send()
        .await
        .unwrap()
        .status(),
        200
    );
    let after: serde_json::Value = c
        .get(format!(
            "{}/api/v1/assets/{}/annotations",
            server.origin(),
            a.id
        ))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after, annotation);
    let events: i64 = store
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM history", [], |r| r.get(0))
        .unwrap();
    assert_eq!(events, 3);
    server.stop().await;
}
