// "Pliki" screen: a status strip (is it working, where the company's folder
// is) and what needs attention (conflicts, files outside a task, rejected
// names). Paths, names and reasons come from the daemon: they are data and go
// into the page via textContent only.
import {
  adoptErrorText, conflictKey, fileErrorText, filesViewModel, lockableTasks, syncSummary, type ConflictRow, type FilesModel, type TaskRef,
  type UntrackedRow, type WaitingRow,
} from '../../logic/files-view.js';
import { companyLabel } from '../../logic/company-rows.js';
import type { FilesView, HwIssue } from '../../logic/heartwood.js';
import { RpcError } from '../../logic/rpc.js';
import { issueCount, issuesTree, nodeTitle, type FileNode, type IssueKind } from '../../logic/task-files-tree.js';
import { workRows } from '../../logic/work-context.js';
import { NAME_CHARS, shortName } from '../../logic/text.js';
import type { InboxView } from '../protocol.js';
import {
  armed, button, byId, DAEMON_WAIT_MS, el, flasher, icon, runFileAction, setPath, setStatus, treeToggle,
  type Call, type Said,
} from '../ui.js';

/** Handle returned by `mountFiles`. */
export interface FilesScreen {
  /** Draws a view: lists (skipped when unchanged) and the browser. */
  render(view: InboxView): void;
  /** Draws and starts refreshing every 15 s (screen shown). */
  show(view: InboxView): void;
  /** Stops refreshing (screen left). */
  hide(): void;
  /** Scrolls to a conflict (`conflictKey`) and makes it flash. */
  highlight(key: string): void;
}

/** What the rows of the lists need besides their data. */
interface ListContext {
  call: Call;
  /** Tasks the user may move files into (read on click). */
  tasks: () => TaskRef[];
  /** Asks for a fresh status after a change. */
  changed: () => void;
  /** Redraws the lists from the last model (after a picker closes). */
  redraw: () => void;
}

/** How often the open screen asks for a fresh status. */
const REFRESH_MS = 15_000;
/** Shown when the user has no task to move a file into. */
const NO_ADOPT_TASKS = 'Nie masz zadania, do którego można dołączyć plik.';
/** Question asked before the copies of a conflict are deleted. */
const RESOLVE_QUESTION = 'Usunąć kopie konfliktu? Upewnij się, że przepisałeś zmiany.';
/** Marker and meaning of the three kinds of things that need attention. */
const MARKS: Record<IssueKind, { mark: string; title: string }> = {
  conflict: { mark: '⚠', title: 'konflikt' },
  outside: { mark: '?', title: 'poza zadaniem' },
  rejected: { mark: '⊘', title: 'odrzucona nazwa' },
};

/** Folders the person closed in the problems tree (node keys). */
const closedFolders = new Set<string>();

/**
 * "Przenieś do zadania…": shows the user's tasks to pick from.
 * Call: `adoptButton(ctx, row)`. Expects: an untracked file.
 * Output: the button; without tasks it says so, else it turns
 * into a task select and picking a task moves the file.
 */
function adoptButton(ctx: ListContext, u: UntrackedRow): HTMLButtonElement {
  const move = button('Przenieś do zadania…', 'secondary');
  move.addEventListener('click', () => {
    const tasks = ctx.tasks();
    if (!tasks.length) return setStatus(NO_ADOPT_TASKS, 'info');
    const pick = el('select', '', 'task-pick');
    pick.setAttribute('aria-label', 'Zadanie');
    pick.append(new Option('Wybierz zadanie…', ''), ...tasks.map((t) => new Option(t.title, t.id)));
    pick.addEventListener('change', () => {
      if (pick.value) void adopt(ctx, pick, move, u.path);
    });
    // Nothing picked: give the button back (unless adopt did).
    const cancel = () => {
      if (pick.value || !pick.isConnected) return;
      pick.replaceWith(move);
      ctx.redraw();
    };
    pick.addEventListener('blur', cancel);
    pick.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') cancel();
    });
    move.replaceWith(pick);
    pick.focus();
  });
  return move;
}

