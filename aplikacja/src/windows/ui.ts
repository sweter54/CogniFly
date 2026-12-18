// Helpers shared by the visible windows (settings, login, inbox, files):
// typed rpc calls, Polish messages for error codes and DOM utilities.
// Text from the network is always set via `textContent`.
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { licenceMessage } from '../logic/access.js';
import { ACTION_ICONS, type IconName } from '../logic/action-icons.js';
import { fileErrorText, splitLabel } from '../logic/files-view.js';
import { onRender, requestHighlight, type Highlight } from '../logic/highlight.js';
import { rpcClient, RpcError } from '../logic/rpc.js';
import { NAME_CHARS, shortName, shortPath } from '../logic/text.js';
import type { Method, Methods } from './protocol.js';
import { currentLabel, tauriBus } from './tauri-bus.js';

/** Typed call into the background window. */
export type Call = <M extends Method>(method: M, params: Methods[M]['params'], waitMs?: number) => Promise<Methods[M]['result']>;

/**
 * Connects the current window to the background window.
 *
 * Call: `const call = await connect()` at window start.
 * Expects: a UI window with event permissions.
 * Output: a typed `call(method, params)` function.
 */
export async function connect(): Promise<Call> {
  const raw = await rpcClient(tauriBus(), currentLabel());
  return ((method, params, waitMs) => raw(method, params, waitMs)) as Call;
}

/** Polish messages for stable error codes. */
const MESSAGES: Record<string, string> = {
  NETWORK: 'Brak połączenia z serwerem. Spróbuj ponownie za chwilę.',
  LOGIN_REQUIRED: 'Zaloguj się ponownie.',
  BAD_EMAIL: 'Podaj poprawny adres e-mail.',
  WRONG_CODE: 'Kod jest nieprawidłowy. Użyj kodu z najnowszego maila.',
  CODE_EXPIRED: 'Kod wygasł. Kliknij „Wyślij nowy kod”.',
  SESSION_EXPIRED: 'Logowanie wygasło (kod jest ważny ok. 3 minuty). Kliknij „Wyślij nowy kod”.',
  BAD_TITLE: 'Tytuł sesji jest nieprawidłowy.',
  NO_PENDING_LOGIN: 'Najpierw wyślij kod na e-mail.',
  UNEXPECTED_CHALLENGE: 'Logowanie nie powiodło się. Spróbuj ponownie od wpisania adresu e-mail.',
  NO_ACCOUNT: 'Ten adres nie ma aktywnego konta w CogniFly. Sprawdź adres albo poproś administratora firmy o dodanie Cię.',
  BRAK_DOSTEPU: 'Brak dostępu do tej firmy lub zadania.',
  NIE_ZNALEZIONO: 'Nie znaleziono zadania.',
  ZLY_STAN: 'Niedozwolona zmiana stanu.',
  BAD_THREAD: 'Nieprawidłowy wątek Claude.',
  TooManyRequestsException: 'Za dużo prób. Odczekaj kilka minut.',
  LimitExceededException: 'Za dużo prób. Odczekaj kilka minut.',
  TIMEOUT: 'Aplikacja nie odpowiada. Jeśli to była zmiana, odśwież listę, zanim spróbujesz ponownie: mogła się udać.',
  TRANSPORT: 'Okno nie połączyło się z aplikacją w tle. Zamknij i otwórz CogniFly ponownie.',
  BAD_REQUEST: 'Aplikacja nie zrozumiała tej czynności. Odśwież listę i spróbuj ponownie.',
  BAD_RESPONSE: 'Odpowiedź serwera jest nieczytelna. Spróbuj ponownie za chwilę.',
  IDENTITY_OFF: 'Aplikacja nie zna adresu Platformy. Zainstaluj aktualną wersję CogniFly.',
  VAULT_ERROR: 'Brak dostępu do Pęku kluczy.',
  VAULT_UNAVAILABLE: 'Pęk kluczy jest niedostępny.',
  CLAUDE_NOT_FOUND: 'Nie znaleziono aplikacji Claude. Zainstaluj Claude na Maca i spróbuj ponownie.',
  BAD_TASK_ID: 'Nieprawidłowy identyfikator zadania.',
  BAD_AGENT: 'Nieprawidłowa nazwa agenta.',
  BAD_COMPANY: 'Nie należysz do tej firmy.',
  NO_WORK_FOLDER: 'Najpierw wybierz folder pracy.',
  UNSENT_FILES: 'Masz niewysłane zmiany w plikach firmy. Po tej czynności zostaną w folderze i nie zostaną wysłane, dopóki Heartwood nie zsynchronizuje go znowu. Wyślij je na ekranie Pliki albo powtórz czynność w ciągu 15 s, by kontynuować mimo to.',
  DAEMON_OLD: 'Ta wersja Heartwood jest za stara do tej czynności. Zainstaluj nowszą paczkę (.pkg) od administratora firmy.',
  BAD_FOLDER: 'Tego folderu nie można użyć. Wybierz folder na tym Macu (pełna ścieżka).',
  BLOCKED: 'Praca w CogniFly jest wstrzymana — zobacz komunikat na górze.',
  BRAK_LICENCJI: licenceMessage('BRAK_LICENCJI'),
  LICENCJA_WYGASLA: licenceMessage('LICENCJA_WYGASLA'),
};

