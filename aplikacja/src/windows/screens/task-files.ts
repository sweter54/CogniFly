// "Pliki" of a task card: locks and changed files of the task's Heartwood
// work as one tree (space → folders → files). Paths and names come from the
// daemon: they are data and go into the page via textContent only.
import { fileErrorText, taskFilesModel, versionLine, versionsLabel, type LockRow, type TaskFilesModel } from '../../logic/files-view.js';
import type { HwState } from '../../logic/heartwood.js';
import { startCollapsed, taskFilesTree, treeSummary, type FileNode } from '../../logic/task-files-tree.js';
import { button, DAEMON_WAIT_MS, el, PICKER_WAIT_MS, runFileAction, type Call, type Said } from '../ui.js';

/** How often an open section reads the task's files again. */
const REFRESH_MS = 15_000;

/** Tasks whose card is shown (kept across redraws of the list). */
const openTasks = new Set<string>();
/** Last drawn model per task (a redraw shows it at once). */
const shown = new Map<string, TaskFilesModel>();
/** Files whose version list is open: `[task, space, path]` JSON. */
const openVersions = new Set<string>();
/** Folders the person closed (or that start closed): node keys per task. */
const closed = new Map<string, Set<string>>();
/** Number of the newest `task.files` request per task. */
const requests = new Map<string, number>();
/** Tasks whose newest `task.files` request has not answered yet. */
const pending = new Set<string>();
/** Timer of the periodic refresh (started with the first section). */
let timer: ReturnType<typeof setInterval> | undefined;

/**
 * Finds a control inside a task item.
 * Call: `part(li, '.lock')`. Expects: the task template markup.
 * Output: the element.
 */
function part<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  return root.querySelector(selector) as T;
}

/**
 * Finds the list item that shows a task now.
 * Call: `taskItem(id)`. Expects: a task id.
 * Output: the item, or undefined when the task is not drawn.
 */
function taskItem(taskId: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('.task')).find((li) => li.dataset.id === taskId);
}

/**
 * Reads the task's files and draws them where the task is shown.
 *
 * Call: `reload(call, id)` on opening and after actions;
 * `reload(call, id, true)` from the timer.
 * Expects: a task id.
 * Output: none; the timer skips a task whose request is still
 * pending (no pile-up); a reply for another task or older than the
 * newest request is dropped; a failure shows its text.
 */
function reload(call: Call, taskId: string, byTimer = false): void {
  if (byTimer && pending.has(taskId)) return;
  const mine = (requests.get(taskId) ?? 0) + 1;
  requests.set(taskId, mine);
  pending.add(taskId);
  call('task.files', { id: taskId }, DAEMON_WAIT_MS).then((r) => {
    if (r.id !== taskId || requests.get(taskId) !== mine) return;
    const model = taskFilesModel(r.files, r.me);
    shown.set(taskId, model);
    const li = taskItem(taskId);
    if (li) draw(li, call, taskId, model);
  }).catch((e) => {
    const li = taskItem(taskId);
    if (requests.get(taskId) === mine && li) showError(li, fileErrorText(e));
  }).finally(() => {
    if (requests.get(taskId) === mine) pending.delete(taskId);
  });
}

/**
 * Shows why the files could not be read.
 * Call: `showError(li, text)`. Expects: a task item.
 * Output: none.
 */
function showError(li: HTMLElement, text: string): void {
  const p = part(li, '.files-error');
  p.textContent = text;
  p.hidden = false;
}

/**
 * Refreshes the open sections that are on screen.
 * Call: by the timer every 15 s. Expects: nothing.
 * Output: none; nothing while the window or the inbox is hidden.
 */
function refreshOpen(call: Call): void {
  if (document.hidden) return;
  for (const taskId of openTasks) {
    const li = taskItem(taskId);
    if (li && !li.closest('[hidden]')) reload(call, taskId, true);
  }
}

/**
 * Runs a file action of a section and reads the files again.
 *
 * Call: `act(button, call, id, action)`.
 * Expects: `action` resolves to the outcome text.
 * Output: none; the files are read again also after a failure
 * (a release may be partial).
 */
function act(b: HTMLButtonElement, call: Call, taskId: string, action: () => Promise<Said>): Promise<void> {
  return runFileAction(b, async () => {
    try {
      return await action();
    } finally {
      reload(call, taskId);
    }
  });
}

/**
 * "Zwolnij" of a lock.
 * Call: `releaseButton(call, id, lock)`. Expects: a lock row of the writer.
 * Output: the button; it releases that lock and reads the files again.
 */