/**
 * Moves an untracked file into the picked task.
 * Call: `await adopt(ctx, select, button, path)`.
 * Expects: the task select shown in place of `button`.
 * Output: none; the select is disabled during the call, then the
 * button comes back; success asks for a fresh status.
 */
async function adopt(ctx: ListContext, pick: HTMLSelectElement, move: HTMLButtonElement, path: string): Promise<void> {
  pick.disabled = true;
  try {
    await ctx.call('files.adopt', { paths: [path], taskId: pick.value }, DAEMON_WAIT_MS);
    setStatus('Przeniesiono do zadania.', 'ok');
    ctx.changed();
  } catch (e) {
    setStatus(adoptErrorText(e), 'error');
  } finally {
    pick.replaceWith(move);
    ctx.redraw();
  }
}

/**
 * "Oznacz jako rozwiązane" of a conflict.
 *
 * Call: `resolveButton(ctx, c)`. Expects: a row of the model.
 * Output: the button; it asks, then clears every copy of the conflict.
 */
function resolveButton(ctx: ListContext, c: ConflictRow): HTMLButtonElement {
  const done = button('Oznacz jako rozwiązane', 'secondary');
  armed(done, RESOLVE_QUESTION, () => runFileAction(done, async () => {
    await ctx.call('files.resolve', { space: c.space, path: c.path }, DAEMON_WAIT_MS);
    ctx.changed();
    return { text: 'Oznaczono jako rozwiązane.', kind: 'ok' };
  }));
  return done;
}

/**
 * "Pokaż kopię": selects the newest copy in Finder.
 * Call: `showCopyButton(call, copyPath)`. Expects: a copy path.
 * Output: the button.
 */
function showCopyButton(call: Call, copyPath: string): HTMLButtonElement {
  const show = button('Pokaż kopię', 'secondary');
  show.addEventListener('click', () => void runFileAction(show, async () => {
    await call('files.revealCopy', { copyPath });
    return { text: '', kind: 'info' };
  }));
  return show;
}

/**
 * "Wyślij teraz": hands one waiting file (or all of them) to the daemon.
 *
 * Call: `sendButton(ctx, label, params)`.
 * Expects: the label and `files.send` params (`{}` = every waiting change).
 * Output: the button; it says how many files were sent.
 */
function sendButton(ctx: ListContext, label: string, params: { space?: string; path?: string }): HTMLButtonElement {
  const b = button(label, 'secondary');
  b.addEventListener('click', () => void runFileAction(b, async () => {
    const r = await ctx.call('files.send', params, DAEMON_WAIT_MS);
    ctx.changed();
    return { text: r.sent === 0 ? 'Nic nie czekało na wysłanie.' : `Wysłano: ${r.sent}.`, kind: 'ok' };
  }));
  return b;
}

/** Question asked before a file's unsent change is thrown away. */
const REVERT_QUESTION = 'Cofnąć zmiany w tym pliku? Wróci wersja z serwera, a Twoich zmian nie da się odzyskać. Kliknij jeszcze raz.';

/**
 * "Cofnij zmiany": throws away the unsent change of one file after a second click.
 *
 * Call: `revertButton(ctx, row)`.
 * Expects: a waiting row.
 * Output: the button; the file returns to the server's version, the lock stays.
 */
function revertButton(ctx: ListContext, w: WaitingRow): HTMLButtonElement {
  const b = button('Cofnij zmiany', 'secondary danger');
  armed(b, REVERT_QUESTION, () => runFileAction(b, async () => {
    await ctx.call('files.revert', { space: w.space, path: w.path }, DAEMON_WAIT_MS);
    ctx.changed();
    return { text: 'Cofnięto zmiany w pliku.', kind: 'ok' };
  }));
  return b;
}

/**
 * One row of "Czeka na wysłanie".
 *
 * Call: `waitingItem(ctx, row)`. Expects: a waiting row.
 * Output: the `<li>`: name (full path in the tooltip), the reason and "Wyślij teraz".
 */
