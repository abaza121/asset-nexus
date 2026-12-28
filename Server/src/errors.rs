use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: &'static str,
}
pub type ApiResult<T> = std::result::Result<T, ApiError>;
impl ApiError {
    pub fn new(status: u16, code: &'static str, message: &'static str) -> Self {
        Self {
            status: StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            code,
            message,
        }
    }
    pub fn not_found() -> Self {
        Self::new(404, "NOT_FOUND", "Resource not found.")
    }
    pub fn forbidden() -> Self {
        Self::new(403, "FORBIDDEN", "Access denied.")
    }
    pub fn validation() -> Self {
        Self::new(422, "VALIDATION_ERROR", "Invalid request fields.")
    }
    pub fn archived() -> Self {
        Self::new(409, "ARCHIVED", "The asset is archived.")
    }
    pub fn conflict() -> Self {
        Self::new(
            409,
            "REVISION_CONFLICT",
            "Asset revision or annotation version changed.",
        )
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({"error":{"code":self.code,"message":self.message,"requestId":uuid::Uuid::new_v4().to_string()}}))).into_response()
    }
}
impl From<crate::ResultError> for ApiError {
    fn from(_: crate::ResultError) -> Self {
        Self::new(
            500,
            "INTERNAL_ERROR",
            "Local operation failed; existing state was preserved.",
        )
    }
}
impl From<rusqlite::Error> for ApiError {
    fn from(_: rusqlite::Error) -> Self {
        Self::new(500, "INTERNAL_ERROR", "Local state operation failed.")
    }
}
impl From<std::io::Error> for ApiError {
    fn from(_: std::io::Error) -> Self {
        Self::new(500, "INTERNAL_ERROR", "Local resource operation failed.")
    }
}
impl From<crate::library::HashError> for ApiError {
    fn from(_: crate::library::HashError) -> Self {
        Self::new(500, "INTERNAL_ERROR", "Local resource operation failed.")
    }
}
impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for ApiError {}
