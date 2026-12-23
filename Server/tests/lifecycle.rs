//! Archive, restore, permanent delete, thumbnails and duplicate lookup (K1, K2).
use asset_nexus_server::{
    http::RunningServer,
    receipts::{self, Claim},
    storage::{Store, create_token, digest},
};
use reqwest::{
    Method,
    multipart::{Form, Part},
};
use rusqlite::params;
use serde_json::{Value, json};
use std::path::PathBuf;

struct Fixture {
    temp: tempfile::TempDir,
    root: PathBuf,
    state: PathBuf,
    admin: String,
    admin_id: String,
    agent: String,
    server: Option<RunningServer>,
    client: reqwest::Client,
}

impl Fixture {
    async fn new(files: &[(&str, &[u8])]) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("root");
        std::fs::create_dir(&root).unwrap();
        for (path, bytes) in files {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, bytes).unwrap();
        }
        let state = temp.path().join("state");
        let admin_id = create_token(&state, "admin", &temp.path().join("admin")).unwrap();
        create_token(&state, "agent", &temp.path().join("agent")).unwrap();
        let admin = std::fs::read_to_string(temp.path().join("admin")).unwrap();
        let agent = std::fs::read_to_string(temp.path().join("agent")).unwrap();
        let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
        Self {
            temp,
            root,
            state,
            admin,
            admin_id,
            agent,
            server: Some(server),
            client: reqwest::Client::new(),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.server.as_ref().unwrap().origin())
    }

    fn store(&self) -> Store {
        Store::open(&self.state).unwrap()
    }

    async fn stop(&mut self) {
        if let Some(server) = self.server.take() {
            server.stop().await;
        }
    }

    async fn restart(&mut self) {
        self.stop().await;
        self.server = Some(
            RunningServer::start(&self.root, &self.state, 0, None)
                .await
                .unwrap(),
        );
    }

    async fn call(
        &self,
        method: Method,
        path: &str,
        token: &str,
        key: Option<&str>,
        body: Option<Value>,
    ) -> (u16, Value) {
        let mut request = self
            .client
            .request(method, self.url(path))
            .bearer_auth(token);
        if let Some(key) = key {
            request = request.header("Idempotency-Key", key);
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    async fn get(&self, path: &str) -> Value {
        let (status, body) = self.call(Method::GET, path, &self.admin, None, None).await;
        assert_eq!(status, 200, "GET {path}: {body}");
        body
    }

    async fn status(&self, path: &str) -> u16 {
        self.client
            .get(self.url(path))
            .bearer_auth(&self.admin)
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    }

    async fn items(&self, query: &str) -> Vec<Value> {
        self.get(&format!("/api/v1/assets?pageSize=100{query}"))
            .await["items"]
            .as_array()
            .unwrap()
            .clone()
    }

    async fn named(&self, name: &str) -> Value {
        let mut all = self.items("").await;
        all.extend(self.items("&archived=only").await);
        all.into_iter()
            .find(|asset| asset["name"] == name)
            .unwrap_or_else(|| panic!("{name} is not listed"))
    }

    async fn catalog_names(&self) -> Vec<String> {
        let catalog: Value = self
            .client
            .get(self.url("/catalog.json"))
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
            .map(|asset| asset["name"].as_str().unwrap().to_owned())
            .collect()
    }

    async fn upload(&self, key: &str, name: &str, bytes: &[u8], extra: &[(&str, &[u8])]) -> Value {
        let mut form = Form::new().part(
            "file",
            Part::bytes(bytes.to_vec()).file_name(name.to_owned()),
        );
        for (path, bytes) in extra {
            form = form.part(
                "companion",
                Part::bytes(bytes.to_vec()).file_name((*path).to_owned()),
            );
        }
        let response = self
            .client
            .post(self.url("/api/v1/assets"))
            .bearer_auth(&self.admin)
            .header("Idempotency-Key", key)
            .multipart(form)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 201);
        response.json().await.unwrap()
    }

    async fn post(&self, path: &str, key: &str) -> (u16, Value) {
        self.call(Method::POST, path, &self.admin, Some(key), Some(json!({})))
            .await
    }

    async fn archive(&self, id: &str, key: &str) -> Value {
        let (status, body) = self
            .post(&format!("/api/v1/assets/{id}/archive"), key)
            .await;
        assert_eq!(status, 200, "{body}");
        body
    }

    async fn delete(&self, id: &str, key: &str) -> (u16, Value) {
        self.call(
            Method::DELETE,
            &format!("/api/v1/assets/{id}"),
            &self.admin,
            Some(key),
            None,
        )
        .await
    }

    async fn rescan(&self, key: &str) {
        let (status, body) = self.post("/api/v1/rescans", key).await;
        assert_eq!(status, 202, "{body}");
        let url = body["statusUrl"].as_str().unwrap().to_owned();
        for _ in 0..200 {
            if self.get(&url).await["status"] == "succeeded" {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("rescan did not finish");
    }

    fn count(&self, sql: &str, id: &str) -> i64 {
        self.store()
            .connect()
            .unwrap()
            .query_row(sql, [id], |r| r.get(0))
            .unwrap()
    }
}

fn id_of(asset: &Value) -> String {
    asset["id"].as_str().unwrap().to_owned()
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or("")
}

fn png(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&vec![128; (width * height * 3) as usize])
            .unwrap();
    }
    bytes
}

