//! Read-only access to the small state files the CogniFly plugin keeps
//! in `~/.cognifly/` and the number next to the menu-bar icon.
//!
//! The UI never gets a path to read: each command reads one fixed
//! file (or one fixed folder) under the home folder, refuses symbolic
//! links and anything that is not a regular file, and caps sizes.
//! Rust does not interpret `watki.json`; it only hands the text over
//! (the UI parses it and treats errors as "no threads"). The autosave
//! status is assembled here because it spans several files.

use serde_json::{json, Map, Value};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Runtime};

/// Id of the tray icon created by the background window (`tray.ts`).
const TRAY_ID: &str = "cognifly";
/// Folder under the home folder where the plugin keeps its state.
const STATE_DIR: &str = ".cognifly";
/// Threads of Claude sessions (`{firma: {zadanie: {sesja, czas}}}`).
const THREADS_FILE: &str = "watki.json";
/// Person-wide settings (`autozapis` is the opt-in flag).
const SETTINGS_FILE: &str = "ustawienia.json";
/// Folder of per-session autosave state files.
const AUTOSAVE_DIR: &str = "autozapis";
/// Largest `watki.json` that is handed to the UI.
const MAX_THREADS_BYTES: u64 = 1024 * 1024;
/// Largest settings file that is read.
const MAX_SETTINGS_BYTES: u64 = 64 * 1024;
/// Largest per-session autosave state file that is read.
const MAX_STATE_BYTES: u64 = 64 * 1024;
/// Most state files looked at in one status read.
const MAX_STATE_FILES: usize = 200;
/// Longest error text passed on to the UI (characters).
const MAX_ERROR_CHARS: usize = 500;
/// Counts above this show as `99+` (as `trayTitle` does in the UI).
const BADGE_CAP: u32 = 99;

/// Folder with the plugin's state files for the current user.
///
/// Call: `state_dir()`.
/// Expects: nothing.
/// Output: `~/.cognifly`, `None` when the home folder is unknown.
fn state_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(STATE_DIR))
}

/// Reads a small regular file as text.
///
/// Call: `read_regular(path, max_bytes)`.
/// Expects: any path.
/// Output: the contents, `None` when the file is missing, is a
/// symbolic link or not a regular file, is larger than `max_bytes`
/// (also if it grows while being read), is unreadable or is not UTF-8.
fn read_regular(path: &Path, max_bytes: u64) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() || meta.len() > max_bytes {
        return None;
    }
    // Open without following a link (a link swapped in after the check above
    // is refused), then check the opened file itself, not the path.
    let file = open_no_follow(path).ok()?;
    let opened = file.metadata().ok()?;
    if !opened.file_type().is_file() || opened.len() > max_bytes {
        return None;
    }
    let mut text = String::new();
    file.take(max_bytes + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 <= max_bytes).then_some(text)
}

/// Opens a file for reading; on Unix a symbolic link as the last
/// component is refused (`O_NOFOLLOW`).
#[cfg(unix)]
fn open_no_follow(path: &Path) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(not(unix))]
fn open_no_follow(path: &Path) -> std::io::Result<fs::File> {
    fs::File::open(path)
}

/// Reads the raw text of `watki.json` under a state folder.
///
/// Call: `threads_in(&state_dir)`.
/// Expects: the folder may be missing.
/// Output: the file text, `""` when the file is missing, a symbolic
/// link, not a regular file, over 1 MB or unreadable.
fn threads_in(dir: &Path) -> String {
    read_regular(&dir.join(THREADS_FILE), MAX_THREADS_BYTES).unwrap_or_default()
}

/// Whether a string looks like an ISO 8601 timestamp.
///
/// Call: `is_iso(text)`.
/// Expects: any string.
/// Output: `true` for `YYYY-MM-DDT…` of at most 40 characters. Such
/// strings written by the plugin (UTC) sort like the moments they
/// name, so they are compared as text (no date library needed).
fn is_iso(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() >= 11
        && b.len() <= 40
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[7] == b'-'
        && b[8..10].iter().all(u8::is_ascii_digit)
        && b[10] == b'T'
}

