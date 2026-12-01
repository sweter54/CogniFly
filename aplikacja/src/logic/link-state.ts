// Whether the inbox has anything to show: when the tasks cannot be reached
// the window shows one panel (logo, reason, actions) instead of empty panes.

import type { LinkStatus } from './company-rows.js';

/** The part of the inbox view this rule reads. */
export interface LinkView {
  loggedIn: boolean;
  workFolder: string;
  offline: boolean;
  updatedAt: string | null;
  tasksNote: string | null;
  /** The app does not know which company to work in: the person must choose. */
  chooseCompany: boolean;
  /** Why work is stopped (Polish) or `null`. */
  blocked: string | null;
  /** The person's companies (only the count is read). */
  companies: readonly unknown[];
}

/** Text shown when the person must choose a company. */
export const CHOOSE_COMPANY_TEXT = 'Wybierz firmę, w której chcesz pracować.';

/**
 * State of the link to the tasks of the active company.
 *
 * Call: `linkStatus(view)`.
 * Expects: the inbox view.
 * Output: `brak` when the server did not answer (also with a note),
 * `odmowa` when it answered with a note, `sprawdzam` before the first
 * successful poll, else `ok`.
 */
export function linkStatus(view: LinkView): LinkStatus {
  if (view.offline) return 'brak';
  if (view.tasksNote) return 'odmowa';
  return view.updatedAt === null ? 'sprawdzam' : 'ok';
}

/** Text shown when the server did not answer and nothing was ever loaded. */
export const NO_LINK_TEXT = 'Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.';

/**
 * Tells whether the tasks are out of reach.
 *
 * Call: `linkState(view)`.
 * Expects: the inbox view.
 * Output: `down` when a person who finished the setup has no tasks to
 * show: work is stopped and there is another company to choose, the
 * app must choose a company, the server gave a note (switching to CDC,
 * refused, unreachable) or did not answer before the first successful
 * poll; `message` says why (Polish); `choice` tells that the cure is
 * picking a company. Offline after a successful poll keeps the tasks
 * on screen (`down` false); with one company a stop is only a banner.
 */
export function linkState(view: LinkView): { down: boolean; message: string; choice: boolean } {
  if (!view.loggedIn || view.workFolder === '') return { down: false, message: '', choice: false };
  if (view.blocked !== null && view.companies.length > 1) return { down: true, message: view.blocked, choice: true };
  if (view.chooseCompany) return { down: true, message: CHOOSE_COMPANY_TEXT, choice: true };
  if (view.tasksNote) return { down: true, message: view.tasksNote, choice: false };
  if (view.offline && view.updatedAt === null) return { down: true, message: NO_LINK_TEXT, choice: false };
  return { down: false, message: '', choice: false };
}
