use crate::{
    errors::{ApiError, ApiResult},
    http::App,
    ordinary_path,
};
use axum::{
    extract::{Request, State},
    http::{Method, header},
    response::{IntoResponse, Response},
};
use std::sync::Arc;
pub async fn fallback(State(app): State<Arc<App>>, request: Request) -> ApiResult<Response> {
    let dist = app.dist.as_ref().ok_or_else(ApiError::not_found)?;
    let path = request.uri().path();
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return Err(ApiError::new(
            405,
            "METHOD_NOT_ALLOWED",
            "Method is not supported.",
        ));
    }
    let file = if path == "/admin" || path.starts_with("/admin/") {
        dist.join("index.html")
    } else if path.starts_with("/assets/")
        && path
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || b"/-_.".contains(&v))
        && !path.split('/').any(|v| v == ".." || v == ".")
    {
        dist.join(&path[1..])
    } else {
        return Err(ApiError::not_found());
    };
    ordinary_path(&file).map_err(|_| ApiError::not_found())?;
    let file = file.canonicalize().map_err(|_| ApiError::not_found())?;
    if !file.starts_with(dist.canonicalize().map_err(|_| ApiError::not_found())?) || !file.is_file()
    {
        return Err(ApiError::not_found());
    }
    let length = tokio::fs::metadata(&file).await?.len();
    if length > 16 * 1024 * 1024 {
        return Err(ApiError::new(
            413,
            "TOO_LARGE",
            "Static resource exceeds budget.",
        ));
    }
    let content = match file.extension().and_then(|v| v.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        _ => "application/octet-stream",
    };
    let bytes = if request.method() == Method::HEAD {
        Vec::new()
    } else {
        tokio::fs::read(file).await?
    };
    Ok((
        [
            (header::CONTENT_TYPE, content.to_string()),
            (header::CONTENT_LENGTH, length.to_string()),
        ],
        bytes,
    )
        .into_response())
}
