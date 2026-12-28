use asset_nexus_server::{http::RunningServer, storage::create_token};
use serde_json::json;
#[tokio::test]
async fn actual_json_boundaries_and_media_types_are_enforced() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let file = t.path().join("admin");
    create_token(&state, "admin", &file).unwrap();
    let token = std::fs::read_to_string(file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/rescans", server.origin());
    let response = c
        .post(&url)
        .bearer_auth(&token)
        .header("Idempotency-Key", "bad-media")
        .header("Content-Type", "application/json-evil")
        .body("{}")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 415);
    for (length, expected) in [(65536, 202), (65537, 413)] {
        let body = format!("{}{{}}", " ".repeat(length - 2));
        let response = c
            .post(&url)
            .bearer_auth(&token)
            .header("Idempotency-Key", length.to_string())
            .header("Content-Type", "application/json; charset=utf-8")
            .body(body)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), expected);
        if expected == 413 {
            assert_eq!(
                response.json::<serde_json::Value>().await.unwrap()["error"]["code"],
                "TOO_LARGE"
            );
        }
    }
    let response = c
        .post(&url)
        .bearer_auth(&token)
        .header("Idempotency-Key", "malformed")
        .header("Content-Type", "application/json")
        .body("{bad")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 422);
    assert_eq!(
        response.json::<serde_json::Value>().await.unwrap()["error"]["code"],
        "VALIDATION_ERROR"
    );
    let _ = json!({});
    server.stop().await;
}
#[tokio::test]
async fn all_error_responses_have_security_headers_and_common_json() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let server = RunningServer::start(&root, &t.path().join("state"), 0, None)
        .await
        .unwrap();
    let c = reqwest::Client::new();
    for path in ["/api/v1/assets", "/files/%FF.obj"] {
        let response = c
            .get(format!("{}{path}", server.origin()))
            .send()
            .await
            .unwrap();
        assert!(response.status().is_client_error());
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        assert!(response.headers().contains_key("content-security-policy"));
        assert!(
            response.json::<serde_json::Value>().await.unwrap()["error"]["requestId"].is_string()
        );
    }
    server.stop().await;
}
