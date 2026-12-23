mod support;

use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token, digest},
};
use serde_json::{Value, json};

async fn asset_page(client: &reqwest::Client, origin: &str, token: &str) -> Vec<Value> {
    let value: Value = client
        .get(format!("{origin}/api/v1/assets"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    value["items"].as_array().unwrap().clone()
}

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

#[tokio::test]
async fn capture_requests_refuse_missing_worker_stale_content_and_unsupported_formats() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("shape.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("sound.wav"), b"fixture").unwrap();
    std::fs::write(root.join("texture.tga"), b"fixture").unwrap();
    let state = t.path().join("state");
    let output = t.path().join("token");
    create_token(&state, "admin", &output).unwrap();
    let token = std::fs::read_to_string(output).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let assets = asset_page(&c, &server.origin(), &token).await;
    assert_eq!(assets.len(), 3);
    for asset in &assets {
        let id = asset["id"].as_str().unwrap();
        let revision = asset["revision"].as_str().unwrap();
        let stale = create_request(
            &c,
            &server.origin(),
            &token,
            id,
            "wrong",
            "model-v1",
            &uuid::Uuid::new_v4().to_string(),
        )
        .send()
        .await
        .unwrap();
        assert_eq!(stale.status(), 409);
        assert_eq!(
            stale.json::<Value>().await.unwrap()["error"]["code"],
            "REVISION_CONFLICT"
        );
        let preset = match asset["extension"].as_str().unwrap() {
            "obj" | "fbx" => "model-v1",
            "png" | "jpg" | "jpeg" => "image-v1",
            _ => "model-v1",
        };
        let expected = match asset["extension"].as_str().unwrap() {
            "obj" | "fbx" | "png" | "jpg" | "jpeg" => 503,
            _ => 422,
        };
        let response = create_request(
            &c,
            &server.origin(),
            &token,
            id,
            revision,
            preset,
            &uuid::Uuid::new_v4().to_string(),
        )
        .send()
        .await
        .unwrap();
        assert_eq!(response.status(), expected);
        let body: Value = response.json().await.unwrap();
        if expected == 422 {
            assert_eq!(body["error"]["code"], "UNSUPPORTED_CAPTURE");
        } else {
            assert_eq!(body["error"]["code"], "WORKER_UNAVAILABLE");
        }
        let unknown = c
            .post(format!("{}/api/v1/assets/{id}/captures", server.origin()))
            .bearer_auth(&token)
            .header("Idempotency-Key", uuid::Uuid::new_v4().to_string())
            .json(&json!({
                "assetRevision": revision,
                "preset": preset,
                "unexpected": true
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(unknown.status(), 422);
        assert_eq!(
            unknown.json::<Value>().await.unwrap()["error"]["code"],
            "VALIDATION_ERROR"
        );
    }
    let count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
    server.stop().await;
}

#[tokio::test]
async fn unavailable_capture_outcome_replays_the_original_error() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
    let state = t.path().join("state");
    let file = t.path().join("admin");
    create_token(&state, "admin", &file).unwrap();
    let token = std::fs::read_to_string(file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let assets = asset_page(&c, &server.origin(), &token).await;
    let a = &assets[0];
    let request = || {
        create_request(
            &c,
            &server.origin(),
            &token,
            a["id"].as_str().unwrap(),
            a["revision"].as_str().unwrap(),
            "image-v1",
            "unavailable-intent",
        )
    };
    let first = request().send().await.unwrap();
    assert_eq!(first.status(), 503);
    let body = first.json::<Value>().await.unwrap();
    assert_eq!(body["error"]["code"], "WORKER_UNAVAILABLE");
    let second = request().send().await.unwrap();
    assert_eq!(second.status(), 503);
    assert_eq!(second.json::<Value>().await.unwrap(), body);
    let count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
    server.stop().await;
}

#[tokio::test]
async fn revision_bound_requests_are_idempotent_status_addressable_and_replay_terminal_state() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
    let state = t.path().join("state");
    let admin_token = token_file(&t, &state, "admin", "admin");
    let agent_path = t.path().join("agent");
    let agent = create_token(&state, "agent", &agent_path).unwrap();
    let agent_token = std::fs::read_to_string(agent_path).unwrap();
    let other_agent = token_file(&t, &state, "agent", "agent2");
    let worker_token = token_file(&t, &state, "capture-worker", "worker");
    let dist = t.path().join("dist");
    support::dist(&dist);
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let register = c
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&worker_token)
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": digest(b"scope")}))
        .send()
        .await
        .unwrap();
    assert_eq!(register.status(), 200);
    assert!(register.json::<Value>().await.unwrap()["job"].is_null());
    let assets = asset_page(&c, &origin, &admin_token).await;
    let asset = &assets[0];
    let id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();

    let first = create_request(
        &c,
        &origin,
        &agent_token,
        id,
        revision,
        "image-v1",
        "create-one",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(first.status(), 202);
    let job = first.json::<Value>().await.unwrap();
    assert_eq!(job["status"], "queued");
    assert_eq!(job["requester"], agent);
    assert_eq!(job["worker"], Value::Null);
    assert_eq!(job["manifest"], Value::Null);
    let job_id = job["id"].as_str().unwrap();
    assert!(uuid::Uuid::parse_str(job_id).is_ok());
    assert_eq!(job["statusUrl"], format!("/api/v1/captures/{job_id}"));
    let replay = create_request(
        &c,
        &origin,
        &agent_token,
        id,
        revision,
        "image-v1",
        "create-one",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(replay.status(), 202);
    assert_eq!(replay.json::<Value>().await.unwrap(), job);

    for token in [&admin_token, &agent_token] {
        let status = c
            .get(format!("{origin}/api/v1/captures/{job_id}"))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        assert_eq!(status.status(), 200);
        assert_eq!(status.json::<Value>().await.unwrap(), job);
    }
    assert_eq!(
        c.get(format!("{origin}/api/v1/captures/{job_id}"))
            .bearer_auth(&worker_token)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    let head = c
        .head(format!("{origin}/api/v1/captures/{job_id}"))
        .bearer_auth(&admin_token)
        .send()
        .await
        .unwrap();
    assert_eq!(head.status(), 200);
    assert!(head.bytes().await.unwrap().is_empty());
    assert_eq!(
        create_request(
            &c,
            &origin,
            &worker_token,
            id,
            revision,
            "image-v1",
            "worker-create"
        )
        .send()
        .await
        .unwrap()
        .status(),
        403
    );
    let second = create_request(
        &c,
        &origin,
        &agent_token,
        id,
        revision,
        "image-v1",
        "create-two",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(second.status(), 202);
    let second_job: Value = second.json().await.unwrap();
    assert_ne!(second_job["id"], job["id"]);

    let foreign_cancel = c
        .post(format!("{origin}/api/v1/captures/{job_id}/cancel"))
        .bearer_auth(&other_agent)
        .header("Idempotency-Key", "cancel-by-other-agent")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(foreign_cancel.status(), 403);
    assert_eq!(
        c.get(format!("{origin}/api/v1/captures/{job_id}"))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()["status"],
        "queued"
    );
    let cancel = c
        .post(format!("{origin}/api/v1/captures/{job_id}/cancel"))
        .bearer_auth(&agent_token)
        .header("Idempotency-Key", "cancel-one")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(cancel.status(), 200);
    assert_eq!(cancel.json::<Value>().await.unwrap()["status"], "canceled");
    let terminal_replay = create_request(
        &c,
        &origin,
        &agent_token,
        id,
        revision,
        "image-v1",
        "create-one",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(terminal_replay.status(), 202);
    let terminal: Value = terminal_replay.json().await.unwrap();
    assert_eq!(terminal["id"], job["id"]);
    assert_eq!(terminal["status"], "canceled");
    let count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 2);
    assert_eq!(
        c.get(format!("{origin}/api/v1/captures/{}", uuid::Uuid::new_v4()))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    server.stop().await;
}

#[tokio::test]
async fn two_active_jobs_queue_capacity_and_waiting_claims_match_the_contract() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
    let state = t.path().join("state");
    let admin_token = std::fs::read_to_string({
        create_token(&state, "admin", &t.path().join("admin")).unwrap();
        t.path().join("admin")
    })
    .unwrap();
    let worker_one = std::fs::read_to_string({
        create_token(&state, "capture-worker", &t.path().join("worker1")).unwrap();
        t.path().join("worker1")
    })
    .unwrap();
    let worker_two = std::fs::read_to_string({
        create_token(&state, "capture-worker", &t.path().join("worker2")).unwrap();
        t.path().join("worker2")
    })
    .unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();

    let register = c
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&worker_one)
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": digest(b"register")}))
        .send()
        .await
        .unwrap();
    assert_eq!(register.status(), 200);
    let assets = asset_page(&c, &origin, &admin_token).await;
    let asset = &assets[0];
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();

    for index in 0..32 {
        let response = create_request(
            &c,
            &origin,
            &admin_token,
            asset_id,
            revision,
            "image-v1",
            &format!("queue-{index}"),
        )
        .send()
        .await
        .unwrap();
        assert_eq!(response.status(), 202);
    }
    let full = create_request(
        &c,
        &origin,
        &admin_token,
        asset_id,
        revision,
        "image-v1",
        "queue-full",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(full.status(), 503);
    let full_body: Value = full.json().await.unwrap();
    assert_eq!(full_body["error"]["code"], "BUSY");
    let full_replay = create_request(
        &c,
        &origin,
        &admin_token,
        asset_id,
        revision,
        "image-v1",
        "queue-full",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(full_replay.status(), 503);
    assert_eq!(full_replay.json::<Value>().await.unwrap(), full_body);

    let claim = |worker: &str, key: &str, scope: &str| {
        c.post(format!("{origin}/api/v1/worker/claims"))
            .bearer_auth(worker)
            .header("Idempotency-Key", key)
            .json(&json!({"scopeDigest": digest(scope.as_bytes())}))
    };
    let first: Value = claim(&worker_one, "claim-1", "scope-one")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(first["job"].is_object());
    assert_eq!(first["job"]["status"], "running");
    let second: Value = claim(&worker_two, "claim-2", "scope-two")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(second["job"].is_object());
    assert_ne!(first["job"]["id"], second["job"]["id"]);
    assert!(second["job"]["worker"].is_string());

    let saturated = claim(&worker_one, "claim-3", "scope-three")
        .send()
        .await
        .unwrap();
    assert_eq!(saturated.status(), 200);
    assert!(saturated.json::<Value>().await.unwrap()["job"].is_null());

    let db = Store::open(&state).unwrap().connect().unwrap();
    let running: i64 = db
        .query_row(
            "SELECT count(*) FROM captures WHERE status='running'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let queued: i64 = db
        .query_row(
            "SELECT count(*) FROM captures WHERE status='queued'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(running, 2);
    assert_eq!(queued, 30);
    server.stop().await;
}

#[tokio::test]
async fn worker_and_bundle_absence_are_explicit_and_leave_library_reads_usable() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
    let state = t.path().join("state");
    let admin_token = std::fs::read_to_string({
        create_token(&state, "admin", &t.path().join("admin")).unwrap();
        t.path().join("admin")
    })
    .unwrap();
    let worker_token = std::fs::read_to_string({
        create_token(&state, "capture-worker", &t.path().join("worker")).unwrap();
        t.path().join("worker")
    })
    .unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let server = RunningServer::start(&root, &state, 0, Some(dist.clone()))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let assets = asset_page(&c, &origin, &admin_token).await;
    let asset = &assets[0];
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();

    let absent = create_request(
        &c,
        &origin,
        &admin_token,
        asset_id,
        revision,
        "image-v1",
        "absent-worker",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(absent.status(), 503);
    let absent_body: Value = absent.json().await.unwrap();
    assert_eq!(absent_body["error"]["code"], "WORKER_UNAVAILABLE");
    assert!(
        absent_body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("worker")
    );

    let register = c
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&worker_token)
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": digest(b"scope")}))
        .send()
        .await
        .unwrap();
    assert_eq!(register.status(), 200);
    let register_replay = c
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&worker_token)
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": digest(b"scope")}))
        .send()
        .await
        .unwrap();
    assert_eq!(register_replay.status(), 200);
    assert!(register_replay.json::<Value>().await.unwrap()["job"].is_null());

    let replay_absent = create_request(
        &c,
        &origin,
        &admin_token,
        asset_id,
        revision,
        "image-v1",
        "absent-worker",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(replay_absent.status(), 503);
    assert_eq!(replay_absent.json::<Value>().await.unwrap(), absent_body);

    std::fs::remove_file(dist.join("index.html")).unwrap();
    let no_bundle = create_request(
        &c,
        &origin,
        &admin_token,
        asset_id,
        revision,
        "image-v1",
        "absent-bundle",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(no_bundle.status(), 503);
    let no_bundle_body: Value = no_bundle.json().await.unwrap();
    assert_eq!(no_bundle_body["error"]["code"], "WORKER_UNAVAILABLE");
    assert!(
        no_bundle_body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("bundle")
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/assets"))
            .bearer_auth(&admin_token)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );

    support::dist(&dist);
    let ready = create_request(
        &c,
        &origin,
        &admin_token,
        asset_id,
        revision,
        "image-v1",
        "ready",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(ready.status(), 202);
    let count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
    server.stop().await;
}
