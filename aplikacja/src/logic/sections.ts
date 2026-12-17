// Sections of the inbox sidebar (pure rules, no DOM): which tasks each
// section shows (Nowe and Alarmy come from `classifyTasks`, the rule set of
// the tray and the session hook too, so the same word means the same number
// there; Alarmy also lists returned tasks; Do akceptacji also lists what the
// person waits on, the tray counts only what they must accept), the counters, which section a task is found in, and
// whether the selected task is still visible after a refresh.
import type { Task } from '@cognifly/wspolne/api';
import { classifyTasks } from '@cognifly/wspolne/podsumowanie';
import { isFinished } from './inbox-view.js';

/** Sections of the sidebar that list tasks. */
export type SectionId = 'moje' | 'nowe' | 'do_akceptacji' | 'alarmy' | 'wszystkie' | 'zakonczone';

/** Polish section names. */
export const SECTION_TITLES: Record<SectionId, string> = {
  moje: 'Moje', nowe: 'Nowe', do_akceptacji: 'Do akceptacji', alarmy: 'Alarmy', wszystkie: 'Wszystkie otwarte', zakonczone: 'Zakończone',
};

/** Order in which the app looks for the section of a task it must show. */
export const FOCUS_ORDER: readonly SectionId[] = ['nowe', 'moje', 'do_akceptacji', 'alarmy', 'wszystkie'];

const SECTIONS = Object.keys(SECTION_TITLES) as SectionId[];

/**
 * Tells whether a task belongs to a section.
 *
 * Call: `inSection('moje', task, sub)`.
 * Expects: a task and the person's `sub` (null when unknown).
 * Output: true when the section shows the task; a task may be in
 * several sections (a section is a filter, not a partition).
 */
export function inSection(section: SectionId, task: Task, sub: string | null): boolean {
  if (section === 'zakonczone') return isFinished(task);
  if (isFinished(task)) return false;
  switch (section) {
    case 'wszystkie': return true;
    case 'moje': return task.state === 'w_trakcie' && sub !== null && task.ownerSub === sub;
    case 'nowe': return sub === null ? task.state === 'wolne' && task.candidates.length === 0 : classifyTasks([task], sub).doWziecia.length > 0;
    // The acceptor's tasks (`classifyTasks`) and the ones the person asked for and waits on.
    case 'do_akceptacji': return task.state === 'do_akceptacji' && sub !== null && (task.acceptorSub === sub || task.requester === sub);
    case 'alarmy': {
      const g = classifyTasks([task], sub ?? '');
      return g.alarmy.length > 0 || g.zwrocone.length > 0;
    }
  }
}

/**
 * Tasks of one section.
 *
 * Call: `sectionTasks('nowe', tasks, sub)`.
 * Output: a new array in the input order.
 */
export function sectionTasks(section: SectionId, tasks: readonly Task[], sub: string | null): Task[] {
  return tasks.filter((t) => inSection(section, t, sub));
}

/**
 * Counters of every section (the same filter as the lists).
 *
 * Call: `sectionCounts(tasks, sub)`.
 * Output: the number of tasks per section.
 */
export function sectionCounts(tasks: readonly Task[], sub: string | null): Record<SectionId, number> {
  return Object.fromEntries(SECTIONS.map((s) => [s, sectionTasks(s, tasks, sub).length])) as Record<SectionId, number>;
}

/**
 * Section to open for a task (notification, tray, "Pokaż zadanie").
 *
 * Call: `sectionFor(task, sub)`.
 * Output: the first of `FOCUS_ORDER` that shows the task; `zakonczone`
 * for a finished one.
 */
export function sectionFor(task: Task, sub: string | null): SectionId {
  if (isFinished(task)) return 'zakonczone';
  return FOCUS_ORDER.find((s) => inSection(s, task, sub)) ?? 'wszystkie';
}

/**
 * Decides what happens to the selected task after the list changed.
 *
 * Call: `keepSelection(selectedId, visibleIds)`.
 * Output: `{ id, lost }`: the same id while it is visible; `lost`
 * when it vanished (nothing else is selected: the view says so).
 */
export function keepSelection(selectedId: string | null, visibleIds: readonly string[]): { id: string | null; lost: boolean } {
  if (selectedId === null) return { id: null, lost: false };
  return visibleIds.includes(selectedId) ? { id: selectedId, lost: false } : { id: null, lost: true };
}

/**
 * Section to show after the person's own action changed a task.
 *
 * Call: `followSection(currentSection, task, sub)`.
 * Output: the current section while it still shows the task, else the
 * one `sectionFor` names (so "Biorę" in "Nowe" follows the task to "Moje").
 */
export function followSection(current: SectionId, task: Task, sub: string | null): SectionId {
  return inSection(current, task, sub) ? current : sectionFor(task, sub);
}
