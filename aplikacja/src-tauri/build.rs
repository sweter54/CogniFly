/// Build script: generates Tauri context and per-command permissions.
///
/// Call: run by Cargo before compiling the crate.
/// Expects: `tauri.conf.json` and `capabilities/` next to this file.
/// Output: `allow-vault-*`, `allow-heartwood-*`, `allow-read-threads`,
/// `allow-read-autosave-status` and `allow-set-badge` permissions, so only
/// windows whose capability lists them may call the keychain and
/// Heartwood daemon commands.
fn main() {
    let commands = &[
        "vault_read",
        "vault_write",
        "vault_delete",
        "heartwood_info",
        "heartwood_call",
        "heartwood_skills",
        "heartwood_setting",
        "heartwood_release",
        "claude_memory_forget",
        "item_source_read",
        "item_source_write",
        "heartwood_item_text",
        "pick_files",
        "pick_folder",
        "read_threads",
        "read_autosave_status",
        "set_badge",
    ];
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(commands)),
    )
    .expect("tauri build step failed");
}
