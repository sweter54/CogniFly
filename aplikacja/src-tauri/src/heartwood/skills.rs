//! Runs the Heartwood client's `skille` command for the skills panel.
//!
//! The client is a separate process (`heartwood --folder <folder> skille
//! --json`, `heartwood --folder <folder> skille aktualizuj [nazwa]`); it
//! is not part of the daemon's socket API. The binary is found in the
//! standard places (`service::binary_candidates`); the app never bundles
//! or starts Heartwood. Only fixed arguments and a checked item name
//! reach the process, which runs without a shell, from the company
//! folder and under a time limit. Errors are short codes mapped to
//! Polish texts by the UI.

use super::{home, service};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

/// Longest accepted output (bytes); more means `BAD_RESPONSE`.
const MAX_OUTPUT: u64 = 1024 * 1024;
/// Time limit of the list.
const LIST_WAIT: Duration = Duration::from_secs(30);
/// Time limit of a download.
const UPDATE_WAIT: Duration = Duration::from_secs(300);

/// Checks the name of an item on disk.
///
/// Call: `valid_name("moj-asystent")`.
/// Expects: any text.
/// Output: true for `^(moj-)?[a-z0-9][a-z0-9-]{0,62}$` (the optional
/// private prefix, then a handle of 1 to 63 characters).
pub fn valid_name(name: &str) -> bool {
    let rest = name.strip_prefix("moj-").unwrap_or(name);
    let mut chars = rest.chars();
    let first = chars.next();
    let ok = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    first.is_some_and(ok)
        && rest.len() <= 63
        && chars.all(|c| ok(c) || c == '-')
}

/// Builds the arguments after `--folder <folder>`.
///
/// Call: `args(&Value::Null)`, `args(&json!(""))`, `args(&json!("a"))`.
/// Expects: `null` (list), `""` (update all) or a valid item name.
/// Output: `["skille", "--json"]`, `["skille", "aktualizuj"]` or
/// `["skille", "aktualizuj", name]`; `BAD_REQUEST` for any other
/// value or an invalid name.
pub fn args(update: &Value) -> Result<Vec<String>, String> {
    match update {
        Value::Null => Ok(vec!["skille".into(), "--json".into()]),
        Value::String(s) if s.is_empty() => Ok(vec!["skille".into(), "aktualizuj".into()]),
        Value::String(s) if valid_name(s) => {
            Ok(vec!["skille".into(), "aktualizuj".into(), s.clone()])
        }
        _ => Err("BAD_REQUEST".into()),
    }
}

/// Finds the `heartwood` binary in the standard places.
///
/// Call: `find_binary(home.as_deref())`.
/// Expects: the home directory when known.
/// Output: the first existing candidate of `service::binary_candidates`,
/// or `None` when Heartwood is not installed.
pub(super) fn find_binary(home: Option<&Path>) -> Option<PathBuf> {
    service::binary_candidates(home).into_iter().find(|p| p.is_file())
}

/// Runs the client for one request.
///
/// Call: `run(&bin, &folder, args, limit).await`.
/// Expects: the binary found by `find_binary` and the company folder.
/// Output: `{ code, stdout }` (the exit code and the output text,
/// decoded lossily); `NOT_INSTALLED` when the binary cannot start,
/// `TIMEOUT` after `limit` (the process is killed), `BAD_RESPONSE`
/// for output over `MAX_OUTPUT`.
async fn run(bin: &Path, folder: &Path, args: Vec<String>, limit: Duration) -> Result<Value, String> {
    let mut child = Command::new(bin)
        .arg("--folder")
        .arg(folder)
        .args(&args)
        .current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "NOT_INSTALLED".to_string())?;
    let mut out = child.stdout.take().ok_or_else(|| "BAD_RESPONSE".to_string())?;
    let work = async {
        let mut bytes = Vec::new();
        (&mut out).take(MAX_OUTPUT + 1).read_to_end(&mut bytes).await.map_err(|_| "BAD_RESPONSE".to_string())?;
        if bytes.len() as u64 > MAX_OUTPUT {
            return Err("BAD_RESPONSE".to_string());
        }
        let status = child.wait().await.map_err(|_| "BAD_RESPONSE".to_string())?;
        Ok(json!({ "code": status.code().unwrap_or(1), "stdout": String::from_utf8_lossy(&bytes) }))
    };
    tokio::time::timeout(limit, work).await.map_err(|_| "TIMEOUT".to_string())?
}