/// Reads a string field of a JSON object.
///
/// Call: `str_field(&object, "proba")`.
/// Expects: any JSON value.
/// Output: the string, `None` when the value is not an object, the
/// key is missing or the value is not a string.
fn str_field<'a>(object: &'a Value, key: &str) -> Option<&'a str> {
    object.get(key)?.as_str()
}

/// Whether the autosave opt-in is on.
///
/// Call: `autosave_enabled(&state_dir)`.
/// Expects: the settings file may be missing or malformed.
/// Output: `true` only when `ustawienia.json` is a small regular
/// file whose `autozapis` is exactly `true`.
fn autosave_enabled(dir: &Path) -> bool {
    read_regular(&dir.join(SETTINGS_FILE), MAX_SETTINGS_BYTES)
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.get("autozapis").and_then(Value::as_bool))
        .unwrap_or(false)
}

/// Shortens an error text for the UI.
///
/// Call: `clip(text)`.
/// Expects: any string.
/// Output: at most `MAX_ERROR_CHARS` characters.
fn clip(text: &str) -> String {
    text.chars().take(MAX_ERROR_CHARS).collect()
}

/// Assembles the autosave status from the plugin's files.
///
/// Call: `autosave_status_in(&state_dir)`.
/// Expects: files may be missing, symlinked, oversized or malformed
/// (they are skipped); state files look like `{proba: ISO,
/// ostatniSukces?: ISO, ostatniBlad?: string}`.
/// Output: JSON text `{"enabled": bool, "lastSuccess"?: ISO,
/// "lastError"?: string}`: `lastSuccess` is the latest
/// `ostatniSukces` of any session, `lastError` the `ostatniBlad` of
/// the session whose `proba` is the most recent. At most
/// `MAX_STATE_FILES` files are read, in name order.
fn autosave_status_in(dir: &Path) -> String {
    let mut status = Map::new();
    status.insert("enabled".into(), json!(autosave_enabled(dir)));
    let mut last_success: Option<String> = None;
    let mut newest: Option<(String, Option<String>)> = None;
    for path in state_files(&dir.join(AUTOSAVE_DIR)) {
        let Some(state) = read_regular(&path, MAX_STATE_BYTES)
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        else {
            continue;
        };
        let Some(proba) = str_field(&state, "proba").filter(|p| is_iso(p)) else {
            continue;
        };
        if let Some(ok) = str_field(&state, "ostatniSukces").filter(|s| is_iso(s)) {
            if last_success.as_deref().is_none_or(|best| ok > best) {
                last_success = Some(ok.to_string());
            }
        }
        if newest.as_ref().is_none_or(|(best, _)| proba > best.as_str()) {
            let error = str_field(&state, "ostatniBlad").filter(|e| !e.is_empty());
            newest = Some((proba.to_string(), error.map(clip)));
        }
    }
    if let Some(ok) = last_success {
        status.insert("lastSuccess".into(), json!(ok));
    }
    if let Some((_, Some(error))) = newest {
        status.insert("lastError".into(), json!(error));
    }
    Value::Object(status).to_string()
}

