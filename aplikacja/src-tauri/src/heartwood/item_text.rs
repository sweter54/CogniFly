//! Reads what an installed skill or agent says, for the "Podgląd" of the
//! skills gallery.
//!
//! The Heartwood client installs company items into the company folder:
//! `<folder>/.claude/skills/<name>/SKILL.md` (with the other files of the
//! skill beside it) and `<folder>/.claude/agents/<name>.md`. This command
//! only reads them: the text of the main file without its header, cut to
//! a fixed length, and the list of the skill's files. The name follows
//! the rule of names on disk and every path is checked to stay inside
//! `<folder>/.claude/` after links are resolved. The text is data; the UI
//! shows it as plain text only.

use super::service;
use super::skills::valid_name;
use serde_json::{json, Value};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Most bytes read from the main file; the rest is not read at all.
const MAX_BYTES: u64 = 256 * 1024;
/// Most characters of the text returned (after the header is dropped).
pub const MAX_CHARS: usize = 20_000;
/// Most files listed for a skill.
const MAX_FILES: usize = 200;
/// Deepest folder level listed below the skill's folder.
const MAX_DEPTH: usize = 5;

/// Paths of an item, relative to the company folder.
///
/// Call: `item_paths("skill", "faktury")`.
/// Expects: `skill` or `agent` and a name on disk.
/// Output: `(main file, folder to list)`: `.claude/skills/<name>/SKILL.md`
/// and that folder for a skill, `.claude/agents/<name>.md` and no folder
/// for an agent; `BAD_REQUEST` for another kind or a name outside the
/// rule of names on disk.
pub fn item_paths(kind: &str, name: &str) -> Result<(PathBuf, Option<PathBuf>), String> {
    if !valid_name(name) {
        return Err("BAD_REQUEST".into());
    }
    let claude = PathBuf::from(".claude");
    match kind {
        "skill" => {
            let dir = claude.join("skills").join(name);
            Ok((dir.join("SKILL.md"), Some(dir)))
        }
        "agent" => Ok((claude.join("agents").join(format!("{name}.md")), None)),
        _ => Err("BAD_REQUEST".into()),
    }
}

/// Drops the header of a skill or agent file.
///
/// Call: `body("---\nname: a\n---\nTreść")` gives `"Treść"`.
/// Expects: the text of the file.
/// Output: the text after the closing `---` line when the first line is
/// `---` and a closing line exists; else the whole text. Empty lines at
/// the start of the result are dropped.
pub fn body(text: &str) -> &str {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.split_inclusive('\n');
    let first = lines.next().unwrap_or("");
    if first.trim_end() != "---" {
        return text.trim_start_matches(['\n', '\r']);
    }
    let mut at = first.len();
    for line in lines {
        at += line.len();
        if line.trim_end() == "---" {
            return text[at..].trim_start_matches(['\n', '\r']);
        }
    }
    text
}

/// Cuts a text to a number of characters.
///
/// Call: `cut("abc", 2)` gives `("ab", true)`.
/// Output: the text (whole characters only) and whether it was cut.
pub fn cut(text: &str, max: usize) -> (&str, bool) {
    match text.char_indices().nth(max) {
        Some((at, _)) => (&text[..at], true),
        None => (text, false),
    }
}

/// Resolves a path and checks it stays inside a folder.
///
/// Call: `inside(&root, &path)`.
/// Expects: `root` already resolved (`canonicalize`).
/// Output: the resolved path; `NOT_FOUND` when it does not exist,
/// `BAD_REQUEST` when it resolves outside `root` (a link out).
fn inside(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let real = path.canonicalize().map_err(|_| "NOT_FOUND".to_string())?;
    if real.starts_with(root) {
        Ok(real)
    } else {
        Err("BAD_REQUEST".into())
    }
}

/// Lists the files of a skill's folder.
///
/// Call: `list_files(&dir)`.
/// Expects: the resolved folder of the skill.
/// Output: the paths of regular files relative to it (`/` separators,
/// sorted), at most `MAX_FILES`, and whether there were more. Links and
/// anything deeper than `MAX_DEPTH` are not followed; unreadable folders
/// are skipped.
fn list_files(dir: &Path) -> (Vec<String>, bool) {
    let mut out = Vec::new();
    let mut more = false;
    let mut todo = vec![(dir.to_path_buf(), 0usize)];
    while let Some((folder, depth)) = todo.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            if kind.is_dir() && depth < MAX_DEPTH {
                todo.push((path, depth + 1));
            } else if kind.is_file() {
                if out.len() == MAX_FILES {
                    more = true;
                    continue;
                }
                let rel = path.strip_prefix(dir).unwrap_or(&path);
                let parts: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
                out.push(parts.join("/"));
            }
        }
    }
    out.sort();
    (out, more)
}

