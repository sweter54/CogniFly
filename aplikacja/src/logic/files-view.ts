// What the "Pliki" screen and the task file buttons show: pure view
// model built from the files part of the view. Paths, names and
// reasons from the daemon are data; the UI sets them via textContent.
import { TASK_ID_PATTERN } from '@cognifly/wspolne/api';
import type { Task } from '@cognifly/wspolne/api';
import {
  hwMessage, inSpaceFolder, type FilesView, type HwBrowse, type HwBrowseEntry, type HwConflict, type HwEntryState, type HwInfo, type HwIssue,
  type HwSkipped, type HwState, type HwStatus, type HwVersion, type HwWorkFiles, type HwWorkLock, type HwWorkVersion, unsentPerSpace, workIdFor,
} from './heartwood.js';
import { reasonText } from './access.js';
import { RpcError } from './rpc.js';
import { plural } from './text.js';

/** One selected space as a row of the screen. */
export interface SpaceRow {
  /** Space id (also what `files.unselect` takes). */
  label: string;
  folder: string;
  /** The local copy has every change the server has. */
  synced: boolean;
  unsent: number;
  /** `local/server` sequence numbers of the space (for the advanced list); absent when not known. */
  seq?: string;
}

/** Everything the "Pliki" screen draws. */
export interface FilesModel {
  /** Why files do not work fully now, or `null`. */
  banner: string | null;
  /** A status is known (the lists and actions make sense). */
  ready: boolean;
  spaces: SpaceRow[];
  /** New local files the daemon does not send ("Nieśledzone"). */
  untracked: UntrackedRow[];
  conflicts: ConflictRow[];
  skipped: HwSkipped[];
  issues: HwIssue[];
  /** Changes the daemon has not sent yet, with the reason each waits. */
  waiting: WaitingRow[];
  /** First download of the files while it runs, else `null`. */
  download: { done: number; total: number } | null;
}

/** One untracked file of "Nieśledzone". */
export interface UntrackedRow {
  /** Absolute local path (what `files.adopt` takes). */
  path: string;
  /** Path inside its space (what the tree groups by). */
  relPath: string;
  /** `<ws>/<path>` for humans. */
  label: string;
  reasonText: string;
  space: string;
}

/** One change waiting to be sent ("Czeka na wysłanie"). */
export interface WaitingRow {
  space: string;
  /** Path inside the space (what `files.send` takes). */
  path: string;
  /** File name and the folder it is in (`''` at the root of the space). */
  name: string;
  dir: string;
  /** Why it waits, in Polish. */
  reason: string;
  /** The file is open in a program now. */
  open: boolean;
}

/** One copy of a conflicting file. */
export interface CopyRow { copyPath: string; when: string }

/** One conflicting file of "Konflikty" (its conflicts grouped). */
export interface ConflictRow {
  /** `<ws>/<path>` for humans. */
  label: string;
  space: string;
  path: string;
  /** Newest copy on disk, `''` when none is left. */
  copyPath: string;
  message: string;
  when: string;
  /** Number of conflicts of the file. */
  count: number;
  /** E.g. "2 kopie". */
  countText: string;
  /** Copies on disk, newest first. */
  copies: CopyRow[];
}

/** Suffix of a folder lock: every file inside is locked. */
const FOLDER_LOCK = '/ — cały folder (wszystkie pliki w środku)';

/** One lock row of "Pliki zadania". */
export interface LockRow {
  /** `<ws>/<path>`, or `<ws>/<path>/ — cały folder` for a folder lock. */
  label: string;
  who: string;
  when: string;
  space: string;
  path: string;
  /** The lock covers a whole folder. */
  folder: boolean;
}

/** One changed file of "Pliki zadania" (its versions grouped). */
export interface ChangeRow {
  label: string;
  latestSeq: number;
  /** Newest version that has content (not a delete); `null` if none. */
  downloadSeq: number | null;
  /** Number of versions the task saved for this file. */
  count: number;
  /** Kind of the newest version in Polish. */
  kindText: string;
  who: string;
  when: string;
  space: string;
  path: string;
  /** Versions of the file, newest first. */
  versions: HwWorkVersion[];
}