/// A JPEG header with a large application segment before the frame marker.
fn jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut bytes = vec![0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF];
    bytes.resize(bytes.len() + 0xFFFF - 2, 0);
    bytes.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08]);
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&[0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00]);
    bytes.extend_from_slice(&[0xFF, 0xD9]);
    bytes
}

const OBJ: &[u8] = b"mtllib materials/basic.mtl\nv 0 0 0\n";
const MTL: &[u8] = b"newmtl basic\nmap_Kd ../textures/wood.png\n";

async fn upload_bundle(fixture: &Fixture, key: &str, name: &str) -> Value {
    fixture
        .upload(
            key,
            name,
            OBJ,
            &[("materials/basic.mtl", MTL), ("textures/wood.png", b"wood")],
        )
        .await
}

fn bundle_paths(fixture: &Fixture, id: &str) -> [PathBuf; 3] {
    let uploads = fixture.root.join("uploads");
    let companions = uploads.join(".companions").join(id);
    [
        uploads.join(format!("{id}.obj")),
        companions.join("materials/basic.mtl"),
        companions.join("textures/wood.png"),
    ]
}

#[tokio::test]
async fn archive_and_restore_are_idempotent_and_hide_from_lists_and_catalog() {
    let mut fixture = Fixture::new(&[("keep.png", b"keep"), ("old.png", b"old")]).await;
    let id = id_of(&fixture.named("old.png").await);
    assert_eq!(fixture.named("old.png").await["archivedAt"], Value::Null);
    let generation = fixture.get("/api/v1/assets").await["generation"]
        .as_u64()
        .unwrap();

    let archived = fixture.archive(&id, "archive-1").await;
    let stamp = archived["archivedAt"].as_str().unwrap().to_owned();
    assert_eq!(archived["id"], id);
    assert!(
        fixture.get("/api/v1/assets").await["generation"]
            .as_u64()
            .unwrap()
            > generation
    );
    assert_eq!(fixture.archive(&id, "archive-1").await, archived);
    assert_eq!(fixture.archive(&id, "archive-2").await["archivedAt"], stamp);

    for query in ["", "&archived=exclude", "&q=old"] {
        assert!(
            fixture
                .items(query)
                .await
                .iter()
                .all(|asset| asset["id"] != id),
            "{query}"
        );
    }
    let only = fixture.items("&archived=only").await;
    assert_eq!(only.len(), 1);
    assert_eq!(only[0]["id"], id);
    assert_eq!(
        fixture.get("/api/v1/assets?archived=only").await["totalItems"],
        1
    );
    for query in ["", "?archived=only", "?archived=exclude"] {
        let (status, body) = fixture
            .call(
                Method::GET,
                &format!("/api/v1/assets{query}"),
                &fixture.agent,
                None,
                None,
            )
            .await;
        assert_eq!(status, 200);
        assert_eq!(body["totalItems"], 1, "{query}");
        assert_eq!(body["items"][0]["name"], "keep.png");
    }
    assert_eq!(fixture.status("/api/v1/assets?archived=all").await, 422);
    assert_eq!(fixture.catalog_names().await, ["keep.png"]);
    assert_eq!(
        fixture.get(&format!("/api/v1/assets/{id}")).await["archivedAt"],
        stamp
    );
    // Direct routes keep serving archived files so they can be previewed before a restore.
    assert_eq!(fixture.status(&format!("/files/{id}.png")).await, 200);

    fixture.restart().await;
    assert_eq!(fixture.items("&archived=only").await.len(), 1);
    let (status, restored) = fixture
        .post(&format!("/api/v1/assets/{id}/restore"), "restore-1")
        .await;
    assert_eq!(status, 200);
    assert_eq!(restored["archivedAt"], Value::Null);
    let (status, again) = fixture
        .post(&format!("/api/v1/assets/{id}/restore"), "restore-2")
        .await;
    assert_eq!(status, 200);
    assert_eq!(again["archivedAt"], Value::Null);
    assert_eq!(fixture.items("").await.len(), 2);
    assert_eq!(fixture.catalog_names().await.len(), 2);
    fixture.stop().await;
}

