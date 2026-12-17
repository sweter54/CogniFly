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
//!
//! Also reads and writes the source of a private skill or agent when the
//! person undoes its release ("Cofnij"): `item_source_read` gives the
//! source (`Prywatne/skille/<h>/`, `Prywatne/agenci/<h>.md`) and the
//! installed copy (`.claude/skills/moj-<h>/`, `.claude/agents/moj-<h>.md`),
//! `item_source_write` makes the source hold given files. What to write
//! and when is decided by the shared code (`@cognifly/wspolne/zrodlo`);
//! here only the paths: nothing outside those two places of
//! `folder.files`, no symlink on the way or in place of a file.

use super::{home, service, skills};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Time limit of `heartwood status --json`.
const STATUS_WAIT: Duration = Duration::from_secs(15);
/// Longest note file name CDC allows.
const MAX_NAME: usize = 200;
/// The index of Claude's memory.
const INDEX: &str = "MEMORY.md";
/// Most files of one item's tree (read or written).
const MAX_TREE_FILES: usize = 200;
/// Most bytes of one item's tree.
const MAX_TREE_BYTES: usize = 4 * 1024 * 1024;
/// Deepest folder level below a skill's folder.
const MAX_TREE_DEPTH: usize = 5;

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

/// Asks the Heartwood client for the company's files folder.
///
/// Call: `files_of(&folder).await`.
/// Expects: the company folder from `heartwood_info`.
/// Output: `folder.files` of `heartwood status --json`; `BAD_REQUEST`,
/// `NOT_INSTALLED`, `TIMEOUT`, `BAD_RESPONSE` or `NO_FOLDER`.
async fn files_of(folder: &str) -> Result<PathBuf, String> {
    service::socket_for(folder)?;
    let bin = skills::find_binary(home().as_deref()).ok_or_else(|| "NOT_INSTALLED".to_string())?;
    let out = skills::run(&bin, Path::new(folder), vec!["status".into(), "--json".into()], STATUS_WAIT).await?;
    let stdout = out.get("stdout").and_then(Value::as_str).unwrap_or("");
    files_folder(stdout).ok_or_else(|| "NO_FOLDER".to_string())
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
    let files = files_of(&folder).await?;
    forget(&files.join(".claude").join("memory"), &file)
}

/// Files of one item: relative path with `/` (`""` for an agent's file) → bytes.
pub type Tree = BTreeMap<String, Vec<u8>>;

/// Where a private item lives, relative to `folder.files`.
///
/// Call: `item_places("skill", "notatki-dnia")`.
/// Expects: `skill` or `agent` and a handle without `moj-`.
/// Output: `(source, installed)`: `Prywatne/skille/<h>` and
/// `.claude/skills/moj-<h>` (folders), or `Prywatne/agenci/<h>.md` and
/// `.claude/agents/moj-<h>.md` (files); `BAD_REQUEST` otherwise.
pub fn item_places(kind: &str, handle: &str) -> Result<(PathBuf, PathBuf), String> {
    if !skills::valid_name(handle) || handle.starts_with("moj-") {
        return Err("BAD_REQUEST".into());
    }
    match kind {
        "skill" => Ok((
            Path::new("Prywatne").join("skille").join(handle),
            Path::new(".claude").join("skills").join(format!("moj-{handle}")),
        )),
        "agent" => Ok((
            Path::new("Prywatne").join("agenci").join(format!("{handle}.md")),
            Path::new(".claude").join("agents").join(format!("moj-{handle}.md")),
        )),
        _ => Err("BAD_REQUEST".into()),
    }
}

/// Checks that no part of a path below a root is a symlink.
///
/// Call: `no_links(&files, Path::new("Prywatne/skille/a/SKILL.md"))`.
/// Expects: a relative path of plain parts.
/// Output: `Ok` when every existing part is not a symlink (parts after a
/// missing one do not exist either); `BAD_REQUEST` for a symlink.
fn no_links(root: &Path, rel: &Path) -> Result<(), String> {
    let mut at = root.to_path_buf();
    for part in rel.components() {
        at.push(part);
        match std::fs::symlink_metadata(&at) {
            Ok(m) if m.file_type().is_symlink() => return Err("BAD_REQUEST".into()),
            Ok(_) => {}
            Err(_) => return Ok(()),
        }
    }
    Ok(())
}