/** What the "Pliki zadania" section under a task draws. */
export interface TaskFilesModel {
  /** Lock and release actions are offered (the writer only). */
  canEdit: boolean;
  locks: LockRow[];
  changes: ChangeRow[];
  /** Note about locks in topics the user cannot read, or `null`. */
  hiddenNote: string | null;
  closed: boolean;
}

/** An action offered at a browsed entry. */
export type TreeAction = 'lock' | 'requestRelease' | 'history' | 'open';

/** One entry of the space browser. */
export interface TreeRow {
  name: string;
  path: string;
  folder: boolean;
  stateText: string;
  /** Someone holds a lock on it (shown by "Tylko zablokowane"). */
  locked: boolean;
  /** The CogniFly task holding the lock, or `null`. */
  taskLink: { taskId: string; title: string } | null;
  actions: TreeAction[];
}

/** What the space browser draws for one folder level. */
export interface TreeModel {
  rows: TreeRow[];
  /** "Otwórz w Finderze" makes sense (the folder is local). */
  canOpenFolder: boolean;
}

/** A task the browser can link a lock to. */
export interface TaskRef { id: string; workId: string; title: string }

/** One step of the folder path above the browser. */
export interface Crumb { label: string; folder: string }

/** Service states that are not `running`, with their banner code (`hwMessage`). */
const STATE_CODES: Partial<Record<HwState, string>> = {
  no_service: 'NO_SERVICE', not_served: 'NOT_SERVED', not_installed: 'NOT_INSTALLED', no_folder: 'NO_FOLDER',
};

/** Banner when the daemon works but cannot reach the server. */
const OFFLINE = 'Brak połączenia z serwerem plików — zmiany czekają.';

/** Polish names of version kinds. */
const KIND_NAMES: Record<HwVersion['kind'], string> = {
  put: 'zapis', restore: 'przywrócenie', move: 'przeniesienie', delete: 'usunięcie',
};

/** Polish names of the newest change of a file. */
const CHANGE_NAMES: Record<HwVersion['kind'], string> = { ...KIND_NAMES, put: 'zmiana' };

/** Polish texts of entry states (`locked` adds the writer). */
const STATE_TEXTS: Record<HwEntryState, string> = {
  free: 'wolny', writable: 'moje zadanie', locked: 'zablokowany', local_changed: 'czeka na wysłanie', conflict: 'konflikt',
  untracked: 'nieśledzony',
};

/** Shown after "zablokowany —" when the work has no writer. */
const NO_WRITER = 'nikt nie pisze';

/** Prefix of work ids that are CogniFly tasks. */
const TASK_WORK_PREFIX = 'cdc:';

/**
 * Builds the model of the "Pliki" screen.
 *
 * Call: `filesViewModel(view.files)` on every view change.
 * Expects: the files part of the view.
 * Output: banner, rows and lists; lists are empty without a status.
 */
export function filesViewModel(files: FilesView): FilesModel {
  const s = files.status;
  const unsent = s ? unsentPerSpace(s) : new Map<string, number>();
  return {
    banner: bannerText(files.info, s !== null, s?.connected ?? false, s?.paused ?? null, files.statusError),
    ready: s !== null,
    spaces: (s?.spaces ?? []).map((sp) => ({
      label: sp.space, folder: sp.folder, synced: sp.serverSeq === null || sp.lastSeq === sp.serverSeq, unsent: unsent.get(sp.space) ?? sp.unsent,
      seq: `${sp.lastSeq}/${sp.serverSeq ?? '—'}`,
    })),
    untracked: untrackedRows(s),
    conflicts: conflictRows(s),
    skipped: s?.skipped ?? [],
    issues: s?.issues ?? [],
    waiting: waitingRows(s),
    download: s?.download?.active && s.download.filesTotal > 0 ? { done: s.download.filesDone, total: s.download.filesTotal } : null,
  };
}

/** What a change was, for the reason text. */
const OP_TEXT: Record<string, string> = { put: 'zmieniony', delete: 'usunięty', move: 'przeniesiony' };

/**
 * Rows of "Czeka na wysłanie".
 *
 * Call: `waitingRows(status)`.
 * Expects: the last status or `null`.
 * Output: one row per file of the daemon's `unsent` list, files open
 * in a program (`editing`) marked and first; the reason says whether
 * the file is open now or was changed and not sent.
 */