/// Runs `heartwood skille` for a company folder.
///
/// Call: `invoke('heartwood_skills', { folder, update: null })` for the
/// list, `{ update: '' }` to download everything, `{ update: 'nazwa' }`
/// for one item (with its skills, if it is an agent).
/// Expects: the company folder from `heartwood_info` (absolute); the
/// Heartwood client installed. The daemon need not run.
/// Output: `{ code, stdout }`; `BAD_REQUEST`, `NOT_INSTALLED`,
/// `TIMEOUT` or `BAD_RESPONSE`.
#[tauri::command]
pub async fn heartwood_skills(folder: String, update: Value) -> Result<Value, String> {
    let args = args(&update)?;
    service::socket_for(&folder)?; // rejects a relative or odd folder
    let limit = if update.is_null() { LIST_WAIT } else { UPDATE_WAIT };
    let bin = find_binary(home().as_deref()).ok_or_else(|| "NOT_INSTALLED".to_string())?;
    run(&bin, Path::new(&folder), args, limit).await
}

/// Builds the arguments of `heartwood settings`.
///
/// Call: `setting_args("edit-prompt-delay", 15)`.
/// Expects: one of the two settings of the client and minutes in its range.
/// Output: `["settings", name, minutes]`; `BAD_REQUEST` for any other
/// name or for minutes outside the range (1-60 and 15-1440).
pub fn setting_args(name: &str, mins: u32) -> Result<Vec<String>, String> {
    let range = match name {
        "edit-prompt-delay" => 1..=60,
        "lock-release-after" => 15..=1440,
        _ => return Err("BAD_REQUEST".into()),
    };
    if !range.contains(&mins) {
        return Err("BAD_REQUEST".into());
    }
    Ok(vec!["settings".into(), name.into(), mins.to_string()])
}

/// Changes one setting of the Heartwood client.
///
/// Call: `invoke('heartwood_setting', { folder, name, mins })`.
/// Expects: the company folder from `heartwood_info` (absolute); `name`
/// `edit-prompt-delay` (1-60) or `lock-release-after` (15-1440); the
/// Heartwood client installed.
/// Output: `{ code, stdout }`; `BAD_REQUEST`, `NOT_INSTALLED`,
/// `TIMEOUT` or `BAD_RESPONSE`.
#[tauri::command]
pub async fn heartwood_setting(folder: String, name: String, mins: u32) -> Result<Value, String> {
    let args = setting_args(&name, mins)?;
    service::socket_for(&folder)?; // rejects a relative or odd folder
    let bin = find_binary(home().as_deref()).ok_or_else(|| "NOT_INSTALLED".to_string())?;
    run(&bin, Path::new(&folder), args, LIST_WAIT).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_the_handle_rule() {
        for ok in ["a", "ksiegowa", "moj-asystent", "a-b-1", &"a".repeat(63)] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", "-a", "A", "a b", "../a", "a/b", "moj-", "a_b", &"a".repeat(64), "moj--"] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn settings_take_only_the_two_names_within_their_range() {
        assert_eq!(setting_args("edit-prompt-delay", 15).unwrap(), ["settings", "edit-prompt-delay", "15"]);
        assert_eq!(setting_args("lock-release-after", 1440).unwrap(), ["settings", "lock-release-after", "1440"]);
        for (name, mins) in [("edit-prompt-delay", 0), ("edit-prompt-delay", 61), ("lock-release-after", 14), ("lock-release-after", 1441), ("--help", 5), ("", 5)] {
            assert_eq!(setting_args(name, mins).unwrap_err(), "BAD_REQUEST", "{name} {mins}");
        }
    }

    #[test]
    fn arguments_are_fixed_or_a_checked_name() {
        assert_eq!(args(&Value::Null).unwrap(), ["skille", "--json"]);
        assert_eq!(args(&json!("")).unwrap(), ["skille", "aktualizuj"]);
        assert_eq!(args(&json!("moj-x")).unwrap(), ["skille", "aktualizuj", "moj-x"]);
        assert_eq!(args(&json!("--json x")).unwrap_err(), "BAD_REQUEST");
        assert_eq!(args(&json!(5)).unwrap_err(), "BAD_REQUEST");
    }
}
