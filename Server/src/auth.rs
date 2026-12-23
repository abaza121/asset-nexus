use crate::{
    errors::{ApiError, ApiResult},
    http::App,
    storage::Principal,
};
use axum::{
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::sync::Arc;
pub fn require(principal: &Principal, roles: &[&str]) -> ApiResult<()> {
    if roles.contains(&principal.role.as_str()) {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}
pub async fn boundary(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let mut response = boundary_response(app, request, next).await;
    let status = response.status();
    let json_error = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/json"));
    if (status.is_client_error() || status.is_server_error()) && !json_error {
        let (code, message) = match status.as_u16() {
            400 | 422 => ("VALIDATION_ERROR", "Invalid request fields."),
            401 => ("UNAUTHORIZED", "A current local bearer token is required."),
            403 => ("FORBIDDEN", "Access denied."),
            404 => ("NOT_FOUND", "Resource not found."),
            405 => ("METHOD_NOT_ALLOWED", "Method is not supported."),
            409 => (
                "REVISION_CONFLICT",
                "Asset revision or annotation version changed.",
            ),
            413 => ("TOO_LARGE", "Request exceeds the configured budget."),
            415 => ("UNSUPPORTED_MEDIA_TYPE", "JSON is required."),
            429 => ("RATE_LIMITED", "Per-principal request budget exceeded."),
            503 => ("BUSY", "The server is busy."),
            _ => ("INTERNAL_ERROR", "Request failed."),
        };
        response = ApiError::new(status.as_u16(), code, message).into_response();
    }
    let headers = response.headers_mut();
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    headers.insert("x-frame-options", "DENY".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("cache-control", "no-store".parse().unwrap());
    headers.insert("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'".parse().unwrap());
    response
}
async fn boundary_response(app: Arc<App>, mut request: Request, next: Next) -> Response {
    let headers = request.headers();
    if headers.get("host").and_then(|v| v.to_str().ok()) != Some(app.host.as_str())
        || headers.contains_key("forwarded")
        || headers.contains_key("x-forwarded-host")
    {
        return ApiError::forbidden().into_response();
    }
    if request.uri().path().starts_with("/api/") || request.uri().path().starts_with("/capture/") {
        if let Some(origin) = headers.get("origin")
            && origin.to_str().ok() != Some(app.origin.as_str())
        {
            return ApiError::forbidden().into_response();
        }
        let secret = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .unwrap_or("");
        let principal = app
            .store
            .authenticate(secret)
            .map_err(crate::errors::ApiError::from)
            .and_then(|p| {
                if p.is_some() {
                    Ok(p)
                } else {
                    crate::capture::scoped_principal(&app, secret)
                }
            });
        match principal {
            Ok(Some(principal)) => {
                let capture = request.method() == axum::http::Method::POST
                    && request.uri().path().starts_with("/api/v1/assets/")
                    && request.uri().path().ends_with("/captures");
                match crate::agent::limit(&app.store, &principal, capture) {
                    Ok(Some(seconds)) => {
                        let mut response = ApiError::new(
                            429,
                            "RATE_LIMITED",
                            "Per-principal request budget exceeded.",
                        )
                        .into_response();
                        if let Ok(value) = seconds.to_string().parse() {
                            response.headers_mut().insert("retry-after", value);
                        }
                        return response;
                    }
                    Err(error) => return error.into_response(),
                    Ok(None) => {}
                }
                request.extensions_mut().insert(principal);
            }
            Ok(None) => {
                return ApiError::new(
                    401,
                    "UNAUTHORIZED",
                    "A current local bearer token is required.",
                )
                .into_response();
            }
            Err(_) => {
                return ApiError::new(
                    500,
                    "INTERNAL_ERROR",
                    "Local access state could not be read.",
                )
                .into_response();
            }
        }
    }
    next.run(request).await
}
