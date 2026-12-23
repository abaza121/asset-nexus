mod support;

use asset_nexus_server::{
    artifacts::MAX_PNG_BYTES,
    capture,
    http::RunningServer,
    library,
    storage::{Store, create_token, digest},
};
use rusqlite::params;
use serde_json::{Value, json};

fn token_file(t: &tempfile::TempDir, state: &std::path::Path, role: &str, name: &str) -> String {
    let path = t.path().join(name);
    create_token(state, role, &path).unwrap();
    std::fs::read_to_string(path).unwrap()
}

async fn first_asset(client: &reqwest::Client, origin: &str, token: &str) -> Value {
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

async fn register_worker(client: &reqwest::Client, origin: &str, worker: &str) {
    let response = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(worker)
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": digest(b"register")}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert!(response.json::<Value>().await.unwrap()["job"].is_null());
}

async fn claim_job(
    client: &reqwest::Client,
    origin: &str,
    worker: &str,
    key: &str,
    scope: &str,
) -> Value {
    let response = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(worker)
        .header("Idempotency-Key", key)
        .json(&json!({"scopeDigest": digest(scope.as_bytes())}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    let body: Value = response.json().await.unwrap();
    assert!(body["job"].is_object());
    body["job"].clone()
}

async fn create_capture(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    asset_id: &str,
    revision: &str,
    preset: &str,
    key: &str,
) -> Value {
    let response = client
        .post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .json(&json!({"assetRevision": revision, "preset": preset}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 202);
    response.json().await.unwrap()
}

async fn upload(
    client: &reqwest::Client,
    origin: &str,
    worker: &str,
    job_id: &str,
    view: &str,
    bytes: &[u8],
    key: &str,
) {
    let response = client
        .post(format!(
            "{origin}/api/v1/worker/jobs/{job_id}/artifacts/{view}"
        ))
        .bearer_auth(worker)
        .header("Idempotency-Key", key)
        .header("Content-Type", "image/png")
        .body(bytes.to_vec())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 201);
}

async fn complete(
    client: &reqwest::Client,
    origin: &str,
    worker: &str,
    job_id: &str,
    body: Value,
    key: &str,
) -> reqwest::Response {
    client
        .post(format!("{origin}/api/v1/worker/jobs/{job_id}/complete"))
        .bearer_auth(worker)
        .header("Idempotency-Key", key)
        .json(&body)
        .send()
        .await
        .unwrap()
}

async fn status(client: &reqwest::Client, origin: &str, token: &str, id: &str) -> Value {
    client
        .get(format!("{origin}/api/v1/captures/{id}"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

async fn rescan(client: &reqwest::Client, origin: &str, token: &str, key: &str) {
    let created: Value = client
        .post(format!("{origin}/api/v1/rescans"))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let url = format!("{origin}{}", created["statusUrl"].as_str().unwrap());
    for _ in 0..100 {
        let result: Value = client
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if result["status"] == "succeeded" {
            return;
        }
        assert!(
            result["status"] == "queued" || result["status"] == "running",
            "rescan failed: {result}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("rescan did not finish");
}

#[tokio::test]
async fn restart_fails_abandoned_jobs_without_rerunning_or_losing_identity() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let admin = create_token(&state, "admin", &t.path().join("admin")).unwrap();
    let worker = create_token(&state, "capture-worker", &t.path().join("worker")).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    server.stop().await;
    let store = Store::open(&state).unwrap();
    let asset = library::list(&store, "", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let db = store.connect().unwrap();
    let mut ids = Vec::new();
    for status in ["queued", "running"] {
        let id = uuid::Uuid::new_v4().to_string();
        ids.push(id.clone());
        db.execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,worker,started_ms,lease_ms,created_at) \
             VALUES (?1,?2,?3,'model-v1',?4,?5,?6,?7,?8,'fixture')",
            params![
                id,
                asset.id,
                asset.revision,
                admin,
                status,
                worker,
                capture::millis(),
                capture::millis() + capture::LEASE_MS
            ],
        )
        .unwrap();
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM captures WHERE status='failed' AND error_code='WORKER_LOST'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 2);
    assert_eq!(ids.len(), 2);
    for id in &ids {
        let job = asset_nexus_server::capture::job(&db, id).unwrap();
        assert_eq!(job["status"], "failed");
        assert_eq!(job["errorCode"], "WORKER_LOST");
        assert_eq!(job["assetId"], asset.id);
        assert_eq!(job["assetRevision"], asset.revision);
    }
    let worker_rows: i64 = db
        .query_row("SELECT count(*) FROM workers", [], |row| row.get(0))
        .unwrap();
    assert_eq!(worker_rows, 0);
    assert_eq!(
        library::list(&store, "", None, 1, 50).unwrap().items[0].id,
        asset.id
    );
    server.stop().await;
}

#[tokio::test]
async fn restart_cleans_only_recorded_incomplete_artifacts_and_preserves_succeeded_evidence() {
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
    let worker_two = token_file(&t, &state, "capture-worker", "worker2");
    let server = RunningServer::start(&root, &state, 0, Some(dist.clone()))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let asset = first_asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    register_worker(&c, &origin, &worker).await;

    let completed = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "model-v1",
        "completed-create",
    )
    .await;
    let completed_id = completed["id"].as_str().unwrap().to_owned();
    let completed_claim = claim_job(&c, &origin, &worker, "completed-claim", &"a".repeat(64)).await;
    assert_eq!(completed_claim["id"], completed_id);
    let fronts = [
        ("front", support::png(21)),
        ("right", support::png(22)),
        ("back", support::png(23)),
        ("isometric", support::png(24)),
    ];
    let manifest = support::manifest(
        asset_id,
        revision,
        "model-v1",
        &fronts
            .iter()
            .map(|(name, bytes)| (*name, bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    for (name, bytes) in &fronts {
        upload(
            &c,
            &origin,
            &worker,
            &completed_id,
            name,
            bytes,
            &format!("completed-{name}"),
        )
        .await;
    }
    let published = complete(
        &c,
        &origin,
        &worker,
        &completed_id,
        json!({"status": "succeeded", "manifest": manifest}),
        "completed-complete",
    )
    .await;
    assert_eq!(published.status(), 200);
    let published: Value = published.json().await.unwrap();
    assert_eq!(published["status"], "succeeded");

    let running = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "model-v1",
        "running-create",
    )
    .await;
    let running_id = running["id"].as_str().unwrap().to_owned();
    let canceled = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "model-v1",
        "canceled-create",
    )
    .await;
    let canceled_id = canceled["id"].as_str().unwrap().to_owned();
    let running_claim = claim_job(&c, &origin, &worker, "running-claim", &"b".repeat(64)).await;
    assert_eq!(running_claim["id"], running_id);
    let canceled_claim =
        claim_job(&c, &origin, &worker_two, "canceled-claim", &"c".repeat(64)).await;
    assert_eq!(canceled_claim["id"], canceled_id);
    let partial = support::png(31);
    upload(
        &c,
        &origin,
        &worker,
        &running_id,
        "front",
        &partial,
        "running-front",
    )
    .await;
    upload(
        &c,
        &origin,
        &worker_two,
        &canceled_id,
        "front",
        &partial,
        "canceled-front",
    )
    .await;
    let cancel = c
        .post(format!("{origin}/api/v1/captures/{canceled_id}/cancel"))
        .bearer_auth(&admin)
        .header("Idempotency-Key", "cancel-third")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(cancel.status(), 200);
    assert_eq!(cancel.json::<Value>().await.unwrap()["status"], "canceled");
    let running_dir = state.join("captures").join(&running_id);
    let keep = running_dir.join("keep.bin");
    std::fs::write(&keep, b"unrelated unrecorded file").unwrap();
    let stray = state.join("captures").join("stray");
    std::fs::create_dir_all(&stray).unwrap();
    std::fs::write(stray.join("keep.txt"), b"stray").unwrap();
    assert!(running_dir.join("front.png").is_file());
    assert!(
        state
            .join("captures")
            .join(&canceled_id)
            .join("front.png")
            .is_file()
    );

    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let origin = server.origin();
    let db = Store::open(&state).unwrap().connect().unwrap();
    let running_status: Value = status(&c, &origin, &admin, &running_id).await;
    assert_eq!(running_status["status"], "failed");
    assert_eq!(running_status["errorCode"], "WORKER_LOST");
    assert_eq!(running_status["manifest"], Value::Null);
    let canceled_status: Value = status(&c, &origin, &admin, &canceled_id).await;
    assert_eq!(canceled_status["status"], "canceled");
    let completed_status: Value = status(&c, &origin, &admin, &completed_id).await;
    assert_eq!(completed_status["status"], "succeeded");
    assert_eq!(completed_status["manifest"], manifest);

    let artifact_jobs: Vec<String> = db
        .prepare("SELECT DISTINCT job_id FROM artifacts ORDER BY job_id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(artifact_jobs, vec![completed_id.clone()]);
    assert!(!running_dir.join("front.png").exists());
    assert!(
        !state
            .join("captures")
            .join(&canceled_id)
            .join("front.png")
            .exists()
    );
    assert_eq!(std::fs::read(&keep).unwrap(), b"unrelated unrecorded file");
    assert_eq!(std::fs::read(stray.join("keep.txt")).unwrap(), b"stray");
    for (name, bytes) in &fronts {
        let response = c
            .get(format!(
                "{origin}/api/v1/captures/{completed_id}/images/{name}.png"
            ))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.bytes().await.unwrap().as_ref(), bytes.as_slice());
    }
    for id in [&running_id, &canceled_id] {
        assert_eq!(
            c.get(format!("{origin}/api/v1/captures/{id}/images/front.png"))
                .bearer_auth(&admin)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    assert_eq!(
        c.get(format!("{origin}/api/v1/assets"))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let suggestion = c
        .post(format!("{origin}/api/v1/assets/{asset_id}/suggestions"))
        .bearer_auth(&agent)
        .header("Idempotency-Key", "evidence-reference")
        .json(&json!({
            "assetRevision": revision,
            "expectedAnnotationVersion": 0,
            "captureIds": [completed_id],
            "model": "supplied fixture tags; no inference",
            "tags": ["saved-evidence"],
            "description": "Evidence survived service restart."
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(suggestion.status(), 201);
    let suggestion: Value = suggestion.json().await.unwrap();
    assert_eq!(suggestion["captureIds"], json!([completed_id]));
    server.stop().await;
}

#[tokio::test]
async fn changed_content_fails_completion_with_revision_conflict_and_no_stale_evidence() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0\n").unwrap();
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
    let asset = first_asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap().to_owned();
    let first_revision = asset["revision"].as_str().unwrap().to_owned();
    register_worker(&c, &origin, &worker).await;
    let job = create_capture(
        &c,
        &origin,
        &admin,
        &asset_id,
        &first_revision,
        "model-v1",
        "first-job",
    )
    .await;
    let job_id = job["id"].as_str().unwrap().to_owned();
    let claimed = claim_job(&c, &origin, &worker, "first-claim", &"d".repeat(64)).await;
    assert_eq!(claimed["id"], job_id);
    let views = [
        ("front", support::png(41)),
        ("right", support::png(42)),
        ("back", support::png(43)),
        ("isometric", support::png(44)),
    ];
    let manifest = support::manifest(
        &asset_id,
        &first_revision,
        "model-v1",
        &views
            .iter()
            .map(|(name, bytes)| (*name, bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    for (name, bytes) in &views {
        upload(
            &c,
            &origin,
            &worker,
            &job_id,
            name,
            bytes,
            &format!("first-{name}"),
        )
        .await;
    }
    std::fs::write(root.join("a.obj"), b"v 1 0 0\n").unwrap();
    let response = complete(
        &c,
        &origin,
        &worker,
        &job_id,
        json!({"status": "succeeded", "manifest": manifest}),
        "first-complete",
    )
    .await;
    assert_eq!(response.status(), 409);
    let body: Value = response.json().await.unwrap();
    assert_eq!(body["error"]["code"], "REVISION_CONFLICT");
    let failed = status(&c, &origin, &admin, &job_id).await;
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["errorCode"], "REVISION_CONFLICT");
    assert_eq!(failed["manifest"], Value::Null);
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
    let failed_replay = c
        .post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
        .bearer_auth(&admin)
        .header("Idempotency-Key", "first-job")
        .json(&json!({"assetRevision": first_revision, "preset": "model-v1"}))
        .send()
        .await
        .unwrap();
    assert_eq!(failed_replay.status(), 202);
    let failed_replay: Value = failed_replay.json().await.unwrap();
    assert_eq!(failed_replay["id"], job_id);
    assert_eq!(failed_replay["status"], "failed");
    assert_eq!(failed_replay["errorCode"], "REVISION_CONFLICT");
    let captures: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(captures, 1);

    rescan(&c, &origin, &admin, "rescan-after-edit").await;
    let updated = first_asset(&c, &origin, &admin).await;
    let second_revision = updated["revision"].as_str().unwrap().to_owned();
    assert_ne!(second_revision, first_revision);
    let second = create_capture(
        &c,
        &origin,
        &admin,
        &asset_id,
        &second_revision,
        "model-v1",
        "second-job",
    )
    .await;
    let second_id = second["id"].as_str().unwrap().to_owned();
    let claimed = claim_job(&c, &origin, &worker, "second-claim", &"e".repeat(64)).await;
    assert_eq!(claimed["id"], second_id);
    let second_manifest = support::manifest(
        &asset_id,
        &second_revision,
        "model-v1",
        &views
            .iter()
            .map(|(name, bytes)| (*name, bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    for (name, bytes) in &views {
        upload(
            &c,
            &origin,
            &worker,
            &second_id,
            name,
            bytes,
            &format!("second-{name}"),
        )
        .await;
    }
    std::fs::write(root.join("a.obj"), b"v 2 0 0\n").unwrap();
    rescan(&c, &origin, &admin, "rescan-before-second-complete").await;
    let latest = first_asset(&c, &origin, &admin).await;
    assert_ne!(latest["revision"], second_revision);
    let response = complete(
        &c,
        &origin,
        &worker,
        &second_id,
        json!({"status": "succeeded", "manifest": second_manifest}),
        "second-complete",
    )
    .await;
    assert_eq!(response.status(), 409);
    assert_eq!(
        response.json::<Value>().await.unwrap()["error"]["code"],
        "REVISION_CONFLICT"
    );
    let failed = status(&c, &origin, &admin, &second_id).await;
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["errorCode"], "REVISION_CONFLICT");
    assert_eq!(failed["manifest"], Value::Null);
    assert_eq!(
        c.get(format!(
            "{origin}/api/v1/captures/{second_id}/images/front.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .status(),
        404
    );
    server.stop().await;
}

#[tokio::test]
async fn cancel_complete_races_resolve_consistently_and_create_replay_never_reruns() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let admin = token_file(&t, &state, "admin", "admin");
    let agent = token_file(&t, &state, "agent", "agent");
    let worker = token_file(&t, &state, "capture-worker", "worker");
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let asset = first_asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    register_worker(&c, &origin, &worker).await;

    let raced = create_capture(
        &c,
        &origin,
        &agent,
        asset_id,
        revision,
        "image-v1",
        "raced-create",
    )
    .await;
    let raced_id = raced["id"].as_str().unwrap().to_owned();
    let claimed = claim_job(&c, &origin, &worker, "raced-claim", &"f".repeat(64)).await;
    assert_eq!(claimed["id"], raced_id);
    let evidence = support::png(51);
    upload(
        &c,
        &origin,
        &worker,
        &raced_id,
        "image",
        &evidence,
        "raced-upload",
    )
    .await;
    let manifest = support::manifest(asset_id, revision, "image-v1", &[("image", &evidence)]);
    let cancel_future = c
        .post(format!("{origin}/api/v1/captures/{raced_id}/cancel"))
        .bearer_auth(&agent)
        .header("Idempotency-Key", "raced-cancel")
        .json(&json!({}))
        .send();
    let complete_future = c
        .post(format!("{origin}/api/v1/worker/jobs/{raced_id}/complete"))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "raced-complete")
        .json(&json!({"status": "succeeded", "manifest": manifest}))
        .send();
    let (cancel_response, complete_response) = tokio::join!(cancel_future, complete_future);
    let cancel_response = cancel_response.unwrap();
    let complete_response = complete_response.unwrap();
    assert_eq!(cancel_response.status(), 200);
    let cancel_body: Value = cancel_response.json().await.unwrap();
    let final_job = status(&c, &origin, &agent, &raced_id).await;
    if complete_response.status() == 200 {
        let complete_body: Value = complete_response.json().await.unwrap();
        assert_eq!(complete_body["status"], "succeeded");
        assert_eq!(cancel_body["status"], "succeeded");
        assert_eq!(final_job["status"], "succeeded");
        assert_eq!(final_job["manifest"], manifest);
        let image = c
            .get(format!(
                "{origin}/api/v1/captures/{raced_id}/images/image.png"
            ))
            .bearer_auth(&agent)
            .send()
            .await
            .unwrap();
        assert_eq!(image.status(), 200);
        assert_eq!(image.bytes().await.unwrap().as_ref(), evidence.as_slice());
    } else {
        assert_eq!(complete_response.status(), 403);
        assert_eq!(cancel_body["status"], "canceled");
        assert_eq!(final_job["status"], "canceled");
        assert_eq!(final_job["manifest"], Value::Null);
        assert_eq!(
            c.get(format!(
                "{origin}/api/v1/captures/{raced_id}/images/image.png"
            ))
            .bearer_auth(&agent)
            .send()
            .await
            .unwrap()
            .status(),
            404
        );
    }
    let replay = c
        .post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
        .bearer_auth(&agent)
        .header("Idempotency-Key", "raced-create")
        .json(&json!({"assetRevision": revision, "preset": "image-v1"}))
        .send()
        .await
        .unwrap();
    assert_eq!(replay.status(), 202);
    let replay_body: Value = replay.json().await.unwrap();
    assert_eq!(replay_body["id"], raced_id);
    assert_eq!(replay_body["status"], final_job["status"]);
    let count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM captures", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);

    let canceled = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "image-v1",
        "canceled-create",
    )
    .await;
    let canceled_id = canceled["id"].as_str().unwrap().to_owned();
    let claimed = claim_job(&c, &origin, &worker, "canceled-claim", &"1".repeat(64)).await;
    assert_eq!(claimed["id"], canceled_id);
    let second_evidence = support::png(52);
    upload(
        &c,
        &origin,
        &worker,
        &canceled_id,
        "image",
        &second_evidence,
        "canceled-upload",
    )
    .await;
    let cancel = c
        .post(format!("{origin}/api/v1/captures/{canceled_id}/cancel"))
        .bearer_auth(&admin)
        .header("Idempotency-Key", "cancel-before-complete")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(cancel.status(), 200);
    assert_eq!(cancel.json::<Value>().await.unwrap()["status"], "canceled");
    let second_manifest = support::manifest(
        asset_id,
        revision,
        "image-v1",
        &[("image", &second_evidence)],
    );
    let late_complete = complete(
        &c,
        &origin,
        &worker,
        &canceled_id,
        json!({"status": "succeeded", "manifest": second_manifest}),
        "late-complete",
    )
    .await;
    assert_eq!(late_complete.status(), 403);
    let late_upload = c
        .post(format!(
            "{origin}/api/v1/worker/jobs/{canceled_id}/artifacts/image"
        ))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "late-upload")
        .header("Content-Type", "image/png")
        .body(second_evidence.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(late_upload.status(), 403);
    let canceled_job = status(&c, &origin, &admin, &canceled_id).await;
    assert_eq!(canceled_job["status"], "canceled");
    assert_eq!(canceled_job["manifest"], Value::Null);
    assert_eq!(
        c.get(format!(
            "{origin}/api/v1/captures/{canceled_id}/images/image.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .status(),
        404
    );

    let completed = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "image-v1",
        "completed-create",
    )
    .await;
    let completed_id = completed["id"].as_str().unwrap().to_owned();
    let claimed = claim_job(&c, &origin, &worker, "completed-claim", &"2".repeat(64)).await;
    assert_eq!(claimed["id"], completed_id);
    let third_evidence = support::png(53);
    upload(
        &c,
        &origin,
        &worker,
        &completed_id,
        "image",
        &third_evidence,
        "completed-upload",
    )
    .await;
    let third_manifest = support::manifest(
        asset_id,
        revision,
        "image-v1",
        &[("image", &third_evidence)],
    );
    let completed_response = complete(
        &c,
        &origin,
        &worker,
        &completed_id,
        json!({"status": "succeeded", "manifest": third_manifest}),
        "completed-complete",
    )
    .await;
    assert_eq!(completed_response.status(), 200);
    let cancel_after = c
        .post(format!("{origin}/api/v1/captures/{completed_id}/cancel"))
        .bearer_auth(&admin)
        .header("Idempotency-Key", "cancel-after-success")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(cancel_after.status(), 200);
    assert_eq!(
        cancel_after.json::<Value>().await.unwrap()["status"],
        "succeeded"
    );
    assert_eq!(
        c.get(format!(
            "{origin}/api/v1/captures/{completed_id}/images/image.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .status(),
        200
    );
    server.stop().await;
}

#[tokio::test]
async fn renderer_failures_and_excessive_uploads_leave_service_responsive_without_evidence() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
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
    let asset = first_asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    register_worker(&c, &origin, &worker).await;
    let job = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "image-v1",
        "crash-create",
    )
    .await;
    let job_id = job["id"].as_str().unwrap();
    let claimed = claim_job(&c, &origin, &worker, "crash-claim", &"3".repeat(64)).await;
    assert_eq!(claimed["id"], job_id);
    let oversized = c
        .post(format!(
            "{origin}/api/v1/worker/jobs/{job_id}/artifacts/image"
        ))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "too-large")
        .header("Content-Type", "image/png")
        .body(vec![0u8; MAX_PNG_BYTES + 1])
        .send()
        .await
        .unwrap();
    assert_eq!(oversized.status(), 413);
    assert_eq!(
        oversized.json::<Value>().await.unwrap()["error"]["code"],
        "TOO_LARGE"
    );
    let failed = complete(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "failed", "errorCode": "RENDER_FAILED"}),
        "crash-complete",
    )
    .await;
    assert_eq!(failed.status(), 200);
    let failed: Value = failed.json().await.unwrap();
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["errorCode"], "RENDER_FAILED");
    assert_eq!(failed["manifest"], Value::Null);
    assert_eq!(
        c.get(format!(
            "{origin}/api/v1/captures/{job_id}/images/image.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .status(),
        404
    );
    let second = create_capture(
        &c,
        &origin,
        &admin,
        asset_id,
        revision,
        "image-v1",
        "lost-create",
    )
    .await;
    let second_id = second["id"].as_str().unwrap();
    let claimed = claim_job(&c, &origin, &worker, "lost-claim", &"4".repeat(64)).await;
    assert_eq!(claimed["id"], second_id);
    let db = Store::open(&state).unwrap().connect().unwrap();
    db.execute("UPDATE captures SET lease_ms=0 WHERE id=?1", [second_id])
        .unwrap();
    let lost = status(&c, &origin, &admin, second_id).await;
    assert_eq!(lost["status"], "failed");
    assert_eq!(lost["errorCode"], "WORKER_LOST");
    assert_eq!(lost["manifest"], Value::Null);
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
        c.get(format!(
            "{origin}/api/v1/captures/{second_id}/images/image.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .status(),
        404
    );
    server.stop().await;
}