/// Reads the text and files of one installed item.
///
/// Call: `read_item(Path::new("/Users/m/Heartwood/pilot"), "skill", "faktury")`.
/// Expects: the company folder and a kind and name checked by `item_paths`.
/// Output: `{ text, truncated, files, more }`: the main file without its
/// header, at most `MAX_CHARS` characters (lossy UTF-8, at most
/// `MAX_BYTES` read), the skill's files (`[]` for an agent); `NOT_FOUND`
/// when the item is not on disk, `BAD_REQUEST` for a bad kind or name or a
/// path that leaves `<folder>/.claude/`.
pub fn read_item(folder: &Path, kind: &str, name: &str) -> Result<Value, String> {
    let (file, dir) = item_paths(kind, name)?;
    let root = folder.join(".claude").canonicalize().map_err(|_| "NOT_FOUND".to_string())?;
    let real = inside(&root, &folder.join(&file))?;
    let mut bytes = Vec::new();
    File::open(&real)
        .and_then(|f| f.take(MAX_BYTES).read_to_end(&mut bytes))
        .map_err(|_| "NOT_FOUND".to_string())?;
    let whole = String::from_utf8_lossy(&bytes);
    let (text, truncated) = cut(body(&whole), MAX_CHARS);
    let (files, more) = match dir {
        Some(d) => list_files(&inside(&root, &folder.join(d))?),
        None => (Vec::new(), false),
    };
    let read_all = (bytes.len() as u64) < MAX_BYTES;
    Ok(json!({ "text": text, "truncated": truncated || !read_all, "files": files, "more": more }))
}