function waitingItem(ctx: ListContext, w: WaitingRow): HTMLLIElement {
  const li = el('li', '', 'node');
  const rowEl = el('div', '', 'node-row');
  rowEl.title = `${w.dir ? `${w.dir}/` : ''}${w.name}\n${w.reason}`;
  const actions = el('span', '', 'row-actions');
  actions.append(sendButton(ctx, 'Wyślij teraz', { space: w.space, path: w.path }), revertButton(ctx, w));
  rowEl.append(el('strong', shortName(w.name, NAME_CHARS), 'file-name'), el('span', w.reason, 'node-why'), actions);
  li.append(rowEl);
  return li;
}

/**
 * Actions of a problem node.
 *
 * Call: `issueActions(ctx, node)`. Expects: a node with an `issue`.
 * Output: for a conflict "Pokaż kopię" (when a copy is left) and "Oznacz
 * jako rozwiązane"; for a file outside a task "Przenieś do zadania…"; none
 * for a rejected name.
 */
function issueActions(ctx: ListContext, n: FileNode): HTMLButtonElement[] {
  const issue = n.issue!;
  if (issue.conflict) return [...(issue.conflict.copyPath ? [showCopyButton(ctx.call, issue.conflict.copyPath)] : []), resolveButton(ctx, issue.conflict)];
  if (issue.untracked) return [adoptButton(ctx, issue.untracked)];
  return [];
}

/**
 * One node of the problems tree with its children.
 *
 * Call: `issueItem(ctx, node, depth, redraw)`.
 * Expects: a node of `issuesTree`.
 * Output: the `<li role="treeitem">`: a space or folder is a toggle; a file
 * is a marker (its kind), the name (shortened, full path and reason in the
 * tooltip) and the reason; actions show on hover or focus. A conflict keeps
 * its `conflictKey` in `data-key` (tray highlight).
 */
function issueItem(ctx: ListContext, n: FileNode, depth: number, redraw: () => void): HTMLLIElement {
  const li = el('li', '', 'node');
  li.setAttribute('role', 'treeitem');
  li.dataset.kind = n.kind;
  const rowEl = el('div', '', 'node-row');
  rowEl.dataset.depth = String(Math.min(depth, 6));
  if (n.kind !== 'file') {
    const isClosed = closedFolders.has(n.key);
    li.setAttribute('aria-expanded', String(!isClosed));
    rowEl.append(treeToggle(shortName(n.kind === 'folder' ? `${n.name}/` : n.name, NAME_CHARS), isClosed, () => {
      if (closedFolders.has(n.key)) closedFolders.delete(n.key);
      else closedFolders.add(n.key);
      redraw();
    }));
    li.append(rowEl);
    if (!isClosed && n.children.length) {
      const sub = el('ul', '', 'node-children');
      sub.setAttribute('role', 'group');
      sub.append(...n.children.map((c) => issueItem(ctx, c, depth + 1, redraw)));
      li.append(sub);
    }
    return li;
  }
  const issue = n.issue!;
  rowEl.title = nodeTitle(n);
  const mark = el('span', MARKS[issue.kind].mark, 'node-mark');
  mark.title = MARKS[issue.kind].title;
  mark.setAttribute('aria-label', MARKS[issue.kind].title);
  const actions = el('span', '', 'row-actions');
  actions.append(...issueActions(ctx, n));
  rowEl.append(mark, el('strong', shortName(n.name, NAME_CHARS), 'file-name'), el('span', issue.text, 'node-why'), actions);
  if (issue.conflict) li.dataset.key = conflictKey(issue.conflict.space, issue.conflict.path);
  li.append(rowEl);
  return li;
}

/**
 * Row of one current problem.
 * Call: `issueRow(i)`. Expects: an issue (`space` empty = general).
 * Output: one plain line: the message, prefixed with the space when there is one.
 */
function issueRow(i: HwIssue): HTMLLIElement {
  return el('li', i.space ? `${i.space}: ${i.message}` : i.message, 'issue-line');
}

/**
 * Fills a list and hides it (and its title) when empty.
 *
 * Call: `fillList('files-conflicts', 'conflicts-title', rows)`.
 * Expects: ids of a list and of its title (`null` = no title).
 * Output: none.
 */
