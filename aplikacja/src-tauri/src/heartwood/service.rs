//! Detection of the Heartwood service: where the company folder is,
//! whether the service answers on its socket and whether Heartwood is
//! installed at all.
//!
//! CogniFly never starts, stops or configures the daemon (the
//! `pl.siteholic.heartwood` launchd service of `heartwood service
//! install` owns it) and never creates folders (`heartwood init --org
//! <company>` does). It only reports one of five states for the UI.

use super::socket::probe;
use serde::Serialize;
use std::path::{Path, PathBuf};

/// File name of the Heartwood binary.
const BIN_NAME: &str = "heartwood";
/// Folder of `heartwood init` below the home directory.
const HOME_FOLDER: &str = "Heartwood";
/// Hidden state folder `heartwood init` creates in a company folder.
const STATE_DIR: &str = ".heartwood";
/// Longest socket path a Unix socket accepts (`sun_path` is 104 on macOS).
const MAX_SOCKET_PATH: usize = 103;

/// State of the files feature reported to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// The socket of the company folder answers.
    Running,
    /// Heartwood and the folder exist, but the Heartwood service is not running.
    NoService,
    /// The Heartwood service runs, but it does not serve this folder
    /// (the folder is not in its configuration).
    NotServed,
    /// No `heartwood` binary in the standard places.
    NotInstalled,
    /// The company folder was never created by `heartwood init`.
    NoFolder,
}

/// Info returned by `heartwood_info` (camelCase for the UI).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub state: State,
    /// Company folder in use (the socket lives below it).
    pub root: String,
    /// Company the folder belongs to (for the `heartwood init --org` hint).
    pub company: String,
    /// The person chose the folder (it is not `~/Heartwood/<company>`).
    pub custom: bool,
}

/// Company folder of `heartwood init`.
///
/// Call: `company_folder(&home, "pilot", "")`.
/// Expects: the home directory, a company id and the folder the person
/// chose (`""` = none).
/// Output: the chosen folder, else `<home>/Heartwood/<company>`.
pub fn company_folder(home: &Path, company: &str, chosen: &str) -> PathBuf {
    if chosen.is_empty() {
        home.join(HOME_FOLDER).join(company)
    } else {
        PathBuf::from(chosen)
    }
}

/// Path of the daemon's local API socket of a company folder.
///
/// Call: `socket_path(&folder)`.
/// Expects: a company folder.
/// Output: `<folder>/.heartwood/heartwood.sock` (contract section 9).
pub fn socket_path(folder: &Path) -> PathBuf {
    folder.join(STATE_DIR).join("heartwood.sock")
}

/// Standard places of the `heartwood` binary.
///
/// Call: `binary_candidates(Some(&home))`.
/// Expects: the home directory when known.
/// Output: `/usr/local/bin` (where the official macOS package puts it),
/// `/opt/homebrew/bin`, `/usr/bin`, then `<home>/.local/bin` and
/// `<home>/.cargo/bin` (a `cargo install`), each with the binary name,
/// in this order.
pub fn binary_candidates(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> =
        ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"]
            .iter()
            .map(PathBuf::from)
            .collect();
    if let Some(h) = home {
        dirs.push(h.join(".local").join("bin"));
        dirs.push(h.join(".cargo").join("bin"));
    }
    dirs.into_iter().map(|d| d.join(BIN_NAME)).collect()
}

/// Tells whether Heartwood is installed.
///
/// Call: `is_installed(Some(&home))`.
/// Expects: the home directory when known.
/// Output: `true` when one of `binary_candidates` is a file.
pub fn is_installed(home: Option<&Path>) -> bool {
    binary_candidates(home).iter().any(|p| p.is_file())
}

/// Picks the state from the three observations.
///
/// Call: `classify(answers, installed, has_folder, service_up)`.
/// Expects: whether the socket answered, whether a binary was found
/// whether `<folder>/.heartwood` exists and whether the Heartwood service runs.
/// Output: an answering socket wins (a binary outside the standard
/// places must not hide a working service); then no binary, then no
/// folder, else `NotServed` when the service runs without this folder,
/// else the service is missing.
pub fn classify(answers: bool, installed: bool, has_folder: bool, service_up: bool) -> State {
    if answers {
        State::Running
    } else if !installed {
        State::NotInstalled
    } else if !has_folder {
        State::NoFolder
    } else if service_up {
        State::NotServed
    } else {
        State::NoService
    }
}

