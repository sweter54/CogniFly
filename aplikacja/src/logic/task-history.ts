// What happened to a task and what was handed in, as plain Polish lines for
// the task card. CDC's records are opaque to the client, so every field is
// read defensively and anything unknown becomes a generic line.
import type { CdcRecord } from '@cognifly/wspolne/cdc';
import { STATE_BADGES } from './inbox-view.js';
import { oneLine } from './notify.js';

/** One line of the card: when, who (a `sub` or `system:…`, `''` unknown) and what. */
export interface HistoryLine { at: string; actor: string; text: string }

/** The history and results of one task as the window draws them. */
export interface TaskHistory {
  /** Newest first. */
  events: HistoryLine[];
  /** Newest first; the text is what the person handed in. */
  results: HistoryLine[];
  /** A part could not be read (CDC without the route, or an error). */
  missing: string[];
}

/** Longest text of one line (results can be long). */
const MAX_TEXT = 600;
/** Most lines per list. */
const MAX_LINES = 30;

/** Names of the alarm rules CDC sends. */
const ALARMS: Record<string, string> = { utknelo: 'zadanie utknęło', termin: 'zbliża się termin' };

/**
 * Plain text of a field, cut to one line of at most `MAX_TEXT` characters.
 *
 * Call: `clean(v)`.
 * Expects: anything.
 * Output: the text for a string, else `''`.
 */
function clean(v: unknown): string {
  return typeof v === 'string' ? Array.from(oneLine(v)).slice(0, MAX_TEXT).join('') : '';
}

/**
 * Polish sentence for one history record.
 *
 * Call: `eventText(record)`.
 * Expects: a record `{ kind, data }` of CDC.
 * Output: e.g. `Stan: Do wzięcia → W trakcie`; an unknown kind gives
 * `Zdarzenie: <kind>`.
 */
export function eventText(r: CdcRecord): string {
  const kind = clean(r.kind);
  const d = typeof r.data === 'object' && r.data !== null ? (r.data as Record<string, unknown>) : {};
  const state = (v: unknown): string => (typeof v === 'string' && v in STATE_BADGES ? STATE_BADGES[v as keyof typeof STATE_BADGES] : clean(v) || '?');
  switch (kind) {
    case 'created': return 'Zadanie utworzone';
    case 'state_changed': return `Stan: ${state(d.from)} → ${state(d.to)}`;
    case 'mail_decision': return d.decision === 'assign' ? 'Przypisano z maila' : 'Decyzja o mailu';
    case 'alarm': return `Alarm: ${ALARMS[clean(d.kind)] ?? (clean(d.kind) || 'alarm')}`;
    case 'result_added': return 'Dodano wynik';
    case '': return 'Zdarzenie';
    default: return `Zdarzenie: ${kind}`;
  }
}

/**
 * Builds the lines of a task's history and results.
 *
 * Call: `taskHistory(events, results, missing)`.
 * Expects: the two lists as CDC sent them (`[]` when a part failed).
 * Output: both lists newest first, at most `MAX_LINES` each; a result
 * record without a text is left out.
 */
export function taskHistory(events: readonly CdcRecord[], results: readonly CdcRecord[], missing: string[] = []): TaskHistory {
  const newestFirst = (a: HistoryLine, b: HistoryLine): number => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
  const who = (r: CdcRecord): string => clean(r.actor) || clean(r.author) || clean(r.by);
  const at = (r: CdcRecord): string => clean(r.at) || clean(r.createdAt);
  return {
    events: events.map((r) => ({ at: at(r), actor: who(r), text: eventText(r) })).sort(newestFirst).slice(0, MAX_LINES),
    results: results
      .map((r) => ({ at: at(r), actor: who(r), text: clean(r.text) || clean(r.result) }))
      .filter((l) => l.text !== '')
      .sort(newestFirst)
      .slice(0, MAX_LINES),
    missing,
  };
}
