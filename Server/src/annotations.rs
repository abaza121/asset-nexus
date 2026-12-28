use crate::{
    auth,
    errors::{ApiError, ApiResult},
    http::{App, json_body},
    library, receipts,
    storage::{Principal, now},
};
use axum::{
    Extension, Json,
    extract::{Path, Query, Request, State},
    response::Response,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::sync::Arc;
use unicode_normalization::UnicodeNormalization;
pub fn normalize(tags: Vec<String>, description: &str) -> ApiResult<Vec<String>> {
    if tags.len() > 32
        || description.chars().count() > 4000
        || description
            .chars()
            .any(|v| v.is_control() && !['\n', '\t'].contains(&v))
    {
        return Err(ApiError::validation());
    }
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for tag in tags {
        if tag.chars().any(char::is_control) {
            return Err(ApiError::validation());
        }
        let normalized = tag
            .nfkc()
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if normalized.is_empty() || normalized.chars().count() > 64 {
            return Err(ApiError::validation());
        }
        if seen.insert(normalized.to_lowercase()) {
            result.push(normalized);
        }
    }
    Ok(result)
}
pub fn current(
    db: &rusqlite::Connection,
    id: &str,
    revision: &str,
    private: bool,
) -> ApiResult<Value> {
    let record=db.query_row("SELECT revision,version,tags,description,reviewer,updated_at FROM annotations WHERE asset_id=?1",[id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?))).optional()?;
    let Some((stored, version, tags, description, reviewer, time)) = record else {
        return Ok(if private {
            json!({"assetId":id,"assetRevision":revision,"version":0,"tags":[],"description":"","stale":false})
        } else {
            json!({"assetId":id,"assetRevision":revision,"version":0,"tags":[],"description":""})
        });
    };
    let stale = stored != revision;
    let tags: Value = serde_json::from_str(&tags)
        .map_err(|_| ApiError::new(500, "INTERNAL_ERROR", "Stored annotation is invalid."))?;
    if private {
        Ok(
            json!({"assetId":id,"assetRevision":stored,"version":version,"tags":tags,"description":description,"reviewer":reviewer,"updatedAt":time,"stale":stale}),
        )
    } else {
        Ok(
            json!({"assetId":id,"assetRevision":revision,"version":version,"tags":if stale{json!([])}else{tags},"description":if stale{""}else{&description}}),
        )
    }
}
pub fn precondition(
    app: &App,
    db: &rusqlite::Connection,
    id: &str,
    revision: &str,
    expected: i64,
) -> ApiResult<Value> {
    if expected < 0 {
        return Err(ApiError::validation());
    }
    let asset = library::get(&app.store, id)?
        .filter(|a| a.available)
        .ok_or_else(ApiError::not_found)?;
    if asset.revision != revision {
        return Err(ApiError::conflict());
    }
    let annotation = current(db, id, revision, true)?;
    if annotation["version"] != expected {
        return Err(ApiError::conflict());
    }
    Ok(annotation)
}
pub fn save(
    db: &rusqlite::Connection,
    id: &str,
    revision: &str,
    expected: i64,
    tags: Vec<String>,
    description: &str,
    actor: &str,
) -> ApiResult<Value> {
    let tags = normalize(tags, description)?;
    let serialized = serde_json::to_string(&tags).map_err(|_| ApiError::validation())?;
    db.execute("INSERT INTO annotations VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(asset_id) DO UPDATE SET revision=excluded.revision,version=excluded.version,tags=excluded.tags,description=excluded.description,reviewer=excluded.reviewer,updated_at=excluded.updated_at",params![id,revision,expected+1,serialized,description,actor,now()])?;
    current(db, id, revision, true)
}
pub fn event(
    db: &rusqlite::Connection,
    id: &str,
    action: &str,
    actor: &str,
    old: &Value,
    new: &Value,
    suggestion: Option<&str>,
) -> ApiResult<()> {
    db.execute(
        "INSERT INTO history VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            uuid::Uuid::new_v4().to_string(),
            id,
            action,
            actor,
            old.to_string(),
            new.to_string(),
            suggestion,
            now()
        ],
    )?;
    Ok(())
}
pub async fn read(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["admin", "agent"])?;
    let asset = library::get(&app.store, &id)?.ok_or_else(ApiError::not_found)?;
    Ok(Json(current(
        &app.store.connect()?,
        &id,
        &asset.revision,
        actor.role == "admin",
    )?))
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    asset_revision: String,
    expected_version: i64,
    tags: Vec<String>,
    description: String,
}
pub async fn edit(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin"])?;
    let key = receipts::key(request.headers())?;
    let value: Value = json_body(request).await?;
    let input: Edit = serde_json::from_value(value.clone()).map_err(|_| ApiError::validation())?;
    receipts::response(receipts::run(
        &app.store,
        &actor.id,
        &format!("PATCH /api/v1/assets/{id}/annotations"),
        &key,
        &value,
        |db| {
            let old = precondition(&app, db, &id, &input.asset_revision, input.expected_version)?;
            let saved = save(
                db,
                &id,
                &input.asset_revision,
                input.expected_version,
                input.tags,
                &input.description,
                &actor.id,
            )?;
            event(db, &id, "human-edit", &actor.id, &old, &saved, None)?;
            Ok((200, saved))
        },
    )?)
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pagination {
    pub page: Option<u32>,
    pub page_size: Option<u32>,
}
pub fn pagination(
    query: std::result::Result<Query<Pagination>, axum::extract::rejection::QueryRejection>,
) -> ApiResult<(u32, u32)> {
    let Query(query) = query.map_err(|_| ApiError::validation())?;
    let page = query.page.unwrap_or(1);
    let size = query.page_size.unwrap_or(50);
    if page == 0 || !(1..=100).contains(&size) {
        return Err(ApiError::validation());
    }
    Ok((page, size))
}
pub async fn history(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    query: std::result::Result<Query<Pagination>, axum::extract::rejection::QueryRejection>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["admin"])?;
    let (page, size) = pagination(query)?;
    if library::get(&app.store, &id)?.is_none() {
        return Err(ApiError::not_found());
    }
    let db = app.store.connect()?;
    let total: i64 = db.query_row(
        "SELECT count(*) FROM history WHERE asset_id=?1",
        [&id],
        |r| r.get(0),
    )?;
    let mut statement=db.prepare("SELECT id,action,actor,old_value,new_value,suggestion_id,created_at FROM history WHERE asset_id=?1 ORDER BY created_at,id LIMIT ?2 OFFSET ?3")?;
    let rows = statement
        .query_map(
            params![id, size, i64::from(page - 1) * i64::from(size)],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                ))
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut items = Vec::new();
    for (id, action, actor, old, new, suggestion, time) in rows {
        items.push(json!({"id":id,"action":action,"actor":actor,"oldValue":serde_json::from_str::<Value>(&old).map_err(|_|ApiError::validation())?,"newValue":serde_json::from_str::<Value>(&new).map_err(|_|ApiError::validation())?,"suggestionId":suggestion,"createdAt":time}));
    }
    Ok(Json(
        json!({"items":items,"page":page,"pageSize":size,"totalItems":total}),
    ))
}