#[tokio::test]
async fn archive_routes_require_the_admin_role_a_key_and_an_empty_object() {
    let mut fixture = Fixture::new(&[("a.png", b"a")]).await;
    let id = id_of(&fixture.named("a.png").await);
    let missing = uuid::Uuid::new_v4();
    for action in ["archive", "restore"] {
        let path = format!("/api/v1/assets/{id}/{action}");
        let (status, _) = fixture
            .call(
                Method::POST,
                &path,
                &fixture.agent,
                Some("agent"),
                Some(json!({})),
            )
            .await;
        assert_eq!(status, 403);
        let (status, _) = fixture
            .call(Method::POST, &path, &fixture.admin, None, Some(json!({})))
            .await;
        assert_eq!(status, 422);
        let (status, _) = fixture
            .call(
                Method::POST,
                &path,
                &fixture.admin,
                Some("extra"),
                Some(json!({"x":1})),
            )
            .await;
        assert_eq!(status, 422);
        let (status, _) = fixture
            .post(&format!("/api/v1/assets/{missing}/{action}"), "missing")
            .await;
        assert_eq!(status, 404);
    }
    assert_eq!(fixture.items("").await.len(), 1);
    fixture.stop().await;
}

#[tokio::test]
async fn archived_assets_reject_captures_and_suggestions_and_rescans_keep_them_archived() {
    let mut fixture = Fixture::new(&[("a.png", b"a")]).await;
    let asset = fixture.named("a.png").await;
    let id = id_of(&asset);
    fixture.archive(&id, "archive").await;

    let (status, body) = fixture
        .call(
            Method::POST,
            &format!("/api/v1/assets/{id}/captures"),
            &fixture.admin,
            Some("capture"),
            Some(json!({"assetRevision":asset["revision"],"preset":"image-v1"})),
        )
        .await;
    assert_eq!((status, code(&body)), (409, "ARCHIVED"));
    let (status, body) = fixture
        .call(
            Method::POST,
            &format!("/api/v1/assets/{id}/suggestions"),
            &fixture.agent,
            Some("suggest"),
            Some(json!({"assetRevision":asset["revision"],"expectedAnnotationVersion":0,"captureIds":[uuid::Uuid::new_v4().to_string()],"model":"test","tags":["x"],"description":""})),
        )
        .await;
    assert_eq!((status, code(&body)), (409, "ARCHIVED"));

    std::fs::write(fixture.root.join("a.png"), b"changed").unwrap();
    fixture.rescan("rescan").await;
    let after = fixture.named("a.png").await;
    assert_ne!(after["revision"], asset["revision"]);
    assert!(after["archivedAt"].is_string());
    assert!(fixture.items("").await.is_empty());
    assert!(fixture.catalog_names().await.is_empty());
    fixture.stop().await;
}

