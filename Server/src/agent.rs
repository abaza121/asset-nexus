use crate::{
    errors::ApiResult,
    storage::{Principal, Store},
};
use rusqlite::{OptionalExtension, params};
pub fn limit(store: &Store, principal: &Principal, capture: bool) -> ApiResult<Option<u64>> {
    if principal.role != "agent" {
        return Ok(None);
    }
    let bucket = if capture { "capture" } else { "metadata" };
    let cap = if capture { 6 } else { 60 };
    let now = crate::capture::millis();
    let mut db = store.connect()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let existing: Option<(i64, i64)> = tx
        .query_row(
            "SELECT started_ms,count FROM agent_rates WHERE principal=?1 AND bucket=?2",
            params![principal.id, bucket],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((start, count)) = existing
        && now - start < 60_000
    {
        if count >= cap {
            return Ok(Some(
                ((60_000 - (now - start)).max(1) as u64).div_ceil(1000),
            ));
        }
        tx.execute(
            "UPDATE agent_rates SET count=count+1 WHERE principal=?1 AND bucket=?2",
            params![principal.id, bucket],
        )?;
    } else {
        tx.execute("INSERT INTO agent_rates VALUES (?1,?2,?3,1) ON CONFLICT(principal,bucket) DO UPDATE SET started_ms=excluded.started_ms,count=1",params![principal.id,bucket,now])?;
    }
    tx.commit()?;
    Ok(None)
}

pub async fn schema(
    axum::extract::Extension(actor): axum::extract::Extension<Principal>,
) -> crate::errors::ApiResult<axum::response::Response> {
    crate::auth::require(&actor, &["admin", "agent"])?;
    use axum::response::IntoResponse;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        include_str!("../openapi.json"),
    )
        .into_response())
}
