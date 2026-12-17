#!/usr/bin/env node
// SessionStart hook of learning (design „Uczenie z poprawek”, version 3):
// the company's rules and the person's own, read from CDC through the CLI
// (`cognifly nauka zasady`) for the company of the session folder, as
// plain text blocks (company rules first). No copy is kept anywhere: when
// CDC does not answer, one line says the rules are unavailable. Outside a
// company folder it prints nothing. Always exit 0, never stderr.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Time for the CLI (its own budget is 2 s; the hook entry allows 3 s). */
const LIMIT_MS = 2500;

/** Longest output: fits Codex's ~2500-token context limit of a hook too. */
export const MAX_CHARS = 8000;

/** Reminder to summarise Claude's notes; CogniFly does not count them. */
export const REMINDER = 'Gdy notatek o pracy jest dużo, zaproponuj osobie /cognifly:naucz-podsumuj.';

const korzen = process.env.CLAUDE_PLUGIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(korzen, 'cli', 'dist', 'cognifly.mjs');

/**
 * One line of a rule: control characters become spaces.
 *
 * Call: `line(rule)`.
 * Output: `- <text>` and, for a rule of a skill or agent, its name.
 */
function line(r) {
  const text = String(r.text).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const skill = r.skill ? ` (${r.skill.kind === 'agent' ? 'agent' : 'skill'}: ${r.skill.handle || r.skill.id})` : '';
  return `- [${r.id}] ${text}${skill}`;
}

/**
 * Text for the CLI answer.
 *
 * Call: `text(answer)`.
 * Expects: the parsed answer of `cognifly nauka zasady`, or null when
 * the CLI gave none in time.
 * Output: the blocks (at most `MAX_CHARS`, cut with a note); '' outside
 * a company folder or without the Heartwood client; the "unavailable"
 * line for any other failure (also Heartwood not answering in time).
 */
export function text(j) {
  // outside a company folder, or no Heartwood client on this computer: learning does nothing here
  if (j?.stan === 'POZA_FOLDEREM_FIRMY' || (j?.stan === 'HEARTWOOD_NIEDOSTEPNY' && j.powod === 'BRAK')) return '';
  const firma = Array.isArray(j?.reguly?.firma) ? j.reguly.firma : null;
  const osoba = Array.isArray(j?.reguly?.osoba) ? j.reguly.osoba : null;
  if (j?.stan !== 'OK' || !firma || !osoba) {
    const known = { WYMAGA_LOGOWANIA: 'zaloguj się do CogniFly', BRAK_KONFIGURACJI: 'wtyczka CogniFly nie jest skonfigurowana', BLAD_SIECI: 'brak odpowiedzi' };
    const why = typeof j?.komunikat === 'string' ? ` (${j.komunikat.replace(/\s+/g, ' ').slice(0, 200)})`
      : j?.stan ? ` (${known[j.stan] ?? j.stan})` : ' (brak odpowiedzi)';
    return `CogniFly: reguły niedostępne${why}. Sesja działa bez reguł firmy i osoby.\n${REMINDER}\n`;
  }
  const blocks = [];
  if (firma.length) blocks.push(`Zasady firmy ${j.firma} (ustala admin firmy; mają pierwszeństwo):\n${firma.map(line).join('\n')}`);
  if (osoba.length) blocks.push(`Reguły tej osoby (przyjęte przez nią komendą; przy skillu podana jego nazwa):\n${osoba.map(line).join('\n')}`);
  blocks.push(REMINDER);
  let out = blocks.join('\n\n') + '\n';
  if (out.length > MAX_CHARS) {
    const note = '\n[ucięto: reszta reguł w /cognifly:naucz]\n';
    out = out.slice(0, MAX_CHARS - note.length - REMINDER.length - 1).replace(/\n[^\n]*$/, '') + note + REMINDER + '\n';
  }
  return out;
}

/**
 * Runs `cognifly nauka zasady` in the session folder with the time limit.
 *
 * Call: `await fetchRules(cwd)`.
 * Output: the CLI's stdout, or null on timeout or a failed start.
 */
function fetchRules(cwd) {
  return new Promise((ok) => {
    let out = '', done = false;
    const end = (v) => { if (!done) { done = true; clearTimeout(timer); ok(v); } };
    let child;
    try {
      child = spawn(process.execPath, [CLI, 'nauka', 'zasady'], { cwd: cwd || undefined, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return ok(null); }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} end(null); }, LIMIT_MS);
    child.on('error', () => end(null));
    child.stdout.on('data', (c) => { if (out.length < 1_000_000) out += c; });
    child.on('close', () => end(out));
  });
}

async function main() {
  let input = {};
  try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { /* no input: the hook's own folder */ }
  const raw = await fetchRules(typeof input.cwd === 'string' ? input.cwd : undefined);
  let answer = null;
  try { answer = raw ? JSON.parse(raw) : null; } catch { answer = null; }
  const out = text(answer);
  if (out) process.stdout.write(out);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { await main(); } catch {}
  process.exit(0);
}
