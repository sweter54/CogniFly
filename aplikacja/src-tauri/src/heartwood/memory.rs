//! Cleans one note of Claude's memory in the company folder after the
//! person decided its learning proposal in the app ("Nauka z poprawek").
//!
//! The same cleanup `/cognifly:naucz-przyjmij` and `naucz-odrzuc` ask
//! Claude to do: remove the topic file the proposal came from
//! (`<folder.files>/.claude/memory/<file>`) and its line in `MEMORY.md`.
//! The company folder holding `.claude/` is the one the Heartwood client
//! names (`heartwood status --json`, `folder.files`); the file name comes
//! from CDC and is checked here again. Nothing else is touched: no other
//! file, no symlink, nothing outside the memory folder.

use super::{home, service, skills};
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Time limit of `heartwood status --json`.
const STATUS_WAIT: Duration = Duration::from_secs(15);
/// Longest note file name CDC allows.
const MAX_NAME: usize = 200;
/// The index of Claude's memory.
const INDEX: &str = "MEMORY.md";

/// Checks a note file name from CDC.
///
/// Call: `valid_file("feedback_pisma.md")`.
/// Expects: any text.
/// Output: true for a plain file name: not empty, at most `MAX_NAME`
/// characters, without `/`, `\`, NUL or control characters, not `.`,
/// `..` or the index itself.
pub fn valid_file(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= MAX_NAME
        && name != "."
        && name != ".."
        && name != INDEX
        && !name.chars().any(|c| c == '/' || c == '\\' || c.is_control())
}

/// Removes the index lines that point at a note.
///
/// Call: `without_line(index_text, "feedback_pisma.md")`.
/// Expects: the text of `MEMORY.md` and a valid file name.
/// Output: the text without every line that links the file
/// (`](feedback_pisma.md)`), and whether any line went; other lines and
/// their order stay as they were.
pub fn without_line(index: &str, file: &str) -> (String, bool) {
    let link = format!("]({file})");
    let mut removed = false;
    let mut out = String::with_capacity(index.len());
    for line in index.split_inclusive('\n') {
        if line.contains(&link) {
            removed = true;
        } else {
            out.push_str(line);
        }
    }
    (out, removed)
}

