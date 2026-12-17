// Settings screen: who I am (from the server), the work folder and
// "change account" (the company list is drawn by the main window).
// Connection values are built into the app and not shown here.
import type { Methods } from '../protocol.js';
import type { FilesView } from '../../logic/heartwood.js';
import { byId, confirmUnsent, messageFor, pickFolder, setPath, setStatus, type Call } from '../ui.js';
import type { FolderControls } from './company-list.js';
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
 * Builds the folder controls of the company list.
 *
 * Call: `folderControls(account.files, call, reload)`.
 * Expects: the rows of `account.get`; `reload` draws the screen again after a change.
 * Output: the folders by company with "change" (OS picker, saved at once) and
 * "reset" (back to the default folder); outcomes go to the status line.
 */
function folderControls(rows: Account['files'], call: Call, reload: () => Promise<void>): FolderControls {
  const byFirma = new Map(rows.map((r) => [r.firma, r]));
  return {
    rows: new Map(rows.map((r) => [r.firma, { folder: r.folder, custom: r.custom, exists: r.exists }])),
    change(firma) {
      void (async () => {
        try {
          const path = await pickFolder(call, byFirma.get(firma)?.custom ? byFirma.get(firma)!.folder : '');
          if (path !== null) await saveFilesFolder(call, firma, path, reload);
        } catch (e) {
          setStatus(messageFor(e), 'error');
        }
      })();
    },
    reset: (firma) => void saveFilesFolder(call, firma, null, reload),
  };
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
 * Call: `mountSettings(call, changeAccount, showFolders)` once; `changeAccount` opens
 * the login for another account (the current one stays until the new
 * login is confirmed). The screen has no "done" button: every change is
 * saved at once and the sidebar leads away.
 * `showFolders` receives the folders of the companies, which the company list draws.
 * Expects: main.html settings markup.
 * Output: a handle to load the data and show the folder.
 */
export function mountSettings(call: Call, changeAccount: () => void, showFolders: (folders: FolderControls) => void): SettingsScreen {
  const folder = byId('work-folder');
  const spaces = mountSyncSpaces(call);
  const screen: SettingsScreen = {
    async load() {
      const account = await call('account.get', {});
      renderAccount(account);
      showFolders(folderControls(account.files, call, () => screen.load()));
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