#[tokio::test]
async fn assets_report_origin_and_a_thumbnail_only_when_a_public_route_serves_one() {
    let small = png(16, 16);
    let wide = png(4097, 1);
    let mut huge = png(16, 16);
    huge.resize(2 * 1024 * 1024 + 1, 0);
    let photo = jpeg(640, 480);
    let mut fixture = Fixture::new(&[
        ("small.png", &small),
        ("wide.png", &wide),
        ("huge.png", &huge),
        ("photo.jpg", &photo),
        ("texture.tga", b"tga"),
        ("broken.png", b"not a png"),
        ("clip.wav", b"wav"),
        ("model.obj", b"v 0 0 0"),
        ("uncaptured.obj", b"v 0 0 1"),
    ])
    .await;
    let uploaded = fixture.upload("image", "up.png", &small, &[]).await;
    let uploaded_id = id_of(&uploaded);
    assert_eq!(uploaded["origin"], "upload");
    assert_eq!(uploaded["archivedAt"], Value::Null);
    assert_eq!(
        uploaded["thumbnailUrl"],
        format!("/files/{uploaded_id}.png")
    );

    for name in ["small.png", "photo.jpg"] {
        let asset = fixture.named(name).await;
        assert_eq!(asset["origin"], "scan");
        let url = asset["thumbnailUrl"].as_str().unwrap();
        assert!(url.starts_with("/files/"), "{url}");
        assert_eq!(fixture.status(url).await, 200);
    }
    for name in [
        "wide.png",
        "huge.png",
        "texture.tga",
        "broken.png",
        "clip.wav",
        "model.obj",
        "uncaptured.obj",
    ] {
        assert_eq!(
            fixture.named(name).await["thumbnailUrl"],
            Value::Null,
            "{name}"
        );
    }

    let model = fixture.named("model.obj").await;
    let evidence = png(1024, 1024);
    let capture = uuid::Uuid::new_v4().to_string();
    let directory = fixture.state.join("captures").join(&capture);
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("isometric.png"), &evidence).unwrap();
    let db = fixture.store().connect().unwrap();
    db.execute(
        "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded','fixture')",
        params![capture, id_of(&model), model["revision"].as_str().unwrap(), fixture.admin_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO artifacts VALUES (?1,'isometric',?2,?3)",
        params![capture, digest(&evidence), evidence.len() as i64],
    )
    .unwrap();
    drop(db);
    let model = fixture.named("model.obj").await;
    let url = format!(
        "/previews/{}/{}.png?capture={}",
        id_of(&model),
        model["revision"].as_str().unwrap(),
        capture
    );
    assert_eq!(model["thumbnailUrl"], url);
    assert_eq!(fixture.status(&url).await, 200);
    fixture.archive(&id_of(&model), "archive-model").await;
    assert_eq!(fixture.status(&url).await, 200, "archived preview");
    let evidence_url = format!("/api/v1/captures/{capture}/images/isometric.png");
    assert_eq!(fixture.status(&evidence_url).await, 200);
    assert_eq!(
        fixture
            .get(&format!("/api/v1/assets/{}", id_of(&model)))
            .await["thumbnailUrl"],
        url
    );
    std::fs::remove_file(directory.join("isometric.png")).unwrap();
    assert_eq!(
        fixture.named("model.obj").await["thumbnailUrl"],
        Value::Null
    );

    let archived = fixture.archive(&uploaded_id, "archive").await;
    assert_eq!(
        archived["thumbnailUrl"],
        format!("/files/{uploaded_id}.png")
    );
    std::fs::remove_file(fixture.root.join("small.png")).unwrap();
    let gone = fixture.named("small.png").await;
    assert_eq!(gone["thumbnailUrl"], Value::Null, "missing before rescan");
    fixture.rescan("rescan").await;
    assert_eq!(
        fixture.named("small.png").await["thumbnailUrl"],
        Value::Null
    );
    fixture.stop().await;
}

