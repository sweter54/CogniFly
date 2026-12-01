// Autosave snapshot: masks secrets and turns the tail of a Claude Code
// session transcript (JSONL) into the text stored in CDC. Pure functions
// without I/O, so the hook and the tests share them.
import { hostname } from 'node:os';

/** Longest snapshot, in characters (spec §3.11). */
export const MAX_SNAPSHOT_CHARS = 8_000;

/** Longest `Pliki` section body, in characters. */
export const MAX_FILES_CHARS = 1_000;

/** Number of newest messages (turns) in the snapshot. */
export const MAX_TURNS = 12;

/** Longest machine name in the header (the CDC limit). */
const MAX_MACHINE_CHARS = 60;

/** Replacement of a masked secret. */
const MASK = '[ukryte]';

/** Tools whose calls name a file the session changed. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** Secret shapes replaced whole (applied before the assignments). */
const TOKEN_PATTERNS = [
  /-----BEGIN [A-Z ]*KEY-----[\s\S]*?-----END [A-Z ]*KEY-----/g, // PEM blocks
  /-----BEGIN [A-Z ]*KEY-----[\s\S]*$/g, // a block whose end was cut off
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g, // AWS access key ids
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, // bearer tokens
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, // JWT
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, // GitHub
  /\bxox[abprso]-[A-Za-z0-9-]{8,}/g, // Slack
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bsk_[A-Za-z0-9_]{16,}|\bsk-[A-Za-z0-9_-]{16,}/g, // Stripe, API keys
];

/** `://user:password@` in a URL. */
const URL_CREDENTIALS = /(:\/\/)[^\s/:@]+:[^\s/@]+@/g;

/**
 * `password|token|secret|key` assignments, with `=` or `:`, plain or
 * as a JSON field: the name may be a part of a longer one
 * (`DB_PASSWORD`, `api_key`); the value is quoted (the quotes stay,
 * so JSON stays valid) or runs to a space or one of `, ; & } ]`.
 */
const ASSIGNMENT = /\b([\w.-]*(?:password|passwd|has[lł]o|token|secret|key|klucz)[\w.-]*)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\[ukryte\]|[^\s,;&}\]"']+)/gi;

/**
 * Masks secrets in a text.
 *
 * Call: `redactSecrets(text)`.
 * Expects: any string.
 * Output: the text with AWS key ids, `Bearer` tokens, private key
 * blocks, JWTs, GitHub/Slack/Stripe tokens, URL passwords and the
 * values of `password|token|secret|key` assignments (`=` and `:`,
 * also JSON fields) replaced by `[ukryte]`. The patterns are not
 * exhaustive; they do not replace care.
 */
export function redactSecrets(text) {
  let out = String(text);
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, MASK);
  out = out.replace(URL_CREDENTIALS, `$1${MASK}@`);
  return out.replace(ASSIGNMENT, (whole, name, sep, value) => {
    if (value === MASK) return whole;
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
    return `${name}${sep}${quote}${MASK}${quote}`;
  });
}

/**
 * Parses the JSONL text; lines that are not JSON objects (also a
 * first line cut in the middle) are skipped.
 *
 * Call: `records(jsonl)`.
 * Output: the parsed records in file order.
 */
function records(jsonl) {
  const out = [];
  for (const line of String(jsonl).split('\n')) {
    if (!line.startsWith('{')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') out.push(entry);
    } catch { /* a cut or damaged line */ }
  }
  return out;
}

/**
 * Text the human or Claude wrote in one transcript record.
 *
 * Call: `textOf(record)`.
 * Expects: a parsed transcript record.
 * Output: the joined `text` parts (tool calls, tool results and
 * thinking are left out); '' for other records, meta messages and
 * sub-agent (sidechain) messages.
 */
function textOf(record) {
  if ((record.type !== 'user' && record.type !== 'assistant') || record.isMeta || record.isSidechain) return '';
  const content = record.message?.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n').trim();
}

/**
 * Turns of the conversation, oldest first.
 *
 * Call: `turnsOf(records)`.
 * Output: `[{who: 'Użytkownik' | 'Claude', text}]`. One message is one
 * turn: records of the same assistant message (same `message.id`)
 * are joined; tool-only records make no turn.
 */
