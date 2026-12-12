// What to notify about and what the tray shows. Notifications come
// from CDC's inbox; only an entry's `title` reaches a system
// notification, made one short line (it is data, never HTML).
import type { CdcNotification } from '@cognifly/wspolne/cdc';
import { readJson, writeJson, type KeyValueStore } from './storage.js';
import { plural } from './text.js';

/** Maximum notification body length (characters). */
export const MAX_BODY_CHARS = 200;
/** Ids of notifications already shown (v2; the v1 key held task keys). */
const SEEN_KEY = 'cognifly.seen.v2';
/** Key of the v1 memory, removed on logout. */
const SEEN_KEY_V1 = 'cognifly.seen';

/**
 * Picks inbox entries that deserve a system notification.
 *
 * Call: `pickNewNotifications(items, seen)`; `seen` is `null` on the
 * first poll after start or login.
 * Expects: the unread entries from CDC.
 * Output: `fresh` = entries whose id was not seen (always empty on
 * the first poll, which only remembers); `seen` = ids of the current
 * entries (read ones drop out, so it stays small).
 */
export function pickNewNotifications(items: readonly CdcNotification[], seen: ReadonlySet<string> | null): { fresh: CdcNotification[]; seen: Set<string> } {
  const fresh = seen === null ? [] : items.filter((n) => !seen.has(n.id));
  return { fresh, seen: new Set(items.map((n) => n.id)) };
}

/**
 * Makes a notification title safe to show as a one-line body.
 *
 * Call: `notificationBody(entry.title)`.
 * Expects: any string (data from CDC).
 * Output: control characters and line breaks collapsed to single
 * spaces, trimmed, at most `MAX_BODY_CHARS` characters (ends with
 * `…` when cut); a generic text when nothing is left.
 */
export function notificationBody(title: string): string {
  const clean = oneLine(title);
  if (!clean) return 'Masz nowe powiadomienie.';
  const chars = Array.from(clean);
  if (chars.length <= MAX_BODY_CHARS) return clean;
  return `${chars.slice(0, MAX_BODY_CHARS - 1).join('').trimEnd()}…`;
}

/**
 * Collapses text to one clean line.
 *
 * Call: `oneLine(text)`.
 * Expects: any string.
 * Output: Unicode format characters (`\p{Cf}`: bidi controls such as
 * U+202E, zero-width marks) removed; control characters, line breaks and
 * runs of whitespace replaced by single spaces; trimmed.
 */
export function oneLine(text: string): string {
  return text.replace(/\p{Cf}+/gu, '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
}

/** What the tray title reflects. */
export interface TrayState {
  loggedIn: boolean; offline: boolean;
  /** Unread notifications from CDC (the number next to the icon). */
  unread: number;
  conflicts: number; unsent: number;
  /** Task counts (`taskSummary`), e.g. "2 do akceptacji, 1 alarm". */
  summary?: string;
  /** Why work is stopped (`InboxView.blocked`). */
  blocked?: string | null;
  /** The app does not know which company to work in (`InboxView.chooseCompany`). */
  chooseCompany?: boolean;
}

/**
 * Text shown next to the menu-bar icon (D12).
 *
 * Call: `trayTitle(state)`.
 * Expects: the latest poll state and file counts.
 * Output: `''` when logged out or nothing to show; else the parts
 * that apply, space-separated: the unread count (`'!'` when offline
 * with none), ` ⚠<conflicts>` and ` ↑<unsent>` — e.g. `3 ⚠2 ↑5`
 * or `⚠1`. Counts above 99 show as `99+`.
 */
export function trayTitle(state: TrayState): string {
  if (!state.loggedIn) return '';
  const tasks = state.unread > 0 ? capped(state.unread) : state.offline ? '!' : '';
  const conflicts = state.conflicts > 0 ? `⚠${capped(state.conflicts)}` : '';
  const unsent = state.unsent > 0 ? `↑${capped(state.unsent)}` : '';
  return [tasks, conflicts, unsent].filter(Boolean).join(' ');
}

/**
 * Tooltip of the menu-bar icon: the title spelled out in Polish.
 *
 * Call: `trayTooltip(state)` on every render.
 * Expects: the same state as `trayTitle`.
 * Output: `CogniFly: ` plus, joined by ` · `, the reason work is
 * stopped, the offline note, the task summary and the file counts
 * that apply, e.g. `CogniFly: 2 do akceptacji, 3 nieprzeczytane ·
 * 1 konflikt pliku · 2 pliki do wysłania`; "niezalogowano" when logged out, "wszystko
 * załatwione" when nothing is pending.
 */
export function trayTooltip(state: TrayState): string {
  if (!state.loggedIn) return 'CogniFly: niezalogowano';
  const parts = [
    state.blocked ?? '',
    state.chooseCompany ? 'wybierz firmę' : '',
    state.offline ? 'brak połączenia z serwerem' : '',
    state.summary ?? '',
    state.conflicts > 0 ? `${state.conflicts} ${plural(state.conflicts, 'konflikt pliku', 'konflikty plików', 'konfliktów plików')}` : '',
    state.unsent > 0 ? `${state.unsent} ${plural(state.unsent, 'plik', 'pliki', 'plików')} do wysłania` : '',
  ].filter(Boolean);
  return `CogniFly: ${parts.length ? parts.join(' · ') : 'wszystko załatwione'}`;
}

/**
 * Short form of a count.
 *
 * Call: `capped(n)`.
 * Expects: a positive integer.
 * Output: the number, or `99+` above 99.
 */
function capped(n: number): string {
  return n > 99 ? '99+' : String(n);
}

/**
 * Loads the ids of notifications already shown.
 *
 * Call: `loadSeen(store)`.
 * Expects: any store.
 * Output: the saved set, or `null` when nothing was saved yet
 * (meaning: first run, do not notify).
 */
export function loadSeen(store: KeyValueStore): Set<string> | null {
  const raw = readJson(store, SEEN_KEY);
  return Array.isArray(raw) ? new Set(raw.filter((k): k is string => typeof k === 'string')) : null;
}

/**
 * Saves the ids of notifications already shown.
 *
 * Call: `saveSeen(store, seen)`.
 * Expects: the set returned by `pickNewNotifications`.
 * Output: none.
 */
export function saveSeen(store: KeyValueStore, seen: ReadonlySet<string>): void {
  writeJson(store, SEEN_KEY, [...seen]);
}

/**
 * Forgets shown ids (after logout, so the next user starts fresh).
 *
 * Call: `clearSeen(store)`.
 * Expects: any store.
 * Output: none; the v1 memory is removed too.
 */
export function clearSeen(store: KeyValueStore): void {
  store.removeItem(SEEN_KEY);
  store.removeItem(SEEN_KEY_V1);
}
