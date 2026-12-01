// Settings screen: who I am (from the server), the work folder and
// "change account" (the company list is drawn by the main window).
// Connection values are built into the app and not shown here.
import type { Methods } from '../protocol.js';
import { byId, messageFor, pickFolder, setPath, setStatus, type Call } from '../ui.js';

/** Account data shown on the screen. */
type Account = Methods['account.get']['result'];

/** Handle returned by `mountSettings`. */
export interface SettingsScreen {
  /** Refreshes account, company and folder (call when opening). */
  load(): Promise<void>;
  /** Shows the current folder (after it changed elsewhere). */
  showFolder(path: string): void;
}

/**
 * Renders the account line.
 *
 * Call: `renderAccount(account)`.
 * Expects: settings markup (`#account-email`, `#account-id`).
 * Output: none; e-mail and id via `textContent`.
 */
function renderAccount(account: Account): void {
  byId('account-email').textContent = account.email ?? '—';
  byId('account-id').textContent = account.osoba ?? '…';
}

/**
 * Picks a folder and saves it at once.
 *
 * Call: `await changeFolder(call, shown)` on "Wybierz…".
 * Expects: the element showing the folder (full path in `title`).
 * Output: none; cancel keeps the old folder; errors are shown.
 */
async function changeFolder(call: Call, shown: HTMLElement): Promise<void> {
  try {
    const path = await pickFolder(call, shown.title);
    if (path === null) return;
    await call('config.setWorkFolder', { path });
    setPath(shown, path);
    setStatus('Zapisano folder pracy.', 'ok');
  } catch (e) {
    setStatus(messageFor(e), 'error');
  }
}

/**
 * Wires the settings screen.
 *
 * Call: `mountSettings(call, back, changeAccount)` once; `back` leaves the
 * screen, `changeAccount` opens the login for another account (the
 * current one stays until the new login is confirmed).
 * Expects: main.html settings markup.
 * Output: a handle to load the data and show the folder.
 */
export function mountSettings(call: Call, back: () => void, changeAccount: () => void): SettingsScreen {
  const folder = byId('work-folder');
  byId('pick-folder').addEventListener('click', () => void changeFolder(call, folder));
  byId('change-account').addEventListener('click', changeAccount);
  byId('settings-back').addEventListener('click', back);
  return {
    async load() {
      const account = await call('account.get', {});
      renderAccount(account);
    },
    showFolder(path) {
      setPath(folder, path);
    },
  };
}
