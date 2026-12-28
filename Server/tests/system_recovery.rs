mod support;

use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, create_token, digest},
};
use futures_util::stream;
use reqwest::header::HeaderMap;
use reqwest::multipart::{Form, Part};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Duration;
use tokio::sync::mpsc;

struct Tokens {
    admin: String,
    agent: String,
    worker: String,
    agent_id: String,
}

fn tokens(t: &tempfile::TempDir, state: &std::path::Path) -> Tokens {
    let mut values = Vec::new();
    let mut ids = Vec::new();
    for (role, name) in [
        ("admin", "admin"),
        ("agent", "agent"),
        ("capture-worker", "worker"),
    ] {
        let path = t.path().join(name);
        ids.push(create_token(state, role, &path).unwrap());
        values.push(std::fs::read_to_string(path).unwrap());
    }
    Tokens {
        admin: values.remove(0),
        agent: values.remove(0),
        worker: values.remove(0),
        agent_id: ids.remove(1),
    }
}

fn validate_error(
    status: u16,
    headers: &HeaderMap,
    text: &str,
    expected_status: u16,
    code: &str,
    forbidden: &[&str],
) -> Value {
    assert_eq!(status, expected_status, "{text}");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert!(headers.contains_key("content-security-policy"));
    assert_eq!(headers["x-frame-options"], "DENY");
    assert_eq!(headers["cache-control"], "no-store");
    for item in forbidden {
        assert!(!text.contains(item), "error leaked {item}: {text}");
    }
    let lower = text.to_ascii_lowercase();
    assert!(!lower.contains("select "), "{text}");
    assert!(!lower.contains("sqlite"), "{text}");
    let body: Value = serde_json::from_str(text).unwrap();
    assert_eq!(body["error"]["code"], code, "{text}");
    assert!(body["error"]["requestId"].is_string());
    body
}

async fn expect_error(
    response: reqwest::Response,
    expected_status: u16,
    code: &str,
    forbidden: &[&str],
) -> Value {
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let text = response.text().await.unwrap();
    validate_error(status, &headers, &text, expected_status, code, forbidden)
}

async fn asset_page(client: &reqwest::Client, origin: &str, token: &str) -> Value {
    client
        .get(format!("{origin}/api/v1/assets?pageSize=100"))
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

fn find_asset<'a>(page: &'a Value, name: &str) -> &'a Value {
    page["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|asset| asset["name"] == name)
        .unwrap_or_else(|| panic!("missing fixture asset {name}"))
}