function releaseButton(call: Call, taskId: string, l: LockRow): HTMLButtonElement {
  const release = button('Zwolnij', 'secondary');
  release.addEventListener('click', () => void act(release, call, taskId, async () => {
    const { paths } = await call('task.releaseFiles', { id: taskId, space: l.space, path: l.path }, DAEMON_WAIT_MS);
    return { text: `Zwolniono pliki: ${paths.length}.`, kind: 'ok' };
  }));
  return release;
}

/**
 * "Pobierz" of a changed file.
 * Call: `downloadButton(call, node)`. Expects: a node with a change.
 * Output: the button (hidden when no version has content); it saves a
 * copy of the newest version.
 */
function downloadButton(call: Call, n: FileNode): HTMLButtonElement {
  const seq = n.change?.downloadSeq ?? null;
  const download = button('Pobierz', 'secondary');
  download.hidden = seq === null;
  download.addEventListener('click', () => void runFileAction(download, async () => {
    if (seq === null) return { text: '', kind: 'ok' };
    const { copy } = await call('files.download', { space: n.space, path: n.path, version: seq }, DAEMON_WAIT_MS);
    return { text: `Zapisano kopię: ${copy}`, kind: 'ok' };
  }));
  return download;
}

/**
 * Marker of a node's state.
 * Call: `marker(node)`. Expects: a node.
 * Output: a span with 🔒 (locked), ✎ (changed) or both, and a tooltip.
 */
function marker(n: FileNode): HTMLElement {
  const names = [n.lock ? 'zablokowany' : '', n.change ? 'zmieniony' : ''].filter((t) => t !== '');
  const m = el('span', `${n.lock ? '🔒' : ''}${n.change ? '✎' : ''}`, 'node-mark');
  m.title = names.join(', ');
  m.setAttribute('aria-label', names.join(', '));
  return m;
}

/**
 * Facts of a node: who locked it, who changed it and when.
 * Call: `facts(node, versionsToggle)`. Expects: a node.
 * Output: the muted line; a folder lock says "cały folder".
 */
function facts(n: FileNode, toggle: HTMLElement | null): HTMLElement {
  const line = el('span', '', 'node-meta');
  const parts = [
    n.lock ? `${n.lock.who} · ${n.lock.when}${n.lock.folder ? ' · cały folder' : ''}` : '',
    n.change ? `${n.change.kindText} · ${n.change.who} · ${n.change.when}` : '',
  ].filter((t) => t !== '');
  line.append(parts.join(' — '));
  if (toggle) line.append(toggle);
  return line;
}

/**
 * One node of the tree with its children.
 *
 * Call: `nodeItem(call, id, node, depth, canEdit, redraw)`.
 * Expects: a node of `taskFilesTree`; `redraw` draws the tree again.
 * Output: the `<li role="treeitem">`: a space or folder is a toggle button
 * (name, lock facts, "Zwolnij"), a file is name + marker + facts + "Pobierz"
 * and "Zwolnij" and its version list; children are drawn unless closed.
 */
function nodeItem(call: Call, taskId: string, n: FileNode, depth: number, canEdit: boolean, redraw: () => void): HTMLLIElement {
  const li = el('li', '', 'node');
  li.setAttribute('role', 'treeitem');
  li.dataset.kind = n.kind;
  const rowEl = el('div', '', 'node-row');
  rowEl.dataset.depth = String(Math.min(depth, 6));
  const actions = el('span', '', 'row-actions');
  if (n.kind === 'file') {
    const key = JSON.stringify([taskId, n.space, n.path]);
    const list = el('ul', '', 'versions');
    let toggle: HTMLElement | null = null;
    if (n.change) {
      list.append(...n.change.versions.map((v) => el('li', versionLine(v))));
      list.hidden = !openVersions.has(key);
      toggle = button(versionsLabel(n.change.count), 'link');
      toggle.addEventListener('click', () => {
        list.hidden = !list.hidden;
        if (list.hidden) openVersions.delete(key);
        else openVersions.add(key);
      });
    } else {
      list.hidden = true;
    }
    const name = el('strong', n.name, 'file-name');
    name.title = n.path;
    rowEl.append(marker(n), name);
    if (n.change) actions.append(downloadButton(call, n));
    if (n.lock && canEdit) actions.append(releaseButton(call, taskId, n.lock));
    rowEl.append(actions, facts(n, toggle));
    li.append(rowEl, list);
    return li;
  }
  const set = closed.get(taskId) ?? new Set<string>();
  const isClosed = set.has(n.key);
  li.setAttribute('aria-expanded', String(!isClosed));
  const toggle = button('', 'node-toggle');
  toggle.setAttribute('aria-expanded', String(!isClosed));
  toggle.append(el('span', isClosed ? '▸' : '▾', 'caret'), el('strong', n.kind === 'folder' ? `${n.name}/` : n.name, 'file-name'));
  toggle.addEventListener('click', () => {
    const now = closed.get(taskId) ?? new Set<string>();
    if (now.has(n.key)) now.delete(n.key);
    else now.add(n.key);
    closed.set(taskId, now);
    redraw();
  });
  rowEl.append(toggle);
  if (n.lock) {
    rowEl.append(marker(n));
    if (canEdit) actions.append(releaseButton(call, taskId, n.lock));
  }
  rowEl.append(actions);
  if (n.lock) rowEl.append(facts(n, null));
  li.append(rowEl);
  if (!isClosed && n.children.length) {
    const sub = el('ul', '', 'node-children');
    sub.setAttribute('role', 'group');
    sub.append(...n.children.map((c) => nodeItem(call, taskId, c, depth + 1, canEdit, redraw)));
    li.append(sub);
  }
  return li;
}

