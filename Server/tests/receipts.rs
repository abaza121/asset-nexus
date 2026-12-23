use asset_nexus_server::{
    receipts::{Claim, claim, finish},
    storage::Store,
};
use serde_json::json;
#[test]
fn retries_replay_original_outcome_and_conflicting_or_pending_intents_never_repeat() {
    let t = tempfile::tempdir().unwrap();
    let store = Store::open(t.path()).unwrap();
    assert!(matches!(
        claim(
            &store,
            "actor",
            "POST /effect",
            "intent",
            &json!({"a":1,"b":2})
        )
        .unwrap(),
        Claim::New
    ));
    assert!(
        claim(
            &store,
            "actor",
            "POST /effect",
            "intent",
            &json!({"b":2,"a":1})
        )
        .is_err()
    );
    assert!(
        claim(
            &store,
            "actor",
            "POST /effect",
            "intent",
            &json!({"a":2,"b":2})
        )
        .is_err()
    );
    finish(
        &store,
        "actor",
        "POST /effect",
        "intent",
        201,
        &json!({"id":"original"}),
    )
    .unwrap();
    let reopened = Store::open(t.path()).unwrap();
    match claim(
        &reopened,
        "actor",
        "POST /effect",
        "intent",
        &json!({"b":2,"a":1}),
    )
    .unwrap()
    {
        Claim::Replay(status, body) => {
            assert_eq!(status, 201);
            assert_eq!(body["id"], "original");
        }
        _ => panic!("must replay"),
    }
    assert!(matches!(
        claim(&store, "another", "POST /effect", "intent", &json!({})).unwrap(),
        Claim::New
    ));
    for key in ["", &"x".repeat(129), "invalid\nkey", "nonascii-\u{fc}"] {
        assert!(claim(&store, "actor", "POST /effect", key, &json!({})).is_err());
    }
}
#[test]
fn simultaneous_claims_have_exactly_one_winner_and_pending_survives_restart() {
    let t = tempfile::tempdir().unwrap();
    let store = Store::open(t.path()).unwrap();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
    let threads = (0..8)
        .map(|_| {
            let store = store.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                claim(&store, "actor", "POST /race", "intent", &json!({})).is_ok()
            })
        })
        .collect::<Vec<_>>();
    assert_eq!(
        threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .filter(|won| *won)
            .count(),
        1
    );
    assert!(
        claim(
            &Store::open(t.path()).unwrap(),
            "actor",
            "POST /race",
            "intent",
            &json!({})
        )
        .is_err()
    );
}
#[test]
fn database_effect_and_receipt_commit_or_roll_back_together() {
    let t = tempfile::tempdir().unwrap();
    let store = Store::open(t.path()).unwrap();
    let payload = json!({});
    let first = asset_nexus_server::receipts::run(
        &store,
        "actor",
        "POST /transaction",
        "error",
        &payload,
        |db| {
            db.execute("UPDATE library SET generation=100", [])?;
            Err(asset_nexus_server::errors::ApiError::conflict())
        },
    )
    .unwrap();
    assert_eq!(first.0, 409);
    let generation: i64 = store
        .connect()
        .unwrap()
        .query_row("SELECT generation FROM library", [], |r| r.get(0))
        .unwrap();
    assert_eq!(generation, 0);
    let replay = asset_nexus_server::receipts::run(
        &store,
        "actor",
        "POST /transaction",
        "error",
        &payload,
        |_| panic!("error outcome must replay"),
    )
    .unwrap();
    assert_eq!(replay, first);
    let success = asset_nexus_server::receipts::run(
        &store,
        "actor",
        "POST /transaction",
        "success",
        &payload,
        |db| {
            db.execute("UPDATE library SET generation=1", [])?;
            Ok((201, json!({"created":true})))
        },
    )
    .unwrap();
    assert_eq!(success.0, 201);
    let replay = asset_nexus_server::receipts::run(
        &store,
        "actor",
        "POST /transaction",
        "success",
        &payload,
        |_| panic!("success must replay"),
    )
    .unwrap();
    assert_eq!(replay, success);
}