function turnsOf(list) {
  const turns = [];
  let lastId = null;
  for (const record of list) {
    const text = textOf(record);
    if (!text) continue;
    const who = record.type === 'user' ? 'Użytkownik' : 'Claude';
    const id = who === 'Claude' && typeof record.message?.id === 'string' ? record.message.id : null;
    const last = turns.at(-1);
    if (last && id && id === lastId) last.text += `\n${text}`;
    else turns.push({ who, text });
    lastId = id;
  }
  return turns;
}

/**
 * Path as shown in `Pliki`: relative to the working directory when
 * inside it, otherwise as given.
 *
 * Call: `shownPath('/w/p/src/a.ts', '/w/p')` → `src/a.ts`.
 */
function shownPath(path, cwd) {
  const base = cwd.replace(/\/+$/, '');
  return base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

/**
 * File paths named by Edit, MultiEdit, Write and NotebookEdit calls.
 *
 * Call: `filesOf(records, cwd)`.
 * Output: unique paths (masked), oldest first by last use; only the
 * newest fit into `MAX_FILES_CHARS` (one per line).
 */
function filesOf(list, cwd) {
  const used = [];
  for (const record of list) {
    const parts = record.type === 'assistant' && !record.isSidechain && Array.isArray(record.message?.content) ? record.message.content : [];
    for (const part of parts) {
      if (part?.type !== 'tool_use' || !EDIT_TOOLS.has(part.name)) continue;
      const path = part.input?.file_path ?? part.input?.notebook_path;
      if (typeof path !== 'string' || !path) continue;
      const shown = redactSecrets(shownPath(path, cwd));
      const at = used.indexOf(shown);
      if (at !== -1) used.splice(at, 1);
      used.push(shown);
    }
  }
  const kept = [];
  let length = 0;
  for (const path of used.reverse()) {
    if (length + path.length + (kept.length ? 1 : 0) > MAX_FILES_CHARS) break;
    length += path.length + (kept.length ? 1 : 0);
    kept.unshift(path);
  }
  return kept;
}

/**
 * Last `count` characters of a text, without a split surrogate pair.
 *
 * Call: `tailOf(text, 500)`.
 */
function tailOf(text, count) {
  const tail = text.slice(-count);
  return /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail;
}

/**
 * Builds the autosave text from the tail of a session transcript.
 *
 * Call: `buildSnapshot(jsonlTail, { now, machine, cwd })`.
 * Expects: the transcript JSONL text (the last ~200 kB; a cut first
 * line is ignored); `now` a Date, `machine` the computer name,
 * `cwd` the session's working directory (paths are shown relative to it).
 * Output: `Autozapis <ISO time> <machine>`, then `Pliki:` (newest file
 * names, at most 1 000 characters) and `Ostatnie tury:` (up to 12
 * newest messages as `Użytkownik: …` / `Claude: …`, no tool results).
 * Everything is masked first (`redactSecrets`), then cut to 8 000
 * characters: the oldest turns drop first, the header and `Pliki`
 * stay, and an overlong newest turn keeps its end.
 */
export function buildSnapshot(transcript, { now = new Date(), machine = hostname(), cwd = '' } = {}) {
  const list = records(transcript);
  const files = filesOf(list, cwd);
  const turns = turnsOf(list).slice(-MAX_TURNS).map((t) => `${t.who}: ${redactSecrets(t.text)}`);
  const header = `Autozapis ${now.toISOString()} ${redactSecrets(Array.from(machine).slice(0, MAX_MACHINE_CHARS).join(''))}`;
  const head = `${header}\n\nPliki:\n${files.length ? files.join('\n') : '(brak)'}\n\nOstatnie tury:`;
  const kept = [];
  let room = MAX_SNAPSHOT_CHARS - head.length;
  for (const line of turns.reverse()) {
    if (line.length + 1 <= room) { kept.unshift(line); room -= line.length + 1; continue; }
    if (!kept.length && room > 1) kept.unshift(tailOf(line, room - 1));
    break;
  }
  return [head, ...kept].join('\n');
}
