use crate::{
    auth,
    errors::{ApiError, ApiResult},
    http::{App, json_body},
    receipts::{self, Claim},
    storage::Principal,
};
use axum::{
    Extension, Json,
    extract::{Path, Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::sync::Arc;
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}
pub async fn create(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin"])?;
    let key = receipts::key(request.headers())?;
    let _: Empty = json_body(request).await?;
    let route = "POST /api/v1/rescans";
    let mut db = app.store.connect()?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    match receipts::claim_in(&tx, &actor.id, route, &key, &json!({}))? {
        Claim::Replay(status, body) => {
            tx.commit()?;
            return Ok((
                StatusCode::from_u16(status).map_err(|_| ApiError::validation())?,
                Json(body),
            )
                .into_response());
        }
        Claim::New => {}
    }
    let Ok(permit) = app.scan_slot.clone().try_acquire_owned() else {
        let body = json!({"error":{"code":"BUSY","message":"A rescan is already active.","requestId":uuid::Uuid::new_v4().to_string()}});
        receipts::finish_in(&tx, &actor.id, route, &key, 503, &body)?;
        tx.commit()?;
        return Ok((StatusCode::SERVICE_UNAVAILABLE, Json(body)).into_response());
    };
    let id = uuid::Uuid::new_v4().to_string();
    let response = json!({"id":id,"status":"queued","statusUrl":format!("/api/v1/rescans/{id}")});
    tx.execute("INSERT INTO rescans(id,status) VALUES (?1,'queued')", [&id])?;
    receipts::finish_in(&tx, &actor.id, route, &key, 202, &response)?;
    tx.commit()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let result: crate::Result<()> = if let Ok(_lock) = app.catalog_lock.lock() {
            (|| {
                app.store
                    .connect()?
                    .execute("UPDATE rescans SET status='running' WHERE id=?1", [&id])?;
                crate::library::scan(&app.store, &app.root, &app.shutdown)?;
                let count: i64 = app.store.connect()?.query_row(
                    "SELECT count(*) FROM assets WHERE available=1",
                    [],
                    |r| r.get(0),
                )?;
                app.store.connect()?.execute(
                    "UPDATE rescans SET status='succeeded',count=?1 WHERE id=?2",
                    params![count, id],
                )?;
                Ok(())
            })()
        } else {
            Err("Catalog is unavailable.".into())
        };
        if result.is_err() {
            let _ = app.store.connect().and_then(|db| {
                Ok(db.execute(
                    "UPDATE rescans SET status='failed',error_code='SCAN_FAILED' WHERE id=?1",
                    [&id],
                )?)
            });
        }
    });
    Ok((StatusCode::ACCEPTED, Json(response)).into_response())
}
pub async fn status(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["admin"])?;
    let record = app
        .store
        .connect()?
        .query_row(
            "SELECT status,count,error_code FROM rescans WHERE id=?1",
            [&id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(
        json!({"id":id,"status":record.0,"count":record.1,"errorCode":record.2}),
    ))
}
