// Small pure text helpers shared by the windows and the tray: Polish
// plural forms and shortening of long paths and titles.

/** Mark of text that was shortened. */
const ELLIPSIS = '…';

/**
 * Polish plural form for a count.
 *
 * Call: `plural(n, 'zapis', 'zapisy', 'zapisów')`.
 * Expects: an integer ≥ 0 and the three forms.
 * Output: `one` for 1, `few` for 2–4 (not 12–14) in the last
 * digits, else `many`.
 */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const tens = n % 100;
  return n % 10 >= 2 && n % 10 <= 4 && (tens < 12 || tens > 14) ? few : many;
}

/**
 * Shortens a path to its end, so the file name stays visible.
 *
 * Call: `shortPath(fullPath, 40)`; show the full path in `title`.
 * Expects: any `/`-separated path (a trailing `/` marks a folder)
 * and the most characters to show.
 * Output: the path when it fits; else `…/` plus as many whole last
 * segments as fit; `…name` or `name` when only the name fits; a
 * name longer than the limit becomes `…` plus its tail. A limit
 * below 2 gives `…`.
 */
export function shortPath(path: string, maxChars: number): string {
  if (Array.from(path).length <= maxChars) return path;
  if (maxChars < 2) return ELLIPSIS;
  const { parents, name } = splitName(path);
  const fit = (s: string) => Array.from(s).length <= maxChars;
  if (!fit(`${ELLIPSIS}/${name}`)) return nameOnly(name, maxChars);
  let kept = name;
  for (const segment of [...parents].reverse()) {
    if (!fit(`${ELLIPSIS}/${segment}/${kept}`)) break;
    kept = `${segment}/${kept}`;
  }
  return `${ELLIPSIS}/${kept}`;
}

/** Most characters of a file or folder name shown in lists (the full name is the tooltip). */
export const NAME_CHARS = 50;

/**
 * A time as people say it.
 *
 * Call: `whenShort(record.at)`; tests pass `now`.
 * Expects: an ISO time, or any text (shown as it is when unreadable).
 * Output: `dziś 11:00`, `wczoraj 23:59`, `3.12 00:05` for an older day of
 * this year, `5.12.2025 11:00` for another year; days are calendar days in
 * the computer's time zone. A time later than `now` is shown as a date.
 */
export function whenShort(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const ago = Math.round((day(now) - day(at)) / 86_400_000);
  if (ago === 0) return `dziś ${clock}`;
  if (ago === 1) return `wczoraj ${clock}`;
  const date = `${at.getDate()}.${at.getMonth() + 1}`;
  return at.getFullYear() === now.getFullYear() ? `${date} ${clock}` : `${date}.${at.getFullYear()} ${clock}`;
}

/** Longest extension (with its dot) that `shortName` keeps whole. */
const MAX_EXTENSION = 8;

/**
 * Shortens a long file or folder name in the middle, keeping its ending.
 *
 * Call: `shortName(name, 50)`; show the full name in `title`.
 * Expects: a name (a trailing `/` marks a folder) and the most characters
 * to show (counted in code points, so an emoji is never split).
 * Output: the name when it fits; else its start, `…`, the tail of the stem
 * and the extension (a final `.xxx` of at most 8 characters, never a
 * dotfile's whole name), exactly `maxChars` long. A limit below 1 gives `…`.
 */
export function shortName(name: string, maxChars: number): string {
  const chars = Array.from(name);
  if (chars.length <= maxChars) return name;
  if (maxChars < 1) return ELLIPSIS;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && Array.from(name.slice(dot)).length <= MAX_EXTENSION ? Array.from(name.slice(dot)) : [];
  const stem = ext.length ? Array.from(name.slice(0, dot)) : chars;
  const room = maxChars - 1 - ext.length;
  if (room < 2) return `${chars.slice(0, Math.max(maxChars - 1, 0)).join('')}${ELLIPSIS}`;
  const head = Math.ceil(room * 0.6);
  const tail = room - head;
  return `${stem.slice(0, head).join('')}${ELLIPSIS}${tail > 0 ? stem.slice(stem.length - tail).join('') : ''}${ext.join('')}`;
}

/**
 * Splits a path into its parent segments and its last name.
 *
 * Call: `splitName('/a/b/c.txt')`.
 * Expects: any path; a trailing `/` stays with the name.
 * Output: non-empty parent segments and the name (`c.txt`, or
 * `folder/` for `…/folder/`).
 */
function splitName(path: string): { parents: string[]; name: string } {
  const slash = path.endsWith('/') ? '/' : '';
  const segments = path.split('/').filter((s) => s !== '');
  const name = `${segments.pop() ?? ''}${slash}`;
  return { parents: segments, name };
}

/**
 * A path shortened to its name alone.
 *
 * Call: `nameOnly(name, max)` when `…/name` does not fit.
 * Expects: the last name of a path and a limit ≥ 2.
 * Output: `…name` when it fits, else `name` when it fits, else
 * `…` plus the name's tail.
 */
function nameOnly(name: string, maxChars: number): string {
  const length = Array.from(name).length;
  if (length < maxChars) return `${ELLIPSIS}${name}`;
  return length === maxChars ? name : tail(name, maxChars);
}

/**
 * The end of a text that is too long.
 *
 * Call: `tail(name, 10)`.
 * Expects: a text longer than `maxChars` and a limit ≥ 2.
 * Output: `…` plus the last `maxChars - 1` characters.
 */
function tail(text: string, maxChars: number): string {
  return `${ELLIPSIS}${Array.from(text).slice(-(maxChars - 1)).join('')}`;
}

/**
 * Cuts a one-line text to a length, keeping its start.
 *
 * Call: `clip(title, 40)`.
 * Expects: a one-line text and a limit ≥ 1.
 * Output: the text when it fits; else its start (trailing spaces
 * dropped) plus `…`, at most `maxChars` characters.
 */
export function clip(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('').trimEnd()}${ELLIPSIS}`;
}
