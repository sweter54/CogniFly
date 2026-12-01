// One-line description of what each task action does (shown under the
// label in the detail pane). Fixed Polish text: never data from CDC.
import type { Task } from '@cognifly/wspolne/api';
import type { Action } from './actions.js';

/** What happens when the person uses the action. */
export const ACTION_HINTS: Record<Action, string> = {
  biore: 'Zadanie będzie moje',
  przekaz: 'Niech zajmie się inna osoba',
  zmien_kandydatow: 'Zmień, kto może wziąć zadanie',
  oddaj_do_akceptacji: 'Skończone, niech ktoś sprawdzi',
  zakoncz: 'Zrobione, bez akceptacji',
  nie_moge: 'Oddaj zadanie z powodem; wróci jako wolne',
  zaakceptuj: 'Przyjmij wynik',
  do_poprawy: 'Odeślij z uwagą',
  anuluj: 'Zamknij bez wykonania',
  pracuj_w_claude: 'Otwórz sesję Claude dla tego zadania',
  kontynuuj_tutaj: 'Kontynuuj od zapisanego stanu',
};

/** Hint of the "Nowy wątek" button that sits next to "Wróć do wątku w Claude". */
export const NEW_THREAD_HINT = 'Zacznij od nowa, bez poprzedniego wątku';

/**
 * Tells whether "Oddaj do akceptacji" must name the acceptor from the start.
 *
 * Call: `acceptorFirst(task, sub)`.
 * Expects: the task and the person's CDC `sub` (null when unknown).
 * Output: true when the task has no requester or the person is the
 * requester: the default acceptor is the requester, who may not accept
 * their own work (and a missing one is no one), so a send without a
 * name would only be refused. False when someone else requested it:
 * the default (the requester) works, naming another person is optional.
 */
export function acceptorFirst(task: Task, sub: string | null): boolean {
  return task.requester === undefined || task.requester === sub;
}

/**
 * Tells whether the open dialog still belongs to what is shown.
 *
 * Call: `dialogStillValid(dialogTaskId, shownTaskId)` after every redraw.
 * Expects: the task the dialog was opened for (null when closed) and
 * the task shown in the detail pane (null when none).
 * Output: false when the dialog is open for a task that is no longer
 * shown (it must close: sending would act on an invisible task).
 */
export function dialogStillValid(dialogTaskId: string | null, shownTaskId: string | null): boolean {
  return dialogTaskId === null || dialogTaskId === shownTaskId;
}
