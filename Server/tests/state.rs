use asset_nexus_server::storage::{Store, create_token, revoke_token};
#[test]
fn state_identity_tokens_and_revocation_survive_reopen() {
    let t = tempfile::tempdir().unwrap();
    let state = t.path().join("state");
    let output = t.path().join("token.txt");
    let id = create_token(&state, "admin", &output).unwrap();
    let secret = std::fs::read_to_string(&output).unwrap();
    assert_eq!(secret.len(), 64);
    let store = Store::open(&state).unwrap();
    let library = store.library_id().unwrap();
    assert_eq!(store.authenticate(&secret).unwrap().unwrap().role, "admin");
    drop(store);
    assert_eq!(library, Store::open(&state).unwrap().library_id().unwrap());
    revoke_token(&state, &id).unwrap();
    assert!(
        Store::open(&state)
            .unwrap()
            .authenticate(&secret)
            .unwrap()
            .is_none()
    );
    assert!(create_token(&state, "agent", &output).is_err());
    assert_eq!(std::fs::read_to_string(&output).unwrap(), secret);
    let db = std::fs::read(state.join("catalog.sqlite3")).unwrap();
    assert!(!db.windows(secret.len()).any(|v| v == secret.as_bytes()));
}
#[test]
fn only_one_server_lock_but_operator_can_revoke() {
    let t = tempfile::tempdir().unwrap();
    let store = Store::open(t.path()).unwrap();
    let lease = store.lock_server().unwrap();
    assert!(store.lock_server().is_err());
    assert!(Store::open(t.path()).is_ok());
    drop(lease);
    assert!(store.lock_server().is_ok());
}
#[test]
fn newer_schema_and_corruption_are_preserved() {
    let t = tempfile::tempdir().unwrap();
    let store = Store::open(t.path()).unwrap();
    store
        .connect()
        .unwrap()
        .pragma_update(None, "user_version", 999)
        .unwrap();
    assert!(Store::open(t.path()).is_err());
    let t = tempfile::tempdir().unwrap();
    std::fs::write(t.path().join("catalog.sqlite3"), b"corrupt fixture").unwrap();
    assert!(Store::open(t.path()).is_err());
    assert_eq!(
        std::fs::read(t.path().join("catalog.sqlite3")).unwrap(),
        b"corrupt fixture"
    );
}
#[cfg(windows)]
#[test]
fn token_is_created_with_a_protected_owner_only_dacl() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("token.txt");
    create_token(&t.path().join("state"), "agent", &path).unwrap();
    let result = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", "$acl=Get-Acl -LiteralPath $env:ASSET_NEXUS_TEST_TOKEN; if (-not $acl.AreAccessRulesProtected) {exit 1}; if ($acl.Access.Count -ne 1) {exit 2}; if ($acl.Access[0].IdentityReference.Value -ne 'OWNER RIGHTS') {exit 3}"]).env("ASSET_NEXUS_TEST_TOKEN", path).status().unwrap();
    assert!(result.success());
}