/**
 * Polish message for an error.
 *
 * Call: `messageFor(e)` in catch blocks.
 * Expects: anything thrown by `call`.
 * Output: the Polish text sent with a refusal (CDC refusals carry the
 * shared dictionary text, `komunikat`); else a user-facing sentence
 * for the code; unknown codes get a generic text with the code
 * (codes never contain user data).
 */
export function messageFor(e: unknown): string {
  if (e instanceof RpcError && e.detail) return e.detail;
  const code = e instanceof RpcError ? e.code : 'UNEXPECTED';
  const http = /^HTTP_(\d{3})$/.exec(code);
  if (http && !MESSAGES[code]) return `Serwer odpowiedział błędem ${http[1]}. Spróbuj ponownie za chwilę.`;
  if (code === 'UNEXPECTED') return 'Coś poszło nie tak. Spróbuj ponownie; jeśli się powtarza, daj znać administratorowi.';
  return MESSAGES[code] ?? `Coś poszło nie tak (${code}).`;
}

/** How long a refused step may be repeated to confirm it (ms). */
const UNSENT_CONFIRM_MS = 15_000;

/** Steps refused for unsent files and until when a repeat confirms them. */
const unsentArmed = new Map<string, number>();

/**
 * Runs a step that would leave unsent file changes behind; the same step
 * repeated shortly after an `UNSENT_FILES` refusal confirms it.
 *
 * Call: `await confirmUnsent('logout', (yes) => call('session.logout', { yes }))`.
 * Expects: a key naming the step and a call taking the confirmation.
 * Output: the call's result; `yes` is true only for a repeat within
 * `UNSENT_CONFIRM_MS` of a refusal. The refusal is rethrown (show it
 * with `messageFor`).
 */
export async function confirmUnsent<T>(key: string, run: (yes: boolean) => Promise<T>): Promise<T> {
  const yes = (unsentArmed.get(key) ?? 0) > Date.now();
  unsentArmed.delete(key);
  try {
    return await run(yes);
  } catch (e) {
    if (!yes && e instanceof RpcError && e.code === 'UNSENT_FILES') unsentArmed.set(key, Date.now() + UNSENT_CONFIRM_MS);
    throw e;
  }
}

/**
 * Finds a required element by id.
 *
 * Call: `byId<HTMLFormElement>('form')`.
 * Expects: the element to exist in the page.
 * Output: the element.
 * Throws: `Error` when missing (a page/script mismatch).
 */
export function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

