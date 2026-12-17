// Settings screen: who I am (from the server), the work folder and
// "change account" (the company list is drawn by the main window).
// Connection values are built into the app and not shown here.
import type { Methods } from '../protocol.js';
import type { FilesView } from '../../logic/heartwood.js';
import { byId, messageFor, pickFolder, setPath, setStatus, type Call } from '../ui.js';
import type { CompanyFolders } from './company-list.js';
import { mountHwSettings } from './hw-settings.js';
import { mountSyncSpaces } from './sync-spaces.js';

/** Account data shown on the screen. */
type Account = Methods['account.get']['result'];

/** Handle returned by `mountSettings`. */
export interface SettingsScreen {
  /** Refreshes account, company and folder (call when opening). */
  load(): Promise<void>;
  /** Shows the current folder (after it changed elsewhere). */
  showFolder(path: string): void;
  /** Draws the advanced part: spaces copied to this computer and the daemon's parameters (from a view's files part). */
  showSpaces(files: FilesView, company: string): void;
}

/**
 * Renders the account line.
 *
 * Call: `renderAccount(account)`.
 * Expects: settings markup (`#account-email`, `#account-id`).
 * Output: none; e-mail and id via `textContent` (the id row is hidden when it equals the e-mail).
 */
function renderAccount(account: Account): void {
  byId('account-email').textContent = account.email ?? '—';
  const same = account.osoba === null || account.osoba === account.email; // the id adds nothing when it is the e-mail
  byId('account-id').textContent = account.osoba ?? '…';
  byId('account-id').hidden = same;
  byId('account-id-label').hidden = same;
}

/** Text of a company's server line when it has none the app trusts. */

/**
 * Picks a folder and saves it at once.
 *
 * Call: `await changeFolder(call, shown)` on "Wybierz…".
 * Expects: the element showing the folder (full path in `title`).
 * Output: true when a new folder was saved; cancel keeps the old
 * folder (false); errors are shown (false).
 */
async function changeFolder(call: Call, shown: HTMLElement): Promise<boolean> {
  try {
    const path = await pickFolder(call, shown.title);
    if (path === null) return false;
    await call('config.setWorkFolder', { path });
    setPath(shown, path);
    setStatus('Zapisano folder pracy.', 'ok');
    return true;
  } catch (e) {
    setStatus(messageFor(e), 'error');
    return false;
  }
}

/**
 * Wires the settings screen.
 *
 * Call: `mountSettings(call, changeAccount, showFolders)` once; `changeAccount` opens
 * the login for another account (the current one stays until the new
 * login is confirmed). The screen has no "done" button: every change is
 * saved at once and the sidebar leads away.
 * `showFolders` receives the folders of the companies, which the company list draws.
 * Expects: main.html settings markup.
 * Output: a handle to load the data and show the folder.
 */
export function mountSettings(call: Call, changeAccount: () => void, showFolders: (folders: CompanyFolders) => void): SettingsScreen {
  const folder = byId('work-folder');
  const spaces = mountSyncSpaces(call);
  const hw = mountHwSettings(call);
  const screen: SettingsScreen = {
    async load() {
      const account = await call('account.get', {});
      renderAccount(account);
      showFolders(new Map(account.files.map((r) => [r.firma, { folder: r.folder, exists: r.exists }])));
    },
    showFolder(path) {
      setPath(folder, path);
    },
    showSpaces(files, company) {
      spaces.render(files, company);
      hw.render(files);
    },
  };
  // The company folders hang under the work folder: redraw them after it changed.
  byId('pick-folder').addEventListener('click', () => void changeFolder(call, folder).then((saved) => (saved ? screen.load() : undefined)));
  byId('change-account').addEventListener('click', changeAccount);
  return screen;
}
