mod support;

use asset_nexus_server::{
    artifacts::{MAX_MODEL_EVIDENCE_BYTES, MAX_PNG_BYTES, validate_png},
    http::RunningServer,
    storage::{Store, create_token, digest},
};
use serde_json::{Value, json};

fn token_file(t: &tempfile::TempDir, state: &std::path::Path, role: &str, name: &str) -> String {
    let path = t.path().join(name);
    create_token(state, role, &path).unwrap();
    std::fs::read_to_string(path).unwrap()
}

fn upload_request(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    job_id: &str,
    view: &str,
    bytes: &[u8],
    key: &str,
) -> reqwest::RequestBuilder {
    client
        .post(format!(
            "{origin}/api/v1/worker/jobs/{job_id}/artifacts/{view}"
        ))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .header("Content-Type", "image/png")
        .body(bytes.to_vec())
}

fn complete_request(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    job_id: &str,
    body: Value,
    key: &str,
) -> reqwest::RequestBuilder {
    client
        .post(format!("{origin}/api/v1/worker/jobs/{job_id}/complete"))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .json(&body)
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

async fn register_worker(client: &reqwest::Client, origin: &str, worker: &str) -> Value {
    let body: Value = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(worker)
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": digest(b"register")}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    body
}

async fn claim_job(client: &reqwest::Client, origin: &str, worker: &str, scope: &str) -> Value {
    let body: Value = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(worker)
        .header("Idempotency-Key", "claim")
        .json(&json!({"scopeDigest": digest(scope.as_bytes())}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    body["job"].clone()
}

#[test]
fn evidence_requires_a_complete_bounded_1024_square_png() {
    assert!(validate_png(&support::png(1)).is_ok());
    assert!(validate_png(&support::png_sized(32, 32, 1)).is_err());
    assert!(validate_png(&support::png_sized(1024, 1025, 1)).is_err());
    assert!(validate_png(&support::png_sized(1023, 1024, 1)).is_err());
    assert!(validate_png(b"not a png").is_err());
    assert!(validate_png(&vec![0; MAX_PNG_BYTES + 1]).is_err());
    let mut broken = support::png(2);
    broken.truncate(broken.len() / 2);
    assert!(validate_png(&broken).is_err());
}

#[tokio::test]
async fn assigned_worker_publishes_complete_manifest_and_authorized_evidence_matches_hashes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("shape.obj"), b"v 0 0 0").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let admin = token_file(&t, &state, "admin", "admin");
    let agent = token_file(&t, &state, "agent", "agent");
    let worker = token_file(&t, &state, "capture-worker", "worker");
    let worker_two = token_file(&t, &state, "capture-worker", "worker2");
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let asset = first_asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    let scope = "1".repeat(64);
    assert!(register_worker(&c, &origin, &worker).await["job"].is_null());
    let created: Value = c
        .post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
        .bearer_auth(&agent)
        .header("Idempotency-Key", "create-cap")
        .json(&json!({"assetRevision": revision, "preset": "model-v1"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let claimed: Value = c
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "claim-cap")
        .json(&json!({"scopeDigest": digest(scope.as_bytes())}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let job = &claimed["job"];
    assert_eq!(job["id"], created["id"]);
    let job_id = job["id"].as_str().unwrap();
    let front = support::png(1);
    let right = support::png(2);
    let back = support::png(3);
    let isometric = support::png(4);

    for (token, expected) in [
        (&admin, 403),
        (&agent, 403),
        (&worker_two, 403),
        (&scope, 403),
    ] {
        assert_eq!(
            upload_request(&c, &origin, token, job_id, "front", &front, "denied-upload")
                .send()
                .await
                .unwrap()
                .status(),
            expected
        );
    }
    assert_eq!(
        c.post(format!(
            "{origin}/api/v1/worker/jobs/{job_id}/artifacts/front"
        ))
        .bearer_auth(&worker)
        .header("Idempotency-Key", "bad-media")
        .header("Content-Type", "application/octet-stream")
        .body(front.clone())
        .send()
        .await
        .unwrap()
        .status(),
        415
    );
    let invalid = upload_request(
        &c,
        &origin,
        &worker,
        job_id,
        "front",
        b"not a png",
        "invalid-png",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(invalid.status(), 422);
    assert_eq!(
        invalid.json::<Value>().await.unwrap()["error"]["code"],
        "VALIDATION_ERROR"
    );
    let oversized = upload_request(
        &c,
        &origin,
        &worker,
        job_id,
        "front",
        &vec![0u8; MAX_PNG_BYTES + 1],
        "oversized-png",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(oversized.status(), 413);
    assert_eq!(
        oversized.json::<Value>().await.unwrap()["error"]["code"],
        "TOO_LARGE"
    );
    assert_eq!(
        upload_request(&c, &origin, &worker, job_id, "side", &front, "foreign-view")
            .send()
            .await
            .unwrap()
            .status(),
        422
    );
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

    let uploaded = upload_request(
        &c,
        &origin,
        &worker,
        job_id,
        "front",
        &front,
        "upload-front",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(uploaded.status(), 201);
    let uploaded_body: Value = uploaded.json().await.unwrap();
    assert_eq!(uploaded_body["view"], "front");
    assert_eq!(uploaded_body["sha256"], digest(&front));
    assert_eq!(uploaded_body["sizeBytes"], front.len() as i64);
    let replay = upload_request(
        &c,
        &origin,
        &worker,
        job_id,
        "front",
        &front,
        "upload-front",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(replay.status(), 201);
    assert_eq!(replay.json::<Value>().await.unwrap(), uploaded_body);
    let conflicting_key = upload_request(
        &c,
        &origin,
        &worker,
        job_id,
        "front",
        &right,
        "upload-front",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(conflicting_key.status(), 409);
    assert_eq!(
        conflicting_key.json::<Value>().await.unwrap()["error"]["code"],
        "IDEMPOTENCY_CONFLICT"
    );
    let replaced = upload_request(
        &c,
        &origin,
        &worker,
        job_id,
        "front",
        &right,
        "replace-front",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(replaced.status(), 409);
    assert_eq!(
        replaced.json::<Value>().await.unwrap()["error"]["code"],
        "REVISION_CONFLICT"
    );
    let same_bytes = upload_request(&c, &origin, &worker, job_id, "front", &front, "same-front")
        .send()
        .await
        .unwrap();
    assert_eq!(same_bytes.status(), 201);
    assert_eq!(same_bytes.json::<Value>().await.unwrap(), uploaded_body);
    for (name, bytes, key) in [
        ("right", &right, "upload-right"),
        ("back", &back, "upload-back"),
        ("isometric", &isometric, "upload-isometric"),
    ] {
        assert_eq!(
            upload_request(&c, &origin, &worker, job_id, name, bytes, key)
                .send()
                .await
                .unwrap()
                .status(),
            201
        );
    }
    let db = Store::open(&state).unwrap().connect().unwrap();
    let count: i64 = db
        .query_row(
            "SELECT count(*) FROM artifacts WHERE job_id=?1",
            [job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 4);
    assert_eq!(
        std::fs::read(state.join("captures").join(job_id).join("front.png")).unwrap(),
        front
    );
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

    let manifest = support::manifest(
        asset_id,
        revision,
        "model-v1",
        &[
            ("front", &front),
            ("right", &right),
            ("back", &back),
            ("isometric", &isometric),
        ],
    );
    let mut incomplete = manifest.clone();
    incomplete["views"].as_array_mut().unwrap().pop();
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": incomplete}),
            "incomplete",
        )
        .send()
        .await
        .unwrap()
        .status(),
        422
    );
    let mut wrong_camera = manifest.clone();
    wrong_camera["views"][0]["camera"]["position"] = json!([0, 0, 5]);
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": wrong_camera}),
            "wrong-camera",
        )
        .send()
        .await
        .unwrap()
        .status(),
        422
    );
    let mut wrong_hash = manifest.clone();
    wrong_hash["views"][2]["sha256"] = json!("0".repeat(64));
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": wrong_hash}),
            "wrong-hash",
        )
        .send()
        .await
        .unwrap()
        .status(),
        422
    );
    let mut wrong_warning = manifest.clone();
    wrong_warning["warnings"] = json!(["unknownWarning"]);
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": wrong_warning}),
            "wrong-warning",
        )
        .send()
        .await
        .unwrap()
        .status(),
        422
    );
    let mut wrong_time = manifest.clone();
    wrong_time["capturedAt"] = json!("not-a-timestamp");
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": wrong_time}),
            "wrong-time",
        )
        .send()
        .await
        .unwrap()
        .status(),
        422
    );
    let mut wrong_asset = manifest.clone();
    wrong_asset["assetId"] = json!(uuid::Uuid::new_v4().to_string());
    let wrong_asset_response = complete_request(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "succeeded", "manifest": wrong_asset}),
        "wrong-asset",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(wrong_asset_response.status(), 409);
    assert_eq!(
        wrong_asset_response.json::<Value>().await.unwrap()["error"]["code"],
        "REVISION_CONFLICT"
    );
    let mut wrong_revision = manifest.clone();
    wrong_revision["assetRevision"] = json!("0".repeat(64));
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": wrong_revision}),
            "wrong-revision",
        )
        .send()
        .await
        .unwrap()
        .status(),
        409
    );
    let still_running: Value = c
        .get(format!("{origin}/api/v1/captures/{job_id}"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(still_running["status"], "running");
    assert_eq!(still_running["manifest"], Value::Null);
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

    let completed = complete_request(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "succeeded", "manifest": manifest}),
        "complete-success",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(completed.status(), 200);
    let published: Value = completed.json().await.unwrap();
    assert_eq!(published["status"], "succeeded");
    assert_eq!(published["errorCode"], Value::Null);
    assert_eq!(published["manifest"], manifest);
    let replay = complete_request(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "succeeded", "manifest": manifest}),
        "complete-success",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(replay.status(), 200);
    assert_eq!(replay.json::<Value>().await.unwrap(), published);
    let mut changed_manifest = manifest.clone();
    changed_manifest["capturedAt"] = json!("2026-11-15T00:00:01Z");
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": changed_manifest}),
            "complete-success",
        )
        .send()
        .await
        .unwrap()
        .status(),
        409
    );
    for token in [&worker, &worker_two, &agent] {
        assert_eq!(
            complete_request(
                &c,
                &origin,
                token,
                job_id,
                json!({"status": "succeeded", "manifest": manifest}),
                &uuid::Uuid::new_v4().to_string(),
            )
            .send()
            .await
            .unwrap()
            .status(),
            403
        );
    }

    for (name, bytes) in [
        ("front", &front),
        ("right", &right),
        ("back", &back),
        ("isometric", &isometric),
    ] {
        for token in [&admin, &agent] {
            let response = c
                .get(format!(
                    "{origin}/api/v1/captures/{job_id}/images/{name}.png"
                ))
                .bearer_auth(token)
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 200);
            assert_eq!(response.headers()["content-type"], "image/png");
            assert_eq!(response.bytes().await.unwrap().as_ref(), bytes.as_slice());
        }
        let head = c
            .head(format!(
                "{origin}/api/v1/captures/{job_id}/images/{name}.png"
            ))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap();
        assert_eq!(head.status(), 200);
        assert_eq!(head.headers()["content-type"], "image/png");
        assert_eq!(
            head.headers()["content-length"],
            bytes.len().to_string().as_str()
        );
        assert!(head.bytes().await.unwrap().is_empty());
    }
    for (token, expected) in [(&worker, 403), (&worker_two, 403), (&scope, 401)] {
        assert_eq!(
            c.get(format!(
                "{origin}/api/v1/captures/{job_id}/images/front.png"
            ))
            .bearer_auth(token)
            .send()
            .await
            .unwrap()
            .status(),
            expected
        );
    }
    assert_eq!(
        c.get(format!("{origin}/api/v1/captures/{job_id}/images/side.png"))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        upload_request(
            &c,
            &origin,
            &agent,
            job_id,
            "front",
            &right,
            "agent-replace"
        )
        .send()
        .await
        .unwrap()
        .status(),
        403
    );
    let total: i64 = db
        .query_row(
            "SELECT coalesce(sum(size_bytes),0) FROM artifacts WHERE job_id=?1",
            [job_id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(total > 0);
    assert!(total <= MAX_MODEL_EVIDENCE_BYTES);
    server.stop().await;
}

#[tokio::test]
async fn tampered_evidence_blocks_completion_until_the_exact_bytes_are_restored() {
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
    let scope = "2".repeat(64);
    assert!(register_worker(&c, &origin, &worker).await["job"].is_null());
    assert_eq!(
        c.post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
            .bearer_auth(&admin)
            .header("Idempotency-Key", "create-image")
            .json(&json!({"assetRevision": revision, "preset": "image-v1"}))
            .send()
            .await
            .unwrap()
            .status(),
        202
    );
    let claimed = claim_job(&c, &origin, &worker, &scope).await;
    let job_id = claimed["id"].as_str().unwrap();
    let evidence = support::png(9);
    assert_eq!(
        upload_request(
            &c,
            &origin,
            &worker,
            job_id,
            "image",
            &evidence,
            "upload-image",
        )
        .send()
        .await
        .unwrap()
        .status(),
        201
    );
    let manifest = support::manifest(asset_id, revision, "image-v1", &[("image", &evidence)]);
    let path = state.join("captures").join(job_id).join("image.png");
    std::fs::write(&path, support::png(10)).unwrap();
    let tampered = complete_request(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "succeeded", "manifest": manifest}),
        "complete-tampered",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(tampered.status(), 409);
    assert_eq!(
        tampered.json::<Value>().await.unwrap()["error"]["code"],
        "REVISION_CONFLICT"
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
    assert_eq!(status["status"], "running");
    assert_eq!(status["manifest"], Value::Null);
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
    std::fs::write(&path, &evidence).unwrap();
    let completed = complete_request(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "succeeded", "manifest": manifest}),
        "complete-restored",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(completed.status(), 200);
    let image = c
        .get(format!(
            "{origin}/api/v1/captures/{job_id}/images/image.png"
        ))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap();
    assert_eq!(image.status(), 200);
    assert_eq!(image.bytes().await.unwrap().as_ref(), evidence.as_slice());
    server.stop().await;
}

