// Main window: one place that guides the user (login), shows the
// inbox, the files and the settings. Switches screens on tray /
// notification requests and keeps the header in sync with the session.
import { INBOX_EVENT, SCREEN_EVENT, type InboxView, type Screen } from './protocol.js';
import { renderCompanyList, type CompanyFolders } from './screens/company-list.js';
import { mountFiles } from './screens/files.js';
import { mountInbox } from './screens/inbox.js';
import { mountPalette } from './screens/palette.js';
import { mountLayout } from './layout-controls.js';
import { mountLearning } from './screens/learning.js';
import { leavesLogin, mountLogin } from './screens/login.js';
import type { SectionId } from '../logic/sections.js';
import { mountSettings } from './screens/settings.js';
import { mountSkills } from './screens/skills.js';
import { installErrorLog, reportError } from './diagnostics.js';
import { companyLabel, companyRows, needsLicenceCheck, NONE_READY_TEXT, noCompanyReady, type CompanyRow } from '../logic/company-rows.js';
import { linkState, linkStatus } from '../logic/link-state.js';
import { callWhenReady, type RawCall } from '../logic/rpc.js';
import { tauriBus } from './tauri-bus.js';
import { byId, confirmUnsent, connect, markCurrent, messageFor, setStatus } from './ui.js';

const SCREENS: Screen[] = ['login', 'inbox', 'files', 'skills', 'learning', 'settings'];

/**
 * Updates the header for the session state.
 *
 * Call: `renderHeader(view)` on every view change.
 * Expects: main.html header markup.
 * Output: none; sidebar, logout and the active company chip show only when logged in; the
 * banner shows why work is stopped (logged in only).
 */
function renderHeader(view: InboxView): void {
  byId('logout').hidden = !view.loggedIn;
  byId('who').textContent = view.loggedIn ? (view.email ?? '') : '';
  const chip = byId('company-chip');
  chip.textContent = `${companyLabel(view.companies, view.company)} ▾`;
  chip.title = `Aktywna firma: ${view.company} — kliknij, aby zmienić`;
  chip.hidden = !view.loggedIn || view.company === '';
  const banner = byId('blocked');
  banner.textContent = view.loggedIn ? (view.blocked ?? '') : '';
  banner.hidden = !view.loggedIn || !view.blocked;
}

/**
 * Shows on the login screen why the session was ended.
 *
 * Call: `showLogoutReason(view)` when the login screen is shown or
 * the reason changes.
 * Expects: a view.
 * Output: none; the reason goes to the status line as an error
 * when logged out with a reason, else nothing changes.
 */
function showLogoutReason(view: InboxView): void {
  if (!view.loggedIn && view.blocked) setStatus(view.blocked, 'error');
}

/**
 * Tells whether the guided setup still has steps to do.
 *
 * Call: `needsSetup(view)`.
 * Expects: a view.
 * Output: `true` when logged out or when no work folder is chosen.
 */
function needsSetup(view: InboxView): boolean {
  return !view.loggedIn || !view.workFolder;
}

/**
 * Shows one screen and hides the others.
 *
 * Call: `showOnly('inbox')`.
 * Expects: sections `#screen-<name>`.
 * Output: none; the status line is cleared and the sidebar item marked
 * (the inbox marks its own section).
 */
function showOnly(screen: Screen): void {
  document.body.dataset.screen = screen; // the login screen has no sidebar, even for a logged-in person ("Zmień konto")
  for (const s of SCREENS) byId(`screen-${s}`).hidden = s !== screen;
  for (const item of Array.from(document.querySelectorAll<HTMLElement>('#sidebar [data-go]'))) {
    markCurrent(item, item.dataset.go === screen);
  }
  if (screen !== 'inbox') {
    for (const item of Array.from(document.querySelectorAll<HTMLElement>('#sidebar [data-section]'))) markCurrent(item, false);
  }
  setStatus('');
}

