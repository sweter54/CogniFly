// Tabs of the task card: Opis, Akcje, Pliki. Pure rules, no DOM.
import type { Task } from '@cognifly/wspolne/api';

/** Tabs of the task card. */
export type TaskTab = 'opis' | 'akcje' | 'pliki';

/** Tabs in display order. */
export const TASK_TABS: readonly TaskTab[] = ['opis', 'akcje', 'pliki'];

/** Polish tab names. */
export const TAB_LABELS: Record<TaskTab, string> = { opis: 'Opis', akcje: 'Akcje', pliki: 'Pliki' };

/** True when the task has a description that says more than its title. */
function hasOwnDescription(task: Task): boolean {
  const text = (task.description ?? '').trim();
  return text !== '' && text !== task.title.trim();
}

/**
 * The tab a task opens on before the person chose one.
 *
 * Call: `defaultTab(task)`.
 * Expects: a task.
 * Output: `opis` when the description says more than the title, else
 * `akcje` (an empty or repeated description has nothing to read).
 */
export function defaultTab(task: Task): TaskTab {
  return hasOwnDescription(task) ? 'opis' : 'akcje';
}

/**
 * Text of the Opis tab.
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
 * The tab an arrow key moves to.
 *
 * Call: `nextTab('opis', 'ArrowRight')`.
 * Expects: the current tab and `ArrowLeft` or `ArrowRight`.
 * Output: the neighbouring tab; the ends wrap around.
 */
export function nextTab(current: TaskTab, key: 'ArrowLeft' | 'ArrowRight'): TaskTab {
  const at = TASK_TABS.indexOf(current);
  const step = key === 'ArrowRight' ? 1 : -1;
  return TASK_TABS[(at + step + TASK_TABS.length) % TASK_TABS.length]!;
}