pub fn suggestion(db: &rusqlite::Connection, id: &str, actor: &Principal) -> ApiResult<Value> {
    struct Record {
        asset_id: String,
        revision: String,
        version: i64,
        agent: String,
        model: String,
        tags: String,
        description: String,
        confidence: Option<f64>,
        status: String,
        time: String,
        reviewer: Option<String>,
        reviewed_at: Option<String>,
    }
    let record=db.query_row("SELECT asset_id,revision,annotation_version,agent,model,tags,description,confidence,status,created_at,reviewer,reviewed_at FROM suggestions WHERE id=?1 AND (?2='admin' OR agent=?3) AND asset_id NOT IN (SELECT id FROM assets WHERE deleted_at IS NOT NULL)",params![id,actor.role,actor.id],|r|Ok(Record{asset_id:r.get(0)?,revision:r.get(1)?,version:r.get(2)?,agent:r.get(3)?,model:r.get(4)?,tags:r.get(5)?,description:r.get(6)?,confidence:r.get(7)?,status:r.get(8)?,time:r.get(9)?,reviewer:r.get(10)?,reviewed_at:r.get(11)?})).optional()?.ok_or_else(ApiError::not_found)?;
    let Record {
        asset_id,
        revision,
        version,
        agent,
        model,
        tags,
        description,
        confidence,
        status,
        time,
        reviewer,
        reviewed_at,
    } = record;
    let current_revision: String = db.query_row(
        "SELECT revision FROM assets WHERE id=?1",
        [&asset_id],
        |r| r.get(0),
    )?;
    let current = current(db, &asset_id, &current_revision, false)?;
    let mut statement = db.prepare(
        "SELECT capture_id FROM suggestion_captures WHERE suggestion_id=?1 ORDER BY capture_id",
    )?;
    let captures = statement
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(
        json!({"id":id,"assetId":asset_id,"assetRevision":revision,"expectedAnnotationVersion":version,"agent":agent,"model":model,"tags":serde_json::from_str::<Value>(&tags).map_err(|_|ApiError::validation())?,"description":description,"confidence":confidence,"status":status,"createdAt":time,"reviewer":reviewer,"reviewedAt":reviewed_at,"captureIds":captures,"stale":revision!=current_revision,"conflict":current["version"]!=version}),
    )
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SuggestionInput {
    asset_revision: String,
    expected_annotation_version: i64,
    capture_ids: Vec<String>,
    model: String,
    tags: Vec<String>,
    description: String,
    confidence: Option<f64>,
}
pub async fn suggest(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["agent"])?;
    let key = receipts::key(request.headers())?;
    let value: Value = json_body(request).await?;
    let input: SuggestionInput =
        serde_json::from_value(value.clone()).map_err(|_| ApiError::validation())?;
    receipts::response(receipts::run(
        &app.store,
        &actor.id,
        &format!("POST /api/v1/assets/{id}/suggestions"),
        &key,
        &value,
        |db| {
            if library::get_in(db, &id)?.is_some_and(|asset| asset.archived_at.is_some()) {
                return Err(ApiError::archived());
            }
            precondition(
                &app,
                db,
                &id,
                &input.asset_revision,
                input.expected_annotation_version,
            )?;
            let tags = normalize(input.tags, &input.description)?;
            if input.capture_ids.is_empty()
                || input.capture_ids.len() > 8
                || input.model.trim().is_empty()
                || input.model.chars().count() > 128
                || input.model.chars().any(char::is_control)
                || input
                    .confidence
                    .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
            {
                return Err(ApiError::validation());
            }
            let extension: String =
                db.query_row("SELECT extension FROM assets WHERE id=?1", [&id], |r| {
                    r.get(0)
                })?;
            let model = matches!(extension.as_str(), "obj" | "fbx");
            let mut seen = std::collections::HashSet::new();
            for capture in &input.capture_ids {
                if !seen.insert(capture) {
                    return Err(ApiError::validation());
                }
                let record: Option<Option<String>> = db
                    .query_row(
                        "SELECT manifest FROM captures WHERE id=?1 AND asset_id=?2 AND revision=?3 AND status='succeeded'",
                        params![capture, id, input.asset_revision],
                        |r| r.get(0),
                    )
                    .optional()?;
                let Some(manifest) = record else {
                    return Err(ApiError::validation());
                };
                let Some(manifest) = manifest else {
                    // Synthetic/legacy rows without manifest stay acceptable; real completed
                    // captures always store one, checked below for model material support.
                    continue;
                };
                if model {
                    let supported = serde_json::from_str::<Value>(&manifest)
                        .ok()
                        .and_then(|value| {
                            value
                                .get("rendererVersion")
                                .and_then(Value::as_str)
                                .map(crate::artifacts::renderer_supports_model_materials)
                        })
                        .unwrap_or(false);
                    if !supported {
                        return Err(ApiError::new(
                            422,
                            "VALIDATION_ERROR",
                            "Capture evidence was rendered by an outdated renderer; refresh the capture and try again.",
                        ));
                    }
                }
            }
            let suggestion_id = uuid::Uuid::new_v4().to_string();
            db.execute("INSERT INTO suggestions VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'pending',?10,NULL,NULL)",params![suggestion_id,id,input.asset_revision,input.expected_annotation_version,actor.id,input.model,serde_json::to_string(&tags).map_err(|_|ApiError::validation())?,input.description,input.confidence,now()])?;
            for capture in input.capture_ids {
                db.execute(
                    "INSERT INTO suggestion_captures VALUES (?1,?2)",
                    params![suggestion_id, capture],
                )?;
            }
            Ok((201, suggestion(db, &suggestion_id, &actor)?))
        },
    )?)
}
pub async fn suggestion_detail(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["admin", "agent"])?;
    Ok(Json(suggestion(&app.store.connect()?, &id, &actor)?))
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SuggestionQuery {
    status: Option<String>,
    asset_id: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
}
pub async fn suggestions(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    query: std::result::Result<Query<SuggestionQuery>, axum::extract::rejection::QueryRejection>,
) -> ApiResult<Json<Value>> {
    auth::require(&actor, &["admin", "agent"])?;
    let Query(query) = query.map_err(|_| ApiError::validation())?;
    let page = query.page.unwrap_or(1);
    let size = query.page_size.unwrap_or(50);
    if page == 0
        || !(1..=100).contains(&size)
        || query
            .status
            .as_ref()
            .is_some_and(|v| !["pending", "accepted", "rejected"].contains(&v.as_str()))
    {
        return Err(ApiError::validation());
    }
    let db = app.store.connect()?;
    let mut statement=db.prepare("SELECT id FROM suggestions WHERE (?1='admin' OR agent=?2) AND (?3 IS NULL OR status=?3) AND (?4 IS NULL OR asset_id=?4) AND asset_id NOT IN (SELECT id FROM assets WHERE deleted_at IS NOT NULL) ORDER BY created_at,id")?;
    let ids = statement
        .query_map(
            params![actor.role, actor.id, query.status, query.asset_id],
            |r| r.get::<_, String>(0),
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let total = ids.len();
    let mut items = Vec::new();
    for id in ids
        .into_iter()
        .skip((u64::from(page - 1) * u64::from(size)) as usize)
        .take(size as usize)
    {
        items.push(suggestion(&db, &id, &actor)?);
    }
    Ok(Json(
        json!({"items":items,"page":page,"pageSize":size,"totalItems":total}),
    ))
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Review {
    decision: String,
    asset_revision: String,
    expected_annotation_version: i64,
    tags: Option<Vec<String>>,
    description: Option<String>,
}
pub async fn review(
    State(app): State<Arc<App>>,
    Extension(actor): Extension<Principal>,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    auth::require(&actor, &["admin"])?;
    let key = receipts::key(request.headers())?;
    let value: Value = json_body(request).await?;
    let input: Review =
        serde_json::from_value(value.clone()).map_err(|_| ApiError::validation())?;
    receipts::response(receipts::run(
        &app.store,
        &actor.id,
        &format!("POST /api/v1/suggestions/{id}/review"),
        &key,
        &value,
        |db| {
            let draft = suggestion(db, &id, &actor)?;
            if draft["status"] != "pending" {
                return Err(ApiError::conflict());
            }
            let asset_id = draft["assetId"].as_str().ok_or_else(ApiError::validation)?;
            let old = precondition(
                &app,
                db,
                asset_id,
                &input.asset_revision,
                input.expected_annotation_version,
            )?;
            if draft["assetRevision"] != input.asset_revision
                || draft["expectedAnnotationVersion"] != input.expected_annotation_version
                || draft["stale"] == true
                || draft["conflict"] == true
            {
                return Err(ApiError::conflict());
            }
            let status = match input.decision.as_str() {
                "accept" => {
                    let description = input.description.ok_or_else(ApiError::validation)?;
                    let tags = input.tags.ok_or_else(ApiError::validation)?;
                    let new = save(
                        db,
                        asset_id,
                        &input.asset_revision,
                        input.expected_annotation_version,
                        tags,
                        &description,
                        &actor.id,
                    )?;
                    event(
                        db,
                        asset_id,
                        "suggestion-accepted",
                        &actor.id,
                        &old,
                        &new,
                        Some(&id),
                    )?;
                    "accepted"
                }
                "reject" => {
                    if value.get("tags").is_some() || value.get("description").is_some() {
                        return Err(ApiError::validation());
                    }
                    event(
                        db,
                        asset_id,
                        "suggestion-rejected",
                        &actor.id,
                        &old,
                        &old,
                        Some(&id),
                    )?;
                    "rejected"
                }
                _ => return Err(ApiError::validation()),
            };
            db.execute("UPDATE suggestions SET status=?1,reviewer=?2,reviewed_at=?3 WHERE id=?4 AND status='pending'",params![status,actor.id,now(),id])?;
            Ok((200, suggestion(db, &id, &actor)?))
        },
    )?)
}