#[tokio::test]
async fn delete_needs_the_admin_role_an_archived_asset_and_an_upload() {
    let mut fixture =
        Fixture::new(&[("scanned.png", b"scanned"), ("uploads/own.png", b"own")]).await;
    let uploaded = fixture.upload("one", "new.png", b"new", &[]).await;
    let uploaded_id = id_of(&uploaded);
    let file = fixture.root.join(format!("uploads/{uploaded_id}.png"));

    let (status, body) = fixture.delete(&uploaded_id, "early").await;
    assert_eq!((status, code(&body)), (409, "NOT_ARCHIVED"));
    fixture.archive(&uploaded_id, "archive").await;
    // The stored refusal replays; a new intent is needed after the state changes.
    let (status, body) = fixture.delete(&uploaded_id, "early").await;
    assert_eq!((status, code(&body)), (409, "NOT_ARCHIVED"));

    let path = format!("/api/v1/assets/{uploaded_id}");
    let (status, _) = fixture
        .call(Method::DELETE, &path, &fixture.agent, Some("agent"), None)
        .await;
    assert_eq!(status, 403);
    let (status, _) = fixture
        .call(Method::DELETE, &path, &fixture.admin, None, None)
        .await;
    assert_eq!(status, 422);
    let (status, _) = fixture
        .delete(&uuid::Uuid::new_v4().to_string(), "missing")
        .await;
    assert_eq!(status, 404);
    assert!(file.is_file());

    // A file the user placed in the library, even inside uploads/, is never deleted.
    for name in ["scanned.png", "own.png"] {
        let id = id_of(&fixture.named(name).await);
        fixture.archive(&id, name).await;
        let (status, body) = fixture.delete(&id, name).await;
        assert_eq!((status, code(&body)), (409, "NOT_DELETABLE"), "{name}");
    }
    assert!(fixture.root.join("scanned.png").is_file());
    assert!(fixture.root.join("uploads/own.png").is_file());
    fixture.stop().await;
}

#[tokio::test]
async fn delete_removes_only_stored_files_keeps_history_and_hides_the_record() {
    let mut fixture = Fixture::new(&[]).await;
    let asset = upload_bundle(&fixture, "bundle", "chair.obj").await;
    let id = id_of(&asset);
    let other = fixture.upload("other", "other.png", b"other", &[]).await;
    let (status, _) = fixture
        .call(
            Method::PATCH,
            &format!("/api/v1/assets/{id}/annotations"),
            &fixture.admin,
            Some("note"),
            Some(json!({"assetRevision":asset["revision"],"expectedVersion":0,"tags":["chair"],"description":"kept"})),
        )
        .await;
    assert_eq!(status, 200);
    let [primary, material, texture] = bundle_paths(&fixture, &id);
    let extra = texture.parent().unwrap().join("user-notes.png");
    std::fs::write(&extra, b"user file").unwrap();
    fixture.archive(&id, "archive").await;
    for path in [
        format!("/files/{id}.obj"),
        format!("/files/{id}/companions"),
        format!("/files/{id}/companions/materials/basic.mtl"),
    ] {
        assert_eq!(fixture.status(&path).await, 200, "archived {path}");
    }

    let (status, body) = fixture.delete(&id, "delete").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["id"], id);
    assert!(body["deletedAt"].is_string());
    assert_eq!(fixture.delete(&id, "delete").await, (200, body));
    assert_eq!(fixture.delete(&id, "second").await.0, 404);
    for path in [&primary, &material, &texture] {
        assert!(!path.exists(), "{path:?}");
    }
    assert!(!material.parent().unwrap().exists());
    assert_eq!(std::fs::read(&extra).unwrap(), b"user file");
    assert!(
        fixture
            .root
            .join(format!("uploads/{}.png", id_of(&other)))
            .is_file()
    );

    let hidden = |fixture: &Fixture| {
        assert_eq!(
            fixture.count("SELECT count(*) FROM history WHERE asset_id=?1", &id),
            1
        );
        assert_eq!(
            fixture.count("SELECT count(*) FROM annotations WHERE asset_id=?1", &id),
            1
        );
    };
    hidden(&fixture);
    for path in [
        format!("/api/v1/assets/{id}"),
        format!("/api/v1/assets/{id}/annotations"),
        format!("/api/v1/assets/{id}/history"),
        format!("/files/{id}.obj"),
        format!("/files/{id}/companions"),
        format!("/files/{id}/companions/materials/basic.mtl"),
    ] {
        assert_eq!(fixture.status(&path).await, 404, "{path}");
    }
    assert_eq!(fixture.items("").await.len(), 1);
    assert!(fixture.items("&archived=only").await.is_empty());
    assert_eq!(fixture.catalog_names().await, ["other.png"]);
    for action in ["archive", "restore"] {
        let (status, _) = fixture
            .post(&format!("/api/v1/assets/{id}/{action}"), "after")
            .await;
        assert_eq!(status, 404, "{action}");
    }

    fixture.restart().await;
    fixture.rescan("rescan").await;
    assert_eq!(fixture.status(&format!("/api/v1/assets/{id}")).await, 404);
    assert_eq!(fixture.items("").await.len(), 1);
    hidden(&fixture);

    // A file later placed at the old path is a new scanned file, not the deleted record.
    std::fs::write(&primary, b"v 1 1 1").unwrap();
    fixture.rescan("again").await;
    let found = fixture.named(&format!("{id}.obj")).await;
    assert_ne!(found["id"], id);
    assert_eq!(found["origin"], "scan");
    assert_eq!(found["archivedAt"], Value::Null);
    fixture.stop().await;
}

