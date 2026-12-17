// Inbox screen: the person's CDC tasks with role-based buttons, flag
// labels, unread notifications, the switching state and the autosave
// indicator. Task text is inserted with textContent only (it is data).
import type { Person, Task } from '@cognifly/wspolne/api';
import type { CdcNotification } from '@cognifly/wspolne/cdc';
import { flagLabels } from '../../logic/actions.js';
import { isFinished, matchesQuery, STATE_BADGES, taskMark, taskMeta } from '../../logic/inbox-view.js';
import { peopleCache, personLabel } from '../../logic/people-cache.js';
import { descriptionText, hasOwnDescription, needsExpand } from '../../logic/task-description.js';
import { followSection, keepSelection, sectionCounts, sectionFor, sectionTasks, SECTION_TITLES, type SectionId } from '../../logic/sections.js';
import { filesViewModel, syncSummary } from '../../logic/files-view.js';
import type { HwState } from '../../logic/heartwood.js';
import type { InboxView } from '../protocol.js';
import { button, byId, copyText, el, flasher, markCurrent, messageFor, setStatus, type Call } from '../ui.js';
import { closeActionDialogUnless, wireActions, type Outcome } from './task-actions.js';
import { wireFiles } from './task-files.js';
import { wireHistory } from './task-history.js';

/** Handle returned by `mountInbox`. */
export interface InboxScreen {
  render(view: InboxView): void;
  /** Fetches the inbox now (e.g. when the user comes back). */
  refresh(): void;
  /** Opens the section of a task, selects it and makes its row flash. */
  highlight(taskId: string): void;
  /** Shows a section of the sidebar (the selection is cleared). */
  select(section: SectionId): void;
}

/** How many notifications the list shows before "Pokaż wszystkie". */
const NOTES_SHOWN = 8;

/**
 * Status line for a view.
 *
 * Call: `statusText(view)`.
 * Expects: a view.
 * Output: Polish text: offline, empty or last update time (the
 * reason tasks are missing is in the banner).
 */
function statusText(view: InboxView): string {
  if (view.offline) return 'Brak połączenia — pokazuję ostatnio pobrane zadania.';
  if (view.tasksNote) return '';
  return view.updatedAt ? `Zaktualizowano ${new Date(view.updatedAt).toLocaleTimeString('pl-PL')}.` : '';
}

/**
 * Wires the inbox screen.
 *
 * Call: `mountInbox(call)` once at window start.
 * Expects: main.html inbox markup.
 * Output: a handle whose `render(view)` redraws the list.
 */