/**
 * Window entry: mounts screens and routes between them.
 *
 * Call: once at module load.
 * Expects: main.html markup and a running background window.
 * Output: none. Logged-out users always land on the guided login;
 * the inbox and settings follow tray and notification requests.
 */
async function main(): Promise<void> {
  const call = await connect();
  // The background window may still be starting: resend until it answers.
  let view = await callWhenReady(call as RawCall, 'inbox.get', {}) as InboxView;
  let current: Screen = 'login';
  const login = mountLogin(call, () => view.workFolder !== '');
  const inbox = mountInbox(call);
  const files = mountFiles(call);
  const palette = mountPalette({
    tasks: () => view.tasks,
    choose: (e) => {
      if (e.kind === 'section') { go('inbox'); inbox.select(e.key as SectionId); }
      else if (e.kind === 'screen') go(e.key as Screen);
      else if (e.kind === 'refresh') byId(current === 'files' ? 'files-refresh' : 'refresh').click();
      else { go('inbox'); inbox.highlight(e.key); }
    },
  });
  const skills = mountSkills(call);
  const learning = mountLearning(call);
  mountLayout();
  let folders: CompanyFolders | null = null; // the companies' folders as Heartwood reports them, drawn inside the settings list
  let lastRows: CompanyRow[] = [];
  const settings = mountSettings(call, () => {
    login.reset();
    go('login'); // still logged in: "Anuluj" comes back, the old session ends only when the new code is confirmed
  }, (next) => {
    folders = next;
    renderCompanies(lastRows);
  });

  /**
   * Sets what surrounds the screen: the sidebar and the inbox give way
   * to one panel (logo, reason, actions) when the tasks are out of reach.
   * Call: after the view or the current screen changed. Expects: nothing.
   * Output: none; the panel replaces the inbox, and the sidebar is gone
   * on the inbox and settings screens (the files screen keeps it).
   */
  function renderChrome(): void {
    const link = linkState(view);
    const lone = link.down && current === 'inbox'; // settings keeps the sidebar: it is the way out
    const bare = needsSetup(view) || lone;
    byId('sidebar').hidden = bare;
    byId('app').dataset.chrome = bare ? 'none' : 'full';
    const panel = link.down && current === 'inbox';
    byId('screen-nolink').hidden = !panel;
    const rows = companyRows(view.companies, view.company, view.licences, linkStatus(view));
    byId('nolink-text').textContent = link.choice && noCompanyReady(rows) ? NONE_READY_TEXT : link.message;
    byId('screen-inbox').hidden = current !== 'inbox' || panel;
    const banner = byId('blocked'); // the panel already says why work is stopped
    banner.hidden = !view.loggedIn || !view.blocked || (panel && link.message === view.blocked);
    renderCompanies(rows);
    const changing = view.loggedIn && view.workFolder !== ''; // login shown for another account: it can be cancelled
    for (const b of Array.from(document.querySelectorAll<HTMLElement>('.login-cancel'))) b.hidden = !changing;
    if (needsLicenceCheck(current === 'settings' || panel, view.companies, view.licences)) checkCompanies(false);
  }

  /**
   * Draws the company list in the settings screen and the no-link panel.
   * Call: from `renderChrome`. Expects: the rows of `companyRows`.
   * Output: none.
   */
  function renderCompanies(rows: CompanyRow[]): void {
    lastRows = rows;
    if (!byId('company-menu').hidden) fillCompanyMenu();
    renderCompanyList(byId('company-list'), rows, (firma) => void choose(firma), view.email, folders);
    renderCompanyList(byId('nolink-companies'), rows, (firma) => void choose(firma), view.email);
    const checking = Object.values(view.licences).some((l) => l.state === 'pending');
    byId<HTMLButtonElement>('company-refresh').disabled = checking;
    byId('company-refresh').textContent = checking ? 'Sprawdzam…' : 'Odśwież';
  }

  /**
   * Asks the background window to check the licences (cached unless forced).
   * Call: `checkCompanies(force)`. Expects: nothing.
   * Output: none; results arrive in the view.
   */
  function checkCompanies(force: boolean): void {
    call('company.status', { force }).catch((e) => setStatus(messageFor(e), 'error'));
  }

  /**
   * Keyboard shortcuts of the main window.
   * Call: from the window's `keydown`. Expects: any key event.
   * Output: none; ⌘/Ctrl+K opens the quick-jump palette, ⌘/Ctrl+1…9 and 0 open the sidebar items in order, ⌘/Ctrl+R
   * refreshes the open screen, `/` focuses the list search; nothing fires
   * while typing in a field, behind the login screen or with other modifiers.
   */
  function shortcut(e: KeyboardEvent): void {
    if (!view.loggedIn || needsSetup(view) || e.altKey || e.shiftKey) return;
    const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]') !== null;
    const command = e.metaKey || e.ctrlKey;
    if (command && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.open();
    } else if (command && /^[0-9]$/.test(e.key)) {
      const items = Array.from(document.querySelectorAll<HTMLElement>('#sidebar [data-section], #sidebar [data-go]')).filter((b) => !b.hidden);
      const target = items[e.key === '0' ? 9 : Number(e.key) - 1];
      if (target) { e.preventDefault(); target.click(); }
    } else if (command && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      byId(current === 'files' ? 'files-refresh' : 'refresh').click();
    } else if (!command && !typing && e.key === '/' && current === 'inbox') {
      e.preventDefault();
      byId('task-search').focus();
    }
  }

  /**
   * Fills and shows or hides the company menu of the header.
   * Call: `toggleCompanyMenu(open?)`. Expects: `lastRows` of the current view.
   * Output: none; every company of the person is an item (a company that
   * is not ready is disabled, its reason is the tooltip); the active one has a ✓.
   */
  function toggleCompanyMenu(open?: boolean): void {
    const menu = byId('company-menu');
    const show = open ?? menu.hidden;
    menu.hidden = !show;
    byId('company-chip').setAttribute('aria-expanded', String(show));
    if (!show) return;
    checkCompanies(false); // licences are checked on demand; the open menu is redrawn when they arrive
    fillCompanyMenu();
  }

  /**
   * Draws the items of the company menu from the last rows.
   * Call: `fillCompanyMenu()` when the menu opens and when the rows change. Output: none.
   */
  function fillCompanyMenu(): void {
    byId('company-menu').replaceChildren(...lastRows.map((r) => {
      const li = document.createElement('li');
      li.role = 'none';
      const b = document.createElement('button');
      b.type = 'button';
      b.role = 'menuitem';
      b.textContent = `${r.active ? '✓ ' : ''}${r.nazwa}`;
      b.disabled = !r.ready && !r.active;
      if (b.disabled) b.title = r.reason;
      b.addEventListener('click', () => {
        toggleCompanyMenu(false);
        if (!r.active) void choose(r.firma);
      });
      li.append(b);
      return li;
    }));
  }

  /**
   * Switches to a ready company.
   * Call: `await choose(firma)`. Expects: a company of the list.
   * Output: none; shows the outcome with the company's name (not its
   * identifier), the view follows.
   */
  async function choose(firma: string): Promise<void> {
    try {
      await confirmUnsent('company', (yes) => call('config.setCompany', { company: firma, yes }));
      const nazwa = lastRows.find((r) => r.firma === firma)?.nazwa ?? firma;
      setStatus(`Przełączono na firmę ${nazwa}.`, 'ok');
    } catch (e) {
      setStatus(messageFor(e), 'error');
    }
  }

  /**
   * Navigates to a screen; until setup is finished (logged in and a
   * work folder chosen) only the setup is reachable.
   * Call: `go(screen)`. Expects: any screen.
   * Output: none.
   */
  function go(screen: Screen): void {
    current = needsSetup(view) ? 'login' : screen;
    showOnly(current);
    if (current === 'files') files.show(view);
    else files.hide();
    if (current === 'skills') skills.show();
    else skills.hide();
    if (current === 'learning') learning.show();
    if (current === 'inbox') inbox.render(view);
    if (current === 'settings') {
      settings.showFolder(view.workFolder);
      settings.showSpaces(view.files, view.company);
      settings.load().catch((e) => setStatus(messageFor(e), 'error'));
    }
    if (current === 'login' && !view.loggedIn) {
      login.reset();
      showLogoutReason(view);
    } else if (current === 'login' && !view.workFolder) login.showFolder();
    login.setEmail(view.email);
    renderChrome();
  }

  /**
   * Applies a new view from the background window.
   * Call: on `INBOX_EVENT`. Expects: a view.
   * Output: none; leaves the inbox when the session ended; a new
   * logout reason is shown on the login screen.
   */
  function apply(next: InboxView): void {
    const prev = view;
    const loggedOut = view.loggedIn && !next.loggedIn;
    const newReason = next.blocked !== view.blocked;
    const otherCompany = next.company !== view.company;
    const restored = current === 'login' && leavesLogin(prev.loggedIn, next.loggedIn, next.workFolder !== '', login.step());
    view = next;
    login.setEmail(view.email);
    renderHeader(view);
    if (loggedOut) go('login');
    else if (restored) go('inbox');
    else if (current === 'login' && newReason) showLogoutReason(view);
    else if (current === 'inbox') inbox.render(view);
    else if (current === 'files') files.render(view);
    else if (current === 'learning' && otherCompany) learning.show();
    else if (current === 'settings') {
      settings.showFolder(view.workFolder);
      settings.showSpaces(view.files, view.company);
    }
    renderChrome();
  }

  const bus = tauriBus();
  await bus.listen(INBOX_EVENT, (p) => apply(p as InboxView));
  await bus.listen(SCREEN_EVENT, (p) => {
    const { screen, highlight } = p as { screen: Screen; highlight?: string | null };
    go(screen);
    if (highlight && current === 'inbox') inbox.highlight(highlight);
    if (highlight && current === 'files') files.highlight(highlight);
  });
  window.addEventListener('keydown', (e) => shortcut(e));
  byId('company-chip').addEventListener('click', () => toggleCompanyMenu());
  document.addEventListener('click', (e) => { // a click anywhere else closes the menu
    if (!(e.target as HTMLElement).closest('.company-switch')) toggleCompanyMenu(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleCompanyMenu(false); });
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-go]'))) {
    el.addEventListener('click', () => go(el.dataset.go as Screen));
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('#sidebar [data-section]'))) {
    el.addEventListener('click', () => {
      go('inbox');
      inbox.select(el.dataset.section as SectionId);
    });
  }
  // Coming back from Claude or the browser: show changes at once instead of waiting for the next poll.
  window.addEventListener('focus', () => {
    if (current === 'inbox') inbox.refresh();
    else if (current === 'learning') learning.refreshQuietly();
  });
  for (const b of Array.from(document.querySelectorAll<HTMLElement>('.login-cancel'))) b.addEventListener('click', () => go('inbox'));
  byId('company-refresh').addEventListener('click', () => checkCompanies(true));
  byId('nolink-retry').addEventListener('click', () => {
    checkCompanies(true);
    setStatus('Sprawdzam połączenie…');
    call('inbox.refresh', {}).then((next) => { setStatus(''); apply(next as InboxView); }).catch((e) => setStatus(messageFor(e), 'error'));
  });
  byId('nolink-settings').addEventListener('click', () => go('settings'));
  byId('logout').addEventListener('click', () => void confirmUnsent('logout', (yes) => call('session.logout', { yes })).catch((e) => setStatus(messageFor(e), 'error')));
  renderHeader(view);
  go(view.loggedIn ? 'inbox' : 'login');
}

installErrorLog('main');
main().catch((e) => {
  reportError('main.start', e);
  setStatus(messageFor(e), 'error');
});