export function waitingRows(s: HwStatus | null): WaitingRow[] {
  if (!s) return [];
  const isOpen = (u: { space: string; path: string }): boolean => s.editing.some((e) => e.path === u.path && (e.space === '' || e.space === u.space));
  const out = s.unsent.map((u): WaitingRow => {
    const open = isOpen(u);
    const cut = u.path.lastIndexOf('/');
    return {
      space: u.space, path: u.path, name: cut < 0 ? u.path : u.path.slice(cut + 1), dir: cut < 0 ? '' : u.path.slice(0, cut), open,
      reason: open ? 'otwarty w programie — Heartwood poczeka, aż go zapiszesz' : `${OP_TEXT[u.op] ?? 'zmieniony'}, jeszcze nie wysłany`,
    };
  });
  return [...out.filter((r) => r.open), ...out.filter((r) => !r.open)];
}

/** State of the status strip of the "Pliki" screen. */
export interface SyncSummary { state: 'ok' | 'busy' | 'off'; text: string }

/**
 * One sentence on whether files work and are in sync.
 *
 * Call: `syncSummary(filesViewModel(files))`.
 * Expects: the model of the files screen.
 * Output: in order of priority: the reason files do not work (`off`),
 * "Uruchamianie plików…" while there is no status, "Pobieranie plików: X z Y" during the first download, "Do wysłania: N" (sum of
 * unsent changes of all spaces, also edits held back while a file is open), "Pobieranie zmian…" when a space is behind
 * the server, else "Połączono, wszystko zsynchronizowane" (`ok`).
 */
export function syncSummary(m: FilesModel): SyncSummary {
  if (m.banner !== null) return { state: 'off', text: m.banner };
  if (!m.ready) return { state: 'busy', text: 'Uruchamianie plików…' };
  if (m.download) return { state: 'busy', text: `Pobieranie plików: ${m.download.done} z ${m.download.total}` };
  const unsent = m.spaces.reduce((sum, s) => sum + s.unsent, 0);
  if (unsent > 0) return { state: 'busy', text: `Do wysłania: ${unsent}` };
  if (m.spaces.some((s) => !s.synced)) return { state: 'busy', text: 'Pobieranie zmian…' };
  return { state: 'ok', text: 'Połączono, wszystko zsynchronizowane' };
}

/**
 * Command that attaches an existing folder to the Heartwood service.
 *
 * Call: `attachCommand('/Users/m/Heartwood/pilot', 'pilot')`.
 * Expects: the company folder and the company id.
 * Output: `heartwood attach "<folder>" --org <company>`; `"`, `\\`, `$` and
 * a backtick in the folder are escaped so the line pastes safely into a shell.
 */
export function attachCommand(folder: string, company: string): string {
  return `heartwood attach "${folder.replace(/[\\"$`]/g, '\\$&')}" --org ${company}`;
}

/**
 * Banner text for the service state and connection.
 *
 * Call: `bannerText(info, hasStatus, connected, paused, statusError?)`.
 * Expects: service info; whether a status is known and online; the
 * reason the daemon paused its sync (`null` = not paused); the code
 * of why a running daemon gave no status.
 * Output: `null` before a folder is known; the state's `hwMessage` (for a
 * missing folder with the `heartwood init --org <company>` command); the
 * status error's text ("no answer" by default) for a running daemon
 * without status; the paused or offline text, or `null`.
 */
function bannerText(info: HwInfo, hasStatus: boolean, connected: boolean, paused: string | null, statusError?: string): string | null {
  if (info.root === '') return null;
  const code = STATE_CODES[info.state];
  if (code === 'NO_FOLDER') return `${hwMessage(code)} Utwórz go poleceniem: heartwood init --org ${info.company}`;
  if (code === 'NOT_SERVED') return `${hwMessage(code)} ${attachCommand(info.root, info.company)}`;
  if (code) return hwMessage(code);
  if (!hasStatus) return hwMessage(statusError ?? 'TIMEOUT');
  if (paused !== null) return `Synchronizacja wstrzymana: ${reasonText(paused)}`;
  return connected ? null : OFFLINE;
}

/**
 * Rows of "Nieśledzone".
 *
 * Call: `untrackedRows(view.files.status)`.
 * Expects: the last status or `null`.
 * Output: one row per untracked file with its absolute local path
 * (space folder + path); rows of spaces missing from `spaces[]`
 * are skipped, as they cannot be moved from here.
 */
