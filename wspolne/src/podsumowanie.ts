// One rule set for "what waits for me": the app queue and the session
// start hook both use `classifyTasks`, and `summaryLine` prints counts.
// Browser-safe, pure functions; no task text ever enters the summary.
import type { Task } from './api.js';

/** The groups of tasks that wait for a person. A task may be in several. */
export interface TaskGroups {
  doWziecia: Task[];
  doAkceptacji: Task[];
  zwrocone: Task[];
  alarmy: Task[];
  doPoprawy: Task[];
}

/** Counts shown in the summary line. */
export interface SummaryCounts {
  doWziecia: number;
  doAkceptacji: number;
  zwrocone: number;
  alarmy: number;
  nieprzeczytane: number;
  /** Own tasks sent back with a "fix it" note (optional: older callers omit it). */
  doPoprawy?: number;
}

/** Longest summary line (the session hook prints it as one line). */
export const SUMMARY_MAX_CHARS = 160;

/** Largest number printed as is; above it the line says `999+`. */
const COUNT_CAP = 999;

/**
 * Sorts a person's tasks into the groups that wait for them.
 *
 * Call: `classifyTasks(await client.mine(), sub)`.
 * Expects: tasks of one company as read from CDC and the person's `sub`.
 * Output: `doWziecia` = free and the person is a candidate or nobody is
 * (anyone may take it); `doAkceptacji` = awaiting acceptance by the
 * person; `zwrocone` = free and returned, requested by the person;
 * `alarmy` = open tasks with an alarm in which the person is the owner,
 * the requester or the acceptor; `doPoprawy` = the person's own task with a "fix it" note.
 */
export function classifyTasks(tasks: Task[], sub: string): TaskGroups {
  const open = (t: Task): boolean => t.state !== 'zrobione' && t.state !== 'anulowane';
  return {
    doWziecia: tasks.filter((t) => t.state === 'wolne' && sub !== '' && (t.candidates.length === 0 || t.candidates.includes(sub))),
    doAkceptacji: tasks.filter((t) => t.state === 'do_akceptacji' && sub !== '' && t.acceptorSub === sub),
    zwrocone: tasks.filter((t) => t.state === 'wolne' && t.returned !== undefined && sub !== '' && t.requester === sub),
    alarmy: tasks.filter((t) => t.alarm !== undefined && open(t) && sub !== '' && (t.ownerSub === sub || t.requester === sub || t.acceptorSub === sub)),
    doPoprawy: tasks.filter((t) => t.state === 'w_trakcie' && t.review !== undefined && sub !== '' && t.ownerSub === sub),
  };
}

/**
 * Chooses the Polish plural form of "alarm".
 *
 * Call: `alarmWord(2)` gives `alarmy`.
 * Expects: a non-negative integer.
 */
function alarmWord(n: number): string {
  if (n === 1) return 'alarm';
  const last = n % 10;
  const tens = n % 100;
  return last >= 2 && last <= 4 && (tens < 12 || tens > 14) ? 'alarmy' : 'alarmów';
}

/**
 * Cleans a count: finite non-negative integer, else 0.
 *
 * Call: `clean(Number.NaN)` gives 0.
 */
function clean(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Prints the one-line summary for the session start hook.
 *
 * Call: `summaryLine({ doWziecia: 0, doAkceptacji: 2, zwrocone: 1, alarmy: 1, nieprzeczytane: 3 })`.
 * Expects: counts (bad values count as 0).
 * Output: `CogniFly: 2 do akceptacji, 1 zwrócone, 1 alarm, 3 nieprzeczytane`
 * without zero parts, at most 160 characters, `''` when all are zero.
 */
export function summaryLine(c: SummaryCounts): string {
  const n = {
    doWziecia: clean(c.doWziecia), doAkceptacji: clean(c.doAkceptacji), zwrocone: clean(c.zwrocone),
    alarmy: clean(c.alarmy), nieprzeczytane: clean(c.nieprzeczytane), doPoprawy: clean(c.doPoprawy ?? 0),
  };
  const shown = (v: number): string => (v > COUNT_CAP ? `${COUNT_CAP}+` : String(v));
  const parts: [number, string][] = [
    [n.doWziecia, 'do wzięcia'], [n.doAkceptacji, 'do akceptacji'], [n.zwrocone, 'zwrócone'],
    [n.alarmy, alarmWord(n.alarmy)], [n.doPoprawy, 'do poprawy'], [n.nieprzeczytane, 'nieprzeczytane'],
  ];
  const text = parts.filter(([v]) => v > 0).map(([v, label]) => `${shown(v)} ${label}`).join(', ');
  return text === '' ? '' : `CogniFly: ${text}`.slice(0, SUMMARY_MAX_CHARS);
}