/// Tells whether the Heartwood service is running (for any folder).
///
/// Call: `service_running(home).await`.
/// Expects: the home directory when known.
/// Output: true when `heartwood service status` says the service runs
/// (the text has "działa (pid"); false when it does not, Heartwood is
/// missing, or the question times out (3 s). Nothing is started.
pub async fn service_running(home: Option<&Path>) -> bool {
    let Some(bin) = binary_candidates(home).into_iter().find(|p| p.is_file()) else {
        return false;
    };
    let ask = tokio::process::Command::new(bin)
        .args(["service", "status"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    match tokio::time::timeout(std::time::Duration::from_secs(3), ask).await {
        Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).contains("działa (pid"),
        _ => false,
    }
}

/// Reports the state of the files feature for a company folder.
///
/// Call: `detect(&folder, home).await`.
/// Expects: the company folder (it need not exist).
/// Output: the state; a path too long for a socket never answers and
/// shows as `NoService`. Nothing is created or started.
pub async fn detect(folder: &Path, home: Option<&Path>) -> State {
    let socket = socket_path(folder);
    let short = socket.as_os_str().len() <= MAX_SOCKET_PATH;
    let answers = short && probe(&socket).await;
    let installed = is_installed(home);
    let has_folder = folder.join(STATE_DIR).is_dir();
    let service_up = !answers && installed && has_folder && service_running(home).await;
    classify(answers, installed, has_folder, service_up)
}

/// Checks that a socket belongs to a company folder.
///
/// Call: `socket_for(&folder)` before a local API call.
/// Expects: the folder the UI passed.
/// Output: its socket path, or `BAD_REQUEST` for a relative path or a
/// folder with `..`, so a window can only reach `<folder>/.heartwood`.
pub fn socket_for(folder: &str) -> Result<PathBuf, String> {
    let path = Path::new(folder);
    let clean = path.is_absolute()
        && !path.components().any(|c| matches!(c, std::path::Component::ParentDir));
    clean.then(|| socket_path(path)).ok_or_else(|| "BAD_REQUEST".to_string())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::heartwood::testutil::{answer_forever, temp_dir};
    use tokio::net::UnixListener;

    #[test]
    fn default_folder_is_heartwood_init_folder() {
        let home = Path::new("/Users/m");
        assert_eq!(company_folder(home, "pilot", ""), PathBuf::from("/Users/m/Heartwood/pilot"));
        assert_eq!(company_folder(home, "pilot", "/Volumes/D/p"), PathBuf::from("/Volumes/D/p"));
    }

    #[test]
    fn socket_lives_in_the_state_folder() {
        assert_eq!(socket_path(Path::new("/x/pilot")), PathBuf::from("/x/pilot/.heartwood/heartwood.sock"));
    }

    #[test]
    fn candidates_are_standard_places_and_never_bundled() {
        let c = binary_candidates(Some(Path::new("/Users/m")));
        assert_eq!(c[0], PathBuf::from("/usr/local/bin/heartwood"));
        assert!(c.contains(&PathBuf::from("/Users/m/.local/bin/heartwood")));
        assert!(c.contains(&PathBuf::from("/Users/m/.cargo/bin/heartwood")));
        assert_eq!(binary_candidates(None).len(), 3);
    }

    #[test]
    fn classify_orders_the_four_states() {
        assert_eq!(classify(true, false, false, false), State::Running);
        assert_eq!(classify(false, false, true, false), State::NotInstalled);
        assert_eq!(classify(false, true, false, false), State::NoFolder);
        assert_eq!(classify(false, true, true, false), State::NoService);
        assert_eq!(classify(false, true, true, true), State::NotServed);
    }

    #[test]
    fn socket_for_refuses_relative_and_parent_paths() {
        assert!(socket_for("/a/b").is_ok());
        assert_eq!(socket_for("a/b"), Err("BAD_REQUEST".to_string()));
        assert_eq!(socket_for("/a/../b"), Err("BAD_REQUEST".to_string()));
        assert_eq!(socket_for(""), Err("BAD_REQUEST".to_string()));
    }

    #[tokio::test]
    async fn answering_socket_means_running() {
        let folder = temp_dir();
        std::fs::create_dir_all(folder.join(STATE_DIR)).unwrap();
        answer_forever(UnixListener::bind(socket_path(&folder)).unwrap());
        assert_eq!(detect(&folder, None).await, State::Running);
    }

    #[tokio::test]
    async fn folder_without_answer_is_no_service_or_not_installed() {
        let folder = temp_dir();
        std::fs::create_dir_all(folder.join(STATE_DIR)).unwrap();
        let got = detect(&folder, None).await;
        // Depends on this computer: a binary may or may not be installed.
        let want = classify(false, is_installed(None), true, false);
        assert_eq!(got, want);
    }

    #[tokio::test]
    async fn missing_folder_is_never_running_and_is_not_created() {
        let folder = temp_dir().join("nope");
        let got = detect(&folder, None).await;
        assert_ne!(got, State::Running);
        assert!(!folder.exists(), "detection must not create folders");
    }
}