/// Lists the per-session state files.
///
/// Call: `state_files(&dir.join("autozapis"))`.
/// Expects: the folder may be missing or be a symbolic link.
/// Output: paths of `*.json` entries that are regular files, sorted
/// by name, at most `MAX_STATE_FILES`; `[]` when the folder is
/// missing, a symbolic link or unreadable.
fn state_files(dir: &Path) -> Vec<PathBuf> {
    let is_real_dir = fs::symlink_metadata(dir).map(|m| m.file_type().is_dir()).unwrap_or(false);
    if !is_real_dir {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    paths.truncate(MAX_STATE_FILES);
    paths
}

/// Title to show next to the tray icon.
///
/// Call: `badge_title(count)`.
/// Expects: any count.
/// Output: `None` for 0 (no text), else the number, `99+` above 99.
fn badge_title(count: u32) -> Option<String> {
    match count {
        0 => None,
        c if c > BADGE_CAP => Some(format!("{BADGE_CAP}+")),
        c => Some(c.to_string()),
    }
}

/// Reads the raw text of `~/.cognifly/watki.json`.
///
/// Call: `invoke('read_threads')` from the background window.
/// Expects: nothing; the file may be missing.
/// Output: the file text (JSON `{firma: {zadanie: {sesja, czas}}}`,
/// not parsed here) or `""` when it is missing, a symbolic link, not
/// a regular file, over 1 MB or unreadable.
#[tauri::command]
pub async fn read_threads() -> String {
    tauri::async_runtime::spawn_blocking(|| state_dir().map(|d| threads_in(&d)).unwrap_or_default())
        .await
        .unwrap_or_default()
}

/// Reads the autosave indicator data.
///
/// Call: `invoke('read_autosave_status')` from the background window.
/// Expects: nothing; files may be missing or malformed.
/// Output: JSON text `{"enabled": bool, "lastSuccess"?: ISO,
/// "lastError"?: string}` (see `autosave_status_in`); `enabled` is
/// false when settings are missing or invalid.
#[tauri::command]
pub async fn read_autosave_status() -> String {
    tauri::async_runtime::spawn_blocking(|| match state_dir() {
        Some(d) => autosave_status_in(&d),
        None => json!({ "enabled": false }).to_string(),
    })
    .await
    .unwrap_or_else(|_| json!({ "enabled": false }).to_string())
}

/// Shows the unread count next to the menu-bar icon.
///
/// Call: `invoke('set_badge', { count })` from the background window.
/// Expects: the tray icon `cognifly`; if it does not exist yet, this
/// does nothing.
/// Output: the tray title is the number (`99+` above 99) or empty for
/// 0. `Err` carries the text of a tray failure.
#[tauri::command]
pub fn set_badge<R: Runtime>(app: AppHandle<R>, count: u32) -> Result<(), String> {
    match app.tray_by_id(TRAY_ID) {
        Some(tray) => tray.set_title(badge_title(count)).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Creates a fresh empty temp folder.
    ///
    /// Call: `temp()` in a test.
    /// Expects: nothing.
    /// Output: an existing directory unique to this call.
    fn temp() -> PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir()
            .join(format!("cf-files-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Writes an autosave state file `name.json` with `body`.
    ///
    /// Call: `state(&dir, "a", r#"{...}"#)`.
    /// Expects: the state folder under `dir` may not exist yet.
    /// Output: none.
    fn state(dir: &Path, name: &str, body: &str) {
        let folder = dir.join(AUTOSAVE_DIR);
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(format!("{name}.json")), body).unwrap();
    }

    /// Parses the status text.
    ///
    /// Call: `status(&dir)`.
    /// Expects: a state folder.
    /// Output: the parsed JSON of `autosave_status_in`.
    fn status(dir: &Path) -> Value {
        serde_json::from_str(&autosave_status_in(dir)).unwrap()
    }

    #[test]
    fn threads_missing_file_is_empty_text() {
        assert_eq!(threads_in(&temp()), "");
        assert_eq!(threads_in(&temp().join("nope")), "");
    }

    #[test]
    fn threads_returns_raw_text_without_parsing() {
        let dir = temp();
        fs::write(dir.join(THREADS_FILE), "not json {").unwrap();
        assert_eq!(threads_in(&dir), "not json {");
        let good = r#"{"f":{"zad_1":{"sesja":"s","czas":"2026-12-01T10:00:00Z"}}}"#;
        fs::write(dir.join(THREADS_FILE), good).unwrap();
        assert_eq!(threads_in(&dir), good);
    }

    #[cfg(unix)]
    #[test]
    fn threads_symlink_is_refused() {
        let dir = temp();
        let target = temp().join("secret.json");
        fs::write(&target, r#"{"x":1}"#).unwrap();
        std::os::unix::fs::symlink(&target, dir.join(THREADS_FILE)).unwrap();
        assert_eq!(threads_in(&dir), "");
    }

    #[test]
    fn threads_directory_is_refused() {
        let dir = temp();
        fs::create_dir(dir.join(THREADS_FILE)).unwrap();
        assert_eq!(threads_in(&dir), "");
    }

    #[test]
    fn threads_over_one_megabyte_is_refused_and_exactly_one_is_kept() {
        let dir = temp();
        fs::write(dir.join(THREADS_FILE), vec![b' '; MAX_THREADS_BYTES as usize + 1]).unwrap();
        assert_eq!(threads_in(&dir), "");
        fs::write(dir.join(THREADS_FILE), vec![b' '; MAX_THREADS_BYTES as usize]).unwrap();
        assert_eq!(threads_in(&dir).len() as u64, MAX_THREADS_BYTES);
    }

    #[test]
    fn threads_non_utf8_is_empty_text() {
        let dir = temp();
        fs::write(dir.join(THREADS_FILE), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(threads_in(&dir), "");
    }

    #[test]
    fn autosave_without_any_file_is_disabled_and_empty() {
        assert_eq!(status(&temp()), json!({ "enabled": false }));
    }

    #[test]
    fn autosave_enabled_follows_settings() {
        let dir = temp();
        fs::write(dir.join(SETTINGS_FILE), r#"{"autozapis":true}"#).unwrap();
        assert_eq!(status(&dir)["enabled"], json!(true));
        fs::write(dir.join(SETTINGS_FILE), r#"{"autozapis":false}"#).unwrap();
        assert_eq!(status(&dir)["enabled"], json!(false));
    }

    #[test]
    fn autosave_invalid_settings_mean_disabled() {
        let dir = temp();
        for body in ["", "oops", "[]", r#"{"autozapis":"true"}"#, r#"{"autozapis":1}"#, r#"{}"#] {
            fs::write(dir.join(SETTINGS_FILE), body).unwrap();
            assert_eq!(status(&dir)["enabled"], json!(false), "{body}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn autosave_symlinked_settings_mean_disabled() {
        let dir = temp();
        let target = temp().join("s.json");
        fs::write(&target, r#"{"autozapis":true}"#).unwrap();
        std::os::unix::fs::symlink(&target, dir.join(SETTINGS_FILE)).unwrap();
        assert_eq!(status(&dir)["enabled"], json!(false));
    }

    #[test]
    fn autosave_last_success_is_the_latest_and_error_is_of_the_latest_attempt() {
        let dir = temp();
        state(&dir, "a", r#"{"proba":"2026-12-01T10:00:00Z","ostatniSukces":"2026-12-01T10:00:00Z"}"#);
        state(&dir, "b", r#"{"proba":"2026-12-01T12:00:00Z","ostatniSukces":"2026-12-01T09:00:00Z","ostatniBlad":"ZA_DUZO"}"#);
        state(&dir, "c", r#"{"proba":"2026-12-01T11:00:00Z","ostatniSukces":"2026-12-01T11:00:00Z","ostatniBlad":"stary blad"}"#);
        let s = status(&dir);
        assert_eq!(s["lastSuccess"], json!("2026-12-01T11:00:00Z"));
        assert_eq!(s["lastError"], json!("ZA_DUZO"));
    }

    #[test]
    fn autosave_latest_attempt_without_error_means_no_last_error() {
        let dir = temp();
        state(&dir, "a", r#"{"proba":"2026-12-01T10:00:00Z","ostatniBlad":"BRAK_MAGAZYNU"}"#);
        state(&dir, "b", r#"{"proba":"2026-12-01T12:00:00Z","ostatniSukces":"2026-12-01T12:00:00Z"}"#);
        let s = status(&dir);
        assert_eq!(s["lastSuccess"], json!("2026-12-01T12:00:00Z"));
        assert!(s.get("lastError").is_none());
    }

    #[test]
    fn autosave_skips_malformed_and_incomplete_state_files() {
        let dir = temp();
        state(&dir, "a", "not json");
        state(&dir, "b", "[]");
        state(&dir, "c", r#"{"ostatniSukces":"2026-12-01T10:00:00Z"}"#);
        state(&dir, "d", r#"{"proba":"yesterday","ostatniBlad":"x"}"#);
        state(&dir, "e", r#"{"proba":"2026-12-01T08:00:00Z","ostatniSukces":7,"ostatniBlad":"E1"}"#);
        let s = status(&dir);
        assert!(s.get("lastSuccess").is_none());
        assert_eq!(s["lastError"], json!("E1"));
    }

    #[test]
    fn autosave_ignores_non_json_files_and_oversized_state() {
        let dir = temp();
        let folder = dir.join(AUTOSAVE_DIR);
        state(&dir, "big", &format!(r#"{{"proba":"2026-12-01T10:00:00Z","ostatniBlad":"{}"}}"#, "x".repeat(MAX_STATE_BYTES as usize)));
        fs::write(folder.join("note.txt"), r#"{"proba":"2026-12-02T10:00:00Z","ostatniBlad":"T"}"#).unwrap();
        fs::create_dir(folder.join("sub.json")).unwrap();
        assert_eq!(status(&dir), json!({ "enabled": false }));
    }

    #[cfg(unix)]
    #[test]
    fn autosave_skips_symlinked_state_files_and_folder() {
        let dir = temp();
        let outside = temp();
        fs::write(outside.join("x.json"), r#"{"proba":"2026-12-01T10:00:00Z","ostatniBlad":"LINK"}"#).unwrap();
        state(&dir, "real", r#"{"proba":"2026-12-01T09:00:00Z","ostatniBlad":"REAL"}"#);
        std::os::unix::fs::symlink(outside.join("x.json"), dir.join(AUTOSAVE_DIR).join("link.json")).unwrap();
        assert_eq!(status(&dir)["lastError"], json!("REAL"));
        let other = temp();
        std::os::unix::fs::symlink(&outside, other.join(AUTOSAVE_DIR)).unwrap();
        fs::write(outside.join("y.json"), r#"{"proba":"2026-12-01T10:00:00Z","ostatniBlad":"DIR"}"#).unwrap();
        assert_eq!(status(&other), json!({ "enabled": false }));
    }

    #[test]
    fn autosave_scans_at_most_the_file_cap() {
        let dir = temp();
        for i in 0..MAX_STATE_FILES {
            state(&dir, &format!("f{i:04}"), r#"{"proba":"2026-12-01T10:00:00Z"}"#);
        }
        state(&dir, "z-late", r#"{"proba":"2026-12-02T10:00:00Z","ostatniBlad":"BEYOND_CAP"}"#);
        assert_eq!(state_files(&dir.join(AUTOSAVE_DIR)).len(), MAX_STATE_FILES);
        assert!(status(&dir).get("lastError").is_none());
    }

    #[test]
    fn autosave_long_error_is_clipped() {
        let dir = temp();
        state(&dir, "a", &format!(r#"{{"proba":"2026-12-01T10:00:00Z","ostatniBlad":"{}"}}"#, "ą".repeat(900)));
        let s = status(&dir);
        assert_eq!(s["lastError"].as_str().unwrap().chars().count(), MAX_ERROR_CHARS);
    }

    #[test]
    fn iso_check_accepts_timestamps_and_rejects_the_rest() {
        assert!(is_iso("2026-12-01T10:00:00.123Z"));
        assert!(is_iso("2026-12-01T10:00:00+01:00"));
        assert!(!is_iso("2026-12-01"));
        assert!(!is_iso("1.12.2026"));
        assert!(!is_iso(&format!("2026-12-01T{}", "0".repeat(40))));
    }

    #[test]
    fn badge_title_is_empty_for_zero_the_number_otherwise_and_capped() {
        assert_eq!(badge_title(0), None);
        assert_eq!(badge_title(1), Some("1".into()));
        assert_eq!(badge_title(99), Some("99".into()));
        assert_eq!(badge_title(100), Some("99+".into()));
        assert_eq!(badge_title(u32::MAX), Some("99+".into()));
    }
}