#[tokio::test]
async fn delete_hides_suggestions_and_cancels_pending_captures_of_the_asset() {
    let mut fixture = Fixture::new(&[]).await;
    let asset = fixture.upload("one", "a.png", b"a", &[]).await;
    let id = id_of(&asset);
    let capture = uuid::Uuid::new_v4().to_string();
    let suggestion = uuid::Uuid::new_v4().to_string();
    let db = fixture.store().connect().unwrap();
    db.execute(
        "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'image-v1',?4,'queued','fixture')",
        params![capture, id, asset["revision"].as_str().unwrap(), fixture.admin_id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO suggestions VALUES (?1,?2,?3,0,?4,'fixture','[]','',NULL,'pending','fixture',NULL,NULL)",
        params![suggestion, id, asset["revision"].as_str().unwrap(), fixture.admin_id],
    )
    .unwrap();
    drop(db);
    assert_eq!(fixture.get("/api/v1/suggestions").await["totalItems"], 1);
    fixture.archive(&id, "archive").await;
    assert_eq!(fixture.delete(&id, "delete").await.0, 200);
    assert_eq!(fixture.get("/api/v1/suggestions").await["totalItems"], 0);
    assert_eq!(
        fixture
            .status(&format!("/api/v1/suggestions/{suggestion}"))
            .await,
        404
    );
    assert_eq!(
        fixture.get(&format!("/api/v1/captures/{capture}")).await["status"],
        "canceled"
    );
    fixture.stop().await;
}

#[tokio::test]
async fn delete_refuses_a_recorded_path_outside_uploads() {
    let mut fixture = Fixture::new(&[("precious.png", b"precious")]).await;
    let asset = fixture.upload("one", "new.png", b"new", &[]).await;
    let id = id_of(&asset);
    fixture.archive(&id, "archive").await;
    fixture
        .store()
        .connect()
        .unwrap()
        .execute("DELETE FROM assets WHERE relative_path='precious.png'", [])
        .unwrap();
    for path in [
        "precious.png".to_owned(),
        "uploads/../precious.png".to_owned(),
        format!("uploads/sub/{id}.png"),
    ] {
        fixture
            .store()
            .connect()
            .unwrap()
            .execute(
                "UPDATE assets SET relative_path=?1 WHERE id=?2",
                params![path, id],
            )
            .unwrap();
        let (status, body) = fixture.delete(&id, &path.replace('/', "-")).await;
        assert_eq!((status, code(&body)), (409, "NOT_DELETABLE"), "{path}");
    }
    assert!(fixture.root.join("precious.png").is_file());
    assert!(fixture.root.join(format!("uploads/{id}.png")).is_file());

    // A recorded companion that climbs out of its bundle is refused before anything is removed.
    fixture
        .store()
        .connect()
        .unwrap()
        .execute(
            "UPDATE assets SET relative_path=?1 WHERE id=?2",
            params![format!("uploads/{id}.png"), id],
        )
        .unwrap();
    fixture
        .store()
        .connect()
        .unwrap()
        .execute(
            "INSERT INTO asset_companions VALUES (?1,'../../../precious.png',8,'x')",
            [&id],
        )
        .unwrap();
    assert_eq!(fixture.delete(&id, "companion").await.0, 403);
    assert!(fixture.root.join("precious.png").is_file());
    assert!(fixture.root.join(format!("uploads/{id}.png")).is_file());
    fixture.stop().await;
}

#[cfg(windows)]
fn junction(link: &std::path::Path, target: &std::path::Path) {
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

#[cfg(windows)]
#[tokio::test]
async fn delete_never_follows_a_junction_out_of_the_library() {
    for linked in ["bundle", "companions", "uploads"] {
        let mut fixture = Fixture::new(&[]).await;
        let asset = upload_bundle(&fixture, "bundle", "chair.obj").await;
        let id = id_of(&asset);
        fixture.archive(&id, "archive").await;
        let uploads = fixture.root.join("uploads");
        let target = match linked {
            "bundle" => uploads.join(".companions").join(&id),
            "companions" => uploads.join(".companions"),
            _ => uploads.clone(),
        };
        let outside = fixture.temp.path().join("outside");
        std::fs::rename(&target, &outside).unwrap();
        junction(&target, &outside);
        let [primary, material, texture] = bundle_paths(&fixture, &id);

        let (status, body) = fixture.delete(&id, "delete").await;
        assert_eq!((status, code(&body)), (403, "FORBIDDEN"), "{linked}");
        for path in [&primary, &material, &texture] {
            assert!(path.is_file(), "{linked}: {path:?}");
        }
        assert_eq!(fixture.items("&archived=only").await.len(), 1);
        std::fs::remove_dir(&target).unwrap();
        std::fs::rename(&outside, &target).unwrap();
        assert_eq!(fixture.delete(&id, "delete").await.0, 200, "{linked}");
        assert!(!primary.exists() && !material.exists() && !texture.exists());
        fixture.stop().await;
    }
}

/// Holds a file open without delete sharing, as a scanner or another program might.
#[cfg(windows)]
fn lock(path: &std::path::Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(path)
        .unwrap()
}

#[cfg(windows)]
#[tokio::test]
async fn a_blocked_delete_stays_retryable_and_finishes_after_a_restart() {
    for finish_by_restart in [false, true] {
        let mut fixture = Fixture::new(&[]).await;
        let asset = upload_bundle(&fixture, "bundle", "chair.obj").await;
        let id = id_of(&asset);
        fixture.archive(&id, "archive").await;
        let [primary, material, texture] = bundle_paths(&fixture, &id);
        let held = lock(&primary);

        let (status, body) = fixture.delete(&id, "delete").await;
        assert_eq!((status, code(&body)), (503, "BUSY"));
        assert_eq!(fixture.delete(&id, "delete").await.0, 503);
        let listed = fixture.items("&archived=only").await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["available"], false);
        assert_eq!(listed[0]["thumbnailUrl"], Value::Null);
        assert_eq!(fixture.status(&format!("/files/{id}.obj")).await, 404);
        assert!(fixture.catalog_names().await.is_empty());
        let (status, body) = fixture
            .post(&format!("/api/v1/assets/{id}/restore"), "restore")
            .await;
        assert_eq!((status, code(&body)), (409, "DELETE_PENDING"));
        fixture.rescan("rescan").await;
        assert_eq!(fixture.status(&format!("/files/{id}.obj")).await, 404);

        // A restart while the file is still held keeps the server usable and the delete pending.
        fixture.restart().await;
        assert_eq!(fixture.items("&archived=only").await.len(), 1);
        assert!(primary.is_file());
        drop(held);
        if finish_by_restart {
            fixture.restart().await;
            assert!(fixture.items("&archived=only").await.is_empty());
        }
        let (status, body) = fixture.delete(&id, "delete").await;
        assert_eq!(status, 200, "{body}");
        assert!(!primary.exists() && !material.exists() && !texture.exists());
        assert!(fixture.items("&archived=only").await.is_empty());
        fixture.stop().await;
    }
}

#[tokio::test]
async fn startup_finishes_a_delete_interrupted_at_any_step() {
    for removed in [0, 1, 2, 3] {
        let mut fixture = Fixture::new(&[]).await;
        let asset = upload_bundle(&fixture, "bundle", "chair.obj").await;
        let id = id_of(&asset);
        fixture.archive(&id, "archive").await;
        fixture.stop().await;
        let route = format!("DELETE /api/v1/assets/{id}");
        let store = fixture.store();
        assert!(matches!(
            receipts::claim(&store, &fixture.admin_id, &route, "delete", &json!({})).unwrap(),
            Claim::New
        ));
        store
            .connect()
            .unwrap()
            .execute(
                "UPDATE assets SET delete_requested_at='2026-12-23T00:00:00Z' WHERE id=?1",
                [&id],
            )
            .unwrap();
        let paths = bundle_paths(&fixture, &id);
        for path in paths.iter().rev().take(removed) {
            std::fs::remove_file(path).unwrap();
        }

        fixture.restart().await;
        for path in &paths {
            assert!(!path.exists(), "{removed}: {path:?}");
        }
        assert!(fixture.items("&archived=only").await.is_empty());
        assert_eq!(
            fixture.count(
                "SELECT count(*) FROM asset_companions WHERE asset_id=?1",
                &id
            ),
            0
        );
        let (status, body) = fixture.delete(&id, "delete").await;
        assert_eq!(status, 200, "{removed}: {body}");
        assert_eq!(body["id"], id);
        fixture.restart().await;
        assert_eq!(fixture.delete(&id, "delete").await.0, 200);
        fixture.stop().await;
    }
}

#[tokio::test]
async fn lookup_reports_matching_available_assets_in_request_order() {
    let mut fixture = Fixture::new(&[
        ("a.png", b"same"),
        ("b.png", b"same"),
        ("c.png", b"other"),
        ("gone.png", b"gone"),
    ])
    .await;
    let uploaded = fixture.upload("one", "d.png", b"same", &[]).await;
    let deleted = fixture.upload("two", "e.png", b"deleted", &[]).await;
    fixture.archive(&id_of(&deleted), "archive-deleted").await;
    assert_eq!(fixture.delete(&id_of(&deleted), "delete").await.0, 200);
    std::fs::remove_file(fixture.root.join("gone.png")).unwrap();
    fixture.rescan("rescan").await;
    fixture.archive(&id_of(&uploaded), "archive").await;

    let same = digest(b"same");
    let other = digest(b"other");
    let request = json!({"revisions":[other, digest(b"nothing"), same, digest(b"gone"), digest(b"deleted"), other]});
    let (status, body) = fixture
        .call(
            Method::POST,
            "/api/v1/assets/lookup",
            &fixture.admin,
            None,
            Some(request),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    let matches = body["matches"].as_array().unwrap();
    assert_eq!(matches.len(), 2);
    assert_eq!(matches[0]["revision"], other);
    assert_eq!(matches[0]["assets"][0]["name"], "c.png");
    assert_eq!(matches[1]["revision"], same);
    let found = matches[1]["assets"].as_array().unwrap();
    assert_eq!(found.len(), 3);
    let ids: Vec<&str> = found.iter().map(|a| a["id"].as_str().unwrap()).collect();
    let mut sorted = ids.clone();
    sorted.sort();
    assert_eq!(ids, sorted);
    for asset in found {
        assert_eq!(asset.as_object().unwrap().len(), 3);
        assert_eq!(asset["archived"], asset["name"] == "d.png");
    }
    fixture.stop().await;
}

#[tokio::test]
async fn lookup_enforces_its_limits_and_the_admin_role() {
    let mut fixture = Fixture::new(&[]).await;
    let revision = digest(b"x");
    let path = "/api/v1/assets/lookup";
    for (body, expected) in [
        (json!({"revisions":vec![revision.clone(); 200]}), 200),
        (json!({"revisions":vec![revision.clone(); 201]}), 422),
        (json!({"revisions":[]}), 422),
        (json!({"revisions":[revision.to_uppercase()]}), 422),
        (json!({"revisions":["abc"]}), 422),
        (json!({"revisions":[1]}), 422),
        (json!({"revisions":[revision], "extra":true}), 422),
        (json!({}), 422),
    ] {
        let (status, _) = fixture
            .call(Method::POST, path, &fixture.admin, None, Some(body.clone()))
            .await;
        assert_eq!(status, expected, "{body}");
    }
    let body = json!({"revisions":[revision]});
    let (status, _) = fixture
        .call(Method::POST, path, &fixture.agent, None, Some(body.clone()))
        .await;
    assert_eq!(status, 403);
    create_token(
        &fixture.state,
        "capture-worker",
        &fixture.temp.path().join("worker"),
    )
    .unwrap();
    let worker = std::fs::read_to_string(fixture.temp.path().join("worker")).unwrap();
    let (status, _) = fixture
        .call(Method::POST, path, &worker, None, Some(body.clone()))
        .await;
    assert_eq!(status, 403);
    let response = fixture
        .client
        .post(fixture.url(path))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 401);
    fixture.stop().await;
}