/// Writes a file through a temporary one and a rename.
///
/// Call: `replace(&path, text)`.
/// Expects: a path in an existing folder.
/// Output: `Ok` once the new text is in place; the old file stays
/// whole if anything fails.
fn replace(path: &Path, text: &str) -> std::io::Result<()> {
    let tmp = path.with_file_name(format!(".{INDEX}.cognifly-{}", std::process::id()));
    let result = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Removes one note and its index line from a memory folder.
///
/// Call: `forget(&memory_dir, "feedback_pisma.md")`.
/// Expects: the memory folder and a valid file name.
/// Output: `{ file, line }`: whether the topic file and an index line
/// were removed. A missing file, folder or index is not an error (Claude
/// may have rebuilt its memory meanwhile); a symlink or folder of that
/// name is left alone. `BAD_REQUEST` for a bad name, `WRITE_FAILED` when
/// the file or the index cannot be changed.
pub fn forget(dir: &Path, file: &str) -> Result<Value, String> {
    if !valid_file(file) {
        return Err("BAD_REQUEST".into());
    }
    let path = dir.join(file);
    let removed_file = match std::fs::symlink_metadata(&path) {
        Ok(m) if m.file_type().is_file() => {
            std::fs::remove_file(&path).map_err(|_| "WRITE_FAILED".to_string())?;
            true
        }
        _ => false,
    };
    let index = dir.join(INDEX);
    let removed_line = match std::fs::symlink_metadata(&index) {
        Ok(m) if m.file_type().is_file() => {
            let text = std::fs::read_to_string(&index).map_err(|_| "WRITE_FAILED".to_string())?;
            let (rest, removed) = without_line(&text, file);
            if removed {
                replace(&index, &rest).map_err(|_| "WRITE_FAILED".to_string())?;
            }
            removed
        }
        _ => false,
    };
    Ok(json!({ "file": removed_file, "line": removed_line }))
}

/// Reads `folder.files` from `heartwood status --json`.
///
/// Call: `files_folder(stdout)`.
/// Expects: the client's output.
/// Output: the absolute folder without `..`, or `None`.
pub fn files_folder(stdout: &str) -> Option<PathBuf> {
    let v: Value = serde_json::from_str(stdout.trim()).ok()?;
    let files = v.get("folder")?.get("files")?.as_str()?;
    service::socket_for(files).ok()?;
    Some(PathBuf::from(files))
}

/// Removes the note a decided learning proposal came from.
///
/// Call: `invoke('claude_memory_forget', { folder, file })`.
/// Expects: the company folder from `heartwood_info` and the proposal's
/// `sourceNote.file` from CDC, after CDC confirmed the decision.
/// Output: `{ file, line }` (see `forget`); `BAD_REQUEST`,
/// `NOT_INSTALLED`, `TIMEOUT`, `BAD_RESPONSE`, `NO_FOLDER` (the client
/// names no company folder) or `WRITE_FAILED`.
#[tauri::command]
pub async fn claude_memory_forget(folder: String, file: String) -> Result<Value, String> {
    if !valid_file(&file) {
        return Err("BAD_REQUEST".into());
    }
    service::socket_for(&folder)?;
    let bin = skills::find_binary(home().as_deref()).ok_or_else(|| "NOT_INSTALLED".to_string())?;
    let out = skills::run(&bin, Path::new(&folder), vec!["status".into(), "--json".into()], STATUS_WAIT).await?;
    let stdout = out.get("stdout").and_then(Value::as_str).unwrap_or("");
    let files = files_folder(stdout).ok_or_else(|| "NO_FOLDER".to_string())?;
    forget(&files.join(".claude").join("memory"), &file)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::heartwood::testutil::temp_dir;

    #[test]
    fn names_are_plain_files() {
        for ok in ["feedback_pisma.md", "a", "notatka z spacją.md"] {
            assert!(valid_file(ok), "{ok}");
        }
        for bad in ["", ".", "..", "a/b", "..\\a", "MEMORY.md", "a\nb", &"x".repeat(201)] {
            assert!(!valid_file(bad), "{bad:?}");
        }
    }

    #[test]
    fn only_lines_linking_the_file_go() {
        let index = "# Pamięć\n- [Pisma](feedback_pisma.md) — Dzień dobry\n- [Faktury](feedback_faktury.md) — NIP\nfeedback_pisma.md bez linku\n";
        let (rest, removed) = without_line(index, "feedback_pisma.md");
        assert!(removed);
        assert_eq!(rest, "# Pamięć\n- [Faktury](feedback_faktury.md) — NIP\nfeedback_pisma.md bez linku\n");
        assert_eq!(without_line(index, "inny.md"), (index.to_string(), false));
        assert_eq!(without_line("- [A](a.md)", "a.md"), (String::new(), true));
    }

    #[test]
    fn forget_removes_the_note_and_its_line_only() {
        let dir = temp_dir();
        std::fs::write(dir.join("feedback_pisma.md"), "notatka").unwrap();
        std::fs::write(dir.join("feedback_faktury.md"), "inna").unwrap();
        std::fs::write(dir.join(INDEX), "- [P](feedback_pisma.md)\n- [F](feedback_faktury.md)\n").unwrap();
        assert_eq!(forget(&dir, "feedback_pisma.md").unwrap(), json!({ "file": true, "line": true }));
        assert!(!dir.join("feedback_pisma.md").exists());
        assert!(dir.join("feedback_faktury.md").exists());
        assert_eq!(std::fs::read_to_string(dir.join(INDEX)).unwrap(), "- [F](feedback_faktury.md)\n");
        assert_eq!(forget(&dir, "feedback_pisma.md").unwrap(), json!({ "file": false, "line": false }));
        assert_eq!(forget(&dir.join("brak"), "a.md").unwrap(), json!({ "file": false, "line": false }));
        assert_eq!(forget(&dir, "../x").unwrap_err(), "BAD_REQUEST");
        let only = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(only, 2, "no temporary file is left");
    }

    #[test]
    fn forget_leaves_a_symlink_alone() {
        let dir = temp_dir();
        let target = dir.join("cel.txt");
        std::fs::write(&target, "x").unwrap();
        std::os::unix::fs::symlink(&target, dir.join("link.md")).unwrap();
        assert_eq!(forget(&dir, "link.md").unwrap(), json!({ "file": false, "line": false }));
        assert!(target.exists());
    }

    #[test]
    fn the_files_folder_comes_from_the_status() {
        assert_eq!(files_folder(r#"{"folder":{"org":"pilot","files":"/Users/m/pilot"}}"#), Some(PathBuf::from("/Users/m/pilot")));
        for bad in ["", "{}", r#"{"folder":{"files":"wzgledna"}}"#, r#"{"folder":{"files":"/a/../b"}}"#] {
            assert_eq!(files_folder(bad), None, "{bad}");
        }
    }
}
