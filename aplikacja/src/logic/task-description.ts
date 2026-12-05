// Description of the task card: what to show and when to fold it. Pure rules, no DOM.
import type { Task } from '@cognifly/wspolne/api';

/** More line breaks than this fold the description behind "Pokaż więcej". */
const MAX_BREAKS = 3;

/** More characters than this fold the description behind "Pokaż więcej". */
const MAX_CHARS = 240;

/**
 * Tells whether the task has a description that says more than its title.
 *
 * Call: `hasOwnDescription(task)`.
 * Expects: a task.
 * Output: true for a non-blank description that differs from the title.
 */
export function hasOwnDescription(task: Task): boolean {
  const text = (task.description ?? '').trim();
  return text !== '' && text !== task.title.trim();
}

/**
 * Text of the description line.
 *
 * Call: `descriptionText(task)`.
 * Expects: a task.
 * Output: the description as it is; "Brak opisu." when empty and
 * "Brak dodatkowego opisu." when it only repeats the title.
 */
export function descriptionText(task: Task): string {
  const text = task.description ?? '';
  if (text.trim() === '') return 'Brak opisu.';
  return hasOwnDescription(task) ? text : 'Brak dodatkowego opisu.';
}

/**
 * Tells whether a description is long enough to fold.
 *
 * Call: `needsExpand(text)`.
 * Expects: the description text.
 * Output: true for more than 3 line breaks or more than 240 characters
 * (a fixed rule: the window width does not change it).
 */
export function needsExpand(text: string): boolean {
  return text.length > MAX_CHARS || text.split('\n').length - 1 > MAX_BREAKS;
}