export function untrackedRows(s: HwStatus | null): UntrackedRow[] {
  if (!s) return [];
  const folders = new Map(s.spaces.map((sp) => [sp.space, sp.folder]));
  return s.untracked.flatMap((u) => {
    const folder = folders.get(u.space);
    if (folder === undefined) return [];
    return [{ path: inSpaceFolder(folder, u.path), relPath: u.path, label: spacePath(u.space, u.path), reasonText: u.reasonText, space: u.space }];
  });
}

/**
 * Rows of "Konflikty".
 *
 * Call: `conflictRows(view.files.status)`.
 * Expects: the last status or `null` (the daemon sends one
 * conflict row per file).
 * Output: one row per file with its count and copies.
 */
export function conflictRows(s: HwStatus | null): ConflictRow[] {
  return (s?.conflicts ?? []).map((c: HwConflict) => ({
    label: spacePath(c.space, c.path), space: c.space, path: c.path, copyPath: c.copyPath, message: c.message,
    when: whenText(c.at), count: c.count, countText: copiesLabel(c.count),
    copies: c.copies.map((k) => ({ copyPath: k.copyPath, when: whenText(k.at) })),
  }));
}

/**
 * Stable id of a conflicting file (tray link → highlighted row).
 *
 * Call: `conflictKey(row.space, row.path)`.
 * Expects: a space id and a path in it.
 * Output: a string that differs for every space + path pair.
 */
export function conflictKey(space: string, path: string): string {
  return JSON.stringify([space, path]);
}

/**
 * Label of a file's number of conflict copies.
 *
 * Call: `copiesLabel(row.count)`.
 * Expects: a count ≥ 1.
 * Output: e.g. "1 kopia", "2 kopie", "5 kopii".
 */
export function copiesLabel(count: number): string {
  return `${count} ${plural(count, 'kopia', 'kopie', 'kopii')}`;
}

/**
 * Sync state of a space row.
 *
 * Call: `spaceStatusText(row)`.
 * Expects: a row of `filesViewModel`.
 * Output: "Do wysłania: N" while changes wait to be sent, else
 * "Zsynchronizowane" or "Pobieranie zmian…".
 */
export function spaceStatusText(row: SpaceRow): string {
  if (row.unsent > 0) return `Do wysłania: ${row.unsent}`;
  return row.synced ? 'Zsynchronizowane' : 'Pobieranie zmian…';
}

/**
 * Reads the optional topics field.
 *
 * Call: `parseTopics(input.value)`.
 * Expects: topics separated by commas.
 * Output: trimmed non-empty topics, or `undefined` for none.
 */
export function parseTopics(text: string): string[] | undefined {
  const topics = text.split(',').map((t) => t.trim()).filter((t) => t !== '');
  return topics.length ? topics : undefined;
}

/**
 * One line of the version history.
 *
 * Call: `versionLine(version)`.
 * Expects: a parsed version (also one of `work-files`).
 * Output: "Wersja N · <data> · <autor> · <rodzaj>" in Polish.
 */
export function versionLine(v: Pick<HwVersion, 'seq' | 'at' | 'author' | 'kind'>): string {
  return `Wersja ${v.seq} · ${whenText(v.at)} · ${v.author} · ${KIND_NAMES[v.kind]}`;
}

/**
 * A daemon time in Polish.
 *
 * Call: `whenText(record.at)`.
 * Expects: an ISO time (untrusted).
 * Output: local date and time, or the text as is when unreadable.
 */
function whenText(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString('pl-PL');
}

/**
 * Polish text for a failed file action.
 *
 * Call: `fileErrorText(e)` in catch blocks of file calls.
 * Expects: anything thrown by `call`.
 * Output: `hwMessage(code, detail)`; non-rpc errors are `UNEXPECTED`.
 */
export function fileErrorText(e: unknown): string {
  return e instanceof RpcError ? hwMessage(e.code, e.detail) : hwMessage('UNEXPECTED');
}

/** Shown when `adopt` fails because `Zadania` is not selected. */
const NOT_SELECTED_TASKS = 'Temat Zadania nie jest wybrany na tym komputerze — wybierz go w Przestrzeniach.';