/** How long a routine message (info, ok) stays; an error stays until replaced. */
const STATUS_MS = 5000;
/** Timer that clears the current routine message. */
let statusTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Marks a sidebar item as the open one, for the eye and for screen readers.
 *
 * Call: `markCurrent(item, item.dataset.go === screen)`.
 * Expects: a `.nav-item`.
 * Output: none; `data-active` drives the look, `aria-current="page"` is set
 * on the open item and removed from the others.
 */
export function markCurrent(item: HTMLElement, current: boolean): void {
  item.dataset.active = String(current);
  if (current) item.setAttribute('aria-current', 'page');
  else item.removeAttribute('aria-current');
}

/**
 * Shows a status line.
 *
 * Call: `setStatus(text, 'error')`; empty text clears it.
 * Expects: a `#status` element in the page.
 * Output: none; text set via `textContent`, kind via `data-kind`. Outside
 * the login screen an info or ok message disappears after a few seconds
 * (it is a toast, not a permanent line over the card); an error stays.
 */
export function setStatus(text: string, kind: 'info' | 'error' | 'ok' = 'info'): void {
  const el = byId('status');
  el.textContent = text;
  el.dataset.kind = kind;
  clearTimeout(statusTimer);
  if (text === '' || kind === 'error' || document.body.dataset.screen === 'login') return;
  statusTimer = setTimeout(() => { if (el.textContent === text) el.textContent = ''; }, STATUS_MS);
}

/**
 * Disables or enables all buttons and inputs of a form while busy.
 *
 * Call: `setBusy(form, true)` before a call, `false` after.
 * Expects: a form element.
 * Output: none.
 */
export function setBusy(form: HTMLFormElement, busy: boolean): void {
  for (const el of Array.from(form.elements)) (el as HTMLButtonElement).disabled = busy;
}

/**
 * Reads a form's text fields.
 *
 * Call: `formValues(form)`.
 * Expects: inputs with `name` attributes, NOT disabled (FormData
 * omits disabled fields) — read values before `setBusy(form, true)`.
 * Output: name → string value.
 */
export function formValues(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries(Array.from(new FormData(form), ([k, v]) => [k, String(v)]));
}

/**
 * Hides the current window.
 *
 * Call: `await hideSelf()`.
 * Expects: `core:window:allow-hide`.
 * Output: none.
 */
export async function hideSelf(): Promise<void> {
  await getCurrentWebviewWindow().hide();
}

/** How long to wait for the user in a system file dialog. */
export const PICKER_WAIT_MS = 10 * 60_000;
/** How long to wait for a slow Heartwood command (up to 120 s). */
export const DAEMON_WAIT_MS = 130_000;

/**
 * Asks the background window to show the folder picker.
 *
 * Call: `await pickFolder(call, currentPath)`.
 * Expects: a connected `call`; `currentPath` may be `''`.
 * Output: the chosen path, or `null` when cancelled. Waits up to
 * 10 minutes for the user.
 * Throws: `RpcError` (e.g. `BAD_FOLDER`).
 */
export async function pickFolder(call: Call, currentPath: string): Promise<string | null> {
  const { path } = await call('config.pickFolder', { current: currentPath }, PICKER_WAIT_MS);
  return path;
}

/** Buttons that show a question and wait for a second click. */
const primed = new WeakMap<HTMLButtonElement, { label: string; timer: ReturnType<typeof setTimeout> }>();

/**
 * Shows a question on a button for 5 s.
 *
 * Call: `prime(button, 'Na pewno…?')`; check with `takePrimed`.
 * Expects: a visible button.
 * Output: none; the label comes back after 5 s.
 */
export function prime(button: HTMLButtonElement, question: string): void {
  const node = labelNode(button);
  const label = primed.get(button)?.label ?? node.textContent ?? '';
  clearTimeout(primed.get(button)?.timer);
  node.textContent = question;
  primed.set(button, { label, timer: setTimeout(() => takePrimed(button), 5_000) });
}

/**
 * Ends a question shown by `prime`.
 *
 * Call: `takePrimed(button)` on the next click.
 * Expects: any button.
 * Output: true when the question was still shown (the click
 * confirms it); the label is restored either way.
 */
