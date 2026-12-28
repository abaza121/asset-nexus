use asset_nexus_server::{http::RunningServer, library::ASSET_CAP, storage::create_token};
use futures_util::stream;
use reqwest::multipart::{Form, Part};
use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

async fn wait_for_files(root: &std::path::Path, count: usize) -> Vec<PathBuf> {
    for _ in 0..300 {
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

async fn wait_for_no_stage_files(root: &std::path::Path) {
    for _ in 0..300 {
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

async fn raw_multipart_status(
    server: &RunningServer,
    token: &str,
    key: &str,
    filename: &str,
    header_pad: usize,
    file_bytes: u64,
) -> u16 {
    let boundary = "c04boundary";
    let pad = if header_pad == 0 {
        String::new()
    } else {
        format!("X-Pad: {}\r\n", "p".repeat(header_pad))
    };
    let prefix = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n{pad}\r\n"
    );
    let suffix = format!("\r\n--{boundary}--\r\n");
    let total = prefix.len() as u64 + file_bytes + suffix.len() as u64;
    let request = format!(
        "POST /api/v1/assets HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {token}\r\nIdempotency-Key: {key}\r\nContent-Type: multipart/form-data; boundary={boundary}\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n",
        server.address
    );
    let stream = TcpStream::connect(server.address).await.unwrap();
    let (mut reader, mut writer) = stream.into_split();
    let writer_task = tokio::spawn(async move {
        if writer.write_all(request.as_bytes()).await.is_err() {
            return;
        }
        if writer.write_all(prefix.as_bytes()).await.is_err() {
            return;
        }
        let chunk = vec![b'x'; 64 * 1024];
        let mut remaining = file_bytes;
        while remaining > 0 {
            let n = remaining.min(chunk.len() as u64) as usize;
            if writer.write_all(&chunk[..n]).await.is_err() {
                return;
            }
            remaining -= n as u64;
        }
        let _ = writer.write_all(suffix.as_bytes()).await;
        writer.forget();
    });
    let mut response = Vec::new();
    let mut buffer = [0u8; 1024];
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let n = reader.read(&mut buffer).await.unwrap();
            if n == 0 {
                break;
            }
            response.extend_from_slice(&buffer[..n]);
            if response.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
    })
    .await
    .expect("multipart response timed out");
    writer_task.abort();
    let text = String::from_utf8_lossy(&response);
    text.lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or_else(|| panic!("HTTP status line missing in {:?}", text))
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

#[tokio::test]
async fn deliberate_uploads_are_unique_bounded_and_retry_safe() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let token = t.path().join("admin");
    create_token(&state, "admin", &token).unwrap();
    let secret = std::fs::read_to_string(token).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let c = reqwest::Client::new();
    let url = format!("{}/api/v1/assets", server.origin());
    let send = |key: &str, name: &str, bytes: &[u8]| {
        c.post(&url)
            .bearer_auth(&secret)
            .header("Idempotency-Key", key)
            .multipart(Form::new().part(
                "file",
                Part::bytes(bytes.to_vec()).file_name(name.to_owned()),
            ))
    };
    let r = send("upload-1", "same.obj", b"v 0 0 0")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 201);
    let first: serde_json::Value = r.json().await.unwrap();
    let first_id = first["id"].as_str().unwrap().to_owned();
    let r = send("upload-1", "same.obj", b"v 0 0 0")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 201);
    assert_eq!(r.json::<serde_json::Value>().await.unwrap(), first);
    assert_eq!(
        send("upload-1", "same.obj", b"different")
            .send()
            .await
            .unwrap()
            .status(),
        409
    );
    let r = send("upload-2", "same.obj", b"v 0 0 0")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 201);
    assert_ne!(
        r.json::<serde_json::Value>().await.unwrap()["id"],
        first["id"]
    );
    assert_eq!(
        send("script", "payload.cs", b"code")
            .send()
            .await
            .unwrap()
            .status(),
        415
    );
    let r = c
        .post(&url)
        .bearer_auth(&secret)
        .header("Idempotency-Key", "two-parts")
        .multipart(
            Form::new()
                .part("file", Part::bytes(vec![1]).file_name("a.obj"))
                .part("file", Part::bytes(vec![2]).file_name("b.obj")),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 422);
    let bytes = c
        .get(format!("{}/files/{first_id}.obj", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(bytes.status(), 200);
    assert_eq!(bytes.bytes().await.unwrap().as_ref(), b"v 0 0 0");
    let detail: serde_json::Value = c
        .get(format!("{}/api/v1/assets/{first_id}", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail["name"], "same.obj");
    assert_eq!(detail["relativePath"], format!("uploads/{first_id}.obj"));
    assert_eq!(detail["available"], true);
    let items: serde_json::Value = c
        .get(&url)
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 2);
    server.stop().await;
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let items: serde_json::Value = c
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 2);
    assert!(
        items["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["id"] == first["id"])
    );
    server.stop().await;
}

#[tokio::test]
async fn upload_roles_parts_cancellation_and_display_filenames_are_safe() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let mut secrets = Vec::new();
    for role in ["admin", "agent", "capture-worker"] {
        let path = t.path().join(role);
        create_token(&state, role, &path).unwrap();
        secrets.push(std::fs::read_to_string(path).unwrap());
    }
    let admin = secrets[0].clone();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let client = reqwest::Client::new();
    let url = format!("{}/api/v1/assets", server.origin());
    let form = || Form::new().part("file", Part::bytes(b"v 0 0 0".to_vec()).file_name("x.obj"));
    assert_eq!(
        client
            .post(&url)
            .multipart(form())
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    for denied in &secrets[1..] {
        assert_eq!(
            client
                .post(&url)
                .bearer_auth(denied)
                .header("Idempotency-Key", "role-denied")
                .multipart(form())
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
    }
    assert_eq!(
        client
            .post(&url)
            .bearer_auth(&admin)
            .multipart(form())
            .send()
            .await
            .unwrap()
            .status(),
        422
    );
    assert_eq!(
        client
            .post(&url)
            .bearer_auth(&admin)
            .header("Idempotency-Key", "wrong-field")
            .multipart(Form::new().part("wrong", Part::bytes(b"x".to_vec()).file_name("x.obj")))
            .send()
            .await
            .unwrap()
            .status(),
        422
    );

    // Canceled upload: disconnect after the staged temp exists and verify no partial asset remains.
    let boundary = "c04cancel";
    let (tx, task) = streaming_request(&client, &url, &admin, "cancel-key", boundary);
    tx.send(Ok(format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"partial.obj\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes()))
    .await
    .unwrap();
    drop(wait_for_files(&root, 1).await);
    task.abort();
    let _ = task.await;
    wait_for_no_stage_files(&root).await;
    let before: Value = client
        .get(&url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(before["totalItems"], 0);

    // Truncated upload: body ends without a closing boundary, then the same intent key succeeds.
    let boundary = "c04truncated";
    let (tx, task) = streaming_request(&client, &url, &admin, "truncated-key", boundary);
    tx.send(Ok(format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"truncated.obj\"\r\nContent-Type: application/octet-stream\r\n\r\npartial"
    )
    .into_bytes()))
    .await
    .unwrap();
    drop(tx);
    let truncated = tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(truncated.status(), 422);
    wait_for_no_stage_files(&root).await;
    let retry = client
        .post(&url)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "truncated-key")
        .multipart(Form::new().part(
            "file",
            Part::bytes(b"v 0 0 0".to_vec()).file_name("truncated.obj"),
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(retry.status(), 201);

    // A traversal-looking filename is display data only; storage remains under the generated uploads path.
    let escaped = client
        .post(&url)
        .bearer_auth(&admin)
        .header("Idempotency-Key", "traversal")
        .multipart(Form::new().part(
            "file",
            Part::bytes(b"v 1 0 0".to_vec()).file_name("../escape.obj"),
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(escaped.status(), 201);
    let escaped: Value = escaped.json().await.unwrap();
    let escaped_id = escaped["id"].as_str().unwrap().to_owned();
    assert_eq!(escaped["name"], "../escape.obj");
    assert_eq!(escaped["relativePath"], format!("uploads/{escaped_id}.obj"));
    assert!(
        root.join("uploads")
            .join(format!("{escaped_id}.obj"))
            .is_file()
    );
    assert!(!root.join("escape.obj").exists());
    assert!(!t.path().join("escape.obj").exists());
    let fetched = client
        .get(format!("{}/files/{escaped_id}.obj", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(fetched.status(), 200);
    assert_eq!(fetched.bytes().await.unwrap().as_ref(), b"v 1 0 0");
    let items: Value = client
        .get(&url)
        .bearer_auth(&admin)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 2);
    let store = asset_nexus_server::storage::Store::open(&state).unwrap();
    let db = store.connect().unwrap();
    let receiving: i64 = db
        .query_row(
            "SELECT count(*) FROM uploads WHERE stage='receiving'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(receiving, 0);
    for (key, stage, expected) in [
        ("cancel-key", "failed", 1),
        ("truncated-key", "failed", 1),
        ("truncated-key", "done", 1),
    ] {
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM uploads WHERE receipt_key=?1 AND stage=?2",
                rusqlite::params![key, stage],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, expected, "{key} {stage}");
    }
    server.stop().await;
}

#[tokio::test]
async fn two_simultaneous_uploads_are_allowed_and_a_third_is_busy() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let token = t.path().join("admin");
    create_token(&state, "admin", &token).unwrap();
    let secret = std::fs::read_to_string(token).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let client = reqwest::Client::new();
    let url = format!("{}/api/v1/assets", server.origin());
    let mut tasks = Vec::new();
    let mut staged = Vec::new();
    for (index, boundary) in ["c04-slow-one", "c04-slow-two"].into_iter().enumerate() {
        let key = format!("slow-{index}");
        let (tx, task) = streaming_request(&client, &url, &secret, &key, boundary);
        tx.send(Ok(format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"slow-{index}.obj\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        )
        .into_bytes()))
        .await
        .unwrap();
        tasks.push((tx, task));
        staged.push(boundary);
    }
    let staged_files = wait_for_files(&root, 2).await;
    assert_eq!(staged_files.len(), 2);
    let busy = client
        .post(&url)
        .bearer_auth(&secret)
        .header("Idempotency-Key", "busy-key")
        .multipart(Form::new().part(
            "file",
            Part::bytes(b"v 0 0 0".to_vec()).file_name("third.obj"),
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(busy.status(), 503);
    assert_eq!(busy.json::<Value>().await.unwrap()["error"]["code"], "BUSY");
    let mut responses = Vec::new();
    for ((tx, task), boundary) in tasks.into_iter().zip(staged) {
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
        responses.push(response.json::<Value>().await.unwrap());
    }
    assert_ne!(responses[0]["id"], responses[1]["id"]);
    let retried = client
        .post(&url)
        .bearer_auth(&secret)
        .header("Idempotency-Key", "busy-key")
        .multipart(Form::new().part(
            "file",
            Part::bytes(b"v 0 0 0".to_vec()).file_name("third.obj"),
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(retried.status(), 201);
    let items: Value = client
        .get(&url)
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 3);
    server.stop().await;
}

#[tokio::test]
async fn upload_file_and_body_budgets_are_enforced_at_their_boundaries() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let state = t.path().join("state");
    let token = t.path().join("admin");
    create_token(&state, "admin", &token).unwrap();
    let secret = std::fs::read_to_string(token).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    assert_eq!(
        raw_multipart_status(&server, &secret, "cap-ok", "cap.obj", 0, ASSET_CAP).await,
        201
    );
    let client = reqwest::Client::new();
    let items: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 1);
    assert_eq!(items["items"][0]["name"], "cap.obj");
    assert_eq!(items["items"][0]["sizeBytes"], ASSET_CAP);
    assert_eq!(
        raw_multipart_status(&server, &secret, "cap-over", "over.obj", 0, ASSET_CAP + 1).await,
        413
    );
    // A padded part header puts total body bytes past 150 MiB + 64 KiB while file bytes remain under the file cap.
    assert_eq!(
        raw_multipart_status(
            &server,
            &secret,
            "body-over",
            "body.obj",
            70 * 1024,
            ASSET_CAP
        )
        .await,
        413
    );
    let items: Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(items["totalItems"], 1);
    wait_for_no_stage_files(&root).await;
    server.stop().await;
}
