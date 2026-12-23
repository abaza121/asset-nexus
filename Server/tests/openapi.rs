use asset_nexus_server::{http::RunningServer, storage::create_token};
use serde_json::Value;
#[tokio::test]
async fn checked_schema_is_authenticated_and_covers_literal_router_paths() {
    let contract: Value = serde_json::from_str(include_str!("../openapi.json")).unwrap();
    assert_eq!(contract["openapi"], "3.1.0");
    let source = include_str!("../src/http.rs");
    let mut count = 0;
    for part in source.split(".route(").skip(1) {
        let start = part.trim_start();
        if let Some(start) = start.strip_prefix('"') {
            let path = start.split('"').next().unwrap();
            assert!(contract["paths"].get(path).is_some(), "missing {path}");
            count += 1;
        }
    }
    assert!(count > 20);
    for item in contract["paths"].as_object().unwrap().values() {
        for (method, operation) in item.as_object().unwrap() {
            if !["get", "post", "patch", "put", "delete"].contains(&method.as_str()) {
                continue;
            }
            assert!(operation["x-roles"].is_array(), "{method} missing roles");
            assert_eq!(
                operation["responses"]["default"]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/Error"
            );
            // The lookup is a read that takes its revisions in a body; every mutation is keyed.
            if operation["summary"] == "POST /api/v1/assets/lookup" {
                assert_eq!(operation["x-roles"], serde_json::json!(["admin"]));
                assert!(
                    operation["parameters"]
                        .as_array()
                        .is_some_and(Vec::is_empty)
                );
                continue;
            }
            if method == "post" || method == "patch" || method == "delete" {
                assert!(
                    operation["parameters"]
                        .as_array()
                        .is_some_and(|parameters| {
                            parameters.iter().any(|parameter| {
                                parameter["in"] == "header"
                                    && parameter["name"] == "Idempotency-Key"
                                    && parameter["required"] == true
                            })
                        }),
                    "{method} missing required Idempotency-Key"
                );
            }
        }
    }
    let info = contract["info"]["description"].as_str().unwrap();
    for limit in [
        "60 metadata",
        "6 capture",
        "64 KiB",
        "5 MiB",
        "2 MiB",
        "150 MiB",
    ] {
        assert!(info.contains(limit), "contract missing limit {limit}");
    }
    assert!(contract["components"]["schemas"]["Suggest"]["examples"].is_array());
    assert!(contract["components"]["schemas"]["CaptureRequest"]["examples"].is_array());
    assert!(contract["components"]["schemas"]["Asset"]["examples"].is_array());
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let file = t.path().join("agent");
    create_token(&state, "agent", &file).unwrap();
    let token = std::fs::read_to_string(file).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/openapi.json", server.origin());
    assert_eq!(c.get(&url).send().await.unwrap().status(), 401);
    let response = c.get(&url).bearer_auth(&token).send().await.unwrap();
    assert_eq!(response.status(), 200);
    let served = response.text().await.unwrap();
    for private in [
        token.as_str(),
        root.to_string_lossy().as_ref(),
        state.to_string_lossy().as_ref(),
        t.path().to_string_lossy().as_ref(),
    ] {
        assert!(!served.contains(private), "schema leaked {private}");
    }
    assert_eq!(serde_json::from_str::<Value>(&served).unwrap(), contract);
    server.stop().await;
}