export function takePrimed(button: HTMLButtonElement): boolean {
  const p = primed.get(button);
  if (!p) return false;
  clearTimeout(p.timer);
  primed.delete(button);
  labelNode(button).textContent = p.label;
  return true;
}

/**
 * The element that holds a button's text: its `.label` child when it has
 * an icon, else the button itself.
 *
 * Call: `labelNode(button)`. Output: the element.
 */
function labelNode(button: HTMLButtonElement): HTMLElement {
  return button.querySelector<HTMLElement>('.label') ?? button;
}

/**
 * Makes a button ask for a second click before a final action.
 *
 * Call: `armed(button, 'Na pewno…?', action)`.
 * Expects: a visible button.
 * Output: none; the first click shows the question for 5 s, a
 * second click in that time runs the action.
 */
export function armed(button: HTMLButtonElement, question: string, action: () => Promise<void>): void {
  button.addEventListener('click', () => {
    if (takePrimed(button)) void action();
    else prime(button, question);
  });
}

/** Status line text with its kind. */
export type Said = { text: string; kind: 'info' | 'ok' | 'error' };

/**
 * Builds an element with text.
 *
 * Call: `el('span', text, 'muted')`.
 * Expects: a tag name; text is data (set via `textContent`).
 * Output: the element.
 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, cls?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

/**
 * Builds a line icon.
 *
 * Call: `icon('przekaz')`.
 * Expects: a name of `ACTION_ICONS`.
 * Output: an `<svg>` of 24x24 paths drawn with `currentColor`
 * (hidden from screen readers; the button carries the name).
 */
export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon-svg');
  for (const d of ACTION_ICONS[name]) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** Longest path put into the page; CSS cuts it further to fit. */
export const PATH_CHARS = 80;
/** Left-to-right mark: keeps a path's order in a `.path` (rtl) box. */
const LRM = '‎';

/**
 * Replaces the home folder at the start of a path with `~`.
 *
 * Call: `homeShort('/Users/ola/Pliki')` gives `~/Pliki`.
 * Expects: any path.
 * Output: the path with `/Users/<name>` or `/home/<name>` as `~`;
 * other paths unchanged (the full path stays in the tooltip).
 */
