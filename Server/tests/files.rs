use asset_nexus_server::{
    http::RunningServer,
    library::{ASSET_CAP, HashError, hash_file},
    storage::{create_token, digest},
};
use std::io::Write;
use tokio_util::sync::CancellationToken;
#[cfg(windows)]
fn link_directory(target: &std::path::Path, link: &std::path::Path) {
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
fn link_directory(target: &std::path::Path, link: &std::path::Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}
async fn start_fixture(root: &std::path::Path, state: &std::path::Path) -> (RunningServer, String) {
    let token_path = root.parent().unwrap().join("fixture-admin-token");
    create_token(state, "admin", &token_path).unwrap();
    let secret = std::fs::read_to_string(token_path).unwrap();
    let server = RunningServer::start(root, state, 0, None).await.unwrap();
    (server, secret)
}
async fn first_asset_id(server: &RunningServer, secret: &str) -> String {
    let assets: serde_json::Value = reqwest::Client::new()
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assets["items"][0]["id"].as_str().unwrap().to_owned()
}
#[tokio::test]
async fn indexed_files_exact_bytes_head_staleness_and_escape_rejection() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let bytes = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";
    std::fs::write(root.join("shape.obj"), bytes).unwrap();
    let state = t.path().join("state");
    let token = t.path().join("token");
    create_token(&state, "admin", &token).unwrap();
    let secret = std::fs::read_to_string(token).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let client = reqwest::Client::new();
    let assets: serde_json::Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = assets["items"][0]["id"].as_str().unwrap();
    let url = format!("{}/files/{id}.obj", server.origin());
    let response = client.get(&url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-length"],
        bytes.len().to_string()
    );
    assert_eq!(digest(&response.bytes().await.unwrap()), digest(bytes));
    let response = client.head(&url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-length"],
        bytes.len().to_string()
    );
    assert!(response.bytes().await.unwrap().is_empty());
    for path in [
        format!("{id}.png"),
        "..%2Fsecret.png".into(),
        "C:%5Csecret.png".into(),
        format!("{id}.obj:stream"),
    ] {
        assert_eq!(
            client
                .get(format!("{}/files/{path}", server.origin()))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }
    std::fs::write(root.join("shape.obj"), b"changed").unwrap();
    assert_eq!(client.get(&url).send().await.unwrap().status(), 409);
    std::fs::remove_file(root.join("shape.obj")).unwrap();
    assert_eq!(client.get(&url).send().await.unwrap().status(), 404);
    server.stop().await;
}
#[tokio::test]
async fn upper_case_extensions_head_ranges_and_unavailable_records_are_handled_honestly() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let bytes = b"upper-case extension fixture";
    std::fs::write(root.join("UPPER.OBJ"), bytes).unwrap();
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let client = reqwest::Client::new();
    let assets: serde_json::Value = client
        .get(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(assets["items"][0]["relativePath"], "UPPER.OBJ");
    assert_eq!(assets["items"][0]["extension"], "obj");
    let id = assets["items"][0]["id"].as_str().unwrap();
    let url = format!("{}/files/{id}.obj", server.origin());
    let response = client
        .get(&url)
        .header("Range", "bytes=0-3")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-length"],
        bytes.len().to_string()
    );
    assert_eq!(digest(&response.bytes().await.unwrap()), digest(bytes));
    let response = client.head(&url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(
        response.headers()["content-length"],
        bytes.len().to_string()
    );
    assert!(response.bytes().await.unwrap().is_empty());
    for path in [
        format!("{id}.OBJ"),
        id.to_owned(),
        format!("{id}.obj."),
        format!("%2e%2e%2f{id}.obj"),
        format!("..%5C{id}.obj"),
        "%5C%5Cserver%5Cshare.png".into(),
    ] {
        assert_eq!(
            client
                .get(format!("{}/files/{path}", server.origin()))
                .send()
                .await
                .unwrap()
                .status(),
            404,
            "{path}"
        );
    }
    std::fs::write(root.join("UPPER.OBJ"), b"changed bytes").unwrap();
    assert_eq!(client.get(&url).send().await.unwrap().status(), 409);
    assert_eq!(client.head(&url).send().await.unwrap().status(), 409);
    server.stop().await;
    std::fs::remove_file(root.join("UPPER.OBJ")).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let url = format!("{}/files/{id}.obj", server.origin());
    assert_eq!(client.get(&url).send().await.unwrap().status(), 404);
    assert_eq!(client.head(&url).send().await.unwrap().status(), 404);
    let detail: serde_json::Value = client
        .get(format!("{}/api/v1/assets/{id}", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail["available"], false);
    server.stop().await;
}
#[tokio::test]
async fn outside_root_links_are_rejected_even_when_indexed_bytes_match() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    let outside = t.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    let bytes = b"matched indexed fixture";
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::write(root.join("sub/asset.obj"), bytes).unwrap();
    std::fs::write(outside.join("asset.obj"), bytes).unwrap();
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let id = first_asset_id(&server, &secret).await;
    let url = format!("{}/files/{id}.obj", server.origin());
    let client = reqwest::Client::new();
    assert_eq!(
        digest(
            &client
                .get(&url)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap()
        ),
        digest(bytes)
    );
    std::fs::remove_dir_all(root.join("sub")).unwrap();
    link_directory(&outside, &root.join("sub"));
    let response = client.get(&url).send().await.unwrap();
    assert_eq!(response.status(), 404);
    let body = response.text().await.unwrap();
    let error: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(error["error"]["code"], "NOT_FOUND");
    assert!(!body.contains(&outside.to_string_lossy().to_string()));
    server.stop().await;
}
async fn open_raw_download(
    address: std::net::SocketAddr,
    path: &str,
) -> (tokio::net::TcpStream, usize, Vec<u8>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    let request = format!("GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).await.unwrap();
        assert!(n > 0);
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let headers = std::str::from_utf8(&buffer[..header_end]).unwrap();
    assert!(headers.starts_with("HTTP/1.1 200"), "{headers}");
    let content_length = headers
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap();
    let mut body = buffer.split_off(header_end);
    if body.is_empty() {
        let n = stream.read(&mut chunk).await.unwrap();
        assert!(n > 0);
        body.extend_from_slice(&chunk[..n]);
    }
    (stream, content_length, body)
}
async fn drain_raw_body(mut stream: tokio::net::TcpStream, mut received: Vec<u8>) -> Vec<u8> {
    use tokio::io::AsyncReadExt;
    let mut chunk = [0u8; 8192];
    loop {
        match stream.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => received.extend_from_slice(&chunk[..n]),
        }
    }
    received
}
#[tokio::test]
async fn mid_stream_truncation_and_growth_terminate_delivery_within_declared_size() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let size = 16 * 1024 * 1024usize;
    std::fs::write(root.join("big.obj"), vec![b'a'; size]).unwrap();
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let id = first_asset_id(&server, &secret).await;
    let (stream, content_length, initial) =
        open_raw_download(server.address, &format!("/files/{id}.obj")).await;
    assert_eq!(content_length, size);
    assert!(!initial.is_empty());
    assert!(initial.iter().all(|byte| *byte == b'a'));
    std::fs::OpenOptions::new()
        .write(true)
        .open(root.join("big.obj"))
        .unwrap()
        .set_len(0)
        .unwrap();
    let received = drain_raw_body(stream, initial).await;
    assert!(received.len() < content_length);
    assert!(received.iter().all(|byte| *byte == b'a'));
    server.stop().await;

    std::fs::write(root.join("grow.obj"), vec![b'b'; size]).unwrap();
    let server2 = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let client = reqwest::Client::new();
    let assets: serde_json::Value = client
        .get(format!("{}/api/v1/assets", server2.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let grow_id = assets["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["relativePath"] == "grow.obj")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (stream, content_length, initial) =
        open_raw_download(server2.address, &format!("/files/{grow_id}.obj")).await;
    assert_eq!(content_length, size);
    let mut append = std::fs::OpenOptions::new()
        .append(true)
        .open(root.join("grow.obj"))
        .unwrap();
    append.write_all(&vec![b'c'; 1024 * 1024]).unwrap();
    append.sync_all().unwrap();
    drop(append);
    let received = drain_raw_body(stream, initial).await;
    assert!(received.len() <= content_length);
    assert!(received.iter().all(|byte| *byte == b'b'));
    server2.stop().await;
}
#[tokio::test]
async fn file_delivery_limit_is_sixteen_and_releases_after_completion() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("held.obj"), vec![b'z'; 4 * 1024 * 1024]).unwrap();
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let id = first_asset_id(&server, &secret).await;
    let url = format!("{}/files/{id}.obj", server.origin());
    let client = reqwest::Client::new();
    let mut held = Vec::new();
    for slot in 0..16 {
        let response = client.get(&url).send().await.unwrap();
        assert_eq!(response.status(), 200, "slot {slot}");
        held.push(response);
    }
    let busy = client.get(&url).send().await.unwrap();
    assert_eq!(busy.status(), 503);
    let error: serde_json::Value = busy.json().await.unwrap();
    assert_eq!(error["error"]["code"], "BUSY");
    drop(held);
    let mut released = false;
    for _ in 0..200 {
        let response = client.get(&url).send().await.unwrap();
        if response.status() == 200 {
            released = true;
            break;
        }
        assert_eq!(response.status(), 503);
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(released);
    server.stop().await;
}
#[test]
fn hash_file_rejects_source_above_the_150_mib_cap() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("oversized.obj");
    std::fs::File::create(&path)
        .unwrap()
        .set_len(ASSET_CAP + 1)
        .unwrap();
    let result = hash_file(&path, &CancellationToken::new());
    assert!(matches!(result, Err(HashError::TooLarge)));
}
#[tokio::test]
async fn stop_is_bounded_with_active_download_and_releases_lock() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let size = 8 * 1024 * 1024usize;
    std::fs::write(root.join("held.obj"), vec![b'z'; size]).unwrap();
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let id = first_asset_id(&server, &secret).await;
    let (stream, content_length, initial) =
        open_raw_download(server.address, &format!("/files/{id}.obj")).await;
    assert_eq!(content_length, size);
    assert_eq!(initial[0], b'z');
    let started = std::time::Instant::now();
    tokio::time::timeout(std::time::Duration::from_secs(8), server.stop())
        .await
        .expect("stop must be bounded");
    let elapsed = started.elapsed();
    assert!(elapsed < std::time::Duration::from_secs(8));
    drop(stream);
    let restart_started = std::time::Instant::now();
    let mut restarted = None;
    for _ in 0..100 {
        match RunningServer::start(&root, &state, 0, None).await {
            Ok(server) => {
                restarted = Some(server);
                break;
            }
            Err(_) => {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        }
    }
    let restarted =
        restarted.expect("state lease must be released after the stuck connection closes");
    let response = reqwest::Client::new()
        .get(format!("{}/api/v1/assets", restarted.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    restarted.stop().await;
    println!(
        "bounded_stop_ms={} restart_ms={}",
        elapsed.as_millis(),
        restart_started.elapsed().as_millis()
    );
}
#[cfg(any(windows, unix))]
#[tokio::test]
async fn unexpected_io_returns_internal_error_not_revision_conflict() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("locked.obj"), b"locked fixture").unwrap();
    let state = t.path().join("state");
    let (server, secret) = start_fixture(&root, &state).await;
    let id = first_asset_id(&server, &secret).await;
    #[cfg(windows)]
    let lock = {
        use fs2::FileExt;
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(root.join("locked.obj"))
            .unwrap();
        file.lock_exclusive().unwrap();
        file
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            root.join("locked.obj"),
            std::fs::Permissions::from_mode(0o000),
        )
        .unwrap();
    }
    let response = reqwest::Client::new()
        .get(format!("{}/files/{id}.obj", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 500);
    let error: serde_json::Value = response.json().await.unwrap();
    assert_eq!(error["error"]["code"], "INTERNAL_ERROR");
    #[cfg(windows)]
    drop(lock);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            root.join("locked.obj"),
            std::fs::Permissions::from_mode(0o644),
        )
        .unwrap();
    }
    server.stop().await;
}