/**
 * Polish text for a failed "Przenieś do zadania…".
 *
 * Call: `adoptErrorText(e)` in the catch of `files.adopt`.
 * Expects: anything thrown by `call`.
 * Output: the `Zadania` hint for `NOT_SELECTED` (only adopt moves
 * files into that topic), else `fileErrorText(e)`.
 */
export function adoptErrorText(e: unknown): string {
  return e instanceof RpcError && e.code === 'NOT_SELECTED' ? NOT_SELECTED_TASKS : fileErrorText(e);
}

/**
 * Tells whether a task offers "Zablokuj pliki…".
 *
 * Call: `canLockFiles(task, view.sub, view.files.info.state)`.
 * Expects: the user's `sub` (null when unknown).
 * Output: true for the owner of a task in progress and for the
 * acceptor of a task waiting for acceptance, while files can work
 * on this computer (the service answers).
 */
export function canLockFiles(task: Task, sub: string | null, state: HwState): boolean {
  if (!sub || state !== 'running') return false;
  if (task.state === 'do_akceptacji') return task.acceptorSub === sub;
  return task.state === 'w_trakcie' && task.ownerSub === sub;
}

/**
 * Builds the "Pliki zadania" section of a task.
 *
 * Call: `taskFilesModel(files, me)` after `task.files`.
 * Expects: the work's files (`null` before an answer) and the
 * user's Heartwood `sub` (`null` when unknown).
 * Output: lock rows, changed files grouped per file and the hidden
 * locks note; actions only for the work's writer while open.
 */
export function taskFilesModel(w: HwWorkFiles | null, me: string | null): TaskFilesModel {
  if (!w) return { canEdit: false, locks: [], changes: [], hiddenNote: null, closed: false };
  return {
    canEdit: !!me && w.writer === me && !w.closed,
    locks: w.locks.map(lockRow),
    changes: groupVersions(w.versions).map(changeRow),
    hiddenNote: hiddenLocksNote(w.hiddenLocks),
    closed: w.closed,
  };
}

/**
 * One lock as a row.
 *
 * Call: `w.locks.map(lockRow)`.
 * Expects: a parsed lock.
 * Output: the row; a folder lock ends with `/ — cały folder` (all
 * files inside are locked).
 */
function lockRow(l: HwWorkLock): LockRow {
  const label = `${spacePath(l.space, l.path)}${l.folder ? FOLDER_LOCK : ''}`;
  return { label, who: l.by, when: whenText(l.at), space: l.space, path: l.path, folder: l.folder };
}

/**
 * Groups versions per file.
 *
 * Call: `groupVersions(w.versions)`.
 * Expects: versions in any order.
 * Output: one list per `space`+`path`, each newest first (`seq` is
 * per space), the lists in order of their first version.
 */
function groupVersions(versions: readonly HwWorkVersion[]): HwWorkVersion[][] {
  const groups = new Map<string, HwWorkVersion[]>();
  for (const v of versions) {
    const key = JSON.stringify([v.space, v.path]);
    const group = groups.get(key);
    if (group) group.push(v);
    else groups.set(key, [v]);
  }
  return [...groups.values()].map((g) => g.sort((a, b) => b.seq - a.seq));
}

/**
 * One changed file as a row.
 *
 * Call: `groups.map(changeRow)`.
 * Expects: a non-empty group, newest first.
 * Output: the row described by its newest version.
 */
function changeRow(versions: HwWorkVersion[]): ChangeRow {
  const top = versions[0]!;
  return {
    label: spacePath(top.space, top.path), latestSeq: top.seq,
    downloadSeq: versions.find((v) => v.kind !== 'delete')?.seq ?? null, count: versions.length, kindText: changeText(top),
    who: top.author, when: whenText(top.at), space: top.space, path: top.path, versions,
  };
}

/**
 * Polish name of a file's newest change.
 *
 * Call: `changeText(version)`.
 * Expects: a parsed version.
 * Output: e.g. "zmiana"; a move adds "z <fromPath>" when known.
 */
function changeText(v: HwWorkVersion): string {
  const name = CHANGE_NAMES[v.kind];
  return v.kind === 'move' && v.fromPath ? `${name} z ${v.fromPath}` : name;
}