async fn catalog_asset(client: &reqwest::Client, origin: &str, id: &str) -> Value {
    let catalog: Value = client
        .get(format!("{origin}/catalog.json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    catalog["assets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|asset| asset["id"] == id)
        .cloned()
        .unwrap_or_else(|| panic!("catalog asset {id} missing"))
}

async fn publish(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    asset_id: &str,
    key: &str,
    payload: Value,
) -> Value {
    let response = client
        .patch(format!("{origin}/api/v1/assets/{asset_id}/annotations"))
        .bearer_auth(token)
        .header("Idempotency-Key", key)
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

async fn register_worker(client: &reqwest::Client, origin: &str, worker: &str, key: &str) -> Value {
    let response = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(worker)
        .header("Idempotency-Key", key)
        .json(&json!({"scopeDigest": digest(b"system-recovery-register")}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    response.json().await.unwrap()
}

fn streaming_request(
    client: &reqwest::Client,
    url: &str,
    secret: &str,
    key: &str,
    boundary: &str,
) -> (
    mpsc::Sender<Result<Vec<u8>, std::io::Error>>,
    tokio::task::JoinHandle<reqwest::Response>,
) {
    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, std::io::Error>>(8);
    let stream = stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });
    let request = client
        .post(url)
        .bearer_auth(secret)
        .header("Idempotency-Key", key)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(reqwest::Body::wrap_stream(stream));
    let task = tokio::spawn(async move { request.send().await.unwrap() });
    (tx, task)
}

async fn wait_for_stage_files(root: &std::path::Path, count: usize) -> Vec<PathBuf> {
    for _ in 0..500 {
        let files = std::fs::read_dir(root.join("uploads"))
            .map(|entries| {
                entries
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.path())
                    .filter(|path| {
                        path.file_name()
                            .and_then(|name| name.to_str())
                            .is_some_and(|name| name.starts_with(".stage-"))
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        if files.len() >= count {
            return files;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {count} staged uploads");
}

async fn wait_for_rescan(
    client: &reqwest::Client,
    origin: &str,
    token: &str,
    status_url: &str,
) -> Value {
    let mut last = json!({});
    for _ in 0..1000 {
        last = client
            .get(format!("{origin}{status_url}"))
            .bearer_auth(token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        if last["status"] == "succeeded" {
            return last;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("rescan did not succeed: {last}");
}

async fn wait_for_no_stage_files(root: &std::path::Path) {
    for _ in 0..500 {
        let has_stage = std::fs::read_dir(root.join("uploads"))
            .map(|entries| {
                entries.filter_map(|entry| entry.ok()).any(|entry| {
                    entry
                        .file_name()
                        .to_str()
                        .is_some_and(|name| name.starts_with(".stage-"))
                })
            })
            .unwrap_or(false);
        if !has_stage {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for staged upload cleanup");
}

#[cfg(windows)]
fn create_linked_directory(link: &std::path::Path, target: &std::path::Path) {
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap()
            .status
            .success()
    );
}

#[cfg(unix)]
fn create_linked_directory(link: &std::path::Path, target: &std::path::Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn integrated_load_enforces_caps_and_preserves_protected_publication_through_restart() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("crate.obj"), b"v 0 0 0\n").unwrap();
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let tokens = tokens(&t, &state);
    let root_string = root.to_string_lossy().to_string();
    let state_string = state.to_string_lossy().to_string();
    let temp_string = t.path().to_string_lossy().to_string();
    let forbidden = [
        tokens.admin.as_str(),
        tokens.agent.as_str(),
        tokens.worker.as_str(),
        root_string.as_str(),
        state_string.as_str(),
        temp_string.as_str(),
    ];
    let server = RunningServer::start(&root, &state, 0, Some(dist.clone()))
        .await
        .unwrap();
    let origin = server.origin();
    let client = reqwest::Client::new();
    let page = asset_page(&client, &origin, &tokens.admin).await;
    let asset = find_asset(&page, "crate.obj").clone();
    let asset_id = asset["id"].as_str().unwrap().to_owned();
    let revision = asset["revision"].as_str().unwrap().to_owned();
    publish(
        &client,
        &origin,
        &tokens.admin,
        &asset_id,
        "baseline",
        json!({
            "assetRevision": revision,
            "expectedVersion": 0,
            "tags": ["protected-baseline"],
            "description": "protected human metadata"
        }),
    )
    .await;
    assert_eq!(
        catalog_asset(&client, &origin, &asset_id).await["tags"],
        json!(["protected-baseline"])
    );
    let catalog_id_value: Value = client
        .get(format!("{origin}/catalog.json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let catalog_id = catalog_id_value["catalogId"].as_str().unwrap().to_owned();

    // Two simultaneous uploads occupy both slots; a third receives a bounded BUSY response.
    let upload_url = format!("{origin}/api/v1/assets");
    let mut slow = Vec::new();
    for (index, boundary) in ["c11-slow-one", "c11-slow-two"].into_iter().enumerate() {
        let key = format!("slow-{index}");
        let (tx, task) = streaming_request(&client, &upload_url, &tokens.admin, &key, boundary);
        tx.send(Ok(format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"slow-{index}.obj\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        ).into_bytes()))
        .await
        .unwrap();
        slow.push((tx, task, boundary));
    }
    assert_eq!(wait_for_stage_files(&root, 2).await.len(), 2);
    let busy_upload = client
        .post(&upload_url)
        .bearer_auth(&tokens.admin)
        .header("Idempotency-Key", "busy-upload")
        .multipart(Form::new().part(
            "file",
            Part::bytes(b"v 0 0 0".to_vec()).file_name("third.obj"),
        ))
        .send()
        .await
        .unwrap();
    expect_error(busy_upload, 503, "BUSY", &forbidden).await;
    let mut uploaded_ids = Vec::new();
    for (tx, task, boundary) in slow {
        tx.send(Ok(b"v 0 0 0".to_vec())).await.unwrap();
        tx.send(Ok(format!("\r\n--{boundary}--\r\n").into_bytes()))
            .await
            .unwrap();
        drop(tx);
        let response = tokio::time::timeout(Duration::from_secs(15), task)
            .await
            .expect("slow upload timed out")
            .unwrap();
        assert_eq!(response.status(), 201);
        let body: Value = response.json().await.unwrap();
        uploaded_ids.push(body["id"].as_str().unwrap().to_owned());
    }
    assert_ne!(uploaded_ids[0], uploaded_ids[1]);

    // A large file keeps the first rescan active long enough for the second to receive BUSY.
    let big_file = std::fs::File::create(root.join("big.obj")).unwrap();
    big_file.set_len(64 * 1024 * 1024).unwrap();
    let rescan_url = format!("{origin}/api/v1/rescans");
    let call_rescan = |key: &'static str| {
        let client = client.clone();
        let rescan_url = rescan_url.clone();
        let admin = tokens.admin.clone();
        async move {
            let response = client
                .post(&rescan_url)
                .bearer_auth(&admin)
                .header("Idempotency-Key", key)
                .json(&json!({}))
                .send()
                .await
                .unwrap();
            let status = response.status().as_u16();
            let headers = response.headers().clone();
            let text = response.text().await.unwrap();
            (key, status, headers, text)
        }
    };
    let (first, second) = tokio::join!(call_rescan("race-a"), call_rescan("race-b"));
    let (winner, loser) = if first.1 == 202 && second.1 == 503 {
        (first, second)
    } else if first.1 == 503 && second.1 == 202 {
        (second, first)
    } else {
        panic!("expected one accepted and one busy rescan: {first:?} {second:?}");
    };
    validate_error(loser.1, &loser.2, &loser.3, 503, "BUSY", &forbidden);
    let winner_body: Value = serde_json::from_str(&winner.3).unwrap();
    let rescan_status = wait_for_rescan(
        &client,
        &origin,
        &tokens.admin,
        winner_body["statusUrl"].as_str().unwrap(),
    )
    .await;
    assert!(rescan_status["count"].as_u64().unwrap() >= 4);
    assert_eq!(
        find_asset(
            &asset_page(&client, &origin, &tokens.admin).await,
            "crate.obj"
        )["id"],
        asset_id
    );

    // Fill the capture queue, then exercise one real worker capture and review race.
    assert!(register_worker(&client, &origin, &tokens.worker, "register").await["job"].is_null());
    let capture_url = format!("{origin}/api/v1/assets/{asset_id}/captures");
    let mut queued_ids = Vec::new();
    for index in 0..32 {
        let response = client
            .post(&capture_url)
            .bearer_auth(&tokens.admin)
            .header("Idempotency-Key", format!("queue-{index}"))
            .json(&json!({"assetRevision": revision, "preset": "model-v1"}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 202, "queue {index}");
        let job: Value = response.json().await.unwrap();
        assert_eq!(job["status"], "queued");
        queued_ids.push(job["id"].as_str().unwrap().to_owned());
    }
    let overflow = client
        .post(&capture_url)
        .bearer_auth(&tokens.admin)
        .header("Idempotency-Key", "queue-overflow")
        .json(&json!({"assetRevision": revision, "preset": "model-v1"}))
        .send()
        .await
        .unwrap();
    expect_error(overflow, 503, "BUSY", &forbidden).await;
    let claimed: Value = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&tokens.worker)
        .header("Idempotency-Key", "claim-one")
        .json(&json!({"scopeDigest": digest(b"system-recovery-capture")}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let job = claimed["job"].clone();
    let job_id = job["id"].as_str().unwrap().to_owned();
    assert!(queued_ids.contains(&job_id));
    let front = support::png(11);
    let right = support::png(12);
    let back = support::png(13);
    let isometric = support::png(14);
    for (name, bytes) in [
        ("front", &front),
        ("right", &right),
        ("back", &back),
        ("isometric", &isometric),
    ] {
        let response = client
            .post(format!(
                "{origin}/api/v1/worker/jobs/{job_id}/artifacts/{name}"
            ))
            .bearer_auth(&tokens.worker)
            .header("Idempotency-Key", format!("artifact-{name}"))
            .header("Content-Type", "image/png")
            .body(bytes.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 201);
    }
    let manifest = support::manifest(
        &asset_id,
        &revision,
        "model-v1",
        &[
            ("front", &front),
            ("right", &right),
            ("back", &back),
            ("isometric", &isometric),
        ],
    );
    let completed = client
        .post(format!("{origin}/api/v1/worker/jobs/{job_id}/complete"))
        .bearer_auth(&tokens.worker)
        .header("Idempotency-Key", "complete-one")
        .json(&json!({"status": "succeeded", "manifest": manifest}))
        .send()
        .await
        .unwrap();
    assert_eq!(completed.status(), 200);
    let suggestion_response = client
        .post(format!("{origin}/api/v1/assets/{asset_id}/suggestions"))
        .bearer_auth(&tokens.agent)
        .header("Idempotency-Key", "integrated-suggestion")
        .json(&json!({
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "captureIds": [job_id],
            "model": "deterministic supplied tags; no AI inference",
            "tags": ["integrated-draft"],
            "description": "supplied draft; no visual inference"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(suggestion_response.status(), 201);
    let suggestion: Value = suggestion_response.json().await.unwrap();
    assert_eq!(suggestion["status"], "pending");
    let suggestion_id = suggestion["id"].as_str().unwrap().to_owned();
    let review_url = format!("{origin}/api/v1/suggestions/{suggestion_id}/review");
    let mut reviews = Vec::new();
    for index in 0..6 {
        let client = client.clone();
        let review_url = review_url.clone();
        let admin = tokens.admin.clone();
        let body = json!({
            "decision": "accept",
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "tags": ["integrated-reviewed"],
            "description": "human accepted after supplied draft"
        });
        let key = format!("review-race-{index}");
        reviews.push(tokio::spawn(async move {
            let response = client
                .post(&review_url)
                .bearer_auth(&admin)
                .header("Idempotency-Key", &key)
                .json(&body)
                .send()
                .await
                .unwrap();
            let status = response.status().as_u16();
            let headers = response.headers().clone();
            let text = response.text().await.unwrap();
            (key, status, headers, text)
        }));
    }
    let mut winner_review: Option<(String, Value)> = None;
    let mut winner_body = None;
    for task in reviews {
        let (key, status, headers, text) = task.await.unwrap();
        if status == 200 {
            assert!(winner_review.is_none(), "exactly one review winner");
            let body: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(body["status"], "accepted");
            winner_review = Some((key, body.clone()));
            winner_body = Some(body);
        } else {
            validate_error(
                status,
                &headers,
                &text,
                409,
                "REVISION_CONFLICT",
                &forbidden,
            );
        }
    }
    let (winner_key, accepted_body) = winner_review.expect("one accepted review");
    assert!(winner_body.is_some());
    let published = catalog_asset(&client, &origin, &asset_id).await;
    assert_eq!(published["tags"], json!(["integrated-reviewed"]));
    assert_eq!(
        published["description"],
        "human accepted after supplied draft"
    );
    let catalog_text = client
        .get(format!("{origin}/catalog.json"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!catalog_text.contains("integrated-draft"));
    let draft_search: Value = client
        .get(format!("{origin}/api/v1/assets?q=integrated-draft"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(draft_search["totalItems"], 0);
    let annotation: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/annotations"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(annotation["version"], 2);
    assert_eq!(annotation["tags"], json!(["integrated-reviewed"]));
    let history: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/history"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(history["totalItems"], 2);
    wait_for_no_stage_files(&root).await;
    server.stop().await;

    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let origin = server.origin();
    let restarted_catalog: Value = client
        .get(format!("{origin}/catalog.json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restarted_catalog["catalogId"], catalog_id);
    let restarted = catalog_asset(&client, &origin, &asset_id).await;
    assert_eq!(restarted["tags"], json!(["integrated-reviewed"]));
    assert_eq!(restarted["license"], "unknown");
    let page = asset_page(&client, &origin, &tokens.admin).await;
    assert_eq!(find_asset(&page, "crate.obj")["id"], asset_id);
    for id in &uploaded_ids {
        assert!(
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|asset| asset["id"] == id.as_str())
        );
    }
    let persisted_suggestion: Value = client
        .get(format!("{origin}/api/v1/suggestions/{suggestion_id}"))
        .bearer_auth(&tokens.agent)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(persisted_suggestion["status"], "accepted");
    let persisted_capture: Value = client
        .get(format!("{origin}/api/v1/captures/{job_id}"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(persisted_capture["status"], "succeeded");
    assert_eq!(persisted_capture["manifest"], manifest);
    for (name, bytes) in [
        ("front", &front),
        ("right", &right),
        ("back", &back),
        ("isometric", &isometric),
    ] {
        let evidence = client
            .get(format!(
                "{origin}/api/v1/captures/{job_id}/images/{name}.png"
            ))
            .bearer_auth(&tokens.admin)
            .send()
            .await
            .unwrap();
        assert_eq!(evidence.status(), 200);
        assert_eq!(evidence.headers()["content-type"], "image/png");
        assert_eq!(evidence.bytes().await.unwrap().as_ref(), bytes.as_slice());
    }
    let replay = client
        .post(format!(
            "{origin}/api/v1/suggestions/{suggestion_id}/review"
        ))
        .bearer_auth(&tokens.admin)
        .header("Idempotency-Key", &winner_key)
        .json(&json!({
            "decision": "accept",
            "assetRevision": revision,
            "expectedAnnotationVersion": 1,
            "tags": ["integrated-reviewed"],
            "description": "human accepted after supplied draft"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(replay.status(), 200);
    assert_eq!(replay.json::<Value>().await.unwrap(), accepted_body);
    let restarted_annotation: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/annotations"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restarted_annotation["version"], 2);
    assert_eq!(restarted_annotation["tags"], json!(["integrated-reviewed"]));
    let restarted_history: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/history"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restarted_history["totalItems"], 2);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn faults_stale_content_linked_paths_and_interrupted_receipts_preserve_protected_data() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("crate.obj"), b"v 0 0 0\n").unwrap();
    let outside = t.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("secret.png"), b"fixture").unwrap();
    create_linked_directory(&root.join("linked"), &outside);
    let dist = t.path().join("dist");
    support::dist(&dist);
    let state = t.path().join("state");
    let tokens = tokens(&t, &state);
    let root_string = root.to_string_lossy().to_string();
    let state_string = state.to_string_lossy().to_string();
    let temp_string = t.path().to_string_lossy().to_string();
    let forbidden = [
        tokens.admin.as_str(),
        tokens.agent.as_str(),
        tokens.worker.as_str(),
        root_string.as_str(),
        state_string.as_str(),
        temp_string.as_str(),
    ];
    let server = RunningServer::start(&root, &state, 0, Some(dist.clone()))
        .await
        .unwrap();
    let origin = server.origin();
    let client = reqwest::Client::new();
    let asset = find_asset(
        &asset_page(&client, &origin, &tokens.admin).await,
        "crate.obj",
    )
    .clone();
    let asset_id = asset["id"].as_str().unwrap().to_owned();
    let revision = asset["revision"].as_str().unwrap().to_owned();
    publish(
        &client,
        &origin,
        &tokens.admin,
        &asset_id,
        "baseline",
        json!({
            "assetRevision": revision,
            "expectedVersion": 0,
            "tags": ["protected-baseline"],
            "description": "protected human metadata"
        }),
    )
    .await;

    // Interrupted receipt: the original request stays IN_PROGRESS with no draft created.
    let capture = uuid::Uuid::new_v4().to_string();
    Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) \
             VALUES (?1,?2,?3,'model-v1',?4,'succeeded','fixture')",
            rusqlite::params![capture, asset_id, revision, tokens.agent_id],
        )
        .unwrap();
    let interrupted_body = json!({
        "assetRevision": revision,
        "expectedAnnotationVersion": 1,
        "captureIds": [capture],
        "model": "deterministic supplied tags; no AI inference",
        "tags": ["interrupted-draft"],
        "description": "must not appear"
    });
    let route = format!("POST /api/v1/assets/{asset_id}/suggestions");
    let request_hash = digest(serde_json::to_string(&interrupted_body).unwrap().as_bytes());
    Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO receipts(principal,route,key,request_hash,status,outcome) \
             VALUES (?1,?2,'timed-out',?3,NULL,NULL)",
            rusqlite::params![tokens.agent_id, route, request_hash],
        )
        .unwrap();
    let interrupted = client
        .post(format!("{origin}/api/v1/assets/{asset_id}/suggestions"))
        .bearer_auth(&tokens.agent)
        .header("Idempotency-Key", "timed-out")
        .json(&interrupted_body)
        .send()
        .await
        .unwrap();
    expect_error(interrupted, 409, "IN_PROGRESS", &forbidden).await;
    let suggestion_count: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM suggestions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(suggestion_count, 0);
    assert_eq!(
        catalog_asset(&client, &origin, &asset_id).await["tags"],
        json!(["protected-baseline"])
    );

    // Canceled jobs reject late artifacts and completion without changing protected metadata.
    assert!(register_worker(&client, &origin, &tokens.worker, "register").await["job"].is_null());
    let created: Value = client
        .post(format!("{origin}/api/v1/assets/{asset_id}/captures"))
        .bearer_auth(&tokens.admin)
        .header("Idempotency-Key", "cancel-create")
        .json(&json!({"assetRevision": revision, "preset": "model-v1"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let canceled_id = created["id"].as_str().unwrap().to_owned();
    let claimed: Value = client
        .post(format!("{origin}/api/v1/worker/claims"))
        .bearer_auth(&tokens.worker)
        .header("Idempotency-Key", "cancel-claim")
        .json(&json!({"scopeDigest": digest(b"cancel-scope")}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(claimed["job"]["id"], canceled_id);
    let cancel = client
        .post(format!("{origin}/api/v1/captures/{canceled_id}/cancel"))
        .bearer_auth(&tokens.admin)
        .header("Idempotency-Key", "cancel-now")
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(cancel.status(), 200);
    let late_upload = client
        .post(format!(
            "{origin}/api/v1/worker/jobs/{canceled_id}/artifacts/front"
        ))
        .bearer_auth(&tokens.worker)
        .header("Idempotency-Key", "late-upload")
        .header("Content-Type", "image/png")
        .body(support::png(21))
        .send()
        .await
        .unwrap();
    expect_error(late_upload, 403, "FORBIDDEN", &forbidden).await;
    let canceled: Value = client
        .get(format!("{origin}/api/v1/captures/{canceled_id}"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(canceled["status"], "canceled");
    assert_eq!(canceled["manifest"], Value::Null);
    assert_eq!(
        catalog_asset(&client, &origin, &asset_id).await["tags"],
        json!(["protected-baseline"])
    );

    // Content change invalidates old publication/evidence until a human reviews again.
    let old_revision = revision.clone();
    std::fs::write(root.join("crate.obj"), b"v 2 0 0\n").unwrap();
    let rescan: Value = client
        .post(format!("{origin}/api/v1/rescans"))
        .bearer_auth(&tokens.admin)
        .header("Idempotency-Key", "stale-rescan")
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    wait_for_rescan(
        &client,
        &origin,
        &tokens.admin,
        rescan["statusUrl"].as_str().unwrap(),
    )
    .await;
    let page = asset_page(&client, &origin, &tokens.admin).await;
    let current = find_asset(&page, "crate.obj").clone();
    assert_eq!(current["id"], asset_id);
    assert_ne!(current["revision"], old_revision);
    assert!(
        !page["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|asset| asset["name"] == "secret.png")
    );
    let stale_catalog = catalog_asset(&client, &origin, &asset_id).await;
    assert_eq!(stale_catalog["tags"], json!([]));
    assert_eq!(stale_catalog["description"], "");
    let stale_annotation: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/annotations"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(stale_annotation["stale"], true);
    assert_eq!(stale_annotation["version"], 1);
    assert_eq!(stale_annotation["tags"], json!(["protected-baseline"]));
    let history_before: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/history"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(history_before["totalItems"], 1);
    let new_revision = current["revision"].as_str().unwrap().to_owned();
    let re_reviewed = publish(
        &client,
        &origin,
        &tokens.admin,
        &asset_id,
        "re-review",
        json!({
            "assetRevision": new_revision,
            "expectedVersion": 1,
            "tags": ["re-reviewed"],
            "description": "human after stale content"
        }),
    )
    .await;
    assert_eq!(re_reviewed["version"], 2);
    assert_eq!(
        catalog_asset(&client, &origin, &asset_id).await["tags"],
        json!(["re-reviewed"])
    );
    let old_search: Value = client
        .get(format!("{origin}/api/v1/assets?q=protected-baseline"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(old_search["totalItems"], 0);
    wait_for_no_stage_files(&root).await;
    server.stop().await;

    let server = RunningServer::start(&root, &state, 0, Some(dist))
        .await
        .unwrap();
    let origin = server.origin();
    assert_eq!(
        catalog_asset(&client, &origin, &asset_id).await["tags"],
        json!(["re-reviewed"])
    );
    let persisted_cancel: Value = client
        .get(format!("{origin}/api/v1/captures/{canceled_id}"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(persisted_cancel["status"], "canceled");
    assert_eq!(persisted_cancel["manifest"], Value::Null);
    let persisted_history: Value = client
        .get(format!("{origin}/api/v1/assets/{asset_id}/history"))
        .bearer_auth(&tokens.admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(persisted_history["totalItems"], 2);
    // Restart reconciles the pending receipt to a retained INTERNAL_ERROR outcome,
    // without creating a draft or changing protected metadata.
    let interrupted_replay = client
        .post(format!("{origin}/api/v1/assets/{asset_id}/suggestions"))
        .bearer_auth(&tokens.agent)
        .header("Idempotency-Key", "timed-out")
        .json(&interrupted_body)
        .send()
        .await
        .unwrap();
    let reconciled = expect_error(interrupted_replay, 500, "INTERNAL_ERROR", &forbidden).await;
    assert!(
        reconciled["error"]["message"]
            .as_str()
            .unwrap()
            .contains("interrupted")
    );
    let after_restart_suggestions: i64 = Store::open(&state)
        .unwrap()
        .connect()
        .unwrap()
        .query_row("SELECT count(*) FROM suggestions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(after_restart_suggestions, 0);
    assert!(
        !asset_page(&client, &origin, &tokens.admin).await["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|asset| asset["name"] == "secret.png")
    );
    server.stop().await;

    // Corrupt state is rejected without being rewritten, and valid fixture data is untouched.
    let corrupt_state = t.path().join("corrupt-state");
    std::fs::create_dir(&corrupt_state).unwrap();
    std::fs::write(corrupt_state.join("catalog.sqlite3"), b"corrupt fixture").unwrap();
    let error = RunningServer::start(&root, &corrupt_state, 0, None)
        .await
        .err()
        .expect("corrupt state must fail");
    assert!(!error.to_string().contains(&tokens.admin));
    assert_eq!(
        std::fs::read(corrupt_state.join("catalog.sqlite3")).unwrap(),
        b"corrupt fixture"
    );
    let store = Store::open(&state).unwrap();
    assert_eq!(
        asset_nexus_server::library::get(&store, &asset_id)
            .unwrap()
            .unwrap()
            .revision,
        new_revision
    );
}
