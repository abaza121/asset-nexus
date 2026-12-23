use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token},
};
use rusqlite::params;
use serde_json::{Value, json};

async fn setup() -> (
    tempfile::TempDir,
    std::path::PathBuf,
    std::path::PathBuf,
    String,
    String,
    String,
    String,
    RunningServer,
) {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let admin_file = t.path().join("admin");
    let admin_id = create_token(&state, "admin", &admin_file).unwrap();
    let admin = std::fs::read_to_string(admin_file).unwrap();
    let agent_file = t.path().join("agent");
    let agent_id = create_token(&state, "agent", &agent_file).unwrap();
    let agent = std::fs::read_to_string(agent_file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let store = Store::open(&state).unwrap();
    let asset = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let capture = uuid::Uuid::new_v4().to_string();
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) \
             VALUES (?1,?2,?3,'model-v1',?4,'succeeded','fixture')",
            params![capture, asset.id, asset.revision, agent_id],
        )
        .unwrap();
    let body = json!({
        "assetRevision": asset.revision,
        "expectedAnnotationVersion": 0,
        "captureIds": [capture],
        "model": "supplied-tags fixture; no inference",
        "tags": ["draft"],
        "description": "pending suggestion"
    });
    let response = reqwest::Client::new()
        .post(format!(
            "{}/api/v1/assets/{}/suggestions",
            server.origin(),
            asset.id
        ))
        .bearer_auth(&agent)
        .header("Idempotency-Key", "draft")
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 201);
    let draft: Value = response.json().await.unwrap();
    assert_eq!(draft["status"], "pending");
    let suggestion_id = draft["id"].as_str().unwrap().to_owned();
    (
        t,
        root,
        state,
        admin_id,
        admin,
        agent_id,
        suggestion_id,
        server,
    )
}

fn accept(revision: &str, version: i64) -> Value {
    json!({
        "decision": "accept",
        "assetRevision": revision,
        "expectedAnnotationVersion": version,
        "tags": ["final-reviewed"],
        "description": "explicit human result"
    })
}