/// Reads an installed skill or agent for the gallery's preview.
///
/// Call: `invoke('heartwood_item_text', { folder, kind: 'skill', name: 'faktury' })`.
/// Expects: the company folder from `heartwood_info` (absolute, no `..`),
/// `skill` or `agent`, a name on disk (`moj-<handle>` for a private item).
/// Output: `{ text, truncated, files, more }`; `BAD_REQUEST` or `NOT_FOUND`.
#[tauri::command]
pub async fn heartwood_item_text(folder: String, kind: String, name: String) -> Result<Value, String> {
    service::socket_for(&folder)?; // rejects a relative or odd folder
    tokio::task::spawn_blocking(move || read_item(Path::new(&folder), &kind, &name))
        .await
        .map_err(|_| "BAD_RESPONSE".to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::heartwood::testutil::temp_dir;
    use std::fs;

    /// A company folder with one skill (two files) and one agent.
    fn company() -> PathBuf {
        let root = temp_dir();
        let skill = root.join(".claude/skills/faktury");
        fs::create_dir_all(skill.join("wzory")).unwrap();
        fs::write(skill.join("SKILL.md"), "---\nname: faktury\ndescription: Sprawdza faktury.\n---\n\n# Faktury\nKroki <b>x</b>\n").unwrap();
        fs::write(skill.join("wzory/nota.md"), "n").unwrap();
        fs::create_dir_all(root.join(".claude/agents")).unwrap();
        fs::write(root.join(".claude/agents/moj-asystent.md"), "---\nname: moj-asystent\nskills: [faktury]\n---\nPomagaj.").unwrap();
        root
    }

    #[test]
    fn reads_a_skill_without_its_header_and_lists_its_files() {
        let root = company();
        let out = read_item(&root, "skill", "faktury").unwrap();
        assert_eq!(out["text"], "# Faktury\nKroki <b>x</b>\n");
        assert_eq!(out["truncated"], false);
        assert_eq!(out["files"], json!(["SKILL.md", "wzory/nota.md"]));
        assert_eq!(out["more"], false);
    }

    #[test]
    fn reads_an_agent_file() {
        let root = company();
        let out = read_item(&root, "agent", "moj-asystent").unwrap();
        assert_eq!(out["text"], "Pomagaj.");
        assert_eq!(out["files"], json!([]));
    }

    #[test]
    fn a_missing_item_is_not_found() {
        let root = company();
        assert_eq!(read_item(&root, "skill", "brak").unwrap_err(), "NOT_FOUND");
        assert_eq!(read_item(&root, "agent", "faktury").unwrap_err(), "NOT_FOUND");
        assert_eq!(read_item(&temp_dir(), "skill", "faktury").unwrap_err(), "NOT_FOUND");
    }

    #[test]
    fn names_and_kinds_outside_the_rules_are_refused() {
        let root = company();
        for name in ["../faktury", "a/b", "", "Faktury", ".."] {
            assert_eq!(read_item(&root, "skill", name).unwrap_err(), "BAD_REQUEST", "{name}");
        }
        assert_eq!(read_item(&root, "plugin", "faktury").unwrap_err(), "BAD_REQUEST");
    }

    #[test]
    fn a_link_out_of_claude_is_refused() {
        let root = company();
        let outside = temp_dir();
        fs::write(outside.join("sekret.md"), "tajne").unwrap();
        std::os::unix::fs::symlink(outside.join("sekret.md"), root.join(".claude/agents/wyciek.md")).unwrap();
        assert_eq!(read_item(&root, "agent", "wyciek").unwrap_err(), "BAD_REQUEST");
        std::os::unix::fs::symlink(&outside, root.join(".claude/skills/obcy")).unwrap();
        fs::write(outside.join("SKILL.md"), "x").unwrap();
        assert_eq!(read_item(&root, "skill", "obcy").unwrap_err(), "BAD_REQUEST");
    }

    #[test]
    fn links_inside_a_skill_are_not_listed() {
        let root = company();
        let outside = temp_dir();
        fs::write(outside.join("plik"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, root.join(".claude/skills/faktury/obcy")).unwrap();
        let out = read_item(&root, "skill", "faktury").unwrap();
        assert_eq!(out["files"], json!(["SKILL.md", "wzory/nota.md"]));
    }

    #[test]
    fn long_text_is_cut_to_the_limit() {
        let root = company();
        let long = format!("---\nname: dlugi\n---\n{}", "ą".repeat(MAX_CHARS + 10));
        fs::create_dir_all(root.join(".claude/skills/dlugi")).unwrap();
        fs::write(root.join(".claude/skills/dlugi/SKILL.md"), long).unwrap();
        let out = read_item(&root, "skill", "dlugi").unwrap();
        assert_eq!(out["text"].as_str().unwrap().chars().count(), MAX_CHARS);
        assert_eq!(out["truncated"], true);
    }

    #[test]
    fn a_file_over_the_byte_limit_is_read_only_up_to_it() {
        let root = company();
        fs::write(root.join(".claude/agents/wielki.md"), vec![b'a'; (MAX_BYTES as usize) * 2]).unwrap();
        let out = read_item(&root, "agent", "wielki").unwrap();
        assert_eq!(out["text"].as_str().unwrap().len(), MAX_CHARS);
        assert_eq!(out["truncated"], true);
    }

    #[test]
    fn many_files_are_listed_up_to_the_limit() {
        let root = company();
        let dir = root.join(".claude/skills/duzo");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), "x").unwrap();
        for i in 0..MAX_FILES + 5 {
            fs::write(dir.join(format!("p{i:03}")), "x").unwrap();
        }
        let out = read_item(&root, "skill", "duzo").unwrap();
        assert_eq!(out["files"].as_array().unwrap().len(), MAX_FILES);
        assert_eq!(out["more"], true);
    }

    #[test]
    fn the_header_is_dropped_only_when_closed() {
        assert_eq!(body("---\nname: a\n---\nTreść"), "Treść");
        assert_eq!(body("---\r\nname: a\r\n---\r\n\r\nTreść"), "Treść");
        assert_eq!(body("\u{feff}---\nname: a\n---\nT"), "T");
        assert_eq!(body("Bez nagłówka"), "Bez nagłówka");
        assert_eq!(body("---\nname: a\nbez końca"), "---\nname: a\nbez końca");
        assert_eq!(body("--- nie\nT"), "--- nie\nT");
    }

    #[test]
    fn cut_keeps_whole_characters() {
        assert_eq!(cut("żółw", 2), ("żó", true));
        assert_eq!(cut("ab", 2), ("ab", false));
    }

    #[test]
    fn paths_follow_the_install_layout() {
        assert_eq!(item_paths("skill", "a").unwrap(), (PathBuf::from(".claude/skills/a/SKILL.md"), Some(PathBuf::from(".claude/skills/a"))));
        assert_eq!(item_paths("agent", "moj-a").unwrap(), (PathBuf::from(".claude/agents/moj-a.md"), None));
    }
}
