//! Error type shared by every command. Serialises as `{code, message, detail?}` (see contracts.ts `RpcError`).

use serde::Serialize;
use serde_json::Value;
use std::fmt;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CoreError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
}

pub type Result<T, E = CoreError> = std::result::Result<T, E>;

impl CoreError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_string(), message: message.into(), detail: None }
    }
    pub fn with_detail(mut self, detail: Value) -> Self {
        self.detail = Some(detail);
        self
    }
    pub fn invalid(m: impl Into<String>) -> Self {
        Self::new("invalid", m)
    }
    pub fn not_found(m: impl Into<String>) -> Self {
        Self::new("not_found", m)
    }
    pub fn forbidden_host(m: impl Into<String>) -> Self {
        Self::new("forbidden_host", m)
    }
    pub fn io(m: impl Into<String>) -> Self {
        Self::new("io", m)
    }
    pub fn db(m: impl Into<String>) -> Self {
        Self::new("db", m)
    }
    pub fn conflict(m: impl Into<String>) -> Self {
        Self::new("conflict", m)
    }
    pub fn unsupported(m: impl Into<String>) -> Self {
        Self::new("unsupported", m)
    }
    pub fn network(m: impl Into<String>) -> Self {
        Self::new("network", m)
    }
    pub fn timeout(m: impl Into<String>) -> Self {
        Self::new("timeout", m)
    }
    pub fn missing_secret(m: impl Into<String>) -> Self {
        Self::new("missing_secret", m)
    }
    pub fn internal(m: impl Into<String>) -> Self {
        Self::new("internal", m)
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CoreError {}

impl From<rusqlite::Error> for CoreError {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode;
        match &e {
            rusqlite::Error::SqliteFailure(f, msg) => {
                let text = msg.clone().unwrap_or_else(|| f.to_string());
                match f.code {
                    ErrorCode::ConstraintViolation => {
                        if text.contains("NOT NULL") || text.contains("CHECK") {
                            CoreError::invalid(text)
                        } else if text.contains("FOREIGN KEY") {
                            CoreError::invalid(format!("{text} (referenced row does not exist)"))
                        } else {
                            CoreError::conflict(text)
                        }
                    }
                    ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => CoreError::db(format!("database busy: {text}")),
                    _ => CoreError::db(text),
                }
            }
            rusqlite::Error::QueryReturnedNoRows => CoreError::not_found("no rows"),
            _ => CoreError::db(e.to_string()),
        }
    }
}

impl From<std::io::Error> for CoreError {
    fn from(e: std::io::Error) -> Self {
        CoreError::io(e.to_string())
    }
}

impl From<serde_json::Error> for CoreError {
    fn from(e: serde_json::Error) -> Self {
        CoreError::invalid(format!("invalid JSON: {e}"))
    }
}

impl From<zip::result::ZipError> for CoreError {
    fn from(e: zip::result::ZipError) -> Self {
        CoreError::invalid(format!("archive error: {e}"))
    }
}

impl From<base64::DecodeError> for CoreError {
    fn from(e: base64::DecodeError) -> Self {
        CoreError::invalid(format!("invalid base64: {e}"))
    }
}