async fn state_for(state: &std::path::Path, asset_id: &str) -> (i64, i64, Value, String, String) {
    let store = Store::open(state).unwrap();
    let db = store.connect().unwrap();
    let annotation_count: i64 = db
        .query_row("SELECT count(*) FROM annotations", [], |r| r.get(0))
        .unwrap();
    let history_count: i64 = db
        .query_row("SELECT count(*) FROM history", [], |r| r.get(0))
        .unwrap();
    let row = db
        .query_row(
            "SELECT version,tags,description FROM annotations WHERE asset_id=?1",
            [asset_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .ok();
    let (version, tags, description) = match row {
        Some((version, tags, description)) => (
            version,
            serde_json::from_str::<Value>(&tags).unwrap(),
            description,
        ),
        None => (-1, json!([]), String::new()),
    };
    let suggestion_status: String = db
        .query_row("SELECT status FROM suggestions LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let actions: String = db
        .query_row(
            "SELECT coalesce(group_concat(action, ','),'') FROM history",
            [],
            |r| r.get(0),
        )
        .unwrap();
    (
        annotation_count,
        history_count,
        json!({"version": version, "tags": tags, "description": description}),
        suggestion_status,
        actions,
    )
}

#[tokio::test]
async fn review_faults_roll_back_annotation_history_and_suggestion_and_replay_receipts() {
    let (t, root, state, _admin_id, admin, _agent_id, suggestion_id, server) = setup().await;
    let asset: Value = reqwest::Client::new()
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let asset = asset["items"][0].clone();
    let asset_id = asset["id"].as_str().unwrap().to_owned();
    let revision = asset["revision"].as_str().unwrap().to_owned();
    let c = reqwest::Client::new();
    let review_url = format!(
        "{}/api/v1/suggestions/{suggestion_id}/review",
        server.origin()
    );
    let post_review = |key: &str, body: Value| {
        c.post(&review_url)
            .bearer_auth(&admin)
            .header("Idempotency-Key", key)
            .json(&body)
            .send()
    };
    let store = Store::open(&state).unwrap();
    store
        .connect()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_history BEFORE INSERT ON history \
             BEGIN SELECT RAISE(ABORT,'injected history failure'); END;",
        )
        .unwrap();
    let failed = post_review("accept-fault", accept(&revision, 0))
        .await
        .unwrap();
    assert_eq!(failed.status(), 500);
    assert_eq!(
        failed.json::<Value>().await.unwrap()["error"]["code"],
        "INTERNAL_ERROR"
    );
    let (annotation_count, history_count, annotation, status, _) =
        state_for(&state, &asset_id).await;
    assert_eq!(annotation_count, 0);
    assert_eq!(history_count, 0);
    assert_eq!(annotation["version"], -1);
    assert_eq!(status, "pending");
    let receipt: (Option<i64>, Option<String>) = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT status,outcome FROM receipts WHERE key='accept-fault'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(receipt.0, Some(500));
    assert!(receipt.1.is_some());
    let replay = post_review("accept-fault", accept(&revision, 0))
        .await
        .unwrap();
    assert_eq!(replay.status(), 500);
    let (annotation_count, history_count, _, status, _) = state_for(&state, &asset_id).await;
    assert_eq!(annotation_count, 0);
    assert_eq!(history_count, 0);
    assert_eq!(status, "pending");
    store
        .connect()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_history;")
        .unwrap();
    let accepted = post_review("accept-fixed", accept(&revision, 0))
        .await
        .unwrap();
    assert_eq!(accepted.status(), 200);
    assert_eq!(
        accepted.json::<Value>().await.unwrap()["status"],
        "accepted"
    );
    let (annotation_count, history_count, annotation, status, actions) =
        state_for(&state, &asset_id).await;
    assert_eq!(annotation_count, 1);
    assert_eq!(history_count, 1);
    assert_eq!(annotation["version"], 1);
    assert_eq!(annotation["tags"], json!(["final-reviewed"]));
    assert_eq!(annotation["description"], "explicit human result");
    assert_eq!(status, "accepted");
    assert_eq!(actions, "suggestion-accepted");

    // A second suggestion proves rollback when the suggestion update itself fails.
    let capture_id: String = store
        .connect()
        .unwrap()
        .query_row("SELECT capture_id FROM suggestion_captures", [], |r| {
            r.get(0)
        })
        .unwrap();
    let second: Value = c
        .post(format!(
            "{}/api/v1/assets/{asset_id}/suggestions",
            server.origin()
        ))
        .bearer_auth(std::fs::read_to_string(t.path().join("agent")).unwrap())
        .header("Idempotency-Key", "second-draft")
        .json(&json!({
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "captureIds": [capture_id],
            "model": "supplied-tags fixture; no inference",
            "tags": ["second-draft"],
            "description": "second pending suggestion"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_id = second["id"].as_str().unwrap();
    let review_second = format!("{}/api/v1/suggestions/{second_id}/review", server.origin());
    store
        .connect()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_suggestion BEFORE UPDATE ON suggestions \
             BEGIN SELECT RAISE(ABORT,'injected suggestion failure'); END;",
        )
        .unwrap();
    let failed = c
        .post(&review_second)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "second-fault")
        .json(&json!({
            "decision": "accept",
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "tags": ["should-roll-back"],
            "description": "must not publish"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(failed.status(), 500);
    let (annotation_count, history_count, annotation, _, actions) =
        state_for(&state, &asset_id).await;
    assert_eq!(annotation_count, 1);
    assert_eq!(history_count, 1);
    assert_eq!(annotation["version"], 1);
    assert_eq!(annotation["tags"], json!(["final-reviewed"]));
    assert_eq!(actions, "suggestion-accepted");
    let pending_status: String = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row(
            "SELECT status FROM suggestions WHERE id=?1",
            [second_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(pending_status, "pending");
    store
        .connect()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_suggestion;")
        .unwrap();
    let accepted_second = c
        .post(&review_second)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "second-fixed")
        .json(&json!({
            "decision": "accept",
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "tags": ["second-published"],
            "description": "second final"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(accepted_second.status(), 200);
    let (_, history_count, annotation, _, actions) = state_for(&state, &asset_id).await;
    assert_eq!(history_count, 2);
    assert_eq!(annotation["version"], 2);
    assert_eq!(annotation["tags"], json!(["second-published"]));
    assert_eq!(actions, "suggestion-accepted,suggestion-accepted");

    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let current: Value = c
        .get(format!(
            "{}/api/v1/assets/{asset_id}/annotations",
            server.origin()
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(current["version"], 2);
    assert_eq!(current["tags"], json!(["second-published"]));
    let history: Value = c
        .get(format!(
            "{}/api/v1/assets/{asset_id}/history",
            server.origin()
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(history["totalItems"], 2);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn duplicate_reviews_and_a_human_edit_race_have_one_winner_without_partial_state() {
    let (_t, _root, state, _admin_id, admin, _agent_id, suggestion_id, server) = setup().await;
    let c = reqwest::Client::new();
    let asset: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let asset = asset["items"][0].clone();
    let asset_id = asset["id"].as_str().unwrap().to_owned();
    let revision = asset["revision"].as_str().unwrap().to_owned();
    let review_url = format!(
        "{}/api/v1/suggestions/{suggestion_id}/review",
        server.origin()
    );
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let c = c.clone();
        let admin = admin.clone();
        let url = review_url.clone();
        let body = accept(&revision, 0);
        tasks.push(tokio::spawn(async move {
            let response = c
                .post(&url)
                .bearer_auth(&admin)
                .header("Idempotency-Key", "duplicate-accept")
                .json(&body)
                .send()
                .await
                .unwrap();
            let status = response.status().as_u16();
            let body: Value = response.json().await.unwrap();
            (status, body)
        }));
    }
    let mut bodies = Vec::new();
    for task in tasks {
        let (status, body) = task.await.unwrap();
        assert_eq!(status, 200);
        bodies.push(body);
    }
    for body in &bodies {
        assert_eq!(body, &bodies[0]);
    }
    let (annotation_count, history_count, annotation, status, actions) =
        state_for(&state, &asset_id).await;
    assert_eq!(annotation_count, 1);
    assert_eq!(history_count, 1);
    assert_eq!(annotation["version"], 1);
    assert_eq!(annotation["tags"], json!(["final-reviewed"]));
    assert_eq!(status, "accepted");
    assert_eq!(actions, "suggestion-accepted");

    let capture_id: String = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row(
            "SELECT capture_id FROM suggestion_captures WHERE suggestion_id=?1",
            [&suggestion_id],
            |r| r.get(0),
        )
        .unwrap();
    let agent = std::fs::read_to_string(_t.path().join("agent")).unwrap();
    let second: Value = c
        .post(format!(
            "{}/api/v1/assets/{asset_id}/suggestions",
            server.origin()
        ))
        .bearer_auth(&agent)
        .header("Idempotency-Key", "race-draft")
        .json(&json!({
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "captureIds": [capture_id],
            "model": "supplied-tags fixture; no inference",
            "tags": ["review-final"],
            "description": "review final"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_id = second["id"].as_str().unwrap().to_owned();
    let human_url = format!("{}/api/v1/assets/{asset_id}/annotations", server.origin());
    let review_url = format!("{}/api/v1/suggestions/{second_id}/review", server.origin());
    let human = c
        .patch(&human_url)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "race-human")
        .json(&json!({
            "assetRevision": revision,
            "expectedVersion": 1,
            "tags": ["human-final"],
            "description": "human final"
        }))
        .send();
    let review = c
        .post(&review_url)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "race-review")
        .json(&json!({
            "decision": "accept",
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "tags": ["review-final"],
            "description": "review final"
        }))
        .send();
    let (human, review) = tokio::join!(human, review);
    let human = human.unwrap();
    let review = review.unwrap();
    let human_status = human.status().as_u16();
    let review_status = review.status().as_u16();
    assert!(
        (human_status == 200 && review_status == 409)
            || (human_status == 409 && review_status == 200),
        "human={human_status}, review={review_status}"
    );
    let (annotation_count, history_count, annotation, _, actions) =
        state_for(&state, &asset_id).await;
    let raced_status: String = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row(
            "SELECT status FROM suggestions WHERE id=?1",
            [&second_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(annotation_count, 1);
    assert_eq!(history_count, 2);
    assert_eq!(annotation["version"], 2);
    if human_status == 200 {
        assert_eq!(annotation["tags"], json!(["human-final"]));
        assert_eq!(annotation["description"], "human final");
        assert_eq!(raced_status, "pending");
        assert_eq!(actions, "suggestion-accepted,human-edit");
    } else {
        assert_eq!(annotation["tags"], json!(["review-final"]));
        assert_eq!(annotation["description"], "review final");
        assert_eq!(raced_status, "accepted");
        assert_eq!(actions, "suggestion-accepted,suggestion-accepted");
    }
    server.stop().await;
}
