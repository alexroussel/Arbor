use std::path::PathBuf;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("git executable not found")]
    GitNotFound,
    #[error("git {found} is too old (minimum {minimum})")]
    GitTooOld { found: String, minimum: String },
    #[error("git exited with status {code:?}: {stderr}")]
    GitFailed { code: Option<i32>, stderr: String },
    #[error("operation cancelled")]
    Cancelled,
    #[error("operation timed out")]
    TimedOut,
    #[error("not a git repository: {0}")]
    NotARepository(PathBuf),
    #[error("path does not exist: {0}")]
    PathNotFound(PathBuf),
    #[error("destination is not empty: {0}")]
    DestinationNotEmpty(PathBuf),
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("authentication failed: {0}")]
    AuthFailed(String),
    #[error("branch {0} has no upstream")]
    NoUpstream(String),
    #[error("push rejected: {0}")]
    PushRejected(String),
    #[error("{0} cannot be fast-forwarded: it has diverged from its upstream")]
    NotFastForward(String),
    #[error("storage error: {0}")]
    Storage(String),
    #[error("request failed: {0}")]
    Http(String),
    #[error("{0} is not a local or private address; only local AI servers are allowed")]
    HostNotLocal(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl Error {
    /// Stable machine-readable code, used by the frontend to pick a translated message.
    pub fn code(&self) -> &'static str {
        match self {
            Error::GitNotFound => "git_not_found",
            Error::GitTooOld { .. } => "git_too_old",
            Error::GitFailed { .. } => "git_failed",
            Error::Cancelled => "cancelled",
            Error::TimedOut => "timed_out",
            Error::NotARepository(_) => "not_a_repository",
            Error::PathNotFound(_) => "path_not_found",
            Error::DestinationNotEmpty(_) => "destination_not_empty",
            Error::InvalidInput(_) => "invalid_input",
            Error::AuthFailed(_) => "auth_failed",
            Error::NoUpstream(_) => "no_upstream",
            Error::PushRejected(_) => "push_rejected",
            Error::NotFastForward(_) => "not_fast_forward",
            Error::Storage(_) => "storage",
            Error::Http(_) => "http_failed",
            Error::HostNotLocal(_) => "host_not_local",
            Error::Io(_) => "io",
        }
    }
}
