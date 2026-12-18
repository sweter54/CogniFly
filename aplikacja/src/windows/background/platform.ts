// Tauri implementations of the controller ports.
import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { fetch as httpFetch } from '@tauri-apps/plugin-http';
import { openUrl as openWithOs, revealItemInDir } from '@tauri-apps/plugin-opener';
import { isPermissionGranted, onAction, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { taskFromAppLink } from '../../logic/app-link.js';
import type { HeartwoodPort, HwInfo, HwReply } from '../../logic/heartwood.js';
import type { FetchFn } from '../../logic/http.js';
import { reportError, reportInfo } from '../diagnostics.js';
import type { Vault } from '../../logic/session.js';
import { INBOX_EVENT, SCREEN_EVENT, WINDOWS, type InboxView, type Screen } from '../protocol.js';

/** Keychain vault backed by the Rust `vault_*` commands. */
export const keychainVault: Vault = {
  read: () => invoke<string | null>('vault_read'),
  write: (value) => invoke<void>('vault_write', { value }),
  remove: () => invoke<void>('vault_delete'),
};

/**
 * Fetch through the HTTP plugin (no CORS; URL scope in capabilities).
 *
 * Call: as `FetchFn`.
 * Expects: an https URL allowed by the capability scope.
 * Output: the response. A rejection (offline, timeout, scope denied)
 * is logged with the host only, then rethrown.
 */
export const pluginFetch: FetchFn = async (url, init) => {
  const t0 = Date.now();
  try {
    return await httpFetch(url, init);
  } catch (e) {
    reportError(`http ${new URL(url).host}`, e);
    throw e;
  } finally {
    const ms = Date.now() - t0;
    if (ms >= SLOW_REQUEST_MS) { const u = new URL(url); reportInfo(`slow request: ${init?.method ?? 'GET'} ${u.host}${u.pathname} ${ms} ms`); }
  }
};

/** A request slower than this is written to the log (host and path only, never the query or a header). */
const SLOW_REQUEST_MS = 1500;

/**
 * Brings the main window to the front on a screen.
 *
 * Call: `await showScreen('login')`, `showScreen('inbox', taskId)`
 * or `showScreen('files', conflictKey)` from the tray, notification
 * click, controller or an app link.
 * Expects: the `main` window declared in tauri.conf.json; the
 * highlight is a task id (inbox) or a conflict key (files).
 * Output: none; never throws, so menu actions and startup keep
 * working; failures go to the app log. The screen request is sent
 * first, so no stale screen flashes.
 */
export async function showScreen(screen: Screen, highlight?: string): Promise<void> {
  try {
    await emitTo(WINDOWS.main, SCREEN_EVENT, { screen, highlight: highlight ?? null });
    const w = await WebviewWindow.getByLabel(WINDOWS.main);
    if (!w) throw new Error('main window missing');
    await w.show();
    await w.unminimize();
    await w.setFocus();
  } catch (e) {
    reportError(`showScreen(${screen})`, e);
  }
}

/**
 * Pushes the view to the main window.
 *
 * Call: `pushView(view)` after each render.
 * Expects: nothing; errors are ignored (window may be loading).
 * Output: none.
 */
export function pushView(view: InboxView): void {
  emitTo(WINDOWS.main, INBOX_EVENT, view).catch(() => undefined);
}

/**
 * Prepares notifications and routes clicks to the inbox screen.
 *
 * Call: `await setupNotifications(onClick)` once at start.
 * Expects: `notification:default` permission.
 * Output: `true` when notifications are allowed. Registering the
 * click listener is required on desktop for clicks to be reported.
 */
export async function setupNotifications(onClick: () => void): Promise<boolean> {
  await onAction(() => onClick());
  if (await isPermissionGranted()) return true;
  return (await requestPermission()) === 'granted';
}

/**
 * Shows one notification.
 *
 * Call: `await notify(title, body)`.
 * Expects: prepared text (see `notificationBody`).
 * Output: none.
 */
export async function notify(title: string, body: string): Promise<void> {
  sendNotification({ title, body });
}

/**
 * Opens a URL with the default handler of the OS.
 *
 * Call: as the controller's `openUrl` port.
 * Expects: a `claude://` link; the capability scope refuses others.
 * Output: none; rejects when the scope or the OS refuses.
 */
export async function openUrl(url: string): Promise<void> {
  await openWithOs(url);
}

/**
 * Shows a local item in Finder (selected in its parent folder).
 *
 * Call: as the controller's `revealFolder` port.
 * Expects: a path already checked to be under the Heartwood root.
 * Output: none; nothing is opened or launched (unlike `openPath`,
 * which would run a synced `X.app`); rejects when the OS refuses.
 */
export async function revealFolder(path: string): Promise<void> {
  await revealItemInDir(path);
}

/**
 * Shows the macOS folder picker over the main window.
 *
 * Call: as the controller's `pickFolder` port.
 * Expects: a start folder or `''` (then the OS default).
 * Output: the chosen absolute path, or `null` when cancelled. Picking
 * grants no file access to the app (no fs plugin is registered).
 */
export async function pickFolder(startAt: string): Promise<string | null> {
  return invoke<string | null>('pick_folder', { start: startAt, title: 'Wybierz folder pracy dla Claude' });
}

/**
 * Shows the macOS picker for files under the Heartwood root, over
 * the main window (a panel of the hidden background window can stay
 * invisible).
 *
 * Call: as `HeartwoodPort.pickFiles`.
 * Expects: the root folder (the dialog starts there).
 * Output: the chosen absolute paths, `[]` when cancelled; the
 * controller still checks that each lies under the root.
 */
async function pickFiles(root: string): Promise<string[]> {
  return invoke<string[]>('pick_files', { root });
}

/**
 * Heartwood service backed by the Rust `heartwood_*` commands (the app
 * detects the service and calls its socket; it never starts it).
 * Rejections carry code strings (`NOT_RUNNING`, `TIMEOUT`, …).
 */
export const heartwoodPort: HeartwoodPort = {
  info: (company) => invoke<HwInfo>('heartwood_info', { company, folder: '' }), // the folder is Heartwood's to say
  call: (folder, request) => invoke<HwReply>('heartwood_call', { folder, request }),
  skills: (folder, update) => invoke<{ code: number; stdout: string }>('heartwood_skills', { folder, update }),
  setting: (folder, name, mins) => invoke<{ code: number; stdout: string }>('heartwood_setting', { folder, name, mins }),
  itemText: (folder, kind, name) => invoke<unknown>('heartwood_item_text', { folder, kind, name }),
  release: (folder, handle, kind, note) => invoke<{ code: number; stdout: string; stderr: string }>('heartwood_release', { folder, handle, kind, note }),
  forgetMemory: (folder, file) => invoke<{ file: boolean; line: boolean }>('claude_memory_forget', { folder, file }),
  readItemSource: (folder, kind, handle) => invoke<{ source: Record<string, number[]>; installed: Record<string, number[]> }>('item_source_read', { folder, kind, handle }),
  writeItemSource: (folder, kind, handle, files, remove) => invoke<unknown>('item_source_write', { folder, kind, handle, files, remove }),
  pickFiles,
};

/**
 * Routes `cognifly://` links to a handler.
 *
 * Call: `await listenAppLinks(onTask)` once at start.
 * Expects: `deep-link:default`; the scheme registered in the bundle.
 * Output: none; links that start the app and links arriving later
 * both reach `onTask` with a validated task id; others are ignored.
 */
export async function listenAppLinks(onTask: (id: string) => void): Promise<void> {
  const handle = (urls: string[] | null) => {
    for (const url of urls ?? []) {
      const id = taskFromAppLink(url);
      if (id) onTask(id);
      else reportError('appLink', 'ignored link');
    }
  };
  await onOpenUrl(handle);
  handle(await getCurrent());
}

/**
 * Reads `~/.cognifly/watki.json` (Claude threads written by the
 * plugin) through the Rust `read_threads` command.
 *
 * Call: as the controller's `readThreads` port.
 * Expects: the command of task 7b; it returns the raw file text.
 * Output: the text; rejects when the command or the file fails (the
 * controller then knows no threads).
 */
export function readThreads(): Promise<string> {
  return invoke<string>('read_threads');
}

/**
 * Reads the autosave status (settings + last snapshot state) through
 * the Rust `read_autosave_status` command.
 *
 * Call: as the controller's `readAutosaveStatus` port.
 * Expects: the command of task 7b; raw JSON `{enabled, lastSuccess?,
 * lastError?}`.
 * Output: the text; rejects on failure (no indicator then).
 */
export function readAutosaveStatus(): Promise<string> {
  return invoke<string>('read_autosave_status');
}

/**
 * Shows the unread count on the app icon (Rust `set_badge`).
 *
 * Call: as the controller's `setBadge` port.
 * Expects: a count ≥ 0 (0 removes the number).
 * Output: none; rejects when the command fails.
 */
export async function setBadge(count: number): Promise<void> {
  await invoke<void>('set_badge', { count });
}