/// Checks a file path inside a skill's tree.
///
/// Call: `valid_rel("wzory/nota.md", true)`.
/// Expects: the key of a tree and whether the item is a skill (folder).
/// Output: for an agent only `""`; for a skill 1 to `MAX_TREE_DEPTH + 1`
/// parts joined by `/`, none empty, `.` or `..`, without `\`, `:` or
/// control characters.
pub fn valid_rel(rel: &str, folder: bool) -> bool {
    if !folder {
        return rel.is_empty();
    }
    let parts: Vec<&str> = rel.split('/').collect();
    parts.len() <= MAX_TREE_DEPTH + 1
        && parts.iter().all(|p| {
            !p.is_empty() && *p != "." && *p != ".." && p.len() <= 255
                && !p.chars().any(|c| c == '\\' || c == ':' || c.is_control())
        })
}

/// Reads the regular files of an item.
///
/// Call: `read_tree(&files, &rel, true)`.
/// Expects: `folder.files`, a path from `item_places` and whether the
/// item is a folder (skill) or a file (agent).
/// Output: the tree; empty when the path is missing. Symlinks and other
/// entries inside are skipped. `BAD_REQUEST` for a symlink on the way
/// or a file where a folder is expected (and back), `TOO_BIG` over
/// `MAX_TREE_FILES`, `MAX_TREE_BYTES` or `MAX_TREE_DEPTH`,
/// `READ_FAILED` when a file cannot be read.
pub fn read_tree(files: &Path, rel: &Path, folder: bool) -> Result<Tree, String> {
    no_links(files, rel)?;
    let path = files.join(rel);
    let mut out = Tree::new();
    let meta = match std::fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(_) => return Ok(out),
    };
    if !folder {
        if !meta.file_type().is_file() {
            return Err("BAD_REQUEST".into());
        }
        if meta.len() > MAX_TREE_BYTES as u64 {
            return Err("TOO_BIG".into());
        }
        let bytes = std::fs::read(&path).map_err(|_| "READ_FAILED".to_string())?;
        out.insert(String::new(), bytes);
        return Ok(out);
    }
    if !meta.file_type().is_dir() {
        return Err("BAD_REQUEST".into());
    }
    let mut total = 0usize;
    let mut todo = vec![(path.clone(), String::new(), 0usize)];
    while let Some((dir, prefix, depth)) = todo.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|_| "READ_FAILED".to_string())?;
        for entry in entries {
            let entry = entry.map_err(|_| "READ_FAILED".to_string())?;
            let kind = entry.file_type().map_err(|_| "READ_FAILED".to_string())?;
            let name = entry.file_name().into_string().map_err(|_| "READ_FAILED".to_string())?;
            let key = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
            if kind.is_dir() {
                if depth >= MAX_TREE_DEPTH {
                    return Err("TOO_BIG".into());
                }
                todo.push((entry.path(), key, depth + 1));
            } else if kind.is_file() {
                let size = entry.metadata().map_err(|_| "READ_FAILED".to_string())?.len();
                if out.len() >= MAX_TREE_FILES || total as u64 + size > MAX_TREE_BYTES as u64 {
                    return Err("TOO_BIG".into());
                }
                let bytes = std::fs::read(entry.path()).map_err(|_| "READ_FAILED".to_string())?;
                total += bytes.len();
                if total > MAX_TREE_BYTES {
                    return Err("TOO_BIG".into());
                }
                out.insert(key, bytes);
            }
        }
    }
    Ok(out)
}

/// The relative path of a tree key below an item's path.
fn key_path(rel: &Path, key: &str) -> PathBuf {
    key.split('/').filter(|p| !p.is_empty()).fold(rel.to_path_buf(), |at, p| at.join(p))
}