/**
 * Draws a model into the section of a task item.
 * Call: `draw(li, call, id, model)`. Expects: the task template.
 * Output: none; the first non-empty model of a task decides which folders
 * start closed (many files), later redraws keep the person's choices.
 */
function draw(li: HTMLElement, call: Call, taskId: string, m: TaskFilesModel): void {
  part(li, '.files-error').hidden = true;
  part(li, '.files-lock').hidden = !m.canEdit;
  part(li, '.release-all').hidden = !m.canEdit || m.locks.length === 0;
  part(li, '.files-summary').textContent = treeSummary(m);
  const tree = taskFilesTree(m);
  if (tree.length && !closed.has(taskId)) closed.set(taskId, startCollapsed(tree));
  const redraw = (): void => draw(li, call, taskId, m);
  part(li, '.file-tree').replaceChildren(...tree.map((n) => nodeItem(call, taskId, n, 0, m.canEdit, redraw)));
  part(li, '.tree-empty').hidden = tree.length > 0;
  const note = part(li, '.hidden-note');
  note.hidden = m.hiddenNote === null;
  note.textContent = m.hiddenNote ?? '';
  part(li, '.closed-note').hidden = !m.closed;
}

/**
 * Wires "Zablokuj pliki…" and "Zwolnij wszystkie" of a section.
 * Call: `wireButtons(li, call, id)` once per task item.
 * Expects: the task template. Output: none.
 */
function wireButtons(li: HTMLElement, call: Call, taskId: string): void {
  const lock = part<HTMLButtonElement>(li, '.files-lock');
  lock.addEventListener('click', () => void act(lock, call, taskId, async () => {
    const { paths } = await call('task.lockFiles', { id: taskId }, PICKER_WAIT_MS);
    return paths.length ? { text: `Zablokowane pliki: ${paths.length}.`, kind: 'ok' } : { text: 'Nie wybrano plików.', kind: 'info' };
  }));
  const releaseAll = part<HTMLButtonElement>(li, '.release-all');
  releaseAll.addEventListener('click', () => void act(releaseAll, call, taskId, async () => {
    const { paths } = await call('task.releaseFiles', { id: taskId }, DAEMON_WAIT_MS);
    return { text: `Zwolniono pliki: ${paths.length}.`, kind: 'ok' };
  }));
}

/**
 * Sets up the "Pliki" section of a task card.
 *
 * Call: `wireFiles(li, task.id, state, call)` for the shown task item.
 * Expects: the task template and the Heartwood supervisor state.
 * Output: none; without a running Heartwood the section says so; otherwise
 * the files are read once and again every 15 s while the card is shown;
 * the last data survives redraws.
 */
export function wireFiles(li: HTMLElement, taskId: string, state: HwState, call: Call): void {
  const running = state === 'running';
  part(li, '.files-off').hidden = running;
  part(li, '.files-body').hidden = !running;
  if (!running) return void openTasks.delete(taskId);
  timer ??= setInterval(() => refreshOpen(call), REFRESH_MS);
  wireButtons(li, call, taskId);
  const last = shown.get(taskId);
  if (last) draw(li, call, taskId, last);
  setFilesActive(call, taskId, true);
}

/**
 * Tells the module whether the card of a task is shown.
 *
 * Call: `setFilesActive(call, id, true)` from `wireFiles`.
 * Expects: Heartwood running (the caller checks).
 * Output: none; showing the card for the first time reads the files.
 */
function setFilesActive(call: Call, taskId: string, active: boolean): void {
  if (!active) return void openTasks.delete(taskId);
  const was = openTasks.has(taskId);
  openTasks.add(taskId);
  if (!was) reload(call, taskId);
}
