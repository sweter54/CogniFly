//! Heartwood file sync as seen by CogniFly: the app does not run the
//! daemon. The Heartwood service (`heartwood service install`) owns it;
//! the app detects it (`service`) and uses its local socket API
//! (`socket`), exposed to the background window only.
//!
//! Errors are short codes (`BAD_REQUEST`, `NOT_RUNNING`, `TIMEOUT`,
//! `BAD_RESPONSE`) mapped to Polish texts by the UI.

pub mod item_text;
pub mod memory;
pub mod orgs;
pub mod service;
pub mod skills;
pub mod socket;
#[cfg(all(test, unix))]
mod testutil;

use serde_json::Value;
use std::path::PathBuf;

/// Home directory of the person (Heartwood folders live below it).
///
/// Call: `home()`.
/// Expects: nothing.
/// Output: the home directory, `None` when the OS gives none.
fn home() -> Option<PathBuf> {
    dirs::home_dir()
}

/// Reports the state of the files feature for a company.
///
/// Call: `invoke('heartwood_info', { company, folder })`.
/// Expects: a company id and the folder the person chose (`''` =
/// the folder Heartwood has registered for the company, else the
/// default `~/Heartwood/<company>`); both come from the app's
/// config, not from page content.
/// Output: `{ state, root, company, custom }`: `running`, `no_service`,
/// `not_installed` or `no_folder`. Nothing is started or created.
/// `BAD_REQUEST` for an empty company or a relative folder.
#[tauri::command]
pub async fn heartwood_info(
    company: String,
    folder: String,
) -> Result<service::Info, String> {
    let home = home();
    let root = match (&home, folder.is_empty()) {
        (_, false) => service::company_folder(std::path::Path::new(""), &company, &folder),
        (Some(h), true) if !company.is_empty() => match orgs::registered_folder(h, &company).await {
            Some(registered) => registered,
            None => service::company_folder(h, &company, ""),
        },
        _ => return Err("BAD_REQUEST".to_string()),
    };
    service::socket_for(&root.to_string_lossy())?;
    let state = service::detect(&root, home.as_deref()).await;
    Ok(service::Info {
        state,
        root: root.to_string_lossy().into_owned(),
        company,
        custom: !folder.is_empty(),
    })
}

/// Sends one local API request to the daemon of a company folder.
///
/// Call: `invoke('heartwood_call', { folder, request: { cmd: 'status' } })`.
/// Expects: the company folder reported by `heartwood_info` and a
/// request whose `cmd` is in `socket::ALLOWED`.
/// Output: the daemon's answer (also `ok: false`); `BAD_REQUEST`,
/// `NOT_RUNNING`, `TIMEOUT` (10 s, 120 s for long commands) or
/// `BAD_RESPONSE`.
#[tauri::command]
pub async fn heartwood_call(
    folder: String,
    request: Value,
) -> Result<Value, String> {
    let timeout = socket::timeout_for(socket::command(&request)?);
    let path = service::socket_for(&folder)?;
    socket::call(&path, &request, timeout).await
}