export function mountInbox(call: Call): InboxScreen {
  let view: InboxView | null = null;
  let filesState: HwState = 'no_folder';
  const peopleOf = peopleCache(() => call('people.list', {}).then((r) => r.people));
  let section: SectionId = 'moje';
  let query = ''; // the text of the list search
  let notesExpanded = false; // the notification list shows all entries, not only the newest few
  const autoRead = new Set<string>(); // ids already sent to be marked read automatically (once each)
  let selectedId: string | null = null;
  let lostId: string | null = null;
  /** `updatedAt` of the view whose status line was shown last. */
  let shownUpdate: string | null = null;
  let focus: { id: string; until: number } | null = null;
  /** Tasks whose long description the person opened (kept across redraws). */
  const openDescriptions = new Set<string>();

  /**
   * Members of the current company (with `sub`), fetched once per company and person.
   * Call: `people()`. Expects: nothing.
   * Output: the list (a failed fetch is retried next time); the view is redrawn when names arrive.
   */
  function people(): Promise<Person[]> {
    const known = peopleOf.size();
    return peopleOf.people().then((list) => {
      if (view && peopleOf.size() !== known) render(view); // only when names arrived: render asks again while none are known
      return list;
    });
  }

  /**
   * Name of a person known by `sub` (the `sub` until names load).
   * Call: `nameOf(sub)`. Output: the name.
   */
  const nameOf = (sub: string): string => personLabel(sub, { sub: view?.sub ?? null, name: view?.osoba ?? null }, peopleOf.nameOf);

  /**
   * Runs an action and shows its outcome.
   * Call: `await report(action, onError?)`. Expects: an rpc action;
   * `onError` returns true when it handled a failure itself.
   * Output: none; other errors become Polish messages.
   */
  async function report(action: () => Promise<Outcome>, onError?: (e: unknown) => boolean): Promise<void> {
    try {
      const outcome = await action();
      setStatus(outcome.text, outcome.kind);
    } catch (e) {
      if (!onError?.(e)) setStatus(messageFor(e), 'error');
    }
  }

  /**
   * Runs an action that changes tasks, reloads the list, shows outcome.
   * Call: `await act(action, onError?)`. Expects: an rpc action.
   * Output: none; errors become Polish messages (see `report`).
   */
  function act(action: () => Promise<Outcome>, onError?: (e: unknown) => boolean): Promise<void> {
    const shownId = selectedId;
    setStatus('Zapisuję zmianę…'); // the answer of CDC and the refresh take a moment: show that something is happening
    document.body.dataset.busy = 'true'; // CSS locks the action buttons until the answer
    return report(async () => {
      const outcome = await action();
      const next = await call('inbox.refresh', {});
      const task = shownId ? next.tasks.find((t) => t.id === shownId) : undefined;
      if (task) {
        section = followSection(section, task, next.sub); // the person's own action moved it: follow it
        selectedId = task.id; // a background redraw may have cleared the selection meanwhile
      } else if (shownId) {
        selectedId = null; // handed over or closed by this action: not "lost", just gone from my list
      }
      lostId = null;
      render(next);
      return outcome;
    }, onError).finally(() => { delete document.body.dataset.busy; });
  }

  /**
   * Marks the task's notifications read when it has unread ones.
   * Call: `opened(id)` when the person opens or is shown a task.
   * Output: none; failures go to the status line.
   */
  function opened(taskId: string): void {
    if (!view?.notifications.some((n) => n.taskId === taskId)) return;
    call('task.opened', { id: taskId }).then(() => call('inbox.get', {})).then(render, (e) => setStatus(messageFor(e), 'error'));
  }

  /**
   * Builds one list item from the template.
   * Call: `item(task)`. Expects: `#task-template` and a rendered view.
   * Output: the `<li>`: badge, title, flag labels, saved-state label,
   * meta line, buttons of `actionsFor`, files section.
   */
  function item(task: Task): HTMLLIElement {
    const v = view!;
    const tpl = byId<HTMLTemplateElement>('task-template');
    const li = (tpl.content.firstElementChild as HTMLLIElement).cloneNode(true) as HTMLLIElement;
    li.dataset.state = task.state;
    li.dataset.id = task.id;
    li.dataset.finished = String(isFinished(task));
    const badge = li.querySelector('.badge') as HTMLElement;
    badge.dataset.state = task.state;
    badge.textContent = STATE_BADGES[task.state];
    (li.querySelector('.desc') as HTMLElement).textContent = task.title;
    const description = li.querySelector('.description') as HTMLElement;
    description.textContent = descriptionText(task); // free text from CDC: text only
    description.classList.toggle('muted', !hasOwnDescription(task)); // nothing of its own to read
    wireDescription(li, task);
    (li.querySelector('.flags') as HTMLElement).replaceChildren(...flagLabels(task, nameOf).map((l) => el('li', l)));
    (li.querySelector('.saved') as HTMLElement).textContent = v.savedState[task.id] ?? '';
    (li.querySelector('.meta') as HTMLElement).textContent = taskMeta(task, nameOf, v.sub);
    li.querySelector('.copy-id')?.addEventListener('click', () => copyText(task.id, 'identyfikator zadania'));
    wireActions(li, task, {
      sub: v.sub, thread: v.threads[task.id], takenHere: v.takenHere.includes(task.id), call, act, report, people,
    });
    wireFiles(li, task.id, filesState, call);
    wireHistory(li, task.id, call, nameOf);
    li.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('button, input, select, textarea, details')) opened(task.id);
    });
    return li;
  }

  /**
   * Folds a long description behind "Pokaż więcej".
   * Call: `wireDescription(li, task)`. Expects: the task template.
   * Output: none; a short description has no toggle; the choice is kept
   * per task across redraws.
   */
  function wireDescription(li: HTMLElement, task: Task): void {
    const description = li.querySelector('.description') as HTMLElement;
    const toggle = li.querySelector('.description-toggle') as HTMLButtonElement;
    const long = hasOwnDescription(task) && needsExpand(description.textContent ?? '');
    const apply = (): void => {
      const open = openDescriptions.has(task.id);
      description.dataset.folded = String(long && !open);
      toggle.textContent = open ? 'Pokaż mniej' : 'Pokaż więcej';
    };
    toggle.hidden = !long;
    toggle.addEventListener('click', () => {
      if (openDescriptions.has(task.id)) openDescriptions.delete(task.id);
      else openDescriptions.add(task.id);
      apply();
    });
    apply();
  }

  /**
   * Marks notifications about finished tasks read, once per id.
   * Call: `markStaleRead(ids)` from `render`. Expects: ids of unread entries.
   * Output: none; a failure is ignored (the entries are hidden anyway and
   * the next fetch tries again only for ids not yet attempted).
   */
  function markStaleRead(ids: string[]): void {
    const fresh = ids.filter((id) => !autoRead.has(id));
    if (fresh.length === 0) return;
    fresh.forEach((id) => autoRead.add(id));
    void call('notifications.read', { ids: fresh }).catch(() => undefined);
  }

  /**
   * One line of the notification list.
   * Call: `notificationItem(entry, task)`. Expects: an unread entry and
   * its task when it is in the view.
   * Output: the `<li>` (title as text, plus the task's state now: the
   * event may be older than the task's state); a task entry shows its
   * task, any entry can be marked read.
   */
  function notificationItem(n: CdcNotification, task?: Task): HTMLLIElement {
    const li = document.createElement('li');
    const read = button('Przeczytane', 'secondary');
    read.addEventListener('click', () => void report(async () => {
      await call('notifications.read', { ids: [n.id] });
      render(await call('inbox.get', {}));
      return { text: '', kind: 'ok' };
    }));
    const text = n.taskId ? document.createElement('button') : el('div', '');
    if (text instanceof HTMLButtonElement) {
      text.type = 'button';
      text.title = 'Pokaż zadanie';
      text.addEventListener('click', () => highlight(n.taskId!)); // the text itself opens the task: one button less on a narrow row
    }
    text.className = 'note-text';
    text.append(el('span', n.title, 'note-title'));
    if (task) text.append(el('span', isFinished(task) ? 'Już zakończone ✓' : `Stan: ${STATE_BADGES[task.state]}`, 'muted')); // an old event must not contradict the task's state
    const actions = el('div', '', 'note-actions');
    actions.append(read);
    li.append(text, actions);
    return li;
  }

  /**
   * One row of the list.
   * Call: `row(task)`. Expects: a rendered view.
   * Output: the `<li>`: title (2 lines), badge, flags, Claude session mark.
   */
  function row(task: Task): HTMLLIElement {
    const v = view!;
    const li = document.createElement('li');
    li.className = 'row-task';
    li.dataset.id = task.id;
    li.dataset.finished = String(isFinished(task));
    li.dataset.selected = String(task.id === selectedId);
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'row-main';
    main.title = `${task.title}\n#${task.id.slice(-4)}`;
    const badge = el('span', STATE_BADGES[task.state], 'badge');
    badge.dataset.state = task.state;
    const hasThread = v.threads[task.id] !== undefined;
    const session = el('span', hasThread ? '● Sesja Claude' : '', 'session');
    session.dataset.has = String(hasThread);
    const line = el('span', '', 'line');
    const fresh = v.notifications.some((n) => n.taskId === task.id) ? [el('span', '● nowe', 'fresh')] : [];
    line.append(badge, ...fresh, ...flagLabels(task, nameOf).map((l) => el('span', l, 'flag')), session, el('span', taskMark(task, task.ownerSub ? (task.ownerSub === v.sub ? 'Ty' : nameOf(task.ownerSub)) : undefined, new Date(), false), 'mark'));
    main.append(el('span', task.title, 'title'), line);
    main.addEventListener('click', () => {
      selectedId = task.id;
      lostId = null;
      opened(task.id);
      render(view!);
    });
    li.append(main);
    return li;
  }

  /**
   * Opens the section of a task that was asked for (tray, notification).
   * Call: inside `render`, before drawing. Expects: `focus` set by `highlight`.
   * Output: none; waits (up to 15 s) until the task is in the view.
   */
  function reveal(next: InboxView): void {
    if (!focus) return;
    if (Date.now() > focus.until) { focus = null; return; }
    const task = next.tasks.find((t) => t.id === focus!.id);
    if (!task) return;
    section = sectionFor(task, next.sub);
    selectedId = task.id;
    lostId = null;
    focus = null;
  }

  /**
   * Fills the sidebar counters and marks the open section.
   * Call: `renderSidebar(counts)`. Output: none.
   */
  function renderSidebar(counts: Record<SectionId, number>, unread: number): void {
    for (const b of Array.from(document.querySelectorAll<HTMLElement>('#sidebar [data-section]'))) {
      const id = b.dataset.section as SectionId;
      markCurrent(b, id === section);
      b.dataset.attention = counts[id] + unread > 0 && id === 'nowe' ? 'true' : counts[id] > 0 && id === 'alarmy' ? 'alarm' : 'false';
      const total = id === 'nowe' ? counts[id] + unread : counts[id]; // one number: unread notifications and free tasks
      (b.querySelector('.count') as HTMLElement).textContent = total > 0 ? String(total) : '';
    }
  }

  /**
   * Draws the detail pane: the selected task's card, a note when it left
   * the section, or the "choose a task" hint.
   * Call: `renderDetail(next, visible)`. Output: none.
   */
  function renderDetail(next: InboxView, visible: Task[]): void {
    if (lostId && visible.some((t) => t.id === lostId)) { selectedId = lostId; lostId = null; } // it came back, or we followed it
    const keep = keepSelection(selectedId, visible.map((t) => t.id));
    if (keep.lost) { lostId = selectedId; selectedId = null; }
    const note = byId('detail-note');
    const goto = byId<HTMLButtonElement>('detail-goto');
    const detail = byId('detail');
    const panes = byId('panes');
    const task = keep.id ? visible.find((t) => t.id === keep.id) : undefined;
    closeActionDialogUnless(task?.id ?? null);
    const gone = lostId ? next.tasks.find((t) => t.id === lostId) : undefined;
    goto.hidden = true;
    note.hidden = task !== undefined;
    if (task) {
      detail.replaceChildren(item(task)); // forms live in the dialog, so a redraw loses no typing
    } else {
      detail.replaceChildren();
      if (lostId) {
        note.textContent = gone ? 'To zadanie nie jest już w tej sekcji.' : 'To zadanie zniknęło z Twojej listy (przekazane, zamknięte lub cofnięte).';
        if (gone) {
          const target = sectionFor(gone, next.sub);
          goto.textContent = `Pokaż w: ${SECTION_TITLES[target]}`;
          goto.onclick = () => { section = target; selectedId = gone.id; lostId = null; render(view!); };
          goto.hidden = false;
        }
      } else note.textContent = 'Wybierz zadanie z listy.';
    }
    panes.dataset.detail = String(task !== undefined || lostId !== null);
    renderTiles(next, task === undefined && lostId === null);
  }

  /**
   * Draws the four summary tiles shown in every section while no task is open:
   * what to do, what waits for acceptance, alarms, and the files state.
   * Call: `renderTiles(view, show)`. Output: none; hidden when `show` is false.
   */
  function renderTiles(next: InboxView, show: boolean): void {
    const box = byId('tiles');
    box.hidden = !show;
    byId('detail-note').hidden = show || byId('detail-note').hidden;
    if (!show) return;
    const counts = sectionCounts(next.tasks, next.sub);
    const sum = syncSummary(filesViewModel(next.files));
    const tile = (value: string, label: string, state: string, go: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tile';
      b.dataset.state = state;
      b.append(el('span', value, 'tile-value'), el('span', label, 'tile-label'));
      b.addEventListener('click', go);
      return b;
    };
    box.replaceChildren(
      tile(String(counts.moje), 'Moje do zrobienia', counts.moje > 0 ? 'info' : 'ok', () => select('moje')),
      tile(String(counts.do_akceptacji), 'Czeka na akceptację', counts.do_akceptacji > 0 ? 'info' : 'ok', () => select('do_akceptacji')),
      tile(String(counts.alarmy), 'Alarmy', counts.alarmy > 0 ? 'alarm' : 'ok', () => select('alarmy')),
      tile(sum.state === 'busy' && next.files.counts.unsent > 0 ? String(next.files.counts.unsent) : sum.state === 'ok' ? '✓' : sum.state === 'busy' ? '↑' : '!', sum.state === 'busy' && next.files.counts.unsent > 0 ? 'Plików do wysłania' : sum.text, sum.state, () => document.querySelector<HTMLElement>('#sidebar [data-go="files"]')?.click()),
    );
  }

  /**
   * Redraws the banner, sidebar counters, notifications, the list of
   * the open section, the detail pane and the status.
   * Call: `render(view)`. Expects: a logged-in view.
   * Output: none; without tasks the reason (switching to CDC, CDC
   * problem) is shown in the banner.
   */
  function render(next: InboxView): void {
    view = next;
    filesState = next.files.info.state;
    peopleOf.use(`${next.company}\n${next.email ?? ''}`);
    if (peopleOf.size() === 0 && next.tasks.length) void people().catch(() => undefined);
    const note = byId('tasks-note');
    note.textContent = next.tasksNote ?? '';
    note.hidden = !next.tasksNote;
    const autosave = byId('autosave');
    autosave.textContent = next.autosave ?? '';
    autosave.hidden = !next.autosave;
    reveal(next);
    const visible = sectionTasks(section, next.tasks, next.sub);
    const shown = visible.filter((t) => matchesQuery(t, query, nameOf, next.sub)); // the search narrows the list, not the selection
    const taskOf = (n: CdcNotification): Task | undefined => next.tasks.find((t) => t.id === n.taskId);
    const stale = next.notifications.filter((n) => { const t = taskOf(n); return t !== undefined && isFinished(t); }); // an event about a finished task is noise, not news
    markStaleRead(stale.map((n) => n.id));
    const loose = next.notifications.filter((n) => !stale.includes(n) && !next.tasks.some((t) => t.id === n.taskId && sectionFor(t, next.sub) === 'nowe')); // a notification about a free task is its "nowe" mark, counted once
    renderSidebar(sectionCounts(next.tasks, next.sub), loose.length);
    byId('section-title').textContent = SECTION_TITLES[section];
    const showNotes = section === 'nowe' && loose.length > 0;
    const listed = notesExpanded ? loose : loose.slice(0, NOTES_SHOWN);
    byId('notifications-head').hidden = !showNotes;
    byId('notifications-title').textContent = `Powiadomienia (${loose.length})`;
    const olderOnServer = showNotes && next.unread > next.notifications.length;
    byId('notifications-more').hidden = !olderOnServer;
    byId('notifications-more').textContent = olderOnServer ? `Pokazuję najnowsze; na serwerze jest ich ${next.unread}.` : '';
    byId('notifications').replaceChildren(...(showNotes ? listed.map((n) => notificationItem(n, taskOf(n))) : []));
    const expand = byId<HTMLButtonElement>('notifications-expand');
    expand.hidden = !showNotes || loose.length <= NOTES_SHOWN;
    expand.textContent = notesExpanded ? 'Pokaż mniej powiadomień' : `Pokaż wszystkie powiadomienia (${loose.length})`;
    const focusedRow = document.activeElement?.closest<HTMLElement>('.row-task')?.dataset.id;
    byId('rows').replaceChildren(...shown.map(row));
    if (focusedRow) rowElement(focusedRow)?.querySelector<HTMLElement>('.row-main')?.focus(); // a redraw keeps the keyboard where it was
    const empty = byId('rows-empty');
    empty.hidden = shown.length > 0;
    empty.textContent = query.trim() !== '' && visible.length > 0 ? 'Nic nie pasuje do wyszukiwania.' : next.tasks.length === 0 && section !== 'alarmy' ? 'Brak zadań. Powiadomimy Cię, gdy coś się pojawi.' : section === 'alarmy'
      ? 'Brak alarmów w zadaniach, w których bierzesz udział. Alarmy wolnych zadań widać na ich liście w „Nowe”.'
      : 'Brak zadań w tej sekcji.';
    renderDetail(next, visible);
    const text = statusText(next);
    // The routine "Zaktualizowano …" is shown once per fetch (not on every redraw by a click) and fades by itself.
    if (next.offline || text === '' || next.updatedAt !== shownUpdate || !text.startsWith('Zaktualizowano')) setStatus(text, next.offline ? 'error' : 'info');
    shownUpdate = next.updatedAt;
    flash.apply();
  }

  /**
   * Fetches the inbox now and redraws it.
   * Call: `refresh()` (button, window focus). Expects: nothing.
   * Output: none; errors become Polish messages.
   */
  function refresh(): void {
    call('inbox.refresh', {}).then(render).catch((e) => setStatus(messageFor(e), 'error'));
  }

  /**
   * Finds the card of a task in the detail pane.
   * Call: `taskElement(id)`. Expects: a task id.
   * Output: the element or undefined when the task is not shown.
   */
  function taskElement(taskId: string): HTMLElement | undefined {
    return Array.from(document.querySelectorAll<HTMLElement>('.task')).find((el) => el.dataset.id === taskId);
  }

  /** The list row of a task (the flash goes there). */
  const rowElement = (taskId: string): HTMLElement | undefined =>
    Array.from(document.querySelectorAll<HTMLElement>('.row-task')).find((el) => el.dataset.id === taskId);

  const flash = flasher(rowElement, '.row-task.flash');

  /**
   * Shows a task that was asked for: opens its section, selects it and
   * makes its row flash for 5 s; marks its notifications read (its
   * flags stay).
   * Call: `highlight(id)` when the app was opened on a task.
   * Expects: a task id; a task not on the list yet is shown when it
   * appears (up to 15 s; the inbox is fetched at once).
   * Output: none.
   */
  function highlight(taskId: string): void {
    focus = { id: taskId, until: Date.now() + 15_000 };
    if (view) render(view);
    if (!flash.request(taskId)) refresh();
    opened(taskId);
  }

  /**
   * Opens a section of the sidebar.
   * Call: `select(section)`. Output: none; the selection is cleared.
   */
  function select(next: SectionId): void {
    section = next;
    selectedId = null;
    lostId = null;
    if (view) render(view);
  }

  byId('refresh').addEventListener('click', refresh);
  byId('notifications-expand').addEventListener('click', () => { notesExpanded = !notesExpanded; if (view) render(view); });
  byId('notifications-read-all').addEventListener('click', () => void report(async () => {
    await call('notifications.readAll', {});
    render(await call('inbox.get', {}));
    return { text: 'Oznaczono jako przeczytane.', kind: 'ok' };
  }));
  const search = byId<HTMLInputElement>('task-search');
  search.addEventListener('input', () => { query = search.value; if (view) render(view); });
  search.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Escape') return;
    e.stopPropagation();
    search.value = '';
    query = '';
    search.blur();
    if (view) render(view);
  });
  byId('rows').addEventListener('keydown', (e) => {
    const key = (e as KeyboardEvent).key;
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
    const mains = Array.from(byId('rows').querySelectorAll<HTMLElement>('.row-main'));
    const at = mains.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    mains[Math.max(0, Math.min(mains.length - 1, at + (key === 'ArrowDown' ? 1 : -1)))]?.focus();
  });
  byId('detail-back').addEventListener('click', () => {
    selectedId = null;
    lostId = null;
    if (view) render(view);
  });
  return { render, refresh, highlight, select };
}
