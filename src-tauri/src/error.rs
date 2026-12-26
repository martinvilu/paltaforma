use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const E_PERMISSION_DENIED: &str = "E_PERMISSION_DENIED";
pub const E_INVALID_PARAMS: &str = "E_INVALID_PARAMS";
pub const E_NOT_FOUND: &str = "E_NOT_FOUND";
pub const E_QUOTA_EXCEEDED: &str = "E_QUOTA_EXCEEDED";
pub const E_TIMEOUT: &str = "E_TIMEOUT";
pub const E_CANCELLED: &str = "E_CANCELLED";
pub const E_RENDER_ERROR: &str = "E_RENDER_ERROR";
pub const E_HOST_NOT_ALLOWED: &str = "E_HOST_NOT_ALLOWED";
pub const E_SSRF_BLOCKED: &str = "E_SSRF_BLOCKED";
pub const E_UNSUPPORTED_SCHEME: &str = "E_UNSUPPORTED_SCHEME";
pub const E_REDIRECT_BLOCKED: &str = "E_REDIRECT_BLOCKED";
pub const E_OFFLINE: &str = "E_OFFLINE";
pub const E_FILE_HANDLE_EXPIRED: &str = "E_FILE_HANDLE_EXPIRED";
pub const E_FILE_TYPE_NOT_ALLOWED: &str = "E_FILE_TYPE_NOT_ALLOWED";
pub const E_CONSTRAINT_VIOLATION: &str = "E_CONSTRAINT_VIOLATION";
pub const E_BACKEND_ERROR: &str = "E_BACKEND_ERROR";
pub const E_LINK_NOT_FOUND: &str = "E_LINK_NOT_FOUND";
pub const E_LINK_PAUSED: &str = "E_LINK_PAUSED";
pub const E_FEED_SCHEMA_MISMATCH: &str = "E_FEED_SCHEMA_MISMATCH";
pub const E_FEED_VIEW_MISSING: &str = "E_FEED_VIEW_MISSING";
pub const E_EXCHANGE_REENTRANT: &str = "E_EXCHANGE_REENTRANT";

/// Structured error returned by native modules to the CapabilityBroker.
/// Messages MUST NOT leak absolute OS filesystem paths, auth headers, or internal traces.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HostError {
    pub code: String,
    pub message: String,
    pub recoverable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl HostError {
    pub fn new(code: &'static str, message: impl Into<String>, recoverable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            recoverable,
            details: None,
        }
    }

    pub fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }

    pub fn permission_denied(message: impl Into<String>) -> Self {
        Self::new(E_PERMISSION_DENIED, message, false)
    }

    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(E_INVALID_PARAMS, message, false)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(E_NOT_FOUND, message, false)
    }

    pub fn quota_exceeded(message: impl Into<String>) -> Self {
        Self::new(E_QUOTA_EXCEEDED, message, false)
    }

    pub fn timeout(message: impl Into<String>) -> Self {
        Self::new(E_TIMEOUT, message, true)
    }

    pub fn cancelled() -> Self {
        Self::new(E_CANCELLED, "Operación cancelada.", true)
    }

    pub fn backend(message: impl Into<String>) -> Self {
        Self::new(E_BACKEND_ERROR, message, false)
    }
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for HostError {}

pub type HostResult<T> = Result<T, HostError>;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CapabilityRequest {
    pub request_id: String,
    pub instance_token: String,
    pub capability: String,
    pub method: String,
    #[serde(default = "default_empty_object")]
    pub params: Value,
}

fn default_empty_object() -> Value {
    Value::Object(serde_json::Map::new())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapabilityResponse {
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<HostError>,
}

impl CapabilityResponse {
    pub fn ok(request_id: String, data: Value) -> Self {
        Self {
            request_id,
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn err(request_id: String, error: HostError) -> Self {
        Self {
            request_id,
            ok: false,
            data: None,
            error: Some(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn constructors_set_expected_codes_recoverability_and_display() {
        let perm = HostError::permission_denied("Sin permiso");
        assert_eq!(perm.code, E_PERMISSION_DENIED);
        assert!(!perm.recoverable);
        assert_eq!(perm.to_string(), "[E_PERMISSION_DENIED] Sin permiso");
        assert!(perm.details.is_none());

        let invalid = HostError::invalid_params("Falta campo").with_details(json!({"field": "db"}));
        assert_eq!(invalid.code, E_INVALID_PARAMS);
        assert!(!invalid.recoverable);
        assert_eq!(invalid.details, Some(json!({"field": "db"})));

        let nf = HostError::not_found("No existe");
        assert_eq!(nf.code, E_NOT_FOUND);
        assert!(!nf.recoverable);

        let quota = HostError::quota_exceeded("Límite superado");
        assert_eq!(quota.code, E_QUOTA_EXCEEDED);
        assert!(!quota.recoverable);

        let timeout = HostError::timeout("Tiempo agotado");
        assert_eq!(timeout.code, E_TIMEOUT);
        assert!(timeout.recoverable);

        let cancelled = HostError::cancelled();
        assert_eq!(cancelled.code, E_CANCELLED);
        assert!(cancelled.recoverable);
        assert!(cancelled.message.contains("cancelada"));

        let backend = HostError::backend("Fallo interno");
        assert_eq!(backend.code, E_BACKEND_ERROR);
        assert!(!backend.recoverable);
    }

    #[test]
    fn capability_request_and_response_serde_roundtrip_and_skip_none() {
        // Omitted params defaults to empty JSON object {}
        let raw = r#"{"request_id":"req-1","instance_token":"tok","capability":"native.host","method":"ui_notify"}"#;
        let req: CapabilityRequest = serde_json::from_str(raw).unwrap();
        assert_eq!(req.params, json!({}));

        let ok_resp = CapabilityResponse::ok("req-1".into(), json!({"rows": 3}));
        let ok_val = serde_json::to_value(&ok_resp).unwrap();
        assert_eq!(ok_val["ok"], true);
        assert_eq!(ok_val["data"]["rows"], 3);
        assert!(ok_val.get("error").is_none());

        let err_resp = CapabilityResponse::err("req-2".into(), HostError::cancelled());
        let err_val = serde_json::to_value(&err_resp).unwrap();
        assert_eq!(err_val["ok"], false);
        assert!(err_val.get("data").is_none());
        assert_eq!(err_val["error"]["code"], E_CANCELLED);
        assert!(err_val["error"].get("details").is_none());
    }
}
