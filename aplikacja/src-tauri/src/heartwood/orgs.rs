//! Asks the Heartwood client where it keeps a company's folder
//! (`heartwood orgs --json`), so the app does not guess a path that the
//! person's folder (made by CogniFly or by `heartwood init` elsewhere)
//! does not have.

use super::{service, skills};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

/// Time limit of the question.
const WAIT: Duration = Duration::from_secs(5);
/// Longest accepted output (bytes).
const MAX_OUTPUT: u64 = 256 * 1024;

/// Picks the folder of one company out of the `orgs --json` output.
///
/// Call: `folder_in(&stdout, "pilot")`.
/// Expects: the JSON text printed by `heartwood orgs --json` (a list of
/// `{ org, folder }`) and a company id.
/// Output: the absolute folder, `None` when the text is not that list,
/// the company is missing, has no folder or the folder is not absolute.
pub fn folder_in(text: &str, company: &str) -> Option<PathBuf> {
    let list: Value = serde_json::from_str(text).ok()?;
    let folder = list
        .as_array()?
        .iter()
        .find(|o| o.get("org").and_then(Value::as_str) == Some(company))?
        .get("folder")?
        .as_str()?;
    let path = PathBuf::from(folder);
    (path.is_absolute() && service::socket_for(folder).is_ok()).then_some(path)
}

/// Asks the Heartwood client for the folder it registered for a company.
///
/// Call: `registered_folder(&home, "pilot").await`.
/// Expects: the home directory and a company id.
/// Output: the registered folder, `None` when Heartwood is not
/// installed, does not answer in time, answers oddly or has no folder
/// for the company (the caller then uses the default folder). Nothing
/// is created or changed.
pub async fn registered_folder(home: &Path, company: &str) -> Option<PathBuf> {
    let bin = skills::find_binary(Some(home))?;
    let mut child = Command::new(bin)
        .args(["orgs", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let work = async {
        let mut bytes = Vec::new();
        (&mut out).take(MAX_OUTPUT).read_to_end(&mut bytes).await.ok()?;
        child.wait().await.ok()?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    };
    let text = tokio::time::timeout(WAIT, work).await.ok()??;
    folder_in(&text, company)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"[
      {"org":"pilot","name":"Pilot","folder":"/Users/m/CogniFlyWorkspace/Pliki/pilot","cognifly":true},
      {"org":"pilot-bearly","name":"B","folder":null,"cognifly":false}
    ]"#;

    #[test]
    fn registered_folder_is_read_for_the_company() {
        assert_eq!(folder_in(SAMPLE, "pilot"), Some(PathBuf::from("/Users/m/CogniFlyWorkspace/Pliki/pilot")));
    }

    #[test]
    fn missing_null_relative_or_odd_answers_give_nothing() {
        assert_eq!(folder_in(SAMPLE, "pilot-bearly"), None);
        assert_eq!(folder_in(SAMPLE, "other"), None);
        assert_eq!(folder_in("not json", "pilot"), None);
        assert_eq!(folder_in(r#"[{"org":"p","folder":"rel/p"}]"#, "p"), None);
        assert_eq!(folder_in(r#"[{"org":"p","folder":"/a/../b"}]"#, "p"), None);
    }
}