#[tokio::test]
async fn failed_completion_is_sanitized_strict_and_never_publishes_partial_evidence() {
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
    let worker_two = token_file(&t, &state, "capture-worker", "worker2");
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    let origin = server.origin();
    let asset = first_asset(&c, &origin, &admin).await;
    let asset_id = asset["id"].as_str().unwrap();
    let revision = asset["revision"].as_str().unwrap();
    assert!(register_worker(&c, &origin, &worker).await["job"].is_null());
    assert_eq!(
        c.post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
            .bearer_auth(&admin)
            .header("Idempotency-Key", "create-failure")
            .json(&json!({"assetRevision": revision, "preset": "image-v1"}))
            .send()
            .await
            .unwrap()
            .status(),
        202
    );
    let claimed = claim_job(&c, &origin, &worker, &"3".repeat(64)).await;
    let job_id = claimed["id"].as_str().unwrap();
    let evidence = support::png(11);
    assert_eq!(
        upload_request(
            &c,
            &origin,
            &worker,
            job_id,
            "image",
            &evidence,
            "upload-before-failure",
        )
        .send()
        .await
        .unwrap()
        .status(),
        201
    );
    for (token, key, body) in [
        (
            &worker,
            "failure-null-manifest",
            json!({"status": "failed", "errorCode": "RENDER_FAILED", "manifest": null}),
        ),
        (
            &worker,
            "failure-wrong-code",
            json!({"status": "failed", "errorCode": "TIMEOUT"}),
        ),
        (
            &worker,
            "failure-unknown-field",
            json!({"status": "failed", "errorCode": "RENDER_FAILED", "detail": "raw"}),
        ),
        (
            &worker,
            "failure-succeeded-null-error",
            json!({"status": "succeeded", "manifest": null, "errorCode": null}),
        ),
    ] {
        assert_eq!(
            complete_request(&c, &origin, token, job_id, body, key)
                .send()
                .await
                .unwrap()
                .status(),
            422
        );
    }
    for token in [&admin, &agent, &worker_two] {
        assert_eq!(
            complete_request(
                &c,
                &origin,
                token,
                job_id,
                json!({"status": "failed", "errorCode": "RENDER_FAILED"}),
                &uuid::Uuid::new_v4().to_string(),
            )
            .send()
            .await
            .unwrap()
            .status(),
            403
        );
    }
    let failed = complete_request(
        &c,
        &origin,
        &worker,
        job_id,
        json!({"status": "failed", "errorCode": "RENDER_FAILED"}),
        "failure-valid",
    )
    .send()
    .await
    .unwrap();
    assert_eq!(failed.status(), 200);
    let body: Value = failed.json().await.unwrap();
    assert_eq!(body["status"], "failed");
    assert_eq!(body["errorCode"], "RENDER_FAILED");
    assert_eq!(body["manifest"], Value::Null);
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
    let manifest = support::manifest(asset_id, revision, "image-v1", &[("image", &evidence)]);
    assert_eq!(
        complete_request(
            &c,
            &origin,
            &worker,
            job_id,
            json!({"status": "succeeded", "manifest": manifest}),
            "success-after-failure",
        )
        .send()
        .await
        .unwrap()
        .status(),
        403
    );
    server.stop().await;
}