export function homeShort(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

/**
 * Shows a path on one line with its end (the name) visible.
 *
 * Call: `setPath(node, path)`; `''` clears it.
 * Expects: any element; it gets class `path` (one line, cut at
 * the start by CSS when the box is narrower).
 * Output: none; the text is `shortPath(path, maxChars)` and the
 * full path goes to the `title` tooltip.
 */
export function setPath(node: HTMLElement, path: string, maxChars = PATH_CHARS): void {
  node.textContent = path ? `${LRM}${shortPath(homeShort(path), maxChars)}${LRM}` : '';
  node.title = path;
  node.classList.add('path');
}

/**
 * Builds an element showing a path (see `setPath`).
 *
 * Call: `pathEl('strong', row.label)`.
 * Expects: a tag name, a path (data) and optional extra classes.
 * Output: the element with class `path` and the tooltip.
 */
export function pathEl<K extends keyof HTMLElementTagNameMap>(tag: K, path: string, cls?: string): HTMLElementTagNameMap[K] {
  const node = el(tag, '', cls);
  setPath(node, path);
  return node;
}

/**
 * Builds the cell that names a file: the name first, its folder below.
 *
 * Call: `fileCell('w1/Oferty/umowa.docx')`.
 * Expects: a file label (data from the daemon: shown via `textContent`).
 * Output: `<span class="file">` with the name (cut in the middle past 50
 * characters, the extension kept), the
 * folder and a note such as "cały folder" in a muted line; the full
 * label is the tooltip.
 */
export function fileCell(label: string): HTMLSpanElement {
  const { name, dir, note } = splitLabel(label);
  const cell = el('span', '', 'file');
  cell.title = label;
  cell.append(el('strong', shortName(name, NAME_CHARS), 'file-name'));
  const where = [dir, note].filter((t) => t !== '').join(' · ');
  if (where) cell.append(el('span', where, 'file-dir'));
  return cell;
}

/**
 * Builds the toggle of a folder or space in a file tree.
 *
 * Call: `treeToggle('Oferty/', isClosed, () => flip())`.
 * Expects: the name to show (already shortened) and whether the node is closed.
 * Output: a button with a ▸/▾ caret and the name; `aria-expanded` says whether
 * it is open.
 */
export function treeToggle(name: string, isClosed: boolean, onClick: () => void): HTMLButtonElement {
  const toggle = el('button', '', 'node-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(!isClosed));
  toggle.append(el('span', isClosed ? '▸' : '▾', 'caret'), el('strong', name, 'file-name'));
  toggle.addEventListener('click', onClick);
  return toggle;
}

/**
 * Builds one row of a file list in the shared layout.
 *
 * Call: `fileRow(fileCell(label), ['2 kopie', 'michal · wczoraj'], [downloadButton])`.
 * Expects: the node that names the item, muted facts (text or nodes)
 * for the line below it, the action buttons, and optional extra
 * nodes that take the full width (a version list).
 * Output: the `<li class="file-row">`: the name at the left, the actions
 * in one group at the right of the first line, the facts below.
 */
export function fileRow(name: Node, meta: (Node | string)[] = [], actions: Node[] = [], extra: Node[] = []): HTMLLIElement {
  const li = row(name);
  li.className = 'file-row';
  if (actions.length) {
    const group = el('span', '', 'row-actions');
    group.append(...actions);
    li.append(group);
  }
  if (meta.length) {
    const facts = el('span', '', 'file-meta');
    facts.append(...meta.map((m) => (typeof m === 'string' ? el('span', m) : m)));
    li.append(facts);
  }
  li.append(...extra);
  return li;
}

/**
 * Builds a button that is not a form submit.
 *
 * Call: `button('Zwolnij', 'secondary')`.
 * Expects: the label and optional classes.
 * Output: the `<button type="button">`.
 */
export function button(label: string, cls?: string): HTMLButtonElement {
  const b = el('button', label, cls);
  b.type = 'button';
  return b;
}

/**
 * Copies a text to the clipboard and says so.
 *
 * Call: `copyText('/cognifly:naucz-przyjmij 3', 'polecenie')`.
 * Expects: the text and what it is, for the message ("Skopiowano polecenie.").
 * Output: none; the status line shows the outcome (a refusal asks for a manual copy).
 */
export function copyText(text: string, what: string): void {
  navigator.clipboard.writeText(text)
    .then(() => setStatus(`Skopiowano ${what}.`, 'ok'))
    .catch(() => setStatus('Nie udało się skopiować. Zaznacz tekst i skopiuj ręcznie.', 'error'));
}

/**
 * Builds one list row from its parts.
 *
 * Call: `row(el('strong', path), el('span', note))`.
 * Expects: nodes in display order.
 * Output: the `<li>`.
 */
export function row(...parts: Node[]): HTMLLIElement {
  const li = document.createElement('li');
  li.append(...parts);
  return li;
}

/**
 * Runs a file action from a button and shows its outcome.
 *
 * Call: `await runFileAction(button, action)`.
 * Expects: an action resolving to the text to show.
 * Output: none; the button is disabled meanwhile; errors become
 * `hwMessage` texts.
 */
export async function runFileAction(b: HTMLButtonElement, action: () => Promise<Said>): Promise<void> {
  b.disabled = true;
  try {
    const said = await action();
    setStatus(said.text, said.kind);
  } catch (e) {
    setStatus(fileErrorText(e), 'error');
  } finally {
    b.disabled = false;
  }
}

/** Flashes one list element picked by id (see `flasher`). */
export interface Flasher {
  /** Starts a highlight; `true` when the element is shown already. */
  request(id: string): boolean;
  /** Re-applies the highlight; call after every redraw of the list. */
  apply(): void;
}

/**
 * Highlights an element of a list that is redrawn often.
 *
 * Call: `const f = flasher(find, '.task.flash')` once per list;
 * `f.request(id)` to start, `f.apply()` after every redraw.
 * Expects: `find(id)` returning the element showing `id` now, and
 * a selector of the flashing elements of this list.
 * Output: the handle; timing follows `onRender` (waits up to 15 s
 * for the element, flashes 5 s; redraws keep the flash).
 */
export function flasher(find: (id: string) => HTMLElement | undefined, flashing: string): Flasher {
  let pending: Highlight | null = null;
  let endTimer: ReturnType<typeof setTimeout> | undefined;
  const end = () => {
    const id = pending?.id;
    pending = onRender(pending, false, Date.now()).next;
    if (id && !pending) find(id)?.classList.remove('flash');
  };
  const apply = () => {
    const node = pending ? find(pending.id) : undefined;
    const { next, flash } = onRender(pending, node !== undefined, Date.now());
    pending = next;
    if (!node || flash === 'none') return;
    node.classList.add('flash');
    if (flash !== 'start') return;
    startFlash(node);
    clearTimeout(endTimer);
    endTimer = setTimeout(end, (next?.until ?? Date.now()) - Date.now());
  };
  return {
    request(id) {
      for (const node of Array.from(document.querySelectorAll(flashing))) node.classList.remove('flash');
      pending = requestHighlight(id, Date.now());
      apply();
      return pending?.until !== undefined;
    },
    apply,
  };
}

/**
 * Brings a just highlighted element to the user's eye.
 *
 * Call: `startFlash(node)` when a flash starts.
 * Expects: an element in the page.
 * Output: none; it scrolls into view and gets focus, unless a
 * field has focus (typing is not interrupted).
 */
function startFlash(node: HTMLElement): void {
  node.tabIndex = -1;
  if (!document.activeElement?.matches('input, textarea, select')) node.focus({ preventScroll: true });
  node.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/** Delay before the spinner shows: a read that finishes at once does not flash it. */
const LOADER_DELAY_MS = 250;

/** How long a spinner that was asked for by a click stays at least, so the click visibly did something. */
const LOADER_MIN_MS = 500;

/**
 * Blocks a component with a centred spinner while it loads.
 *
 * Call: `const done = startLoading(byId('screen-skills'), 'Wczytuję skille i agentów…')`, then `done()` when the read ends (also on failure).
 * `now` (a click on Odśwież): the spinner shows at once and stays at least `LOADER_MIN_MS`.
 * Expects: a component whose box may be covered (it gets `position: relative` from `.is-loading`).
 * Output: after `LOADER_DELAY_MS` a `.loader` overlay (ring and label) covers the component and its content is `inert`
 * (no clicks, no focus); `done()` removes both. Calling `done()` twice, or before the delay, is safe.
 */
export function startLoading(target: HTMLElement, label = 'Wczytuję…', now = false): () => void {
  const shownAt = Date.now();
  let box: HTMLElement | null = null;
  const show = (): void => {
    target.classList.add('is-loading');
    target.setAttribute('aria-busy', 'true');
    for (const child of Array.from(target.children)) (child as HTMLElement).inert = true;
    box = document.createElement('div');
    box.className = 'loader';
    box.setAttribute('role', 'status');
    const ring = document.createElement('span');
    ring.className = 'spinner';
    ring.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = label;
    box.append(ring, text);
    target.append(box);
  };
  const timer = now ? undefined : setTimeout(show, LOADER_DELAY_MS);
  if (now) show();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    const hide = (): void => {
      box?.remove(); // only this call's spinner: a newer read may already show its own
      if (target.querySelector(':scope > .loader')) return;
      target.classList.remove('is-loading');
      target.removeAttribute('aria-busy');
      for (const child of Array.from(target.children)) (child as HTMLElement).inert = false;
    };
    const left = now ? LOADER_MIN_MS - (Date.now() - shownAt) : 0;
    if (left > 0) setTimeout(hide, left); else hide();
  };
}
