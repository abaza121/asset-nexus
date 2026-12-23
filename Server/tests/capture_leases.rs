mod support;

use asset_nexus_server::{
    capture,
    http::RunningServer,
    storage::{Store, create_token, digest},
};
use serde_json::{Value, json};

fn token_file(t: &tempfile::TempDir, state: &std::path::Path, role: &str, name: &str) -> String {
    let path = t.path().join(name);
    create_token(state, role, &path).unwrap();
    std::fs::read_to_string(path).unwrap()
}

fn create_request(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    asset_id: &str,
    revision: &str,
    preset: &str,
    key: &str,
) -> reqwest::RequestBuilder {
    client
        .post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .json(&json!({"assetRevision": revision, "preset": preset}))
}

fn claim_request(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    key: &str,
    scope: &str,
) -> reqwest::RequestBuilder {
    client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .json(&json!({"scopeDigest": digest(scope.as_bytes())}))
}

async fn asset(client: &reqwest::Client, origin: &str, token: &str) -> Value {
    let page: Value = client
        .get(format!("{origin}/api/v1/assets"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    page["items"][0].clone()
}

#[tokio::test]
async fn assigned_scopes_lease_expiry_and_cancellation_are_enforced() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("shape.obj"), b"v 0 0 0").unwrap();
    let dist = t.path().join("dist");
    std::fs::create_dir(&dist).unwrap();
    std::fs::write(dist.join("index.html"), "fixture").unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    for role in ["admin", "agent", "capture-worker", "capture-worker"] {
        tokens.push(token_file(
            &t,
            &state,
            role,
            &uuid::Uuid::new_v4().to_string(),
        ));
    }
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let post = |path: String, token: &str, body: serde_json::Value| {
        c.post(format!("{}{path}", server.origin()))
            .bearer_auth(token)
            .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
            .json(&body)
    };
    let scope = "a".repeat(64);
    let claim = post(
        "/api/v1/worker/claims".into(),
        &tokens[2],
        json!({"scopeDigest": digest(scope.as_bytes())}),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(claim.status(), 200);
    assert!(claim.json::<Value>().await.unwrap()["job"].is_null());
    let asset = asset(&c, &server.origin(), &tokens[0]).await;
    let request_path = format!("/api/v1/assets/{}/captures", asset["id"].as_str().unwrap());
    let response = post(
        request_path,
        &tokens[1],
        json!({"assetRevision": asset["revision"], "preset": "model-v1"}),
    )
    .send()
    .await
    .unwrap();
    assert_eq!(response.status(), 202);
    let job: Value = response.json().await.unwrap();
    let id = job["id"].as_str().unwrap();
    let claimed: Value = post(
        "/api/v1/worker/claims".into(),
        &tokens[2],
        json!({"scopeDigest": digest(scope.as_bytes())}),
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    assert_eq!(claimed["job"]["id"], id);
    let heartbeat = format!("/api/v1/worker/jobs/{id}/heartbeat");
    assert_eq!(
        post(heartbeat.clone(), &tokens[3], json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        post(heartbeat, &tokens[2], json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{}/api/v1/worker/jobs/{id}", server.origin()))
            .bearer_auth(&scope)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{}/api/v1/assets", server.origin()))
            .bearer_auth(&scope)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let cancel = format!("/api/v1/captures/{id}/cancel");
    assert_eq!(
        post(cancel, &tokens[1], json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{}/api/v1/worker/jobs/{id}", server.origin()))
            .bearer_auth(&scope)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    let db = Store::open(&state).unwrap().connect().unwrap();
    db.execute(
        "UPDATE captures SET status='running',lease_ms=0 WHERE id=?1",
        [id],
    )
    .unwrap();
    let status: Value = c
        .get(format!("{}/api/v1/captures/{id}", server.origin()))
        .bearer_auth(&tokens[0])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["status"], "failed");
    assert_eq!(status["errorCode"], "WORKER_LOST");
    server.stop().await;
}

#[tokio::test]
async fn lease_heartbeat_and_deadline_are_enforced_at_controlled_persisted_times() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let admin = token_file(&t, &state, "admin", "admin");
    let worker = token_file(&t, &state, "capture-worker", "worker");
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    assert_eq!(
        claim_request(&c, &origin, &worker, "register", "register-scope")
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let asset = asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    for (key, preset) in [("first", "model-v1"), ("second", "model-v1")] {
        assert_eq!(
            create_request(&c, &origin, &admin, asset_id, revision, preset, key)
                .send()
                .await
                .unwrap()
                .status(),
            202
        );
    }
    let scope_one = "b".repeat(64);
    let scope_two = "c".repeat(64);
    let claimed: Value = claim_request(&c, &origin, &worker, "claim-first", &scope_one)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let job_id = claimed["job"]["id"].as_str().unwrap().to_owned();
    let db = Store::open(&state).unwrap().connect().unwrap();
    let (started, lease): (i64, i64) = db
        .query_row(
            "SELECT started_ms,lease_ms FROM captures WHERE id=?1",
            [&job_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(lease - started, capture::LEASE_MS);
    let scope_digest: String = db
        .query_row(
            "SELECT scope_digest FROM captures WHERE id=?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(scope_digest, digest(scope_one.as_bytes()));
    let database = std::fs::read(state.join("catalog.sqlite3")).unwrap();
    assert!(
        !database
            .windows(scope_one.len())
            .any(|window| window == scope_one.as_bytes())
    );

    let before = capture::millis();
    let started = before - 35_000;
    db.execute(
        "UPDATE captures SET started_ms=?1,lease_ms=?2 WHERE id=?3",
        rusqlite::params![started, before + 10_000, job_id],
    )
    .unwrap();
    let heartbeat = c
        .post(format!("{origin}/api/v1/worker/jobs/{job_id}/heartbeat"))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "heartbeat-capped")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(heartbeat.status(), 200);
    let heartbeat_body: Value = heartbeat.json().await.unwrap();
    assert_eq!(heartbeat_body["status"], "running");
    let renewed: i64 = db
        .query_row(
            "SELECT lease_ms FROM captures WHERE id=?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(renewed, started + capture::JOB_DEADLINE_MS);
    assert!(renewed > before);

    let before = capture::millis();
    db.execute(
        "UPDATE captures SET started_ms=?1,lease_ms=?2 WHERE id=?3",
        rusqlite::params![before - 60_001, before + 30_000, job_id],
    )
    .unwrap();
    let expired = c
        .post(format!("{origin}/api/v1/worker/jobs/{job_id}/heartbeat"))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "heartbeat-deadline")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(expired.status(), 403);
    let status: Value = c
        .get(format!("{origin}/api/v1/captures/{job_id}"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["status"], "failed");
    assert_eq!(status["errorCode"], "WORKER_LOST");
    assert_eq!(status["manifest"], Value::Null);
    assert_eq!(
        c.get(format!("{origin}/api/v1/worker/jobs/{job_id}"))
            .bearer_auth(&scope_one)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );

    let claimed: Value = claim_request(&c, &origin, &worker, "claim-second", &scope_two)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let second_id = claimed["job"]["id"].as_str().unwrap();
    let now = capture::millis();
    db.execute(
        "UPDATE captures SET started_ms=?1,lease_ms=?2 WHERE id=?3",
        rusqlite::params![now - 10_000, now, second_id],
    )
    .unwrap();
    let expired_scope = c
        .get(format!("{origin}/api/v1/worker/jobs/{second_id}"))
        .bearer_auth(&scope_two)
        .send()
        .await
        .unwrap();
    assert_eq!(expired_scope.status(), 401);
    let second: Value = c
        .get(format!("{origin}/api/v1/captures/{second_id}"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(second["status"], "failed");
    assert_eq!(second["errorCode"], "WORKER_LOST");
    server.stop().await;
}

#[tokio::test]
async fn duplicate_claims_and_stale_completions_cannot_steal_or_repeat_work() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let admin = token_file(&t, &state, "admin", "admin");
    let agent = token_file(&t, &state, "agent", "agent");
    let worker_one = token_file(&t, &state, "capture-worker", "worker1");
    let worker_two = token_file(&t, &state, "capture-worker", "worker2");
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    assert_eq!(
        claim_request(&c, &origin, &worker_one, "register", "register-scope")
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let asset = asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    let created: Value = create_request(
        &c,
        &origin,
        &agent,
        asset_id,
        revision,
        "model-v1",
        "create-job",
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let job_id = created["id"].as_str().unwrap().to_owned();

    for token in [&admin, &agent] {
        assert_eq!(
            claim_request(&c, &origin, token, "not-worker", "scope-denied")
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
    }
    assert_eq!(
        c.post(format!("{origin}/api/v1/worker/jobs/{job_id}/heartbeat"))
            .bearer_auth(&agent)
            .header("Idempotency-Key", "agent-heartbeat")
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let scope_one = "d".repeat(64);
    let scope_two = "e".repeat(64);
    let first_request = claim_request(&c, &origin, &worker_one, "race-one", &scope_one).send();
    let second_request = claim_request(&c, &origin, &worker_two, "race-two", &scope_two).send();
    let (first, second) = tokio::join!(first_request, second_request);
    let first = first.unwrap();
    let second = second.unwrap();
    assert_eq!(first.status(), 200);
    assert_eq!(second.status(), 200);
    let first_body: Value = first.json().await.unwrap();
    let second_body: Value = second.json().await.unwrap();
    let (winner_token, loser_token, winner_key, winner_body, loser_body, winner_scope) =
        if first_body["job"].is_object() {
            (
                &worker_one,
                &worker_two,
                "race-one",
                first_body,
                second_body,
                &scope_one,
            )
        } else {
            (
                &worker_two,
                &worker_one,
                "race-two",
                second_body,
                first_body,
                &scope_two,
            )
        };
    assert_eq!(winner_body["job"]["id"], job_id);
    assert_eq!(winner_body["job"]["status"], "running");
    assert!(loser_body["job"].is_null());
    let replay: Value = claim_request(&c, &origin, winner_token, winner_key, winner_scope)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(replay, winner_body);
    let count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
    assert_eq!(
        c.get(format!("{origin}/api/v1/worker/jobs/{job_id}"))
            .bearer_auth(loser_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        c.post(format!("{origin}/api/v1/worker/jobs/{job_id}/heartbeat"))
            .bearer_auth(loser_token)
            .header("Idempotency-Key", "loser-heartbeat")
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        c.post(format!("{origin}/api/v1/worker/jobs/{job_id}/complete"))
            .bearer_auth(loser_token)
            .header("Idempotency-Key", "loser-complete")
            .json(&json!({"status": "failed", "errorCode": "RENDER_FAILED"}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        c.post(format!("{origin}/api/v1/worker/jobs/{job_id}/complete"))
            .bearer_auth(&agent)
            .header("Idempotency-Key", "agent-complete")
            .json(&json!({"status": "failed", "errorCode": "RENDER_FAILED"}))
            .send()
            .await
            .unwrap()
            .status(),
        403
    );

    let db = Store::open(&state).unwrap().connect().unwrap();
    db.execute("UPDATE captures SET lease_ms=0 WHERE id=?1", [&job_id])
        .unwrap();
    let stale: Value = json!({
        "status": "succeeded",
        "manifest": {
            "assetId": asset_id,
            "assetRevision": revision,
            "preset": "model-v1",
            "rendererVersion": "three-187",
            "browserVersion": "159.0.8154.6",
            "views": [],
            "warnings": [],
            "capturedAt": "2026-11-15T00:00:00Z"
        }
    });
    assert_eq!(
        c.post(format!("{origin}/api/v1/worker/jobs/{job_id}/complete"))
            .bearer_auth(winner_token)
            .header("Idempotency-Key", "stale-complete")
            .json(&stale)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let status: Value = c
        .get(format!("{origin}/api/v1/captures/{job_id}"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["status"], "failed");
    assert_eq!(status["errorCode"], "WORKER_LOST");
    assert_eq!(status["manifest"], Value::Null);
    server.stop().await;
}

#[tokio::test]
async fn capture_page_credentials_are_assignment_bound_and_bundle_absence_preserves_errors() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let admin = token_file(&t, &state, "admin", "admin");
    let agent = token_file(&t, &state, "agent", "agent");
    let worker = token_file(&t, &state, "capture-worker", "worker");
    let server = RunningServer::start(&root, &state, 0, Some(dist.clone()))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let scope = "f".repeat(64);
    assert_eq!(
        claim_request(&c, &origin, &worker, "register", "register-scope")
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let asset = asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    let created: Value = create_request(
        &c, &origin, &admin, asset_id, revision, "model-v1", "page-job",
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let job_id = created["id"].as_str().unwrap().to_owned();
    let other: Value = create_request(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "model-v1",
        "other-job",
    )
    .send()
    .await
    .unwrap()
    .json()
    .await
    .unwrap();
    let other_id = other["id"].as_str().unwrap().to_owned();
    let claimed: Value = claim_request(&c, &origin, &worker, "claim-page", &scope)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(claimed["job"]["id"], job_id);

    for token in [&admin, &agent, &worker] {
        assert_eq!(
            c.get(format!("{origin}/capture/{job_id}"))
                .bearer_auth(token)
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
    }
    let page = c
        .get(format!("{origin}/capture/{job_id}"))
        .bearer_auth(&scope)
        .send()
        .await
        .unwrap();
    assert_eq!(page.status(), 200);
    assert_eq!(page.headers()["content-type"], "text/html; charset=utf-8");
    assert!(page.text().await.unwrap().contains("Fixture capture shell"));
    assert_eq!(
        c.get(format!("{origin}/capture/{other_id}"))
            .bearer_auth(&scope)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    assert_eq!(
        c.get(format!(
            "{origin}/api/v1/captures/{job_id}/images/front.png"
        ))
        .bearer_auth(&scope)
        .send()
        .await
        .unwrap()
        .status(),
        403
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/worker/jobs/{job_id}"))
            .bearer_auth(&scope)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let db = Store::open(&state).unwrap().connect().unwrap();
    let stored: String = db
        .query_row(
            "SELECT scope_digest FROM captures WHERE id=?1",
            [&job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, digest(scope.as_bytes()));
    let database = std::fs::read(state.join("catalog.sqlite3")).unwrap();
    assert!(
        !database
            .windows(scope.len())
            .any(|window| window == scope.as_bytes())
    );

    std::fs::remove_file(dist.join("index.html")).unwrap();
    let missing = c
        .get(format!("{origin}/capture/{job_id}"))
        .bearer_auth(&scope)
        .send()
        .await
        .unwrap();
    assert_eq!(missing.status(), 404);
    let body: Value = missing.json().await.unwrap();
    assert_eq!(body["error"]["code"], "NOT_FOUND");
    assert_eq!(
        c.get(format!(
            "{origin}/api/v1/captures/{job_id}/images/front.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .status(),
        404
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/assets"))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/worker/jobs/{job_id}"))
            .bearer_auth(&scope)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    server.stop().await;
}
