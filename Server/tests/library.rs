use asset_nexus_server::{
    http::RunningServer,
    library::{ASSET_CAP, get, list, scan},
    storage::{Store, create_token},
};
use tokio_util::sync::CancellationToken;
#[test]
fn identities_revisions_unavailable_returns_and_moved_root_are_durable() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("A.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("B.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join(".hidden.png"), b"hidden").unwrap();
    std::fs::write(root.join("code.cs"), b"ignored").unwrap();
    let store = Store::open(&t.path().join("state")).unwrap();
    scan(&store, &root, &CancellationToken::new()).unwrap();
    let first = list(&store, "", None, 1, 50).unwrap();
    assert_eq!(first.items.len(), 2);
    assert_ne!(first.items[0].id, first.items[1].id);
    let a = first.items[0].clone();
    std::fs::write(root.join("A.obj"), b"v 1 0 0").unwrap();
    std::fs::remove_file(root.join("B.obj")).unwrap();
    scan(&store, &root, &CancellationToken::new()).unwrap();
    let edited = get(&store, &a.id).unwrap().unwrap();
    assert_eq!(edited.id, a.id);
    assert_ne!(edited.revision, a.revision);
    let b = first.items[1].clone();
    assert!(!get(&store, &b.id).unwrap().unwrap().available);
    std::fs::write(root.join("B.obj"), b"v 0 0 0").unwrap();
    let moved = t.path().join("moved");
    std::fs::rename(&root, &moved).unwrap();
    scan(&store, &moved, &CancellationToken::new()).unwrap();
    assert_eq!(list(&store, "", None, 1, 50).unwrap().items[0].id, a.id);
    let returned = get(&store, &b.id).unwrap().unwrap();
    assert!(returned.available);
    assert_eq!(returned.revision, b.revision);
    std::fs::rename(moved.join("A.obj"), moved.join("new.obj")).unwrap();
    scan(&store, &moved, &CancellationToken::new()).unwrap();
    assert!(!get(&store, &a.id).unwrap().unwrap().available);
    assert_ne!(list(&store, "new", None, 1, 50).unwrap().items[0].id, a.id);
}
#[test]
fn failed_and_canceled_scan_leave_previous_generation_intact() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("a.png"), b"fixture").unwrap();
    let store = Store::open(&t.path().join("state")).unwrap();
    scan(&store, &root, &CancellationToken::new()).unwrap();
    let first = list(&store, "", None, 1, 1).unwrap();
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(scan(&store, &root, &cancel).is_err());
    assert!(scan(&store, &root.join("missing"), &CancellationToken::new()).is_err());
    assert_eq!(
        list(&store, "", None, 1, 1).unwrap().generation,
        first.generation
    );
    let mut deep = root.clone();
    for _ in 0..65 {
        deep.push("d");
    }
    std::fs::create_dir_all(deep).unwrap();
    assert!(scan(&store, &root, &CancellationToken::new()).is_err());
    assert_eq!(
        list(&store, "", None, 1, 1).unwrap().generation,
        first.generation
    );
}
#[cfg(windows)]
#[test]
fn junction_is_skipped_and_linked_root_is_rejected() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    let outside = t.path().join("outside");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("secret.png"), b"private").unwrap();
    let link = root.join("linked");
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .unwrap()
            .status
            .success()
    );
    let store = Store::open(&t.path().join("state")).unwrap();
    scan(&store, &root, &CancellationToken::new()).unwrap();
    assert!(list(&store, "", None, 1, 100).unwrap().items.is_empty());
    assert!(scan(&store, &link, &CancellationToken::new()).is_err());
}
#[test]
fn scan_accepts_case_insensitive_extensions_unicode_names_and_skips_oversized_files() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::write(root.join("Photo.PNG"), b"image-bytes").unwrap();
    std::fs::write(root.join("sub/Модель.OBJ"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("sub/scene.BLEND"), b"blend-bytes").unwrap();
    std::fs::write(root.join("sub/clip.WAV"), b"wav-bytes").unwrap();
    std::fs::write(root.join("ignored.cs"), b"ignored").unwrap();
    std::fs::write(root.join(".hidden.png"), b"hidden").unwrap();
    std::fs::write(root.join("sub/.hidden.png"), b"hidden").unwrap();
    std::fs::File::create(root.join("oversized.obj"))
        .unwrap()
        .set_len(ASSET_CAP + 1)
        .unwrap();
    let store = Store::open(&t.path().join("state")).unwrap();
    scan(&store, &root, &CancellationToken::new()).unwrap();
    let page = list(&store, "", None, 1, 100).unwrap();
    assert_eq!(page.total_items, 4);
    let summarize = |asset: &asset_nexus_server::library::Asset| {
        (
            asset.relative_path.clone(),
            asset.extension.clone(),
            asset.asset_type.clone(),
        )
    };
    let items: Vec<_> = page.items.iter().map(summarize).collect();
    assert_eq!(
        items,
        vec![
            ("Photo.PNG".into(), "png".into(), "image".into()),
            ("sub/clip.WAV".into(), "wav".into(), "audio".into()),
            ("sub/scene.BLEND".into(), "blend".into(), "model".into()),
            ("sub/Модель.OBJ".into(), "obj".into(), "model".into()),
        ]
    );
}
#[cfg(unix)]
#[test]
fn unreadable_directory_fails_scan_without_publishing_partial_generation() {
    use std::os::unix::fs::PermissionsExt;
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    let locked = root.join("locked");
    std::fs::create_dir_all(&locked).unwrap();
    std::fs::write(root.join("a.png"), b"one").unwrap();
    std::fs::write(locked.join("b.png"), b"two").unwrap();
    let store = Store::open(&t.path().join("state")).unwrap();
    let first = scan(&store, &root, &CancellationToken::new()).unwrap();
    std::fs::write(root.join("c.png"), b"three").unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    let result = scan(&store, &root, &CancellationToken::new());
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(result.is_err());
    let after = list(&store, "", None, 1, 100).unwrap();
    assert_eq!(after.generation, first);
    assert_eq!(after.total_items, 2);
}
#[tokio::test]
async fn startup_scan_serves_paginated_filtered_and_restart_stable_assets() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::write(root.join("a.obj"), b"v 0 0 0").unwrap();
    std::fs::write(root.join("sub/b.wav"), b"wav").unwrap();
    std::fs::write(root.join("z.PNG"), b"image").unwrap();
    std::fs::write(root.join("ignored.cs"), b"ignored").unwrap();
    std::fs::write(root.join(".hidden.png"), b"hidden").unwrap();
    let state = t.path().join("state");
    let token_path = t.path().join("admin-token");
    create_token(&state, "admin", &token_path).unwrap();
    let secret = std::fs::read_to_string(token_path).unwrap();
    let client = reqwest::Client::new();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let base = format!("{}/api/v1/assets", server.origin());
    let first: serde_json::Value = client
        .get(&base)
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(first["totalItems"], 3);
    assert_eq!(first["page"], 1);
    assert_eq!(first["pageSize"], 50);
    let first_generation = first["generation"].as_u64().unwrap();
    let items = first["items"].as_array().unwrap();
    let paths: Vec<_> = items
        .iter()
        .map(|item| item["relativePath"].as_str().unwrap())
        .collect();
    assert_eq!(paths, vec!["a.obj", "sub/b.wav", "z.PNG"]);
    assert_eq!(items[0]["type"], "model");
    assert_eq!(items[1]["type"], "audio");
    assert_eq!(items[2]["type"], "image");
    assert_eq!(items[2]["extension"], "png");
    assert_eq!(items[2]["name"], "z.PNG");
    assert_eq!(items[0]["available"], true);
    assert_eq!(items[0]["sizeBytes"], 7);
    assert_eq!(items[0]["revision"].as_str().unwrap().len(), 64);
    assert!(items[0]["discoveredAt"].is_string());
    assert!(items[0]["updatedAt"].is_string());
    let a_id = items[0]["id"].as_str().unwrap().to_owned();
    let a_revision = items[0]["revision"].as_str().unwrap().to_owned();
    let b_id = items[1]["id"].as_str().unwrap().to_owned();
    let b_revision = items[1]["revision"].as_str().unwrap().to_owned();
    let z_id = items[2]["id"].as_str().unwrap().to_owned();
    let z_revision = items[2]["revision"].as_str().unwrap().to_owned();

    let page: serde_json::Value = client
        .get(format!("{base}?page=2&pageSize=1"))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(page["page"], 2);
    assert_eq!(page["pageSize"], 1);
    assert_eq!(page["totalItems"], 3);
    assert_eq!(page["items"][0]["relativePath"], "sub/b.wav");
    let filtered: serde_json::Value = client
        .get(format!("{base}?type=image"))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(filtered["items"].as_array().unwrap().len(), 1);
    assert_eq!(filtered["items"][0]["relativePath"], "z.PNG");
    let searched: serde_json::Value = client
        .get(format!("{base}?q=B.WAV"))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(searched["items"].as_array().unwrap().len(), 1);
    assert_eq!(searched["items"][0]["relativePath"], "sub/b.wav");
    let detail: serde_json::Value = client
        .get(format!("{base}/{a_id}"))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail["id"], a_id);
    assert_eq!(detail["revision"], a_revision);
    let long_query = format!("q={}", "a".repeat(257));
    for query in [
        "page=0",
        "pageSize=101",
        long_query.as_str(),
        "type=video",
        "unknown=1",
    ] {
        let response = client
            .get(format!("{base}?{query}"))
            .bearer_auth(&secret)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 422);
        let error: serde_json::Value = response.json().await.unwrap();
        assert_eq!(error["error"]["code"], "VALIDATION_ERROR");
    }
    server.stop().await;

    std::fs::write(root.join("a.obj"), b"v 1 0 0").unwrap();
    std::fs::remove_file(root.join("z.PNG")).unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let base = format!("{}/api/v1/assets", server.origin());
    let after: serde_json::Value = client
        .get(&base)
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(after["generation"].as_u64().unwrap() > first_generation);
    let items = after["items"].as_array().unwrap();
    let find = |id: &str| {
        items
            .iter()
            .find(|item| item["id"].as_str() == Some(id))
            .unwrap()
    };
    let edited = find(&a_id);
    assert_eq!(edited["relativePath"], "a.obj");
    assert_ne!(edited["revision"], a_revision.as_str());
    assert_eq!(edited["available"], true);
    let unchanged = find(&b_id);
    assert_eq!(unchanged["revision"], b_revision.as_str());
    assert_eq!(unchanged["available"], true);
    let missing = find(&z_id);
    assert_eq!(missing["available"], false);
    assert_eq!(missing["revision"], z_revision.as_str());
    let detail: serde_json::Value = client
        .get(format!("{base}/{z_id}"))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(detail["id"], z_id);
    assert_eq!(detail["available"], false);
    let missing_file = client
        .get(format!("{}/files/{z_id}.png", server.origin()))
        .send()
        .await
        .unwrap();
    assert_eq!(missing_file.status(), 404);
    server.stop().await;

    std::fs::write(root.join("z.PNG"), b"image").unwrap();
    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let restored: serde_json::Value = client
        .get(format!("{}/api/v1/assets/{z_id}", server.origin()))
        .bearer_auth(&secret)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(restored["id"], z_id);
    assert_eq!(restored["available"], true);
    assert_eq!(restored["revision"], z_revision.as_str());
    let bytes = client
        .get(format!("{}/files/{z_id}.png", server.origin()))
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    assert_eq!(bytes.as_ref(), b"image");
    server.stop().await;
}
