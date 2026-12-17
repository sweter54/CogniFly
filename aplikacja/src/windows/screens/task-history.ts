// "Historia i wyniki" of a task card: read from CDC when the section is
// opened, then kept for the session. Texts come from CDC (people write
// results): they go into the page via textContent only.
import type { HistoryLine, TaskHistory } from '../../logic/task-history.js';
import { el, messageFor, type Call } from '../ui.js';

/** Last read per task, so a redraw of the card keeps what was shown. */
const shown = new Map<string, TaskHistory>();
/** Cards whose section the person opened (the card is redrawn on every refresh, the section stays open). */
const opened = new Set<string>();

/**
 * One line: the text, then when and by whom.
 *
 * Call: `lineItem(line, nameOf)`.
 * Expects: a history line; `nameOf` turning a `sub` into a name.
 * Output: the `<li>`; `system:…` actors read as "system".
 */
function lineItem(l: HistoryLine, nameOf: (sub: string) => string): HTMLLIElement {
  const li = el('li', '');
  const date = l.at ? new Date(l.at) : null;
  const when = date && !Number.isNaN(date.getTime())
    ? date.toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
  const who = l.actor === '' ? '' : l.actor.startsWith('system:') ? 'system' : nameOf(l.actor);
  li.append(el('span', l.text), el('span', [when, who].filter(Boolean).join(' · '), 'when'));
  return li;
}

/**
 * Draws a history into the section.
 *
 * Call: `draw(li, history, nameOf)`.
 * Expects: the task template.
 * Output: none; a part CDC could not give is named in a note.
 */
function draw(li: HTMLElement, h: TaskHistory, nameOf: (sub: string) => string): void {
  li.querySelector('.history-results')!.replaceChildren(...h.results.map((l) => lineItem(l, nameOf)));
  li.querySelector('.history-events')!.replaceChildren(...h.events.map((l) => lineItem(l, nameOf)));
  const note = li.querySelector<HTMLElement>('.history-note')!;
  note.hidden = h.missing.length === 0;
  note.textContent = h.missing.length ? `Nie udało się odczytać: ${h.missing.join(', ')}.` : '';
}

/**
 * Sets up the "Historia i wyniki" section of a task card.
 *
 * Call: `wireHistory(li, task.id, call, nameOf)` for the shown task item.
 * Expects: the task template.
 * Output: none; opening the section reads the history (the last data shows
 * meanwhile); a redraw of an open card keeps it open without reading again;
 * a failure is said in the note.
 */
export function wireHistory(li: HTMLElement, taskId: string, call: Call, nameOf: (sub: string) => string): void {
  const details = li.querySelector<HTMLDetailsElement>('.task-history')!;
  const last = shown.get(taskId);
  if (last) draw(li, last, nameOf);
  let restored = opened.has(taskId) && last !== undefined;
  if (restored) details.open = true;
  details.addEventListener('toggle', () => {
    if (details.open) opened.add(taskId);
    else opened.delete(taskId);
    if (restored) { restored = false; return; } // the redraw reopened it: the data is already shown
    if (!details.open) return;
    void call('task.history', { id: taskId }).then((r) => {
      shown.set(taskId, r.history);
      if (li.isConnected) draw(li, r.history, nameOf);
    }, (e: unknown) => {
      const note = li.querySelector<HTMLElement>('.history-note')!;
      note.hidden = false;
      note.textContent = messageFor(e);
    });
  });
}