function fillList(listId: string, titleId: string | null, rows: HTMLLIElement[]): void {
  byId(listId).replaceChildren(...rows);
  byId(listId).hidden = rows.length === 0;
  if (titleId) byId(titleId).hidden = rows.length === 0;
}

/** Shown when autosave is off: nothing is saved to the cloud. */
const AUTOSAVE_OFF_TEXT = 'Automatyczny zapis stanu pracy jest wyłączony — praca nie jest zapisywana w chmurze.';

/**
 * Draws "Praca w toku": the autosave state and the saved work of each task.
 *
 * Call: `drawWork(call, view)`.
 * Expects: a view with `savedWork`, `tasks`, `autosave` and `autosaveFailed`.
 * Output: none; the dot is red after a failed try, green with autosave on,
 * grey with it off; a row is the task's title (shortened, in full as the
 * tooltip with the time and the computer), a muted line "5.12 09:07 · iMac"
 * and "Otwórz zadanie" on hover.
 */
function drawWork(call: Call, view: InboxView): void {
  byId('work-dot').dataset.state = view.autosaveFailed ? 'off' : view.autosave ? 'ok' : 'idle';
  byId('work-state').textContent = view.autosave ?? AUTOSAVE_OFF_TEXT;
  const rows = workRows(view.savedWork, view.tasks);
  byId('work-empty').hidden = rows.length > 0;
  byId('work-list').replaceChildren(...rows.map((r) => {
    const li = el('li', '', 'node');
    li.setAttribute('role', 'treeitem');
    const rowEl = el('div', '', 'node-row');
    rowEl.dataset.depth = '0';
    rowEl.title = `${r.title}\n${r.text}\n${r.taskId}`;
    const open = button('Otwórz zadanie', 'secondary');
    open.addEventListener('click', () => {
      call('task.focus', { id: r.taskId }).catch((e) => setStatus(fileErrorText(e), 'error'));
    });
    const actions = el('span', '', 'row-actions');
    actions.append(open);
    const mark = el('span', '☁', 'node-mark');
    mark.title = 'zapisane w chmurze';
    mark.setAttribute('aria-label', 'zapisane w chmurze');
    rowEl.append(mark, el('strong', shortName(r.title, NAME_CHARS), 'file-name'), el('span', r.text, 'node-why'), actions);
    li.append(rowEl);
    return li;
  }));
}

/**
 * Draws the model (everything except the history).
 *
 * Call: `draw(ctx, model, root)`.
 * Expects: main.html files markup; the company's local folder (`''` = none).
 * Output: none; the status strip (dot, sentence, folder), the problems of
 * the daemon and the "Wymaga uwagi" lists, hidden together when empty.
 */
function draw(ctx: ListContext, model: FilesModel, root: string): void {
  const sum = syncSummary(model);
  byId('files-dot').dataset.state = sum.state;
  byId('files-state').textContent = sum.text;
  setPath(byId('files-root'), root);
  byId('files-reveal-root').hidden = root === '';
  byId('files-body').hidden = !model.ready;
  fillList('files-issues', null, model.issues.map(issueRow));
  byId('files-waiting').hidden = model.waiting.length === 0;
  byId('waiting-title').textContent = `Czeka na wysłanie (${model.waiting.length})`;
  byId('files-waiting-list').replaceChildren(...model.waiting.map((w) => waitingItem(ctx, w)));
  byId('files-send-all').replaceChildren(...(model.waiting.length > 1 ? [sendButton(ctx, 'Wyślij wszystko teraz', {})] : [])); // with one file the row's own button is the same action
  // An open task picker keeps its tree; the other changes wait until it closes.
  if (!document.querySelector('#files-issue-tree select')) {
    const redraw = (): void => draw(ctx, model, root);
    byId('files-issue-tree').replaceChildren(...issuesTree(model).map((n) => issueItem(ctx, n, 0, redraw)));
  }
  const count = issueCount(model);
  byId('files-attention').hidden = count === 0;
  byId('files-ok').hidden = count !== 0 || model.waiting.length > 0; // "nothing needs attention" under a file waiting to be sent reads as a contradiction
  byId('attention-title').textContent = count ? `Wymaga uwagi (${count})` : 'Wymaga uwagi';
}

