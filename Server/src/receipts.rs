use crate::{
    errors::{ApiError, ApiResult},
    storage::{Store, digest},
};
use rusqlite::params;
use serde_json::Value;
pub enum Claim {
    New,
    Replay(u16, Value),
}
pub fn claim(
    store: &Store,
    principal: &str,
    route: &str,
    key: &str,
    payload: &Value,
) -> ApiResult<Claim> {
    let mut db = store.connect()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let result = claim_in(&tx, principal, route, key, payload)?;
    tx.commit()?;
    Ok(result)
}
pub fn claim_in(
    db: &rusqlite::Connection,
    principal: &str,
    route: &str,
    key: &str,
    payload: &Value,
) -> ApiResult<Claim> {
    if key.is_empty() || key.len() > 128 || !key.bytes().all(|v| v.is_ascii_graphic() || v == b' ')
    {
        return Err(ApiError::validation());
    }
    let hash = digest(
        serde_json::to_string(payload)
            .map_err(|_| ApiError::validation())?
            .as_bytes(),
    );
    let inserted=db.execute("INSERT INTO receipts(principal,route,key,request_hash) VALUES (?1,?2,?3,?4) ON CONFLICT DO NOTHING",params![principal,route,key,hash])?;
    let result = if inserted == 1 {
        Claim::New
    } else {
        let (old,status,outcome):(String,Option<u16>,Option<String>)=db.query_row("SELECT request_hash,status,outcome FROM receipts WHERE principal=?1 AND route=?2 AND key=?3",params![principal,route,key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        if old != hash {
            return Err(ApiError::new(
                409,
                "IDEMPOTENCY_CONFLICT",
                "Idempotency key belongs to a different request.",
            ));
        }
        match (status, outcome) {
            (Some(status), Some(body)) => Claim::Replay(
                status,
                serde_json::from_str(&body).map_err(|_| {
                    ApiError::new(
                        500,
                        "INTERNAL_ERROR",
                        "Stored outcome is invalid; state was preserved.",
                    )
                })?,
            ),
            _ => {
                return Err(ApiError::new(
                    409,
                    "IN_PROGRESS",
                    "The original outcome is pending reconciliation.",
                ));
            }
        }
    };
    Ok(result)
}
pub fn finish_in(
    db: &rusqlite::Connection,
    principal: &str,
    route: &str,
    key: &str,
    status: u16,
    body: &Value,
) -> ApiResult<()> {
    let outcome = serde_json::to_string(body).map_err(|_| ApiError::validation())?;
    if db.execute("UPDATE receipts SET status=?1,outcome=?2 WHERE principal=?3 AND route=?4 AND key=?5 AND status IS NULL",params![status,outcome,principal,route,key])?!=1{return Err(ApiError::new(409,"IDEMPOTENCY_CONFLICT","Receipt has already resolved or does not exist."));}
    Ok(())
}
pub fn finish(
    store: &Store,
    principal: &str,
    route: &str,
    key: &str,
    status: u16,
    body: &Value,
) -> ApiResult<()> {
    finish_in(&store.connect()?, principal, route, key, status, body)
}
pub fn key(headers: &axum::http::HeaderMap) -> ApiResult<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .ok_or_else(ApiError::validation)
}

pub fn run<F>(
    store: &Store,
    principal: &str,
    route: &str,
    key: &str,
    payload: &Value,
    operation: F,
) -> ApiResult<(u16, Value)>
where
    F: FnOnce(&rusqlite::Connection) -> ApiResult<(u16, Value)>,
{
    let mut db = store.connect()?;
    let mut tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    match claim_in(&tx, principal, route, key, payload)? {
        Claim::Replay(status, body) => return Ok((status, body)),
        Claim::New => {}
    }
    let result = {
        let save = tx.savepoint()?;
        match operation(&save) {
            Ok(outcome) => {
                save.commit()?;
                outcome
            }
            Err(error) => (
                error.status.as_u16(),
                serde_json::json!({"error":{"code":error.code,"message":error.message,"requestId":uuid::Uuid::new_v4().to_string()}}),
            ),
        }
    };
    finish_in(&tx, principal, route, key, result.0, &result.1)?;
    tx.commit()?;
    Ok(result)
}
pub fn response(result: (u16, Value)) -> ApiResult<axum::response::Response> {
    use axum::response::IntoResponse;
    Ok((
        axum::http::StatusCode::from_u16(result.0).map_err(|_| ApiError::validation())?,
        axum::Json(result.1),
    )
        .into_response())
}