/**
 * A path with its space for humans.
 *
 * Call: `spacePath('ws:w1', 'a/b.txt')`.
 * Expects: a space id and a path in it.
 * Output: `w1/a/b.txt`; private spaces show as `Prywatne/…`.
 */
function spacePath(space: string, path: string): string {
  return `${spaceName(space)}/${path}`;
}

/**
 * Splits a file label into what to read first and where it lives.
 *
 * Call: `splitLabel('w1/Oferty/umowa.docx')`.
 * Expects: a label `<space>/<path>`, optionally ending in the folder
 * lock text (`FOLDER_LOCK`).
 * Output: `name` (the last segment; a folder ends in `/`), `dir` (the
 * rest, `''` when none) and `note` (`cały folder (…)` for a folder lock,
 * else `''`). A label whose last segment is empty names the space.
 */
export function splitLabel(label: string): { name: string; dir: string; note: string } {
  const folder = label.endsWith(FOLDER_LOCK);
  const base = folder ? label.slice(0, -FOLDER_LOCK.length) : label;
  const cut = base.lastIndexOf('/');
  const last = cut < 0 ? base : base.slice(cut + 1);
  const rest = cut < 0 ? '' : base.slice(0, cut);
  const [name, dir] = last === '' ? [rest, ''] : [last, rest];
  return { name: folder ? `${name}/` : name, dir, note: folder ? FOLDER_LOCK.replace(/^\/ — /, '') : '' };
}

/**
 * Folder name of a space id.
 *
 * Call: `spaceName('ws:w1')`.
 * Expects: a space id.
 * Output: the workspace name, "Prywatne" for `user:…`, else as is.
 */
export function spaceName(space: string): string {
  if (space.startsWith('ws:')) return space.slice('ws:'.length);
  return space.startsWith('user:') ? 'Prywatne' : space;
}

/**
 * Note about locks the user cannot see.
 *
 * Call: `hiddenLocksNote(w.hiddenLocks)`.
 * Expects: a count ≥ 0.
 * Output: e.g. "3 blokady w tematach, do których nie masz
 * dostępu", or `null` for 0.
 */
function hiddenLocksNote(n: number): string | null {
  if (n <= 0) return null;
  return `${n} ${plural(n, 'blokada', 'blokady', 'blokad')} w tematach, do których nie masz dostępu`;
}

/**
 * Builds the space browser for one folder level.
 *
 * Call: `treeViewModel(browse, myTasks)` after `files.tree`.
 * Expects: a parsed level and the user's tasks with work ids.
 * Output: rows with state, task link and actions; opening the
 * folder only when the space is selected and the level is local.
 */
export function treeViewModel(b: HwBrowse, myTasks: readonly TaskRef[]): TreeModel {
  const lockable = !b.space.startsWith('user:');
  return { rows: b.entries.map((e) => treeRow(e, myTasks, lockable)), canOpenFolder: isLocalLevel(b) };
}

/**
 * Tells whether a browsed level is on this computer.
 *
 * Call: `isLocalLevel(browse)`.
 * Expects: a parsed level; a partly selected space has `selected`
 * and `localPath: null` in unselected topics.
 * Output: true for a selected space whose level is empty or has
 * an entry with a local path.
 */
function isLocalLevel(b: HwBrowse): boolean {
  return b.selected && (b.entries.length === 0 || b.entries.some((e) => e.localPath !== null));
}

/**
 * One browsed entry as a row.
 *
 * Call: `treeRow(entry, myTasks, lockable)`.
 * Expects: a parsed entry; `lockable` false in private spaces.
 * Output: the row with its name (last path segment).
 */
function treeRow(e: HwBrowseEntry, myTasks: readonly TaskRef[], lockable: boolean): TreeRow {
  return {
    name: e.path.split('/').pop() ?? e.path, path: e.path, folder: e.folder, stateText: entryStateText(e),
    locked: e.state === 'locked' || e.state === 'writable' || e.workId !== undefined, taskLink: taskLink(e.workId, myTasks), actions: entryActions(e, lockable),
  };
}

/**
 * Polish state of an entry.
 *
 * Call: `entryStateText(entry)`.
 * Expects: a parsed entry.
 * Output: e.g. "wolny"; a lock adds its writer or "nikt nie pisze".
 */
