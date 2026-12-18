// What a person may do with a CDC v2 task and how its flags read.
// Pure rules (spec §3.5): roles come from the task fields and the
// person's `sub`; texts of people (notes, reasons) are quoted data.
import type { Task } from '@cognifly/wspolne/api';
import { oneLine } from './notify.js';

/** A button of a task. */
export type Action =
  | 'biore' | 'przekaz' | 'zmien_kandydatow' | 'oddaj_do_akceptacji' | 'zakoncz' | 'nie_moge'
  | 'zaakceptuj' | 'do_poprawy' | 'anuluj' | 'pracuj_w_claude' | 'kontynuuj_tutaj';

/** What this computer knows about the task beside CDC. */
export interface LocalContext {
  /** A Claude thread of this task is recorded on this computer. */
  hasThread?: boolean;
  /**
   * The person took the task in this app run ("Biorę" here). Kept in
   * memory only, by design: after an app restart a task taken
   * earlier, with no local thread, shows "Kontynuuj tutaj" (spec
   * §3.11: continuing from the saved state is then the right offer).
   */
  takenHere?: boolean;
}

/** Likeliest next step first: the card fills the first of these it offers and puts it on top. */
const MAIN_ORDER: readonly Action[] = ['biore', 'zaakceptuj', 'pracuj_w_claude', 'kontynuuj_tutaj', 'oddaj_do_akceptacji'];

/**
 * The action a card makes its main button.
 *
 * Call: `mainAction(actionsFor(task, sub, local))`.
 * Expects: the actions offered to the person.
 * Output: "Biorę", "Zaakceptuj", then working in Claude (the next step of a
 * task in progress), then handing in; `undefined` when none is offered.
 */
export function mainAction(actions: readonly Action[]): Action | undefined {
  return MAIN_ORDER.find((a) => actions.includes(a));
}

/** Button text of each action (the Claude buttons: see `actionLabel`). */
const LABELS: Record<Action, string> = {
  biore: 'Biorę', przekaz: 'Przekaż…', zmien_kandydatow: 'Zmień kandydatów…', oddaj_do_akceptacji: 'Oddaj do akceptacji…',
  zakoncz: 'Zakończ sam', nie_moge: 'Zwróć…', zaakceptuj: 'Zaakceptuj', do_poprawy: 'Do poprawy…', anuluj: 'Anuluj zadanie',
  pracuj_w_claude: 'Pracuj w Claude', kontynuuj_tutaj: 'Kontynuuj w Edytorze',
};

/** Alarm kinds with their Polish names. */
const ALARMS: Record<string, string> = { nikt_nie_wzial: 'nikt nie wziął', termin: 'termin', utknelo: 'utknęło' };

/** Waiting kinds with their Polish phrase. */
const WAITING: Record<string, string> = { klient: 'na klienta', osoba: 'na osobę', system: 'na system' };

/**
 * Buttons of one task for the person, roles summed (spec §3.5).
 *
 * Call: `actionsFor(task, sub, { hasThread, takenHere })`.
 * Expects: a v2 task, the person's `sub` (null/'' when unknown) and
 * what this computer knows; without `local` a thread is assumed.
 * Output: buttons in table order without repeats; none when `sub` is
 * unknown or the task is closed. `kontynuuj_tutaj` replaces
 * `pracuj_w_claude` for my own task in progress that has no local
 * thread and was not just taken here.
 */
export function actionsFor(task: Task, sub: string | null, local: LocalContext = { hasThread: true }): Action[] {
  if (!sub) return [];
  const rows: Action[][] = [
    candidateRow(task, sub), returnedRow(task, sub), ownerRow(task, sub, local), acceptorRow(task, sub), requesterRow(task, sub),
  ];
  return [...new Set(rows.flat())];
}

/**
 * Row "wolne × kandydat (albo brak kandydatów)".
 *
 * Call: `candidateRow(task, sub)`.
 * Output: take and hand over for a free task offered to the person.
 */
function candidateRow(task: Task, sub: string): Action[] {
  const offered = task.candidates.length === 0 || task.candidates.includes(sub);
  return task.state === 'wolne' && offered ? ['biore', 'przekaz'] : [];
}

/**
 * Row "wolne ze returned × zlecający".
 *
 * Call: `returnedRow(task, sub)`.
 * Output: change candidates and cancel for the requester of a
 * returned free task ("zostaw" needs no button).
 */
function returnedRow(task: Task, sub: string): Action[] {
  return task.state === 'wolne' && task.returned !== undefined && task.requester === sub ? ['zmien_kandydatow', 'anuluj'] : [];
}

/**
 * Row "w_trakcie × właściciel-osoba".
 *
 * Call: `ownerRow(task, sub, local)`.
 * Output: the owner's buttons, the Claude button second; it is
 * `kontynuuj_tutaj` when this computer has no thread and did not just
 * take the task.
 */
