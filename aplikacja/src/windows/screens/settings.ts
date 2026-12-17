// Settings screen: who I am (from the server), the work folder and
// "change account" (the company list is drawn by the main window).
// Connection values are built into the app and not shown here.
import type { Methods } from '../protocol.js';
import type { FilesView } from '../../logic/heartwood.js';
import { button, byId, confirmUnsent, el, messageFor, pathEl, pickFolder, setPath, setStatus, type Call } from '../ui.js';
import { mountSyncSpaces } from './sync-spaces.js';

/** Account data shown on the screen. */
type Account = Methods['account.get']['result'];

/** Handle returned by `mountSettings`. */
export interface SettingsScreen {
  /** Refreshes account, company and folder (call when opening). */
  load(): Promise<void>;
  /** Shows the current folder (after it changed elsewhere). */
  showFolder(path: string): void;
  /** Draws the spaces copied to this computer (from a view's files part). */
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
 * Saves the folder chosen for a company's files and redraws the list.
 *
 * Call: `await saveFilesFolder(call, 'pilot', '/Volumes/Dane/pilot', reload)`;
 * `null` goes back to the default folder.
 * Expects: a company of the list and an absolute path or `null`.
 * Output: none; the outcome goes to the status line.
 */
async function saveFilesFolder(call: Call, company: string, path: string | null, reload: () => Promise<void>): Promise<void> {
  try {
    await confirmUnsent(`folder:${company}`, (yes) => call('config.setFilesFolder', { company, path, yes }));
    setStatus(path === null ? `Przywrócono domyślny folder plików firmy ${company}.` : `Zapisano folder plików firmy ${company}.`, 'ok');
    await reload();
  } catch (e) {
    setStatus(messageFor(e), 'error');
  }
}

/**
 * Renders the files of every company: its server and its folder.
 *
 * Call: `renderFiles(account.files, call, reload)`.
 * Expects: settings markup (`#files-companies`); `reload` draws the screen
 * again after a change.
 * Output: one row per company with the server host, the local folder (full
 * path in the tooltip), "Zmień folder…" and, for a chosen folder, "Domyślny";
 * all text via `textContent`.
 */
function renderFiles(rows: Account['files'], call: Call, reload: () => Promise<void>): void {
  const list = byId('files-companies');
  list.replaceChildren(...rows.map((r) => {
    const li = el('li', '');
    li.append(el('strong', r.firma, 'company-name'));
    const server = el('span', '', 'files-line');
    if (r.server) server.append('Serwer: ', el('code', r.server));
    server.hidden = r.server === null;
    const folder = el('span', '', 'files-line');
    folder.append('Folder: ', pathEl('code', r.folder));
    if (r.custom) folder.append(el('span', ' · wybrany przez Ciebie', 'muted'));
    const actions = el('span', '', 'files-row-actions');
    const change = button('Zmień folder…', 'secondary');
    change.addEventListener('click', () => void (async () => {
      try {
        const path = await pickFolder(call, r.custom ? r.folder : '');
        if (path !== null) await saveFilesFolder(call, r.firma, path, reload);
      } catch (e) {
        setStatus(messageFor(e), 'error');
      }
    })());
    actions.append(change);
    if (r.custom) {
      const reset = button('Domyślny', 'secondary');
      reset.addEventListener('click', () => void saveFilesFolder(call, r.firma, null, reload));
      actions.append(reset);
    }
    li.append(server, folder, actions);
    return li;
  }));
}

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
 * Call: `mountSettings(call, changeAccount)` once; `changeAccount` opens
 * the login for another account (the current one stays until the new
 * login is confirmed). The screen has no "done" button: every change is
 * saved at once and the sidebar leads away.
 * Expects: main.html settings markup.
 * Output: a handle to load the data and show the folder.
 */
export function mountSettings(call: Call, changeAccount: () => void): SettingsScreen {
  const folder = byId('work-folder');
  const spaces = mountSyncSpaces(call);
  const screen: SettingsScreen = {
    async load() {
      const account = await call('account.get', {});
      renderAccount(account);
      renderFiles(account.files, call, () => screen.load());
    },
    showFolder(path) {
      setPath(folder, path);
    },
    showSpaces(files, company) {
      spaces.render(files, company);
    },
  };
  // The company folders hang under the work folder: redraw them after it changed.
  byId('pick-folder').addEventListener('click', () => void changeFolder(call, folder).then((saved) => (saved ? screen.load() : undefined)));
  byId('change-account').addEventListener('click', changeAccount);
  return screen;
}