/**
 * Wires the "Pliki" screen.
 *
 * Call: `mountFiles(call)` once at window start.
 * Expects: main.html files markup.
 * Output: a handle to draw views and start/stop refreshing.
 */
export function mountFiles(call: Call): FilesScreen {
  let drawn = '';
  let workDrawn = '';
  let timer: ReturnType<typeof setInterval> | undefined;
  let view: InboxView | null = null;
  const ctx: ListContext = {
    call,
    tasks: () => (view ? lockableTasks(view.tasks, view.sub, view.files.info.state) : []),
    changed: () => refresh(false),
    redraw: () => {
      drawn = '';
      if (view) renderFiles(view.files);
    },
  };
  const flash = flasher(conflictElement, '#files-issue-tree li.flash');

  /**
   * Draws the files part when its model changed (keeps open
   * questions; an open task select of "Nieśledzone" keeps its list).
   * Call: `renderFiles(files)`. Expects: the files part of a view.
   * Output: none; a requested conflict highlight is re-applied.
   */
  function renderFiles(files: FilesView): void {
    if (view) view = { ...view, files };
    const model = filesViewModel(files);
    const key = JSON.stringify([model, files.info.root, files.checkedAt]);
    if (key !== drawn) {
      drawn = key;
      draw(ctx, model, files.info.root);
      const at = files.checkedAt ? new Date(`${files.checkedAt}:00Z`) : null; // the minute was cut from UTC
      byId('files-checked').textContent = at ? `sprawdzono ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
    }
    flash.apply();
  }

  /**
   * Draws a view: the lists and the browser.
   * Call: `render(view)`. Expects: a logged-in view.
   * Output: none.
   */
  function render(next: InboxView): void {
    view = next;
    const workKey = JSON.stringify([next.savedWork, next.autosave, next.autosaveFailed, next.tasks.map((t) => [t.id, t.title])]);
    if (workKey !== workDrawn) {
      workDrawn = workKey;
      drawWork(call, next);
    }
    byId('files-title').textContent = next.company ? `Pliki firmy ${companyLabel(next.companies, next.company)}` : 'Pliki';
    renderFiles(next.files);
  }

  /**
   * Asks for a fresh status and folder level and draws them.
   * Call: `refresh(manual)`; `manual` = the user clicked „Odśwież”.
   * Expects: nothing.
   * Output: none; errors are shown only for a manual refresh (the
   * banner covers the periodic one); periodic ones are skipped while
   * the window is hidden.
   */
  function refresh(manual: boolean): void {
    if (!manual && document.hidden) return;
    call('files.refresh', {}).then((files) => {
      renderFiles(files);
    }).catch((e) => {
      if (manual) setStatus(fileErrorText(e), 'error');
    });
  }

  byId('files-refresh').addEventListener('click', () => refresh(true));
  byId('files-reveal-root').addEventListener('click', () => {
    call('files.revealRoot', {}).catch((e) => setStatus(fileErrorText(e), 'error'));
  });
  byId('files-refresh').append(icon('odswiez'));
  byId('files-reveal-root').append(icon('folder_otworz'));
  return {
    render,
    show(view) {
      render(view);
      clearInterval(timer);
      timer = setInterval(() => refresh(false), REFRESH_MS);
    },
    hide() {
      clearInterval(timer);
      timer = undefined;
    },
    highlight(key) {
      if (!flash.request(key)) refresh(false);
    },
  };
}

/**
 * Finds the row of a conflicting file.
 *
 * Call: `conflictElement(conflictKey(space, path))`.
 * Expects: a key of `conflictKey`.
 * Output: the `<li>` of "Konflikty", or undefined when not listed.
 */
function conflictElement(key: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('#files-issue-tree li[data-key]')).find((li) => li.dataset.key === key);
}