function ownerRow(task: Task, sub: string, local: LocalContext): Action[] {
  const person = task.ownerKind === undefined || task.ownerKind === 'osoba';
  if (task.state !== 'w_trakcie' || task.ownerSub !== sub || !person) return [];
  const claude: Action = local.hasThread === false && local.takenHere !== true ? 'kontynuuj_tutaj' : 'pracuj_w_claude';
  return ['oddaj_do_akceptacji', claude, 'zakoncz', 'nie_moge', 'przekaz'];
}

/**
 * Row "do_akceptacji × akceptujący".
 *
 * Call: `acceptorRow(task, sub)`.
 * Output: accept and send back for the named acceptor.
 */
function acceptorRow(task: Task, sub: string): Action[] {
  return task.state === 'do_akceptacji' && task.acceptorSub === sub ? ['zaakceptuj', 'do_poprawy'] : [];
}

/**
 * Row "wolne, w_trakcie, do_akceptacji × zlecający-osoba".
 *
 * Call: `requesterRow(task, sub)`.
 * Output: cancel for the requester of an open task.
 */
function requesterRow(task: Task, sub: string): Action[] {
  const open = task.state === 'wolne' || task.state === 'w_trakcie' || task.state === 'do_akceptacji';
  return open && task.requester === sub ? ['anuluj'] : [];
}

/**
 * Labels shown under the task title.
 *
 * Call: `flagLabels(task, nameOf?)`.
 * Expects: a v2 task; `nameOf` turns a `sub` into a person's name
 * (identity by default).
 * Output: in order: "Zwrócone: „powód” (osoba)", "Do poprawy: „uwagi”
 * (osoba)", "Alarm: <rodzaj>" (unknown kind: "Alarm"), "Czeka na
 * klienta do 5.12" (with the note quoted). Notes are made one line
 * and quoted; they are text for `textContent`, never HTML. Reading a
 * notification never removes a flag: labels follow the task only.
 */
export function flagLabels(task: Task, nameOf: (sub: string) => string = (s) => s): string[] {
  const labels: string[] = [];
  if (task.returned) labels.push(`Zwrócone: „${oneLine(task.returned.note)}” (${nameOf(task.returned.by)})`);
  if (task.review && task.state === 'w_trakcie') labels.push(`Do poprawy: „${oneLine(task.review.note)}” (${nameOf(task.review.by)})`);
  if (task.alarm) labels.push(alarmLabel(task.alarm.kind));
  if (task.waitingFor) labels.push(waitingLabel(task.waitingFor));
  return labels;
}

/**
 * Label of an alarm.
 *
 * Call: `alarmLabel('termin')`.
 * Output: "Alarm: termin"; an unknown kind gives "Alarm".
 */
function alarmLabel(kind: string): string {
  return Object.hasOwn(ALARMS, kind) ? `Alarm: ${ALARMS[kind]}` : 'Alarm';
}

/**
 * Label of a waiting flag.
 *
 * Call: `waitingLabel(task.waitingFor)`.
 * Output: "Czeka na klienta do 5.12: „note”" without the parts that
 * are missing; an unknown kind gives "Czeka".
 */
function waitingLabel(w: NonNullable<Task['waitingFor']>): string {
  const head = Object.hasOwn(WAITING, w.kind) ? `Czeka ${WAITING[w.kind]}` : 'Czeka';
  const date = w.until ? shortDate(w.until) : '';
  const note = w.note ? oneLine(w.note) : '';
  return `${head}${date ? ` do ${date}` : ''}${note ? `: „${note}”` : ''}`;
}

/**
 * Day and month of a time, in the computer's time zone.
 *
 * Call: `shortDate('2026-12-05T11:00:00Z')`.
 * Expects: an ISO time.
 * Output: e.g. "5.12"; `''` for an unreadable time.
 */
export function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getDate()}.${d.getMonth() + 1}`;
}

/**
 * Number shown on the app icon.
 *
 * Call: `badgeCount(notifications.unread)`.
 * Expects: the full unread count from CDC.
 * Output: a non-negative integer (bad values give 0).
 */
export function badgeCount(unread: number): number {
  return Number.isFinite(unread) && unread > 0 ? Math.floor(unread) : 0;
}

/**
 * Text of a task button.
 *
 * Call: `actionLabel('pracuj_w_claude', hasThread)`.
 * Expects: an action and whether this computer has a thread of the
 * task.
 * Output: the Polish label; "Pracuj w Claude" with a local thread
 * reads "Wróć do wątku w Claude" (a second button opens a new one).
 */
export function actionLabel(action: Action, hasThread: boolean): string {
  return action === 'pracuj_w_claude' && hasThread ? 'Wróć do wątku w Claude' : LABELS[action];
}

/**
 * Tells whether a refusal means "ask the person who accepts".
 *
 * Call: `needsAcceptorChoice(error.code)` after "Oddaj do akceptacji".
 * Expects: the code of the refusal.
 * Output: true for `ZLY_AKCEPTUJACY`: the app shows the person
 * picker instead of guessing (spec §3.4).
 */
export function needsAcceptorChoice(code: string): boolean {
  return code === 'ZLY_AKCEPTUJACY';
}
