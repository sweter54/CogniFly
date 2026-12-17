// What this computer and CDC know about continuing work on a task:
// local Claude threads (`~/.cognifly/watki.json`, written by the
// plugin), the autosave status and the saved-state metadata from CDC.
// Every input is read tolerantly: anything odd means "nothing known".
import { TASK_ID_PATTERN, THREAD_PATTERN, type Task } from '@cognifly/wspolne/api';
import type { ContextMeta } from '@cognifly/wspolne/cdc';
import { ERROR_CODES, komunikat, type ErrorCode } from '@cognifly/wspolne/odpowiedzi';
import { oneLine } from './notify.js';
import { clip } from './text.js';

/** Longest machine name or error text shown (characters). */
const SHORT_TEXT = 60;

/** Autosave status as the Rust side reports it. */
export interface AutosaveStatus {
  enabled: boolean;
  /** ISO time of the last saved snapshot. */
  lastSuccess?: string;
  /** Code or short text of the last failure. */
  lastError?: string;
}

/**
 * Checks that a value is a plain object.
 *
 * Call: `isObject(v)`.
 * Output: true for non-null, non-array objects.
 */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Parses JSON without throwing.
 *
 * Call: `parse(raw)`.
 * Output: the value, or `undefined` for text that is not JSON.
 */
function parse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Claude threads of one company recorded on this computer.
 *
 * Call: `parseThreads(await readThreads(), 'pilot')`.
 * Expects: the raw text of `watki.json` (`{firma: {zadanie: {sesja,
 * czas}}}`; a plain session id per task is accepted too).
 * Output: task id → Claude Desktop session id, only for valid task
 * ids and session ids; `{}` for any parse error or odd shape.
 */
export function parseThreads(raw: string, org: string): Record<string, string> {
  const file = parse(raw);
  if (!isObject(file) || !Object.hasOwn(file, org)) return {};
  const tasks = file[org];
  if (!isObject(tasks)) return {};
  const out: Record<string, string> = {};
  for (const [id, entry] of Object.entries(tasks)) {
    const session = isObject(entry) ? entry.sesja : entry;
    if (TASK_ID_PATTERN.test(id) && typeof session === 'string' && THREAD_PATTERN.test(session)) out[id] = session;
  }
  return out;
}

/**
 * Reads the autosave status.
 *
 * Call: `parseAutosave(await readAutosaveStatus())`.
 * Expects: raw JSON `{enabled, lastSuccess?, lastError?}`.
 * Output: the status; anything unreadable means disabled.
 */
export function parseAutosave(raw: string): AutosaveStatus {
  const v = parse(raw);
  if (!isObject(v) || v.enabled !== true) return { enabled: false };
  return {
    enabled: true,
    ...(typeof v.lastSuccess === 'string' ? { lastSuccess: v.lastSuccess } : {}),
    ...(typeof v.lastError === 'string' && v.lastError.trim() ? { lastError: v.lastError } : {}),
  };
}

/**
 * Text of the autosave indicator.
 *
 * Call: `autosaveText(status)`.
 * Expects: a parsed status.
 * Output: `null` when autosave is off; else "Autozapis włączony",
 * plus ", ostatni zapis: 5.12 09:07" and ", ostatni błąd: <text>"
 * (a dictionary code gets its Polish text, other text is one short
 * line: it is data).
 */
export function autosaveText(status: AutosaveStatus): string | null {
  if (!status.enabled) return null;
  const saved = status.lastSuccess ? shortDateTime(status.lastSuccess) : '';
  const parts = ['Stan pracy zapisuje się sam'];
  if (saved) parts.push(`ostatni zapis: ${saved}`);
  if (status.lastError) parts.push(`ostatni błąd: ${errorText(status.lastError)}`);
  return parts.join(', ');
}

/**
 * Polish text of an autosave failure.
 *
 * Call: `errorText('ZA_DUZO')`.
 * Output: the dictionary text for a known code, else the text made
 * one line and shortened.
 */
function errorText(error: string): string {
  const code = error.trim();
  if ((ERROR_CODES as readonly string[]).includes(code)) return komunikat({ kod: code as ErrorCode });
  return clip(oneLine(error), SHORT_TEXT);
}

/** One task's newest saved work state, as the Pliki screen lists it. */
export interface SavedWork {
  taskId: string;
  /** ISO time of the save. */
  at: string;
  /** Day, month and time in the computer's time zone, e.g. "5.12 09:07". */
  when: string;
  /** Name of the computer that saved it: one short line. */
  machine: string;
}

/**
 * The newest saved work state of each task.
 *
 * Call: `savedWorkRows((await client.contextList()).items)`.
 * Expects: metadata of the person's contexts (both slots).
 * Output: one row per task (the newest readable entry), newest first;
 * entries with a bad task id or time are dropped; `[]` when there are
 * none (also when CDC has no context routes).
 */
export function savedWorkRows(items: readonly ContextMeta[]): SavedWork[] {
  const newest = new Map<string, ContextMeta>();
  for (const m of items) {
    const at = Date.parse(m.zapisano);
    if (!TASK_ID_PATTERN.test(m.zadanie) || Number.isNaN(at)) continue;
    const prev = newest.get(m.zadanie);
    if (!prev || Date.parse(prev.zapisano) < at) newest.set(m.zadanie, m);
  }
  return [...newest.values()]
    .sort((a, b) => Date.parse(b.zapisano) - Date.parse(a.zapisano))
    .map((m) => ({ taskId: m.zadanie, at: m.zapisano, when: shortDateTime(m.zapisano), machine: clip(oneLine(m.maszyna), SHORT_TEXT) }));
}

/**
 * "Zapisany stan pracy" labels from CDC's context metadata.
 *
 * Call: `savedStateLabels((await client.contextList()).items)`.
 * Expects: metadata of the person's contexts (both slots).
 * Output: task id → "Zapisany stan pracy: 5.12 09:07, <maszyna>"
 * from the newest readable entry of each task; `{}` when there are
 * none (also when CDC has no context routes).
 */
export function savedStateLabels(items: readonly ContextMeta[]): Record<string, string> {
  return Object.fromEntries(savedWorkRows(items).map((r) => [r.taskId, `Zapisany stan pracy: ${r.when}, ${r.machine}`]));
}

/** One line of "Praca w toku": which task, and when and where it was saved. */
export interface WorkRow { taskId: string; title: string; text: string }

/**
 * Lines of the "Praca w toku" list.
 *
 * Call: `workRows(view.savedWork, view.tasks)`.
 * Expects: the saved work states and the person's tasks.
 * Output: one row per saved state in the same order: the task's title
 * (`Zadanie spoza listy` when the task is not in the list) and "5.12 09:07 · iMac".
 */
export function workRows(saved: readonly SavedWork[], tasks: readonly Task[]): WorkRow[] {
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  return saved.map((w) => ({ taskId: w.taskId, title: titles.get(w.taskId) ?? 'Zadanie spoza listy', text: `${w.when} · ${w.machine}` }));
}

/**
 * Tells whether the last autosave try failed.
 *
 * Call: `autosaveFailed(parseAutosave(raw))`.
 * Expects: a parsed status.
 * Output: true for an enabled autosave that has a last error.
 */
export function autosaveFailed(status: AutosaveStatus): boolean {
  return status.enabled && status.lastError !== undefined;
}

/**
 * Day, month and time in the computer's time zone.
 *
 * Call: `shortDateTime('2026-12-05T08:07:00Z')`.
 * Output: e.g. "5.12 09:07"; `''` for an unreadable time.
 */
export function shortDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()}.${d.getMonth() + 1} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
