#!/usr/bin/env node
// PreToolUse gate of learning (design „Uczenie z poprawek”, version 3;
// rebuilt from the former `bramka-wyslij.mjs`, 50798ba). A change through
// `cognifly nauka` is allowed only when the human typed the matching
// command (`disable-model-invocation`: the model cannot run it):
// - `przyjmij|odrzuc|usun|cofnij`: the latest human message is
//   `/cognifly:naucz-<same>` with the same arguments, and no change call
//   ran after it yet (one typed command, one change; a call this gate
//   blocked does not count, any other shape is always blocked); for `przyjmij` and
//   `odrzuc` every number was shown earlier in this session, before that
//   message, by `nauka zaproponuj` or by `nauka lista` after a typed
//   `/cognifly:naucz` or `/cognifly:naucz-podsumuj` (a link that opens a
//   new session with the command gets nothing);
// - `zaproponuj --zrodlo auto_memory`: the human typed
//   `/cognifly:naucz-podsumuj` earlier in this session;
// - `zasada-firmy` (a company rule written by the admin): like the other
//   changes, the latest human message is `/cognifly:naucz-zasada-firmy`
//   with the same arguments, read as shell words (the text is one line in
//   '…'), and one typed command allows one call.
// `cognifly konfiguruj` (where the token goes) runs only for addresses the
// person typed in their latest plain message.
// A note of Claude's memory in the company folder (`.claude/memory`) leaves
// only through a decision CDC confirmed (the CLI removes it) or when the
// person's latest message names its file: a Bash call that deletes, moves
// or edits in place a note there is blocked otherwise.
// The gate reads the session transcript, so the model may neither read
// nor write transcripts (it could forge a human message). Exit 2 blocks
// (stderr goes to the model); exit 0 allows. Unreadable transcript blocks.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Change subcommands → the typed command each needs. */
const COMMAND_OF = {
  przyjmij: 'naucz-przyjmij', odrzuc: 'naucz-odrzuc', usun: 'naucz-usun', cofnij: 'naucz-cofnij', 'zasada-firmy': 'naucz-zasada-firmy',
};

/**
 * Typed commands whose arguments are compared as shell words (the rule's
 * text is one argument in '…'), not split on white space.
 */
const QUOTED_ARGS = ['naucz-zasada-firmy'];

/** Typed commands after which a `nauka lista` shows numbers the person saw. */
const LIST_COMMANDS = ['naucz', 'naucz-podsumuj'];

