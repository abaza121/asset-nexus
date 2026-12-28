use asset_nexus_server::{
    http::RunningServer,
    storage::{create_token, revoke_token},
};
use reqwest::StatusCode;
async fn expect_error(response: reqwest::Response, status: u16, code: &str, forbidden: &[&str]) {
    assert_eq!(response.status().as_u16(), status);
    assert!(
        response
            .headers()
            .get("access-control-allow-origin")
            .is_none()
    );
    let body = response.text().await.unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(parsed.as_object().unwrap().len(), 1);
    assert_eq!(parsed["error"].as_object().unwrap().len(), 3);
    assert_eq!(parsed["error"]["code"], code);
    assert!(
        parsed["error"]["message"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
    );
    assert!(
        parsed["error"]["requestId"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
    );
    for value in forbidden {
        assert!(!body.contains(value));
    }
}
#[tokio::test]
async fn loopback_boundary_roles_origins_and_errors() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let mut tokens = Vec::new();
    for role in ["admin", "agent", "capture-worker"] {
        let path = t.path().join(role);
        create_token(&state, role, &path).unwrap();
        tokens.push(std::fs::read_to_string(path).unwrap());
    }
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    assert_eq!(server.address.ip().to_string(), "127.0.0.1");
    let client = reqwest::Client::new();
    let url = format!("{}/api/v1/assets", server.origin());
    assert_eq!(
        client.get(&url).send().await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    for token in &tokens[..2] {
        let response = client.get(&url).bearer_auth(token).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.json::<serde_json::Value>().await.unwrap()["totalItems"],
            0
        );
    }
    assert_eq!(
        client
            .get(&url)
            .bearer_auth(&tokens[2])
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    for origin in ["null", "https://evil.example", "http://localhost:8787"] {
        assert_eq!(
            client
                .get(&url)
                .bearer_auth(&tokens[0])
                .header("Origin", origin)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        client
            .get(&url)
            .bearer_auth(&tokens[0])
            .header("Origin", server.origin())
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    for (name, value) in [
        ("Host", "localhost"),
        ("X-Forwarded-Host", "evil.example"),
        ("Forwarded", "host=evil.example"),
    ] {
        assert_eq!(
            client
                .get(&url)
                .bearer_auth(&tokens[0])
                .header(name, value)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    for (method, path, status) in [
        ("GET", "/api/v1/absent", 404),
        ("DELETE", "/api/v1/assets", 405),
        ("GET", "/files/missing.png", 404),
    ] {
        let response = client
            .request(
                method.parse().unwrap(),
                format!("{}{path}", server.origin()),
            )
            .bearer_auth(&tokens[0])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), status);
        assert!(
            response
                .headers()
                .get("access-control-allow-origin")
                .is_none()
        );
        if status == 405 {
            assert!(response.headers().contains_key("allow"));
            assert!(
                response.headers()["allow"]
                    .to_str()
                    .unwrap()
                    .contains("POST")
            );
        }
        let body = response.text().await.unwrap();
        let error: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert!(error["error"]["requestId"].is_string());
        assert!(!body.contains(&tokens[0]));
        assert!(!body.contains(&t.path().to_string_lossy().to_string()));
    }
    server.stop().await;
}
#[tokio::test]
async fn revoked_tokens_role_limits_and_malformed_requests_use_common_errors() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let mut secrets = Vec::new();
    let mut ids = Vec::new();
    for role in ["admin", "agent", "capture-worker"] {
        let path = t.path().join(role);
        ids.push(create_token(&state, role, &path).unwrap());
        secrets.push(std::fs::read_to_string(path).unwrap());
    }
    let revoked_path = t.path().join("revoked-admin");
    let revoked_id = create_token(&state, "admin", &revoked_path).unwrap();
    let revoked_secret = std::fs::read_to_string(revoked_path).unwrap();
    revoke_token(&state, &revoked_id).unwrap();
    let admin = secrets[0].clone();
    let agent = secrets[1].clone();
    let worker = secrets[2].clone();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let client = reqwest::Client::new();
    let base = server.origin();
    let state_text = state.to_string_lossy().to_string();
    let root_text = root.to_string_lossy().to_string();
    let forbidden = [
        admin.as_str(),
        agent.as_str(),
        worker.as_str(),
        revoked_secret.as_str(),
        state_text.as_str(),
        root_text.as_str(),
        "sqlite",
    ];

    let response = client
        .get(format!("{base}/api/v1/assets"))
        .bearer_auth(&revoked_secret)
        .send()
        .await
        .unwrap();
    expect_error(response, 401, "UNAUTHORIZED", &forbidden).await;
    for bad in ["0".repeat(64), "garbage".into()] {
        let response = client
            .get(format!("{base}/api/v1/assets"))
            .bearer_auth(bad)
            .send()
            .await
            .unwrap();
        expect_error(response, 401, "UNAUTHORIZED", &forbidden).await;
    }
    assert_eq!(
        client
            .get(format!("{base}/api/v1/assets"))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap()
            .status(),
        200
    );

    let rescans = format!("{base}/api/v1/rescans");
    for role_secret in [&agent, &worker] {
        let response = client
            .post(&rescans)
            .bearer_auth(role_secret)
            .header("Idempotency-Key", "role-denied")
            .json(&serde_json::json!({}))
            .send()
            .await
            .unwrap();
        expect_error(response, 403, "FORBIDDEN", &forbidden).await;
    }
    let response = client
        .get(format!("{base}/api/v1/assets"))
        .bearer_auth(&worker)
        .send()
        .await
        .unwrap();
    expect_error(response, 403, "FORBIDDEN", &forbidden).await;
    let claims = format!("{base}/api/v1/worker/claims");
    let claim_body = serde_json::json!({"scopeDigest": "a".repeat(64)});
    let response = client
        .post(&claims)
        .bearer_auth(&agent)
        .header("Idempotency-Key", "agent-claim")
        .json(&claim_body)
        .send()
        .await
        .unwrap();
    expect_error(response, 403, "FORBIDDEN", &forbidden).await;
    let response = client.post(&claims).json(&claim_body).send().await.unwrap();
    expect_error(response, 401, "UNAUTHORIZED", &forbidden).await;
    let response = client
        .get(format!("{base}/api/v1/openapi.json"))
        .bearer_auth(&worker)
        .send()
        .await
        .unwrap();
    expect_error(response, 403, "FORBIDDEN", &forbidden).await;

    for (path, allowed) in [("/catalog.json", "GET"), ("/files/not-a-file.png", "GET")] {
        let response = client.post(format!("{base}{path}")).send().await.unwrap();
        assert!(
            response
                .headers()
                .get("allow")
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.contains(allowed))
        );
        expect_error(response, 405, "METHOD_NOT_ALLOWED", &forbidden).await;
    }

    let origin_denied = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Origin", "null")
        .header("Idempotency-Key", "origin-denied")
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    expect_error(origin_denied, 403, "FORBIDDEN", &forbidden).await;

    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    expect_error(response, 422, "VALIDATION_ERROR", &forbidden).await;
    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "x".repeat(129))
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    expect_error(response, 422, "VALIDATION_ERROR", &forbidden).await;
    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "wrong-type")
        .header("Content-Type", "text/plain")
        .body("{}")
        .send()
        .await
        .unwrap();
    expect_error(response, 415, "UNSUPPORTED_MEDIA_TYPE", &forbidden).await;
    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "malformed-json")
        .header("Content-Type", "application/json")
        .body("{")
        .send()
        .await
        .unwrap();
    expect_error(response, 422, "VALIDATION_ERROR", &forbidden).await;
    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "unknown-field")
        .json(&serde_json::json!({"unexpected": true}))
        .send()
        .await
        .unwrap();
    expect_error(response, 422, "VALIDATION_ERROR", &forbidden).await;
    let oversized = format!("{{\"pad\":\"{}\"}}", "a".repeat(70 * 1024));
    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "oversized-json")
        .header("Content-Type", "application/json")
        .body(oversized)
        .send()
        .await
        .unwrap();
    expect_error(response, 413, "TOO_LARGE", &forbidden).await;

    for query in ["unknown=1", "page=0", "pageSize=101", "type=video"] {
        let response = client
            .get(format!("{base}/api/v1/assets?{query}"))
            .bearer_auth(&admin)
            .send()
            .await
            .unwrap();
        expect_error(response, 422, "VALIDATION_ERROR", &forbidden).await;
    }
    let response = client
        .get(format!("{base}/api/v1/assets/not-a-uuid"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap();
    expect_error(response, 404, "NOT_FOUND", &forbidden).await;
    let response = client
        .request(reqwest::Method::PATCH, format!("{base}/api/v1/assets"))
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap();
    assert!(
        response
            .headers()
            .get("allow")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("GET") && value.contains("POST"))
    );
    expect_error(response, 405, "METHOD_NOT_ALLOWED", &forbidden).await;

    let response = client
        .post(&rescans)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "native-rescan")
        .json(&serde_json::json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 202);
    let job: serde_json::Value = response.json().await.unwrap();
    assert!(job["id"].is_string());
    assert!(job["statusUrl"].is_string());
    server.stop().await;
}
