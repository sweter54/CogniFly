// Autosave snapshot: masks secrets and turns the tail of a Claude Code
// session transcript (JSONL) into the text stored in CDC. Pure functions
// without I/O, so the hook and the tests share them.
import { homedir, hostname } from 'node:os';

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

/** Start of a user record that only carries shell command output. */
const SHELL_OUTPUT = /^<(?:bash-stdout|bash-stderr|local-command-stdout|local-command-stderr)>/;

/** Tools whose calls name a file the session changed. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/**
 * Secret shapes replaced whole (applied after the key blocks). Every
 * pattern is linear: a start needs a fixed marker (or a lookbehind that
 * keeps starts to the beginning of a run), runs are consumed once, and
 * name or whitespace parts are bounded, so no input backtracks badly.
 */
const TOKEN_PATTERNS = [
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g, // AWS access key ids
  /\bAuthorization["']?\s{0,5}[:=]\s{0,10}["']?Basic\s{1,10}[A-Za-z0-9+/=]{8,}/gi, // HTTP Basic
  /\bBearer\s{1,10}[A-Za-z0-9._~+/=-]{8,}/gi, // bearer tokens
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, // JWT
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, // GitHub
  /\bxox[abprso]-[A-Za-z0-9-]{8,}/g, // Slack
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bsk_[A-Za-z0-9_]{16,}|\bsk-[A-Za-z0-9_-]{16,}/g, // Stripe, API keys
  /\bnpm_[A-Za-z0-9]{30,}/g, // npm
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /\bAIza[A-Za-z0-9_-]{35}/g, // Google API keys
  /\b(?:Set-)?Cookie\s{0,5}:[^\n]*/gi, // cookie headers (the rest of the line)
];

/** `://user:password@` in a URL. */
const URL_CREDENTIALS = /(:\/\/)[^\s/:@]+:[^\s/@]+@/g;

/** `?code=…` / `&code=…` (OAuth codes) in a URL. */
const CODE_PARAMETER = /([?&]code=)[^\s&#"'<>]+/gi;

/**
 * `password|token|secret|key` assignments, with `=` or `:`, plain or
 * as a JSON field: the keyword may sit inside a longer name
 * (`DB_PASSWORD`, `api_key`; at most 40 more name characters follow
 * it, which keeps the match linear); the value is quoted (the quotes
 * stay, so JSON stays valid) or runs to a space or one of `, ; & } ]`.
 */
const ASSIGNMENT = /((?:password|passwd|has[lł]o|token|secret|key|klucz)[\w.-]{0,40}["']?\s{0,20}[:=]\s{0,20})("[^"]*"|'[^']*'|\[ukryte\]|[^\s,;&}\]"']+)/gi;

/** Start and end lines of key blocks (PEM and PGP). */
const KEY_BEGIN = /-----BEGIN [A-Z ]{0,40}KEY(?: BLOCK)?-----/g;
const KEY_END = /-----END [A-Z ]{0,40}KEY(?: BLOCK)?-----/g;

/** Longest part of one message that is used (its end), cut after masking. */
export const MAX_TURN_CHARS = 20_000;

/**
 * Masks private key blocks in one linear pass.
 *
 * Call: `maskKeyBlocks(text)`.
 * Output: the text with every `-----BEGIN … KEY-----` … `-----END … KEY-----`
 * block replaced by `[ukryte]`; a block without an end marker is
 * masked up to the end of the text.
 */
function maskKeyBlocks(text) {
  let out = '', from = 0;
  for (;;) {
    KEY_BEGIN.lastIndex = from;
    const begin = KEY_BEGIN.exec(text);
    if (!begin) return out + text.slice(from);
    out += text.slice(from, begin.index) + MASK;
    KEY_END.lastIndex = begin.index + begin[0].length;
    const end = KEY_END.exec(text);
    if (!end) return out;
    from = end.index + end[0].length;
  }
}

/**
 * Masks secrets in a text.
 *
 * Call: `redactSecrets(text)`.
 * Expects: any string.
 * Output: the text with private key blocks (PEM, PGP), AWS key ids,
 * `Bearer` and `Authorization: Basic` credentials, JWTs, GitHub,
 * Slack, Stripe, npm, GitLab and Google tokens, cookie headers, URL
 * passwords and `code=` parameters, and the values of
 * `password|token|secret|key` assignments (`=` and `:`, also JSON
 * fields) replaced by `[ukryte]`. Runs in linear time on any input.
 * The patterns are not exhaustive; they do not replace care.
 */
export function redactSecrets(text) {
  let out = maskKeyBlocks(String(text));
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, MASK);
  out = out.replace(URL_CREDENTIALS, `$1${MASK}@`).replace(CODE_PARAMETER, `$1${MASK}`);
  return out.replace(ASSIGNMENT, (whole, head, value) => {
    if (value === MASK) return whole;
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
    return `${head}${quote}${MASK}${quote}`;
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
 * thinking are left out); '' for other records, meta messages,
 * compact summaries, sub-agent (sidechain) messages and the output of
 * shell commands the human ran (`<bash-stdout>` and the like: tool
 * output, not conversation).
 */
function textOf(record) {
  if ((record.type !== 'user' && record.type !== 'assistant') || record.isMeta || record.isSidechain || record.isCompactSummary) return '';
  const content = record.message?.content;
  let text = '';
  if (typeof content === 'string') text = content.trim();
  else if (Array.isArray(content)) text = content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n').trim();
  return record.type === 'user' && SHELL_OUTPUT.test(text) ? '' : text;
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
 * Path as shown in `Pliki`: relative to the working directory, else
 * `~/…` (`~\…` on Windows) under the home directory, else only the file
 * name (never an absolute path with a user name). Both `/` and `\`
 * separate parts, so Windows paths (`C:\Users\<name>\…`) are handled.
 *
 * Call: `shownPath('/w/p/src/a.ts', '/w/p', '/Users/x')` → `src/a.ts`.
 */
function shownPath(path, cwd, home) {
  const inside = (base) => {
    const b = base.replace(/[\\/]+$/, '');
    const sep = path[b.length];
    return b && path.startsWith(b) && (sep === '/' || sep === '\\') ? { sep, rest: path.slice(b.length + 1) } : null;
  };
  const relative = inside(cwd);
  if (relative !== null) return relative.rest;
  const underHome = inside(home);
  if (underHome !== null) return `~${underHome.sep}${underHome.rest}`;
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/**
 * File paths named by Edit, MultiEdit, Write and NotebookEdit calls.
 *
 * Call: `filesOf(records, cwd, home)`.
 * Output: unique paths (masked), oldest first by last use; only the
 * newest fit into `MAX_FILES_CHARS` (one per line).
 */
function filesOf(list, cwd, home) {
  const used = [];
  for (const record of list) {
    const parts = record.type === 'assistant' && !record.isSidechain && Array.isArray(record.message?.content) ? record.message.content : [];
    for (const part of parts) {
      if (part?.type !== 'tool_use' || !EDIT_TOOLS.has(part.name)) continue;
      const path = part.input?.file_path ?? part.input?.notebook_path;
      if (typeof path !== 'string' || !path) continue;
      const shown = redactSecrets(shownPath(path, cwd, home));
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
 * `cwd` the session's working directory and `home` the home directory
 * (paths are shown relative to `cwd`, else as `~/…`, else by file name).
 * Output: `Autozapis <ISO time> <machine>`, then `Pliki:` (newest file
 * names, at most 1 000 characters) and `Ostatnie tury:` (up to 12
 * newest messages as `Użytkownik: …` / `Claude: …`, no tool results).
 * Each message is masked whole first (`redactSecrets`, linear time),
 * then only its last 20 000 characters are used. Everything is cut to 8 000
 * characters: the oldest turns drop first, the header and `Pliki`
 * stay, and an overlong newest turn keeps its end.
 */
export function buildSnapshot(transcript, { now = new Date(), machine = hostname(), cwd = '', home = homedir() } = {}) {
  const list = records(transcript);
  const files = filesOf(list, cwd, home);
  const turns = turnsOf(list).slice(-MAX_TURNS).map((t) => `${t.who}: ${tailOf(redactSecrets(t.text), MAX_TURN_CHARS)}`);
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