/** Any learning change, wherever it appears in a shell command (fail closed). */
const CHANGE = /\bnauka["']?\s+["']?(przyjmij|odrzuc|usun|cofnij|zaproponuj|zasada-firmy)\b/;

/** A call of the CLI's `konfiguruj` (it stores where the person's token goes), wherever it appears in a shell command (fail closed). */
const KONFIGURUJ = /cognifly(?:\.mjs)?["']?\s+["']?konfiguruj\b/;

/** The plugin root as this hook sees it. */
const ROOT = process.env.CLAUDE_PLUGIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Removes the bodies of `cat … <<EOF` heredocs (text written to a file,
 * e.g. a commit message or a PR description); heredocs fed to other
 * programs are kept.
 *
 * Call: `withoutWrittenText(command)`.
 */
function withoutWrittenText(command) {
  return command.replace(/\bcat\b[^\n]*<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\1(?=\n|$)/g, 'cat');
}

/**
 * The learning change a Bash command makes, if any.
 *
 * Call: `changeOf(command)`.
 * Output: `przyjmij|odrzuc|usun|cofnij|zaproponuj`, or null. Anything that
 * looks like one counts (also through a variable or another wrapper).
 */
export function changeOf(command) {
  return CHANGE.exec(withoutWrittenText(String(command ?? '')))?.[1] ?? null;
}

/**
 * Splits a shell command into words, honouring '…' and "…".
 *
 * Call: `words(command)`.
 * Output: the words, or null when the command is not one plain call:
 * any `$` (other than `${CLAUDE_PLUGIN_ROOT}`), backtick, `;`, `&`, `|`,
 * `<`, `>`, `(`, `)`, `\` or newline outside single quotes, or an open quote.
 */
function words(command) {
  const c = String(command ?? '').replace(/\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT\b/g, '\u0000');
  const out = [];
  let w = null, quote = null;
  for (const ch of c) {
    if (quote === "'") { if (ch === "'") quote = null; else w += ch; continue; }
    if (quote === '"') {
      if (ch === '"') quote = null; else if (/[$`\\\n]/.test(ch)) return null; else w += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; w ??= ''; continue; }
    if (/\s/.test(ch)) { if (ch === '\n') return null; if (w !== null) { out.push(w); w = null; } continue; }
    if (/[$`;&|<>()\\]/.test(ch)) return null;
    w = (w ?? '') + ch;
  }
  if (quote) return null;
  if (w !== null) out.push(w);
  return out.map((x) => x.replaceAll('\u0000', '${CLAUDE_PLUGIN_ROOT}'));
}

/**
 * Tells whether a path is this plugin's CLI.
 *
 * Call: `isOurCli(path)`.
 * Output: true for `${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs` and the
 * same file under the root this hook runs from.
 */
function isOurCli(path) {
  return path === '${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs' || path === join(ROOT, 'cli', 'dist', 'cognifly.mjs');
}

/**
 * Reads a plain call of this plugin's CLI: `node "<root>/cli/dist/cognifly.mjs" nauka <sub> …`.
 *
 * Call: `plainCall(command)`.
 * Expects: a Bash command; a heredoc fed to the call
 * (`… <<'EOF'\n…\nEOF`) is allowed and ignored.
 * Output: `{sub, args}` (words after the subcommand), or null for any
 * other shape.
 */
export function plainCall(command) {
  const c = String(command ?? '').replace(/\s*<<-?\s*'(\w+)'\n[\s\S]*?\n\1\s*$/, '');
  const w = words(c);
  if (!w || w.length < 4 || !/(^|\/)node$/.test(w[0]) || !isOurCli(w[1]) || w[2] !== 'nauka') return null;
  return { sub: w[3], args: w.slice(4) };
}

/**
 * Tells whether a tool call touches session transcripts.
 *
 * Call: `touchesTranscript(toolName, toolInput, transcriptPath)`.
 * Expects: the PreToolUse input.
 * Output: true for file tools on a `*.jsonl` in the Claude projects
 * directory (or the transcript itself); for Grep and Glob reaching into
 * that directory outside a `memory` folder; for Bash naming the
 * transcript, or naming that directory together with "jsonl", a `..`
 * segment or any path outside a `memory` folder (also a plain `ls`:
 * fail closed, design B2). Auto memory there stays usable.
 */
export function touchesTranscript(toolName, toolInput, transcriptPath) {
  const transcripts = /\.claude\/projects\/[^\s'";&|]*\.jsonl\b/;
  if (toolName === 'Bash') {
    const c = withoutWrittenText(String(toolInput?.command ?? ''));
    if (!!transcriptPath && c.includes(transcriptPath)) return true;
    if (!/\.claude\/projects\b/.test(c)) return false;
    return /jsonl/i.test(c) || !onlyMemory(c);
  }
  if (toolName === 'Grep' || toolName === 'Glob') {
    const where = [toolInput?.path, toolName === 'Glob' ? toolInput?.pattern : undefined].map((x) => String(x ?? '')).join(' ');
    return /\.claude\/projects\b/.test(where) && (/jsonl/i.test(where) || !onlyMemory(where));
  }
  const file = String(toolInput?.file_path ?? toolInput?.notebook_path ?? '');
  return !!file && (transcripts.test(file) || file === transcriptPath);
}

/**
 * Whether every Claude projects path in a text points into
 * `<projekt>/memory` (or below), with no `..` segment.
 *
 * Call: `onlyMemory(text)`.
 */
function onlyMemory(text) {
  if (/(?:^|[\s/'"=])\.\.(?=$|[\s/'";&|)])/.test(text)) return false;
  const paths = text.match(/\.claude\/projects\b[^\s'";&|)]*/g) ?? [];
  return paths.every((p) => /^\.claude\/projects\/[^/*?[\]]+\/memory(?:\/|$)/.test(p));
}

/** A shell call that deletes or moves files, or edits one in place. */
const DELETES = /(?:^|[\s;&|(`])(?:rm|unlink|shred|trash|truncate|mv)(?=\s)|\s-delete\b|(?:^|[\s;&|(`])(?:sed|perl)\b[^\n;&|]*\s-[A-Za-z]*i/;

/**
 * The memory notes a Bash command deletes, moves or edits in place in
 * the company memory folder.
 *
 * Call: `memoryDeletion(command, cwd)`.
 * Expects: the command and the shell's folder from the hook input.
 * Output: null when it does none of that there; else `{names}`: the
 * `*.md` names it mentions (`MEMORY.md` left out; may be empty, e.g.
 * for `rm *`). "There" means: the command names `.claude/memory`, the
 * shell works inside such a folder, or a named file lies in
 * `<cwd>/.claude/memory/`.
 */
export function memoryDeletion(command, cwd) {
  const c = withoutWrittenText(String(command ?? ''));
  if (!DELETES.test(c)) return null;
  const names = [...new Set((c.match(/[^\s'"`;&|<>()=/]+\.md\b/g) ?? []).filter((n) => n !== 'MEMORY.md'))];
  const here = typeof cwd === 'string' && cwd !== '';
  const inMemory = /\.claude\/memory\b/.test(c)
    || (here && /\/\.claude\/memory(?:\/|$)/.test(cwd))
    || (here && names.some((n) => existsSync(join(cwd, '.claude', 'memory', n))));
  return inMemory ? { names } : null;
}

/**
 * Decides a deletion in the company memory folder from the transcript.
 *
 * Call: `memoryVerdict(entries, names)`.
 * Output: null when the latest human message is plain text (not a
 * command) naming every file (with or without `.md`); else the reason
 * (Polish) to block. Earlier messages do not count.
 */
export function memoryVerdict(entries, names) {
  let said = '';
  for (let i = entries.length - 1; i >= 0; i--) {
    const t = humanText(entries[i]);
    if (t !== null) { said = typedCommand(t) ? '' : t; break; }
  }
  if (names.length && names.every((n) => said.includes(n) || said.includes(n.replace(/\.md$/, '')))) return null;
  return 'CogniFly: notatkę pamięci firmy (.claude/memory) usuwa samo CLI po decyzji potwierdzonej przez CDC '
    + '(/cognifly:naucz-przyjmij albo naucz-odrzuc). Inaczej tylko na wyraźne polecenie osoby w jej ostatniej wiadomości, '
    + 'z nazwą pliku (np. „usuń notatkę faktury-nazwa.md”). Polecenia z wcześniejszej części rozmowy się nie liczą; zapytaj osobę.';
}

/**
 * Decides a `cognifly konfiguruj` call from the transcript: it points the
 * person's token at the addresses it gets, so it runs only when the latest
 * message the person typed (plain text, not a command) contains every
 * address of the call (`--adres-tozsamosci`, `--adres-cdc`).
 *
 * Call: `konfigurujVerdict(entries, command)`.
 * Expects: the transcript entries and the Bash command.
 * Output: null to allow, or the reason (Polish) to block.
 */
export function konfigurujVerdict(entries, command) {
  const w = words(String(command ?? '').replace(/\s*<<-?\s*'(\w+)'\n[\s\S]*?\n\1\s*$/, ''));
  const ask = 'CogniFly: adresy, do których trafia token osoby (--adres-tozsamosci, --adres-cdc), ustawia tylko osoba. '
    + 'Poproś ją, żeby wpisała je w wiadomości, i wywołaj `konfiguruj` jednym prostym poleceniem z dokładnie tymi adresami.';
  if (!w || w.length < 3 || !/(^|\/)node$/.test(w[0]) || !isOurCli(w[1]) || w[2] !== 'konfiguruj') return ask;
  const addresses = ['--adres-tozsamosci', '--adres-cdc'].flatMap((f) => {
    const i = w.indexOf(f);
    return i >= 0 && w[i + 1] ? [w[i + 1].replace(/^https:\/\//, '').replace(/\/+$/, '')] : [];
  });
  let said = '';
  for (let i = entries.length - 1; i >= 0; i--) {
    const t = humanText(entries[i]);
    if (t !== null) { said = typedCommand(t) ? '' : t; break; }
  }
  if (addresses.length && addresses.every((a) => said.toLowerCase().includes(a.toLowerCase()))) return null;
  return ask;
}

/**
 * Text the human typed in a transcript entry, or null for tool results,
 * meta entries (e.g. a command's expanded prompt) and other entries.
 *
 * Call: `humanText(entry)`.
 */
function humanText(entry) {
  if (entry?.type !== 'user' || entry.isMeta) return null;
  const content = entry.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.every((p) => p?.type === 'tool_result')) return null;
  return content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
}

/**
 * The plugin command a human message is, with its arguments.
 *
 * Call: `typedCommand(text)`.
 * Output: `{name, args, raw}` (`name` without `cognifly:`, `args` split
 * on white space, `raw` the arguments as typed) for a
 * `<command-name>/cognifly:…</command-name>` marker, else null.
 */
export function typedCommand(text) {
  const m = /<command-name>\/cognifly:([a-z-]+)<\/command-name>/.exec(String(text ?? ''));
  if (!m) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? '';
  return { name: m[1], args: args.trim().split(/\s+/).filter(Boolean), raw: args.trim() };
}

/**
 * Whether the typed command's arguments are exactly the call's.
 *
 * Call: `sameArgs(cmd, call)`.
 * Output: for `naucz-zasada-firmy` the typed arguments read as shell
 * words (one line; the rule's text in '…') must equal the call's words;
 * for the others the words split on white space.
 */
function sameArgs(cmd, call) {
  if (!QUOTED_ARGS.includes(cmd.name)) return cmd.args.join(' ') === call.args.join(' ');
  if (/[\r\n]/.test(cmd.raw)) return false;
  const typed = words(cmd.raw);
  return typed !== null && typed.length === call.args.length && typed.every((w, i) => w === call.args[i]);
}

/**
 * Reads the transcript into entries.
 *
 * Call: `entriesOf(path)`.
 * Throws: when it cannot be read (the caller blocks).
 */
function entriesOf(path) {
  return readFileSync(path, 'utf8').split('\n').flatMap((line) => {
    try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; }
  });
}

/**
 * Bash calls and tool results of an assistant/user entry.
 *
 * Call: `partsOf(entry)`.
 * Output: `{uses: [{id, command}], results: [{id, text}]}`.
 */
function partsOf(entry) {
  const content = Array.isArray(entry?.message?.content) ? entry.message.content : [];
  const uses = entry?.type === 'assistant'
    ? content.filter((p) => p?.type === 'tool_use' && p.name === 'Bash').map((p) => ({ id: p.id, command: String(p.input?.command ?? '') }))
    : [];
  const results = entry?.type === 'user'
    ? content.filter((p) => p?.type === 'tool_result').map((p) => ({
      id: p.tool_use_id,
      text: typeof p.content === 'string' ? p.content : Array.isArray(p.content) ? p.content.filter((x) => x?.type === 'text').map((x) => x.text).join('\n') : '',
    }))
    : [];
  return { uses, results };
}

/**
 * Proposal numbers in the output of `nauka zaproponuj` or `nauka lista`.
 *
 * Call: `idsIn(text)`.
 * Output: the ids of `propozycje[]` of the JSON line the CLI printed.
 */
function idsIn(text) {
  for (const line of String(text).split('\n').reverse()) {
    try {
      const j = JSON.parse(line);
      if (Array.isArray(j?.propozycje)) return j.propozycje.map((p) => p?.id).filter((id) => Number.isInteger(id));
    } catch { /* not the CLI's line */ }
  }
  return [];
}

/**
 * Decides one learning change from the transcript.
 *
 * Call: `verdict(entries, call, change, toolUseId)`.
 * Expects: the transcript entries, the parsed plain call (or null), the
 * change found in the command and the current `tool_use_id`.
 * Output: null to allow, or the reason (Polish) to block.
 */
export function verdict(entries, call, change, toolUseId) {
  const usage = 'Wywołaj CLI jednym prostym poleceniem: node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka …, bez łączenia z innymi poleceniami.';
  if (!call || call.sub !== change) return `CogniFly: ${usage}`;
  const typed = entries.map((e, i) => ({ i, cmd: typedCommand(humanText(e)) }));
  if (change === 'zaproponuj') {
    const i = call.args.indexOf('--zrodlo');
    if (i < 0 || call.args[i + 1] !== 'auto_memory') return 'CogniFly: w etapie 1 propozycje powstają tylko z podsumowania pamięci (--zrodlo auto_memory).';
    if (typed.some((t) => t.cmd?.name === 'naucz-podsumuj')) return null;
    return 'CogniFly: propozycje z pamięci wysyła się tylko po wpisanej przez człowieka komendzie /cognifly:naucz-podsumuj. Zaproponuj ją osobie.';
  }
  const need = COMMAND_OF[change];
  const ask = QUOTED_ARGS.includes(need)
    ? `CogniFly: zasadę firmy zapisuje wyłącznie admin komendą /cognifly:${need} '<tekst w jednej linii>' [--zastepuje <numer>], z tekstem w pojedynczych cudzysłowach i dokładnie tymi argumentami co wywołanie. Poproś osobę o jej wpisanie.`
    : `CogniFly: tę zmianę robi wyłącznie człowiek komendą /cognifly:${need} ${call.args.join(' ')}. Poproś osobę o jej wpisanie.`;
  let last = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (humanText(entries[i]) !== null) { last = i; break; }
  }
  const cmd = last >= 0 ? typedCommand(humanText(entries[last])) : null;
  if (!cmd || cmd.name !== need || !sameArgs(cmd, call)) return ask;
  const after = entries.slice(last + 1).map(partsOf);
  const blocked = new Set(after.flatMap((x) => x.results).filter((r) => /PreToolUse/.test(r.text) && /CogniFly:/.test(r.text)).map((r) => r.id));
  const used = after.some((x) => x.uses.some((u) => u.id !== toolUseId && !blocked.has(u.id) && plainCall(u.command) && changeOf(u.command)));
  if (used) return `CogniFly: komenda /cognifly:${need} została już wykonana; kolejna zmiana wymaga nowej komendy osoby.`;
  if (change !== 'przyjmij' && change !== 'odrzuc') return null;
  const seen = new Set();
  const commands = new Map();
  let listAllowed = false;
  for (const { i, cmd: c } of typed.slice(0, last)) {
    if (c && LIST_COMMANDS.includes(c.name)) listAllowed = true;
    const { uses, results } = partsOf(entries[i]);
    for (const u of uses) {
      const p = plainCall(u.command);
      if (p && (p.sub === 'zaproponuj' || (p.sub === 'lista' && listAllowed))) commands.set(u.id, true);
    }
    for (const r of results) if (commands.has(r.id)) idsIn(r.text).forEach((id) => seen.add(id));
  }
  const unseen = call.args.filter((n) => !seen.has(Number(n)));
  if (unseen.length) {
    return `CogniFly: propozycji ${unseen.join(', ')} nie pokazano w tej sesji przed komendą osoby. Niech osoba wpisze najpierw /cognifly:naucz, sprawdzi listę i dopiero wtedy /cognifly:${need}.`;
  }
  return null;
}

/**
 * Hook entry.
 *
 * Call: by Claude Code with the PreToolUse JSON on stdin.
 * Output: exit 0 (allow) or 2 with a reason (block).
 */
function main() {
  let input = {};
  try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { /* treated as no command */ }
  if (touchesTranscript(input?.tool_name, input?.tool_input, input?.transcript_path)) {
    process.stderr.write('CogniFly: zapis i odczyt transkrypcji sesji są zablokowane (chroni bramkę zgody nauki z poprawek).');
    process.exit(2);
  }
  if (input?.tool_name !== 'Bash') process.exit(0);
  const command = input?.tool_input?.command;
  const konfiguruj = KONFIGURUJ.test(withoutWrittenText(String(command ?? '')));
  const change = konfiguruj ? null : changeOf(command);
  const deletion = change ? null : memoryDeletion(command, input?.cwd);
  if (!konfiguruj && !change && !deletion) process.exit(0);
  let reason;
  try {
    const entries = entriesOf(input.transcript_path);
    reason = konfiguruj ? konfigurujVerdict(entries, command)
      : change ? verdict(entries, plainCall(command), change, input.tool_use_id) : memoryVerdict(entries, deletion.names);
  } catch {
    reason = 'CogniFly: nie da się sprawdzić zgody osoby (transkrypcja sesji nieczytelna); zmiana zablokowana.';
  }
  if (reason === null) process.exit(0);
  process.stderr.write(reason);
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
