// Inbox screen: the person's CDC tasks with role-based buttons, flag
// labels, unread notifications, the switching state and the autosave
// indicator. Task text is inserted with textContent only (it is data).
import type { Person, Task } from '@cognifly/wspolne/api';
import type { CdcNotification } from '@cognifly/wspolne/cdc';
import { flagLabels } from '../../logic/actions.js';
import { displayOrder, isFinished, STATE_BADGES, taskMeta } from '../../logic/inbox-view.js';
import type { HwState } from '../../logic/heartwood.js';
import type { InboxView } from '../protocol.js';
import { button, byId, el, flasher, messageFor, setStatus, type Call } from '../ui.js';
import { wireActions, type Outcome } from './task-actions.js';
import { wireFiles } from './task-files.js';

/** Handle returned by `mountInbox`. */
export interface InboxScreen {
  render(view: InboxView): void;
  /** Fetches the inbox now (e.g. when the user comes back). */
  refresh(): void;
  /** Scrolls to a task and makes its state badge flash. */
  highlight(taskId: string): void;
}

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
  if (view.tasks.length === 0) return 'Brak zadań. Powiadomimy Cię, gdy coś się pojawi.';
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
  let filesState: HwState = 'disabled';
  let peopleList: Promise<Person[]> | null = null;
  const names = new Map<string, string>();

  /**
   * Company members (with `sub`), fetched once; names fill `names`.
   * Call: `people()`. Expects: nothing.
   * Output: the list (a failed fetch is retried next time).
   */
  function people(): Promise<Person[]> {
    peopleList ??= call('people.list', {}).then((r) => {
      for (const p of r.people) if (p.sub) names.set(p.sub, p.osoba);
      if (view) render(view);
      return r.people;
    }).catch((e) => {
      peopleList = null;
      throw e;
    });
    return peopleList;
  }

  /**
   * Name of a person known by `sub` (the `sub` until names load).
   * Call: `nameOf(sub)`. Output: the name.
   */
  const nameOf = (sub: string): string => names.get(sub) ?? sub;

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
    return report(async () => {
      const outcome = await action();
      render(await call('inbox.refresh', {}));
      return outcome;
    }, onError);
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
    (li.querySelector('.flags') as HTMLElement).replaceChildren(...flagLabels(task, nameOf).map((l) => el('li', l)));
    (li.querySelector('.saved') as HTMLElement).textContent = v.savedState[task.id] ?? '';
    (li.querySelector('.meta') as HTMLElement).textContent = taskMeta(task, nameOf);
    wireActions(li, task, {
      sub: v.sub, thread: v.threads[task.id], takenHere: v.takenHere.includes(task.id), call, act, report, people,
    });
    wireFiles(li, task.id, filesState, call);
    li.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('button, input, select, textarea, details')) opened(task.id);
    });
    return li;
  }

  /**
   * One line of the notification list.
   * Call: `notificationItem(entry)`. Expects: an unread entry.
   * Output: the `<li>` (title as text); a task entry shows its task,
   * any entry can be marked read.
   */
  function notificationItem(n: CdcNotification): HTMLLIElement {
    const li = document.createElement('li');
    const read = button('Przeczytane', 'secondary');
    read.addEventListener('click', () => void report(async () => {
      await call('notifications.read', { ids: [n.id] });
      render(await call('inbox.get', {}));
      return { text: '', kind: 'ok' };
    }));
    li.append(el('span', n.title), read);
    if (n.taskId) {
      const show = button('Pokaż zadanie', 'secondary');
      show.addEventListener('click', () => highlight(n.taskId!));
      li.insertBefore(show, read);
    }
    return li;
  }

  /**
   * Redraws the banner, notifications, both lists and the status.
   * Call: `render(view)`. Expects: a logged-in view.
   * Output: none; open tasks on top, finished ones under
   * "Zakończone (n)"; without tasks the reason (switching to CDC, CDC
   * problem) is shown in the banner.
   */
  function render(next: InboxView): void {
    view = next;
    filesState = next.files.info.state;
    if (names.size === 0 && next.tasks.length) void people().catch(() => undefined);
    const note = byId('tasks-note');
    note.textContent = next.tasksNote ?? '';
    note.hidden = !next.tasksNote;
    const autosave = byId('autosave');
    autosave.textContent = next.autosave ?? '';
    autosave.hidden = !next.autosave;
    byId('notifications-title').hidden = next.notifications.length === 0;
    byId('notifications').replaceChildren(...next.notifications.map(notificationItem));
    const ordered = displayOrder(next.tasks);
    const done = ordered.filter(isFinished);
    const active = document.activeElement?.matches('.reason, .result') ? document.activeElement : null;
    const typingId = active ? (active.closest('.task') as HTMLElement | null)?.dataset.id : undefined;
    const typingSel = active?.matches('.result') ? '.result' : '.reason';
    byId('list').replaceChildren(...ordered.filter((t) => !isFinished(t)).map(item));
    if (typingId) taskElement(typingId)?.querySelector<HTMLElement>(typingSel)?.focus(); // keep typing
    byId('done-list').replaceChildren(...done.map(item));
    const title = byId('done-title');
    title.hidden = done.length === 0;
    title.textContent = `Zakończone (${done.length})`;
    setStatus(statusText(next), next.offline ? 'error' : 'info');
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
   * Finds the list element of a task.
   * Call: `taskElement(id)`. Expects: a task id.
   * Output: the element or undefined when it is not on the list.
   */
  function taskElement(taskId: string): HTMLElement | undefined {
    return Array.from(document.querySelectorAll<HTMLElement>('.task')).find((el) => el.dataset.id === taskId);
  }

  const flash = flasher(taskElement, '.task.flash');

  /**
   * Draws attention to one task for 5 s and marks its notifications
   * read (opening a task reads them; its flags stay).
   * Call: `highlight(id)` when the app was opened on a task.
   * Expects: a task id; a task not on the list yet is highlighted
   * when it appears (up to 15 s; the inbox is fetched at once).
   * Output: none.
   */
  function highlight(taskId: string): void {
    if (!flash.request(taskId)) refresh();
    opened(taskId);
  }

  byId('refresh').addEventListener('click', refresh);
  return { render, refresh, highlight };
}