/// Writes an item's source: its files, and removes the listed ones.
///
/// Call: `write_tree(&files, &rel, true, &tree, &remove)`.
/// Expects: `folder.files`, the source path from `item_places`, whether
/// it is a skill, the files to hold and the files of the source to
/// remove (those the shared code read and the target lacks; a file
/// added since stays, as in the CLI).
/// Output: `{ written, removed }` (counts); everything is checked before
/// anything is written: `BAD_REQUEST` for an empty tree, a bad path, a
/// path both written and removed or a symlink on the way to any file,
/// `TOO_BIG` over the limits, `WRITE_FAILED` when a file cannot be
/// written or removed (the source may then be changed in part). A file
/// to remove that is gone already is not an error.
pub fn write_tree(files: &Path, rel: &Path, folder: bool, tree: &Tree, remove: &[String]) -> Result<Value, String> {
    let paths_ok = tree.keys().chain(remove.iter()).all(|k| valid_rel(k, folder));
    if tree.is_empty() || !paths_ok || remove.iter().any(|k| tree.contains_key(k)) {
        return Err("BAD_REQUEST".into());
    }
    if tree.len() + remove.len() > MAX_TREE_FILES || tree.values().map(Vec::len).sum::<usize>() > MAX_TREE_BYTES {
        return Err("TOO_BIG".into());
    }
    for key in tree.keys().chain(remove.iter()) {
        no_links(files, &key_path(rel, key))?;
    }
    if let Ok(m) = std::fs::symlink_metadata(files.join(rel)) {
        if m.file_type().is_dir() != folder {
            return Err("BAD_REQUEST".into()); // a file where a skill's folder belongs, or back
        }
    }
    let mut removed = 0;
    for key in remove {
        let path = files.join(key_path(rel, key));
        match std::fs::symlink_metadata(&path) {
            Ok(m) if m.file_type().is_file() => {
                std::fs::remove_file(&path).map_err(|_| "WRITE_FAILED".to_string())?;
                removed += 1;
            }
            Ok(_) => return Err("BAD_REQUEST".into()),
            Err(_) => {}
        }
    }
    for (key, bytes) in tree {
        let path = files.join(key_path(rel, key));
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| "WRITE_FAILED".to_string())?;
        }
        std::fs::write(&path, bytes).map_err(|_| "WRITE_FAILED".to_string())?;
    }
    Ok(json!({ "written": tree.len(), "removed": removed }))
}

/// Reads the source and the installed copy of a private skill or agent.
///
/// Call: `invoke('item_source_read', { folder, kind, handle })`.
/// Expects: the company folder from `heartwood_info`, `skill` or
/// `agent`, a handle without `moj-`.
/// Output: `{ source, installed }`, each `{ "<path>": [bytes] }` (empty
/// when missing); the errors of `files_of` and `read_tree`.
#[tauri::command]
pub async fn item_source_read(folder: String, kind: String, handle: String) -> Result<Value, String> {
    let (source, installed) = item_places(&kind, &handle)?;
    let files = files_of(&folder).await?;
    let is_skill = kind == "skill";
    tokio::task::spawn_blocking(move || {
        Ok(json!({
            "source": read_tree(&files, &source, is_skill)?,
            "installed": read_tree(&files, &installed, is_skill)?,
        }))
    })
    .await
    .map_err(|_| "BAD_RESPONSE".to_string())?
}

