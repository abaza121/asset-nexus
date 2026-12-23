use asset_nexus_server::{http::RunningServer, storage::create_token};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio::time::sleep;

async fn wait_for_status(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    status_url: &str,
    wanted: &[&str],
) -> Value {
    let mut last = json!({});
    for _ in 0..500 {
        last = client
            .get(format!("{origin}{status_url}"))
            .bearer_auth(token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if last["status"]
            .as_str()
            .is_some_and(|status| wanted.contains(&status))
        {
            return last;
        }
        sleep(Duration::from_millis(10)).await;
    }
    panic!("rescan did not reach {wanted:?}: {last}");
}

fn large_file(root: &std::path::Path, name: &str, size: u64) {
    let file = std::fs::File::create(root.join(name)).unwrap();
    file.set_len(size).unwrap();
}

#[tokio::test]
async fn rescan_is_explicit_revision_bound_retry_safe_and_preserves_failed_generations() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"first").unwrap();
    let state = t.path().join("state");
    let path = t.path().join("token");
    create_token(&state, "admin", &path).unwrap();
    let token = std::fs::read_to_string(path).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/rescans", server.origin());
    assert_eq!(
        c.post(&url)
            .bearer_auth(&token)
            .header("Idempotency-Key", "unknown")
            .json(&json!({"unexpected":true}))
            .send()
            .await
            .unwrap()
            .status(),
        422
    );
    let before: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(before["items"][0]["available"], true);
    std::fs::write(root.join("a.png"), b"second").unwrap();
    let r = c
        .post(&url)
        .bearer_auth(&token)
        .header("Idempotency-Key", "rescan")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 202);
    let job: Value = r.json().await.unwrap();
    let result = wait_for_status(
        &c,
        &server.origin(),
        &token,
        job["statusUrl"].as_str().unwrap(),
        &["succeeded"],
    )
    .await;
    assert_eq!(result["count"], 1);
    let after: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(before["items"][0]["id"], after["items"][0]["id"]);
    assert_ne!(
        before["items"][0]["revision"],
        after["items"][0]["revision"]
    );
    assert_eq!(after["items"][0]["available"], true);
    assert!(after["generation"].as_u64() > before["generation"].as_u64());
    assert_eq!(
        c.post(&url)
            .bearer_auth(&token)
            .header("Idempotency-Key", "rescan")
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap(),
        job
    );
    let mut deep = root.clone();
    for _ in 0..65 {
        deep.push("d");
    }
    std::fs::create_dir_all(deep).unwrap();
    let r: Value = c
        .post(&url)
        .bearer_auth(&token)
        .header("Idempotency-Key", "fail")
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let failed = wait_for_status(
        &c,
        &server.origin(),
        &token,
        r["statusUrl"].as_str().unwrap(),
        &["failed"],
    )
    .await;
    assert_eq!(failed["errorCode"], "SCAN_FAILED");
    let current: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(current["generation"], after["generation"]);
    assert_eq!(current["items"][0]["id"], after["items"][0]["id"]);
    assert_eq!(
        current["items"][0]["revision"],
        after["items"][0]["revision"]
    );
    assert_eq!(current["items"][0]["available"], true);
    server.stop().await;
}

