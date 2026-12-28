use asset_nexus_server::http::RunningServer;
#[tokio::test]
async fn shell_deep_links_preserve_resource_and_api_errors() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let dist = t.path().join("dist");
    std::fs::create_dir(&dist).unwrap();
    std::fs::write(
        dist.join("index.html"),
        "<!doctype html><title>Fixture shell</title>",
    )
    .unwrap();
    let server = RunningServer::start(&root, &t.path().join("state"), 0, Some(dist))
        .await
        .unwrap();
    let c = reqwest::Client::new();
    for path in ["/admin/", "/admin/assets/some-id"] {
        let r = c
            .get(format!("{}{path}", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        assert!(r.text().await.unwrap().contains("Fixture shell"));
    }
    for path in [
        "/files/missing.png",
        "/previews/missing.png",
        "/assets/missing.js",
    ] {
        let r = c
            .get(format!("{}{path}", server.origin()))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404);
        assert!(!r.text().await.unwrap().contains("Fixture shell"));
    }
    assert_eq!(
        c.get(format!("{}/api/v1/missing", server.origin()))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        c.get(format!("{}/capture/missing", server.origin()))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    server.stop().await;
}
