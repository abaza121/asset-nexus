mod support;

use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token, digest, revoke_token},
};
use rusqlite::params;
use serde_json::json;
#[tokio::test]
async fn agent_permission_and_rate_matrix_is_enforced_over_real_routes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    let mut ids = Vec::new();
    for role in ["admin", "agent", "capture-worker"] {
        let file = t.path().join(role);
        ids.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    for (method, path) in [
        ("POST", "/api/v1/assets"),
        ("POST", "/api/v1/rescans"),
        ("PATCH", "/api/v1/assets/unknown/annotations"),
        ("GET", "/api/v1/assets/unknown/history"),
        ("POST", "/api/v1/suggestions/unknown/review"),
        ("POST", "/api/v1/worker/claims"),
        ("POST", "/api/v1/worker/jobs/unknown/complete"),
    ] {
        let response = c
            .request(
                method.parse().unwrap(),
                format!("{}{path}", server.origin()),
            )
            .bearer_auth(&tokens[1])
            .header("Idempotency-Key", "denied")
            .json(&serde_json::json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 403, "{path}");
    }
    let url = format!("{}/api/v1/assets", server.origin());
    let mut limited = false;
    for _ in 0..61 {
        let response = c.get(&url).bearer_auth(&tokens[1]).send().await.unwrap();
        if response.status() == 429 {
            assert!(response.headers().contains_key("retry-after"));
            let error: serde_json::Value = response.json().await.unwrap();
            assert_eq!(error["error"]["code"], "RATE_LIMITED");
            limited = true;
            break;
        }
        assert_eq!(response.status(), 200);
    }
    assert!(limited);
    assert_eq!(
        c.get(&url)
            .bearer_auth(&tokens[0])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    revoke_token(&state, &ids[1]).unwrap();
    assert_eq!(
        c.get(&url)
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    server.stop().await;
}

#[tokio::test]
async fn agent_role_matrix_allows_current_reads_and_own_drafts_but_denies_privileged_routes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("model.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let mut ids = Vec::new();
    let mut tokens = Vec::new();
    for role in ["admin", "agent", "agent", "capture-worker"] {
        let file = t.path().join(format!("{role}-{}", uuid::Uuid::new_v4()));
        ids.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let origin = server.origin();
    let store = Store::open(&state).unwrap();
    let asset = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let capture = uuid::Uuid::new_v4().to_string();
    let evidence = support::png(7);
    let directory = state.join("captures").join(&capture);
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("isometric.png"), &evidence).unwrap();
    let db = store.connect().unwrap();
    db.execute(
        "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) \
         VALUES (?1,?2,?3,'model-v1',?4,'succeeded','fixture')",
        params![capture, asset.id, asset.revision, ids[2]],
    )
    .unwrap();
    db.execute(
        "INSERT INTO artifacts VALUES (?1,'isometric',?2,?3)",
        params![capture, digest(&evidence), evidence.len() as i64],
    )
    .unwrap();
    let c = reqwest::Client::new();
    let assets_url = format!("{origin}/api/v1/assets");
    assert_eq!(
        c.get(&assets_url)
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/assets/{}", asset.id))
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let annotation: serde_json::Value = c
        .get(format!("{origin}/api/v1/assets/{}/annotations", asset.id))
        .bearer_auth(&tokens[1])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(annotation["version"], 0);
    assert_eq!(annotation["tags"], json!([]));
    assert_eq!(annotation["description"], "");
    let annotation_keys: Vec<&String> = annotation.as_object().unwrap().keys().collect();
    for key in ["reviewer", "updatedAt", "stale", "history"] {
        assert!(!annotation_keys.iter().any(|value| value.as_str() == key));
    }
    assert_eq!(
        c.get(format!("{origin}/api/v1/suggestions"))
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap()["totalItems"],
        0
    );
    let suggestion_body = json!({
        "assetRevision": asset.revision,
        "expectedAnnotationVersion": 0,
        "captureIds": [capture],
        "model": "supplied-tags; no inference",
        "tags": ["draft"],
        "description": "pending"
    });
    let response = c
        .post(format!("{origin}/api/v1/assets/{}/suggestions", asset.id))
        .bearer_auth(&tokens[1])
        .header("Idempotency-Key", "agent-draft")
        .json(&suggestion_body)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 201);
    let suggestion: serde_json::Value = response.json().await.unwrap();
    let suggestion_id = suggestion["id"].as_str().unwrap().to_owned();
    assert_eq!(suggestion["agent"], ids[1]);
    assert_eq!(
        c.get(format!("{origin}/api/v1/suggestions/{suggestion_id}"))
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/suggestions/{suggestion_id}"))
            .bearer_auth(&tokens[2])
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/suggestions"))
            .bearer_auth(&tokens[2])
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap()["totalItems"],
        0
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/suggestions/{suggestion_id}"))
            .bearer_auth(&tokens[0])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/assets/{}/history", asset.id))
            .bearer_auth(&tokens[0])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("{origin}/api/v1/captures/{capture}"))
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap()["status"],
        "succeeded"
    );
    let evidence_url = format!("{origin}/api/v1/captures/{capture}/images/isometric.png");
    for token in [&tokens[0], &tokens[1], &tokens[2]] {
        let response = c
            .get(&evidence_url)
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "image/png");
        assert_eq!(
            response.bytes().await.unwrap().as_ref(),
            evidence.as_slice()
        );
        let head = c
            .head(&evidence_url)
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        assert_eq!(head.headers()["content-length"], evidence.len().to_string());
        assert!(head.bytes().await.unwrap().is_empty());
    }
    for (method, path, body) in [
        ("POST", "/api/v1/assets", json!({})),
        ("POST", "/api/v1/rescans", json!({})),
        (
            "PATCH",
            &format!("/api/v1/assets/{}/annotations", asset.id),
            json!({"assetRevision":asset.revision,"expectedVersion":0,"tags":[],"description":""}),
        ),
        (
            "GET",
            &format!("/api/v1/assets/{}/history", asset.id),
            json!(null),
        ),
        (
            "POST",
            &format!("/api/v1/suggestions/{suggestion_id}/review"),
            json!({"decision":"accept","assetRevision":asset.revision,"expectedAnnotationVersion":0,"tags":[],"description":""}),
        ),
        (
            "POST",
            "/api/v1/worker/claims",
            json!({"scopeDigest":"a".repeat(64)}),
        ),
        (
            "POST",
            &format!("/api/v1/worker/jobs/{capture}/heartbeat"),
            json!({}),
        ),
        (
            "POST",
            &format!("/api/v1/worker/jobs/{capture}/complete"),
            json!({}),
        ),
        (
            "POST",
            &format!("/api/v1/worker/jobs/{capture}/artifacts/isometric"),
            json!({}),
        ),
        ("GET", &format!("/capture/{capture}"), json!(null)),
        (
            "GET",
            &format!("/api/v1/worker/jobs/{capture}"),
            json!(null),
        ),
    ] {
        let mut request = c
            .request(method.parse().unwrap(), format!("{origin}{path}"))
            .bearer_auth(&tokens[1])
            .header("Idempotency-Key", "denied-route");
        if method != "GET" {
            request = request.json(&body);
        }
        assert_eq!(
            request.send().await.unwrap().status(),
            403,
            "{method} {path}"
        );
    }
    for path in ["/api/v1/assets", "/api/v1/suggestions"] {
        assert_eq!(
            c.get(format!("{origin}{path}"))
                .bearer_auth(&tokens[3])
                .send()
                .await
                .unwrap()
                .status(),
            403,
            "worker {path}"
        );
    }
    assert_eq!(
        c.post(format!("{origin}/api/v1/assets/{}/suggestions", asset.id))
            .bearer_auth(&tokens[3])
            .header("Idempotency-Key", "worker-draft")
            .json(&suggestion_body)
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    std::fs::write(root.join("model.obj"), b"v 2 0 0").unwrap();
    asset_nexus_server::library::scan(&store, &root, &tokio_util::sync::CancellationToken::new())
        .unwrap();
    assert_eq!(
        c.get(&evidence_url)
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    server.stop().await;
}

#[tokio::test]
async fn agent_capture_rate_limit_is_per_principal_and_queue_and_body_budgets_remain() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let mut ids = Vec::new();
    let mut tokens = Vec::new();
    for role in ["admin", "agent", "agent", "capture-worker"] {
        let file = t.path().join(format!("{role}-{}", uuid::Uuid::new_v4()));
        ids.push(create_token(&state, role, &file).unwrap());
        tokens.push(std::fs::read_to_string(file).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let origin = server.origin();
    let store = Store::open(&state).unwrap();
    let asset = asset_nexus_server::library::list(&store, "", None, 1, 50)
        .unwrap()
        .items
        .remove(0);
    let c = reqwest::Client::new();
    let register = c
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&tokens[3])
        .header("Idempotency-Key", "register")
        .json(&json!({"scopeDigest": "a".repeat(64)}))
        .send()
        .await
        .unwrap();
    assert_eq!(register.status(), 200);
    let capture_url = format!("{origin}/api/v1/assets/{}/captures", asset.id);
    let body = json!({"assetRevision": asset.revision, "preset": "model-v1"});
    for index in 0..6 {
        let response = c
            .post(&capture_url)
            .bearer_auth(&tokens[1])
            .header("Idempotency-Key", format!("agent-one-{index}"))
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 202, "capture {index}");
    }
    let limited = c
        .post(&capture_url)
        .bearer_auth(&tokens[1])
        .header("Idempotency-Key", "agent-one-6")
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(limited.status(), 429);
    let retry_after = limited.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    assert!((1..=60).contains(&retry_after));
    let error: serde_json::Value = limited.json().await.unwrap();
    assert_eq!(error["error"]["code"], "RATE_LIMITED");
    assert_eq!(
        c.get(format!("{origin}/api/v1/assets"))
            .bearer_auth(&tokens[1])
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let other = c
        .post(&capture_url)
        .bearer_auth(&tokens[2])
        .header("Idempotency-Key", "agent-two-0")
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(other.status(), 202);
    for index in 0..25 {
        let response = c
            .post(&capture_url)
            .bearer_auth(&tokens[0])
            .header("Idempotency-Key", format!("admin-fill-{index}"))
            .json(&body)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 202, "fill {index}");
    }
    let full = c
        .post(&capture_url)
        .bearer_auth(&tokens[0])
        .header("Idempotency-Key", "admin-overflow")
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(full.status(), 503);
    let full_body: serde_json::Value = full.json().await.unwrap();
    assert_eq!(full_body["error"]["code"], "BUSY");
    let queued: i64 = store
        .connect()
        .unwrap()
        .query_row(
            "SELECT count(*) FROM captures WHERE status='queued'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(queued, 32);
    let oversized = json!({
        "assetRevision": asset.revision,
        "expectedAnnotationVersion": 0,
        "captureIds": ["x"],
        "model": "fixture",
        "tags": [],
        "description": "x".repeat(70_000)
    });
    let response = c
        .post(format!("{origin}/api/v1/assets/{}/suggestions", asset.id))
        .bearer_auth(&tokens[1])
        .header("Idempotency-Key", "oversized-body")
        .json(&oversized)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 413);
    assert_eq!(
        response.json::<serde_json::Value>().await.unwrap()["error"]["code"],
        "TOO_LARGE"
    );
    let _ = ids;
    server.stop().await;
}

#[tokio::test]
async fn agent_timed_out_receipts_replay_as_in_progress_and_conflicts_or_revocation_are_shared() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let admin_path = t.path().join("admin");
    let _admin_id = create_token(&state, "admin", &admin_path).unwrap();
    let _admin = std::fs::read_to_string(admin_path).unwrap();
    let agent_path = t.path().join("agent");
    let agent_id = create_token(&state, "agent", &agent_path).unwrap();
    let agent = std::fs::read_to_string(agent_path).unwrap();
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
        "model": "supplied-tags; no inference",
        "tags": ["draft"],
        "description": "pending"
    });
    let path = format!("/api/v1/assets/{}/suggestions", asset.id);
    let route = format!("POST {path}");
    let hash = digest(serde_json::to_string(&body).unwrap().as_bytes());
    store
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO receipts(principal,route,key,request_hash,status,outcome) \
             VALUES (?1,?2,'timed-out',?3,NULL,NULL)",
            params![agent_id, route, hash],
        )
        .unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}{path}", server.origin());
    let post = |key: &str, payload: serde_json::Value| {
        c.post(&url)
            .bearer_auth(&agent)
            .header("Idempotency-Key", key)
            .json(&payload)
    };
    let pending = post("timed-out", body.clone()).send().await.unwrap();
    assert_eq!(pending.status(), 409);
    assert_eq!(
        pending.json::<serde_json::Value>().await.unwrap()["error"]["code"],
        "IN_PROGRESS"
    );
    let count: i64 = store
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM suggestions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    let created = post("ok", body.clone()).send().await.unwrap();
    assert_eq!(created.status(), 201);
    let created: serde_json::Value = created.json().await.unwrap();
    let replay = post("ok", body.clone()).send().await.unwrap();
    assert_eq!(replay.status(), 201);
    assert_eq!(replay.json::<serde_json::Value>().await.unwrap(), created);
    let mut changed = body.clone();
    changed["tags"] = json!(["changed"]);
    let conflict = post("ok", changed).send().await.unwrap();
    assert_eq!(conflict.status(), 409);
    assert_eq!(
        conflict.json::<serde_json::Value>().await.unwrap()["error"]["code"],
        "IDEMPOTENCY_CONFLICT"
    );
    let count: i64 = store
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM suggestions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
    revoke_token(&state, &agent_id).unwrap();
    assert_eq!(post("ok", body).send().await.unwrap().status(), 401);
    assert_eq!(
        c.get(format!("{}/api/v1/suggestions", server.origin()))
            .bearer_auth(&agent)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    server.stop().await;
}