/// Writes the source of a private skill or agent (after its release was
/// undone and the shared code found the source clean).
///
/// Call: `invoke('item_source_write', { folder, kind, handle, files, remove })`.
/// Expects: as `item_source_read`, `files`: `{ "<path>": [bytes] }` and
/// `remove`: paths of the source to remove.
/// Output: `{ written, removed }`; the errors of `files_of` and `write_tree`.
#[tauri::command]
pub async fn item_source_write(folder: String, kind: String, handle: String, files: Tree, remove: Vec<String>) -> Result<Value, String> {
    let (source, _) = item_places(&kind, &handle)?;
    let root = files_of(&folder).await?;
    let is_skill = kind == "skill";
    tokio::task::spawn_blocking(move || write_tree(&root, &source, is_skill, &files, &remove))
        .await
        .map_err(|_| "BAD_RESPONSE".to_string())?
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

    /// A company folder with a skill's source and its installed copy.
    fn company() -> PathBuf {
        let root = temp_dir();
        std::fs::create_dir_all(root.join("Prywatne/skille/notatki/wzory")).unwrap();
        std::fs::write(root.join("Prywatne/skille/notatki/SKILL.md"), "---\nname: notatki\n---\nR2").unwrap();
        std::fs::write(root.join("Prywatne/skille/notatki/wzory/a.md"), "a").unwrap();
        std::fs::create_dir_all(root.join(".claude/skills/moj-notatki")).unwrap();
        std::fs::write(root.join(".claude/skills/moj-notatki/SKILL.md"), "---\nname: moj-notatki\n---\nR1").unwrap();
        root
    }

    fn tree(pairs: &[(&str, &str)]) -> Tree {
        pairs.iter().map(|(k, v)| (k.to_string(), v.as_bytes().to_vec())).collect()
    }

    #[test]
    fn item_places_are_the_private_source_and_copy() {
        let (s, i) = item_places("skill", "notatki").unwrap();
        assert_eq!((s, i), (PathBuf::from("Prywatne/skille/notatki"), PathBuf::from(".claude/skills/moj-notatki")));
        let (s, i) = item_places("agent", "asystent").unwrap();
        assert_eq!((s, i), (PathBuf::from("Prywatne/agenci/asystent.md"), PathBuf::from(".claude/agents/moj-asystent.md")));
        for (kind, handle) in [("skill", "moj-a"), ("skill", "../a"), ("skill", ""), ("plik", "a"), ("agent", "A")] {
            assert_eq!(item_places(kind, handle).unwrap_err(), "BAD_REQUEST", "{kind} {handle}");
        }
    }

    #[test]
    fn tree_paths_stay_plain() {
        for ok in ["SKILL.md", "wzory/a.md", "a b/c.md"] {
            assert!(valid_rel(ok, true), "{ok}");
        }
        for bad in ["", "/a", "a/", "a//b", "../a", "a/../b", "./a", "a\\b", "c:a", "a\nb", "1/2/3/4/5/6/7"] {
            assert!(!valid_rel(bad, true), "{bad:?}");
        }
        assert!(valid_rel("", false));
        assert!(!valid_rel("a", false));
    }

    #[test]
    fn reads_both_trees_and_writes_the_source_exactly() {
        let root = company();
        let (source, installed) = item_places("skill", "notatki").unwrap();
        assert_eq!(read_tree(&root, &source, true).unwrap(), tree(&[("SKILL.md", "---\nname: notatki\n---\nR2"), ("wzory/a.md", "a")]));
        assert_eq!(read_tree(&root, &installed, true).unwrap(), tree(&[("SKILL.md", "---\nname: moj-notatki\n---\nR1")]));
        let target = tree(&[("SKILL.md", "---\nname: notatki\n---\nR1"), ("nowe/b.md", "b")]);
        // a file added after the shared code read the source is not on the list, so it stays
        std::fs::write(root.join("Prywatne/skille/notatki/dodany.md"), "d").unwrap();
        let remove = vec!["wzory/a.md".to_string(), "juz-nie-ma.md".to_string()];
        assert_eq!(write_tree(&root, &source, true, &target, &remove).unwrap(), json!({ "written": 2, "removed": 1 }));
        let mut expected = target.clone();
        expected.insert("dodany.md".into(), b"d".to_vec());
        assert_eq!(read_tree(&root, &source, true).unwrap(), expected);
        // a missing source folder reads empty; an agent's source is one file, created with its folder
        assert_eq!(read_tree(&root, Path::new("Prywatne/skille/brak"), true).unwrap(), Tree::new());
        let (agent, _) = item_places("agent", "asystent").unwrap();
        assert_eq!(write_tree(&root, &agent, false, &tree(&[("", "Pomagaj.")]), &[]).unwrap(), json!({ "written": 1, "removed": 0 }));
        assert_eq!(std::fs::read_to_string(root.join("Prywatne/agenci/asystent.md")).unwrap(), "Pomagaj.");
        assert_eq!(read_tree(&root, &agent, false).unwrap(), tree(&[("", "Pomagaj.")]));
    }

    #[test]
    fn bad_trees_change_nothing() {
        let root = company();
        let (source, _) = item_places("skill", "notatki").unwrap();
        let before = read_tree(&root, &source, true).unwrap();
        for bad in [Tree::new(), tree(&[("../x.md", "x")]), tree(&[("", "x")])] {
            assert_eq!(write_tree(&root, &source, true, &bad, &[]).unwrap_err(), "BAD_REQUEST");
        }
        let both = tree(&[("SKILL.md", "x")]);
        for remove in [vec!["SKILL.md".to_string()], vec!["../x".to_string()], vec!["wzory".to_string()]] {
            assert_eq!(write_tree(&root, &source, true, &both, &remove).unwrap_err(), "BAD_REQUEST", "{remove:?}");
        }
        let many: Tree = (0..=MAX_TREE_FILES).map(|i| (format!("f{i}.md"), vec![])).collect();
        assert_eq!(write_tree(&root, &source, true, &many, &[]).unwrap_err(), "TOO_BIG");
        assert_eq!(write_tree(&root, &source, false, &tree(&[("", "x")]), &[]).unwrap_err(), "BAD_REQUEST", "a folder is not an agent's file");
        assert_eq!(read_tree(&root, &source, true).unwrap(), before);
        assert!(!root.join("x.md").exists());
    }

    #[test]
    fn too_many_or_too_deep_files_are_not_read() {
        let root = company();
        let (source, _) = item_places("skill", "notatki").unwrap();
        std::fs::create_dir_all(root.join("Prywatne/skille/notatki/1/2/3/4/5/6")).unwrap();
        assert_eq!(read_tree(&root, &source, true).unwrap_err(), "TOO_BIG");
        std::fs::remove_dir_all(root.join("Prywatne/skille/notatki/1")).unwrap();
        for i in 0..MAX_TREE_FILES {
            std::fs::write(root.join(format!("Prywatne/skille/notatki/f{i}.md")), "").unwrap();
        }
        assert_eq!(read_tree(&root, &source, true).unwrap_err(), "TOO_BIG");
    }

    #[test]
    fn symlinks_are_never_followed() {
        let root = company();
        let outside = temp_dir();
        std::fs::write(outside.join("cel.md"), "obcy").unwrap();
        let (source, _) = item_places("skill", "notatki").unwrap();
        // a link in place of a file of the source: refused before anything is written
        std::os::unix::fs::symlink(outside.join("cel.md"), root.join("Prywatne/skille/notatki/link.md")).unwrap();
        let target = tree(&[("SKILL.md", "nowe"), ("link.md", "nadpisz")]);
        assert_eq!(write_tree(&root, &source, true, &target, &[]).unwrap_err(), "BAD_REQUEST");
        assert_eq!(write_tree(&root, &source, true, &tree(&[("SKILL.md", "nowe")]), &["link.md".to_string()]).unwrap_err(), "BAD_REQUEST");
        assert!(outside.join("cel.md").exists());
        assert_eq!(std::fs::read_to_string(outside.join("cel.md")).unwrap(), "obcy");
        assert_eq!(std::fs::read_to_string(root.join("Prywatne/skille/notatki/SKILL.md")).unwrap(), "---\nname: notatki\n---\nR2");
        // reading skips the link inside, but a linked folder on the way is refused
        assert!(!read_tree(&root, &source, true).unwrap().contains_key("link.md"));
        std::fs::create_dir_all(outside.join("skille/obcy")).unwrap();
        std::fs::write(outside.join("skille/obcy/SKILL.md"), "obcy").unwrap();
        let other = temp_dir();
        std::os::unix::fs::symlink(&outside, other.join("Prywatne")).unwrap();
        let (linked, _) = item_places("skill", "obcy").unwrap();
        assert_eq!(read_tree(&other, &linked, true).unwrap_err(), "BAD_REQUEST");
        assert_eq!(write_tree(&other, &linked, true, &tree(&[("SKILL.md", "x")]), &[]).unwrap_err(), "BAD_REQUEST");
        assert_eq!(std::fs::read_to_string(outside.join("skille/obcy/SKILL.md")).unwrap(), "obcy");
    }

    #[test]
    fn the_files_folder_comes_from_the_status() {
        assert_eq!(files_folder(r#"{"folder":{"org":"pilot","files":"/Users/m/pilot"}}"#), Some(PathBuf::from("/Users/m/pilot")));
        for bad in ["", "{}", r#"{"folder":{"files":"wzgledna"}}"#, r#"{"folder":{"files":"/a/../b"}}"#] {
            assert_eq!(files_folder(bad), None, "{bad}");
        }
    }
}
