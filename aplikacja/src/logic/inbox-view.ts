// Pure presentation rules of the inbox list (no DOM): order of tasks,
// state names and the secondary line of a CDC v2 task.
import type { Task, TaskState } from '@cognifly/wspolne/api';
import { oneLine } from './notify.js';

/** States after which nothing more is expected. */
const FINISHED_STATES: readonly TaskState[] = ['zrobione', 'anulowane'];

/** Badge text per state (what the user sees first). */
export const STATE_BADGES: Record<TaskState, string> = {
  wolne: 'Do wzięcia', w_trakcie: 'W trakcie', do_akceptacji: 'Do akceptacji', zrobione: 'Zrobione ✓', anulowane: 'Anulowane',
};

/**
 * Tells whether a task is finished.
 *
 * Call: `isFinished(task)`.
 * Expects: a task.
 * Output: true for `zrobione` and `anulowane`.
 */
export function isFinished(task: Task): boolean {
  return FINISHED_STATES.includes(task.state);
}

/**
 * Tells whether a task matches the text typed into the list search.
 *
 * Call: `matchesQuery(task, 'faktur ania', nameOf, mySub)`.
 * Expects: a task; the typed text (any case); `nameOf` turning a `sub` into
 * a name; `mySub` of the person ("Ty" is searchable for their own tasks).
 * Output: true when every word of the text occurs in the title, the id (whole
 * or its last 4 characters), the doer's name or the state's badge;
 * an empty text matches everything.
 */
export function matchesQuery(task: Task, query: string, nameOf: (sub: string) => string = (s) => s, mySub: string | null = null): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const who = task.ownerSub ? (task.ownerSub === mySub ? 'ty' : nameOf(task.ownerSub)) : '';
  const hay = `${task.title} ${task.id} ${who} ${STATE_BADGES[task.state]}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/**
 * Orders tasks for display: open ones first, finished ones last.
 *
 * Call: `displayOrder(tasks)`.
 * Expects: tasks from CDC.
 * Output: a new array; the CDC order is kept inside each group.
 */
export function displayOrder(tasks: readonly Task[]): Task[] {
  return [...tasks.filter((t) => !isFinished(t)), ...tasks.filter(isFinished)];
}

/**
 * Secondary line of a task: who works on it, who accepts it, progress.
 *
 * Call: `taskMeta(task, nameOf, mySub)`.
 * Expects: a task; `nameOf` turns a `sub` into a person's name; `mySub` is the
 * signed-in person (their own tasks say "Ty", not their e-mail again).
 * Output: Polish parts joined by ` · ` (progress is the owner's text:
 * one line); `''` when none applies.
 */
export function taskMeta(task: Task, nameOf: (sub: string) => string = (s) => s, mySub: string | null = null): string {
  const parts: string[] = [];
  if (task.processingBy) parts.push(`pracuje: ${oneLine(task.processingBy.label)}`);
  else if (task.ownerSub) parts.push(`osoba: ${task.ownerSub === mySub ? 'Ty' : nameOf(task.ownerSub)}`);
  if (task.state === 'do_akceptacji' && task.acceptorSub) parts.push(`akceptuje: ${nameOf(task.acceptorSub)}`);
  if (task.progress) parts.push(`postęp: ${oneLine(task.progress)}`);
  return parts.join(' · ');
}

/**
 * Short marker that tells apart tasks with the same title.
 *
 * Call: `taskMark(task, who?, now?, withId?)`; `withId` false leaves the `#id` out (the list shows only who and when).
 * Expects: a task (`id` like `zad_0123456789ab`, `createdAt` an ISO time);
 * `who` the name of the person doing it (when the task has one).
 * Output: `[<who> · ]#<last 4 characters of the id> · <dd.mm>` of the
 * creation day (with the year when it is not the current one); only the
 * id part when the date cannot be read.
 */
export function taskMark(task: Task, who?: string, now: Date = new Date(), withId = true): string {
  const tag = withId ? `#${task.id.slice(-4)}` : '';
  const prefix = who ? `${who} · ` : '';
  const created = new Date(task.createdAt);
  if (Number.isNaN(created.getTime())) return (prefix + tag).replace(/ · $/, '');
  const two = (n: number): string => String(n).padStart(2, '0');
  const year = created.getFullYear() === now.getFullYear() ? '' : `.${created.getFullYear()}`;
  return `${prefix}${tag ? `${tag} · ` : ''}${two(created.getDate())}.${two(created.getMonth() + 1)}${year}`;
}