function entryStateText(e: HwBrowseEntry): string {
  const text = STATE_TEXTS[e.state];
  return e.state === 'locked' ? `${text} — ${e.writer ?? NO_WRITER}` : text;
}

/**
 * The CogniFly task of a lock.
 *
 * Call: `taskLink(entry.workId, myTasks)`.
 * Expects: a work id (may be missing) and the user's tasks.
 * Output: the task id with its title (the id when not among the
 * user's tasks) for `cdc:<valid id>`, else `null`.
 */
function taskLink(workId: string | undefined, myTasks: readonly TaskRef[]): TreeRow['taskLink'] {
  if (!workId?.startsWith(TASK_WORK_PREFIX)) return null;
  const taskId = workId.slice(TASK_WORK_PREFIX.length);
  if (!TASK_ID_PATTERN.test(taskId)) return null;
  return { taskId, title: myTasks.find((t) => t.workId === workId)?.title ?? taskId };
}

/**
 * Actions offered at an entry.
 *
 * Call: `entryActions(entry, lockable)`.
 * Expects: a parsed entry; `lockable` false in private spaces.
 * Output: lock (free) or request release (locked) where locks
 * exist, history for tracked files (an untracked one has no
 * versions), open for entries with a local path.
 */
function entryActions(e: HwBrowseEntry, lockable: boolean): TreeAction[] {
  const out: TreeAction[] = [];
  if (lockable && e.state === 'free') out.push('lock');
  if (lockable && e.state === 'locked') out.push('requestRelease');
  if (!e.folder && e.state !== 'untracked') out.push('history');
  if (e.localPath !== null) out.push('open');
  return out;
}

/**
 * Rows shown with or without "Tylko zablokowane".
 *
 * Call: `visibleRows(model.rows, onlyLocked)`.
 * Expects: rows of `treeViewModel`.
 * Output: all rows, or the locked ones plus folders (a folder may
 * hold locked files deeper down).
 */
export function visibleRows(rows: readonly TreeRow[], onlyLocked: boolean): TreeRow[] {
  return rows.filter((r) => !onlyLocked || r.locked || r.folder);
}

/**
 * The folder path of the browser as steps.
 *
 * Call: `folderCrumbs(level.space, level.folder)`.
 * Expects: a space id and a folder in it (`''` = root, a trailing
 * `/` is allowed).
 * Output: the space root first, then one step per folder with the
 * folder to open when clicked.
 */
export function folderCrumbs(space: string, folder: string): Crumb[] {
  const parts = folder.split('/').filter((p) => p !== '');
  return [
    { label: spaceName(space), folder: '' },
    ...parts.map((label, i) => ({ label, folder: parts.slice(0, i + 1).join('/') })),
  ];
}

/**
 * Tasks of the inbox as browser references.
 *
 * Call: `taskRefs(view.tasks)`.
 * Expects: tasks of the inbox.
 * Output: id, Heartwood work id and title (the description).
 */
export function taskRefs(tasks: readonly Task[]): TaskRef[] {
  return tasks.map((t) => ({ id: t.id, workId: workIdFor(t.id), title: t.title }));
}

/**
 * Tasks offered by "Zablokuj do zadania…".
 *
 * Call: `lockableTasks(view.tasks, view.sub, info.state)`.
 * Expects: tasks of the inbox, the user's `sub`, the
 * service state.
 * Output: references of the tasks that pass `canLockFiles`.
 */
export function lockableTasks(tasks: readonly Task[], sub: string | null, state: HwState): TaskRef[] {
  return taskRefs(tasks.filter((t) => canLockFiles(t, sub, state)));
}

/**
 * Label of the button that shows a file's versions.
 *
 * Call: `versionsLabel(change.count)`.
 * Expects: a count ≥ 1.
 * Output: e.g. "1 zapis", "3 zapisy", "5 zapisów".
 */
export function versionsLabel(count: number): string {
  return `${count} ${plural(count, 'zapis', 'zapisy', 'zapisów')}`;
}

/**
 * Spaces offered by the browser's space select.
 *
 * Call: `spaceChoices(view.files)`.
 * Expects: the files part of the view.
 * Output: ids of the spaces selected on this computer (none
 * without a status).
 */
export function spaceChoices(files: FilesView): string[] {
  return (files.status?.spaces ?? []).map((s) => s.space);
}