#[tokio::test]
async fn successful_rescan_publishes_revisions_and_staleness_for_missing_and_changed_assets() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"image-one").unwrap();
    std::fs::write(root.join("b.obj"), b"v 0 0 0").unwrap();
    let state = t.path().join("state");
    let path = t.path().join("token");
    create_token(&state, "admin", &path).unwrap();
    let token = std::fs::read_to_string(path).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let list_url = format!("{}/api/v1/assets", server.origin());
    let before: Value = c
        .get(&list_url)
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let find = |page: &Value, path: &str| {
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["relativePath"] == path)
            .unwrap()
            .clone()
    };
    let image = find(&before, "a.png");
    let model = find(&before, "b.obj");
    let image_id = image["id"].as_str().unwrap().to_owned();
    let old_revision = image["revision"].as_str().unwrap().to_owned();
    let saved = c
        .patch(format!(
            "{}/api/v1/assets/{image_id}/annotations",
            server.origin()
        ))
        .bearer_auth(&token)
        .header("Idempotency-Key", "human-1")
        .json(&json!({
            "assetRevision": old_revision,
            "expectedVersion": 0,
            "tags": ["kept"],
            "description": "reviewed"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(saved.status(), 200);
    std::fs::write(root.join("a.png"), b"image-two").unwrap();
    std::fs::remove_file(root.join("b.obj")).unwrap();
    let job: Value = c
        .post(format!("{}/api/v1/rescans", server.origin()))
        .bearer_auth(&token)
        .header("Idempotency-Key", "changed-root")
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let status = wait_for_status(
        &c,
        &server.origin(),
        &token,
        job["statusUrl"].as_str().unwrap(),
        &["succeeded"],
    )
    .await;
    assert_eq!(status["count"], 1);
    let after: Value = c
        .get(&list_url)
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let changed = find(&after, "a.png");
    assert_eq!(changed["id"], image["id"]);
    assert_ne!(changed["revision"], old_revision);
    assert_eq!(changed["available"], true);
    let missing = find(&after, "b.obj");
    assert_eq!(missing["id"], model["id"]);
    assert_eq!(missing["revision"], model["revision"]);
    assert_eq!(missing["available"], false);
    let detail: Value = c
        .get(format!(
            "{}/api/v1/assets/{}",
            server.origin(),
            model["id"].as_str().unwrap()
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail["available"], false);
    assert_eq!(
        c.get(format!(
            "{}/files/{}.obj",
            server.origin(),
            model["id"].as_str().unwrap()
        ))
        .send()
        .await
        .unwrap()
        .status(),
        404
    );
    let annotation: Value = c
        .get(format!(
            "{}/api/v1/assets/{image_id}/annotations",
            server.origin()
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(annotation["stale"], true);
    assert_eq!(annotation["assetRevision"], old_revision);
    assert_eq!(annotation["tags"], json!(["kept"]));
    assert_eq!(annotation["version"], 1);
    server.stop().await;
}

#[tokio::test]
async fn concurrent_rescan_requests_refer_to_one_job_and_replay_busy_outcomes() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    large_file(&root, "big.obj", 64 * 1024 * 1024);
    let state = t.path().join("state");
    let path = t.path().join("token");
    create_token(&state, "admin", &path).unwrap();
    let token = std::fs::read_to_string(path).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/rescans", server.origin());
    let before: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let send = |key: &'static str| {
        let c = c.clone();
        let url = url.clone();
        let token = token.clone();
        async move {
            let response = c
                .post(&url)
                .bearer_auth(&token)
                .header("Idempotency-Key", key)
                .json(&json!({}))
                .send()
                .await
                .unwrap();
            let status = response.status().as_u16();
            let body: Value = response.json().await.unwrap();
            (key, status, body)
        }
    };
    let (first, second) = tokio::join!(send("race-a"), send("race-b"));
    let (winner, loser) = if first.1 == 202 && second.1 == 503 {
        (first, second)
    } else if first.1 == 503 && second.1 == 202 {
        (second, first)
    } else {
        panic!("expected one accepted and one busy rescan: {first:?} {second:?}");
    };
    assert!(winner.2["id"].is_string());
    assert_eq!(loser.2["error"]["code"], "BUSY");
    assert!(loser.2["error"]["requestId"].is_string());
    let status = wait_for_status(
        &c,
        &server.origin(),
        &token,
        winner.2["statusUrl"].as_str().unwrap(),
        &["succeeded"],
    )
    .await;
    assert_eq!(status["count"], 1);
    let replay_loser = c
        .post(&url)
        .bearer_auth(&token)
        .header("Idempotency-Key", loser.0)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(replay_loser.status(), 503);
    assert_eq!(replay_loser.json::<Value>().await.unwrap(), loser.2);
    let replay_winner = c
        .post(&url)
        .bearer_auth(&token)
        .header("Idempotency-Key", winner.0)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(replay_winner.status(), 202);
    assert_eq!(replay_winner.json::<Value>().await.unwrap(), winner.2);
    let after: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(after["generation"].as_u64() > before["generation"].as_u64());
    server.stop().await;
}

#[tokio::test]
async fn shutdown_cancels_rescan_with_bounded_stop_and_interrupted_status() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    large_file(&root, "big.obj", 64 * 1024 * 1024);
    let state = t.path().join("state");
    let path = t.path().join("token");
    create_token(&state, "admin", &path).unwrap();
    let token = std::fs::read_to_string(path).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let job: Value = c
        .post(format!("{}/api/v1/rescans", server.origin()))
        .bearer_auth(&token)
        .header("Idempotency-Key", "shutdown")
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let started = Instant::now();
    tokio::time::timeout(Duration::from_secs(8), server.stop())
        .await
        .expect("rescan shutdown must be bounded");
    assert!(started.elapsed() < Duration::from_secs(8));
    let mut restarted = None;
    for _ in 0..200 {
        match RunningServer::start(&root, &state, 0, None).await {
            Ok(server) => {
                restarted = Some(server);
                break;
            }
            Err(_) => sleep(Duration::from_millis(10)).await,
        }
    }
    let server = restarted.expect("restart after bounded shutdown must succeed");
    let status: Value = c
        .get(format!(
            "{}{}",
            server.origin(),
            job["statusUrl"].as_str().unwrap()
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["status"], "failed");
    assert!(
        ["INTERRUPTED", "SCAN_FAILED"].contains(&status["errorCode"].as_str().unwrap()),
        "{status:?}"
    );
    let items: Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 1);
    assert_eq!(items["items"][0]["relativePath"], "big.obj");
    assert_eq!(items["items"][0]["available"], true);
    server.stop().await;
}
