//! Upgrading a populated schema-10 state directory keeps every record.
use asset_nexus_server::{
    http::RunningServer,
    storage::{Store, digest},
};
use reqwest::multipart::{Form, Part};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

const SCHEMA_10: [&str; 10] = [
    include_str!("../migrations/0001_state.sql"),
    include_str!("../migrations/0002_assets.sql"),
    include_str!("../migrations/0003_receipts.sql"),
    include_str!("../migrations/0004_uploads.sql"),
    include_str!("../migrations/0005_rescans.sql"),
    include_str!("../migrations/0006_captures.sql"),
    include_str!("../migrations/0007_annotations.sql"),
    include_str!("../migrations/0008_suggestions.sql"),
    include_str!("../migrations/0009_agent_rates.sql"),
    include_str!("../migrations/0010_asset_companions.sql"),
];

const SECRET: &str = "1111111111111111111111111111111111111111111111111111111111111111";

fn count(db: &Connection, table: &str) -> i64 {
    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[tokio::test]
async fn a_populated_schema_10_database_upgrades_without_losing_records() {
    let t = tempfile::tempdir().unwrap();
    let root = t.path().join("root");
    std::fs::create_dir_all(root.join("uploads/.companions")).unwrap();
    let state = t.path().join("state");
    std::fs::create_dir(&state).unwrap();

    let library = uuid::Uuid::new_v4().to_string();
    let admin = uuid::Uuid::new_v4().to_string();
    let scanned = uuid::Uuid::new_v4().to_string();
    let uploaded = uuid::Uuid::new_v4().to_string();
    let capture = uuid::Uuid::new_v4().to_string();
    let suggestion = uuid::Uuid::new_v4().to_string();
    let scanned_bytes = b"scanned image";
    let uploaded_bytes = b"v 0 0 0";
    let material = b"newmtl plain\n";
    std::fs::write(root.join("scanned.png"), scanned_bytes).unwrap();
    std::fs::write(root.join(format!("uploads/{uploaded}.obj")), uploaded_bytes).unwrap();
    let companions = root.join("uploads/.companions").join(&uploaded);
    std::fs::create_dir(&companions).unwrap();
    std::fs::write(companions.join("plain.mtl"), material).unwrap();

    let old_receipt = json!({"id":uploaded,"relativePath":format!("uploads/{uploaded}.obj"),"name":"chair.obj","type":"model","extension":"obj","sizeBytes":uploaded_bytes.len(),"revision":digest(uploaded_bytes),"available":true,"discoveredAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-01T00:00:00Z"});
    {
        let db = Connection::open(state.join("catalog.sqlite3")).unwrap();
        for sql in SCHEMA_10 {
            db.execute_batch(sql).unwrap();
        }
        db.pragma_update(None, "user_version", 10).unwrap();
        db.execute(
            "INSERT INTO library(id,generation) VALUES (?1,7)",
            [&library],
        )
        .unwrap();
        db.execute(
            "INSERT INTO tokens(id,digest,role,label) VALUES (?1,?2,'admin','admin')",
            params![admin, digest(SECRET.as_bytes())],
        )
        .unwrap();
        for (id, path, name, kind, extension, bytes) in [
            (
                &scanned,
                "scanned.png".to_owned(),
                "scanned.png",
                "image",
                "png",
                scanned_bytes.as_slice(),
            ),
            (
                &uploaded,
                format!("uploads/{uploaded}.obj"),
                "chair.obj",
                "model",
                "obj",
                uploaded_bytes.as_slice(),
            ),
        ] {
            db.execute(
                "INSERT INTO assets VALUES (?1,?2,?3,?4,?5,?6,?7,1,'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')",
                params![id, path, name, kind, extension, bytes.len() as i64, digest(bytes)],
            )
            .unwrap();
        }
        // The pre-upgrade upload payload, so the same intent can be replayed afterwards.
        let companion =
            json!({"path":"plain.mtl","sizeBytes":material.len(),"revision":digest(material)});
        let payload = json!({"name":"chair.obj","extension":"obj","revision":digest(uploaded_bytes),"sizeBytes":uploaded_bytes.len(),"companions":[companion]});
        db.execute(
            "INSERT INTO receipts VALUES (?1,'POST /api/v1/assets','before',?2,201,?3)",
            params![
                admin,
                digest(serde_json::to_string(&payload).unwrap().as_bytes()),
                old_receipt.to_string()
            ],
        )
        .unwrap();
        db.execute(
            "INSERT INTO uploads VALUES (?1,?2,'POST /api/v1/assets','before','chair.obj','obj',?3,?4,'done')",
            params![uploaded, admin, digest(uploaded_bytes), uploaded_bytes.len() as i64],
        )
        .unwrap();
        db.execute(
            "INSERT INTO asset_companions VALUES (?1,'plain.mtl',?2,?3)",
            params![uploaded, material.len() as i64, digest(material)],
        )
        .unwrap();
        db.execute(
            "INSERT INTO annotations VALUES (?1,?2,1,'[\"kept\"]','still here',?3,'2026-12-02T00:00:00Z')",
            params![scanned, digest(scanned_bytes), admin],
        )
        .unwrap();
        db.execute(
            "INSERT INTO history VALUES (?1,?2,'human-edit',?3,'{}','{}',NULL,'2026-12-02T00:00:00Z')",
            params![uuid::Uuid::new_v4().to_string(), scanned, admin],
        )
        .unwrap();
        db.execute(
            "INSERT INTO captures(id,asset_id,revision,preset,requester,status,created_at) VALUES (?1,?2,?3,'image-v1',?4,'succeeded','2026-12-02T00:00:00Z')",
            params![capture, scanned, digest(scanned_bytes), admin],
        )
        .unwrap();
        db.execute(
            "INSERT INTO suggestions VALUES (?1,?2,?3,1,?4,'m','[]','',NULL,'pending','2026-12-02T00:00:00Z',NULL,NULL)",
            params![suggestion, scanned, digest(scanned_bytes), admin],
        )
        .unwrap();
        db.execute(
            "INSERT INTO suggestion_captures VALUES (?1,?2)",
            params![suggestion, capture],
        )
        .unwrap();
    }

    let server = RunningServer::start(&root, &state, 0, None).await.unwrap();
    let db = Store::open(&state).unwrap().connect().unwrap();
    let version: u32 = db
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 11);
    let check: String = db
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .unwrap();
    assert_eq!(check, "ok");
    let broken: i64 = db
        .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(broken, 0);
    for (table, expected) in [
        ("assets", 2),
        ("annotations", 1),
        ("history", 1),
        ("captures", 1),
        ("suggestions", 1),
        ("suggestion_captures", 1),
        ("uploads", 1),
        ("asset_companions", 1),
        ("receipts", 1),
    ] {
        assert_eq!(count(&db, table), expected, "{table}");
    }

    let c = reqwest::Client::new();
    let get = async |path: String| -> Value {
        c.get(format!("{}{path}", server.origin()))
            .bearer_auth(SECRET)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    };
    let page = get("/api/v1/assets".into()).await;
    assert_eq!(page["totalItems"], 2);
    for asset in page["items"].as_array().unwrap() {
        assert_eq!(asset["archivedAt"], Value::Null);
        let (id, origin, revision) = if asset["name"] == "chair.obj" {
            (&uploaded, "upload", digest(uploaded_bytes))
        } else {
            (&scanned, "scan", digest(scanned_bytes))
        };
        assert_eq!(asset["id"], *id);
        assert_eq!(asset["origin"], origin);
        assert_eq!(asset["revision"], revision);
        assert_eq!(asset["discoveredAt"], "2026-12-01T00:00:00Z");
    }
    let annotation = get(format!("/api/v1/assets/{scanned}/annotations")).await;
    assert_eq!(annotation["tags"], json!(["kept"]));
    assert_eq!(annotation["description"], "still here");
    assert_eq!(
        get(format!("/api/v1/assets/{scanned}/history")).await["totalItems"],
        1
    );
    assert_eq!(get("/api/v1/suggestions".into()).await["totalItems"], 1);
    let catalog = get("/catalog.json".into()).await;
    assert_eq!(catalog["catalogId"], library);
    assert_eq!(catalog["assets"].as_array().unwrap().len(), 2);

    // An upload intent stored before the upgrade still replays with the complete asset shape.
    let response = c
        .post(format!("{}/api/v1/assets", server.origin()))
        .bearer_auth(SECRET)
        .header("Idempotency-Key", "before")
        .multipart(
            Form::new()
                .part(
                    "file",
                    Part::bytes(uploaded_bytes.to_vec()).file_name("chair.obj"),
                )
                .part(
                    "companion",
                    Part::bytes(material.to_vec()).file_name("plain.mtl"),
                ),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 201);
    let replay: Value = response.json().await.unwrap();
    assert_eq!(replay["id"], uploaded);
    assert_eq!(replay["origin"], "upload");
    assert_eq!(replay["archivedAt"], Value::Null);
    assert_eq!(replay["thumbnailUrl"], Value::Null);
    assert_eq!(count(&db, "assets"), 2);
    server.stop().await;
}
