// Calls of the Heartwood client used by `cognifly nauka`: the company
// of the session folder (`heartwood status --json`) and the release of
// a private skill (`heartwood skille wydaj --json`). The plugin never
// reads `.heartwood/config.toml` itself: the client owns the folder.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Stan } from './sesja.mjs';

/** Longest output read from the client, in characters. */
const MAX_OUT = 1_000_000;

/**
 * Path of the Heartwood client.
 *
 * Call: `binary(env)`.
 * Expects: the environment (`COGNIFLY_HEARTWOOD` overrides, for tests).
 * Output: the override, else `heartwood` on PATH, else
 * `~/.local/bin/heartwood` when it exists (Claude Desktop starts hooks
 * with the short PATH of a GUI app).
 */
function binary(env) {
  if (env.COGNIFLY_HEARTWOOD) return env.COGNIFLY_HEARTWOOD;
  const local = join(homedir(), '.local', 'bin', 'heartwood');
  const onPath = (env.PATH ?? '').split(':').some((d) => d && existsSync(join(d, 'heartwood')));
  return !onPath && existsSync(local) ? local : 'heartwood';
}

/**
 * Runs the Heartwood client.
 *
 * Call: `await run(['status', '--json'], { cwd, env, timeoutMs })`.
 * Output: `{code, out, err, timedOut, missing}`; `code` is null when it
 * could not start (`missing` when there is no such program) or ran out
 * of time (`timedOut`).
 */
export function run(args, { cwd, env, timeoutMs }) {
  return new Promise((ok) => {
    try {
      execFile(binary(env), args, { cwd, env, timeout: timeoutMs, maxBuffer: MAX_OUT, killSignal: 'SIGKILL' }, (e, out, err) => {
        const code = e ? (typeof e.code === 'number' ? e.code : null) : 0;
        ok({ code, out: String(out ?? ''), err: String(err ?? ''), timedOut: code === null && e?.killed === true, missing: e?.code === 'ENOENT' });
      });
    } catch { ok({ code: null, out: '', err: '', timedOut: false, missing: false }); }
  });
}

/** Company id as Platforma gives it. */
const ORG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Company of the session folder.
 *
 * Call: `await companyFolder(process.cwd(), env, 1000)`.
 * Expects: the folder the session works in; a time limit.
 * Output: `{org, files}` from `heartwood status --json` (`folder.org`,
 * `folder.files`: the folder holding the company's `.claude/`).
 * Throws: `Stan('POZA_FOLDEREM_FIRMY')` only when the client answered
 * and names no company for this folder (it refuses the folder, or its
 * JSON has no `folder.org`); `Stan('HEARTWOOD_NIEDOSTEPNY', {powod,
 * komunikat})` when it gave no usable answer: `CZAS` (not in time),
 * `BRAK` (no `heartwood` program), `NIECZYTELNE` (exit 0, not JSON).
 */
export async function companyFolder(cwd, env, timeoutMs) {
  const r = await run(['status', '--json'], { cwd, env, timeoutMs });
  const unavailable = (powod, komunikat) => new Stan('HEARTWOOD_NIEDOSTEPNY', { powod, komunikat });
  if (r.missing) throw unavailable('BRAK', 'Nie znaleziono klienta Heartwood (polecenie heartwood); nauka z poprawek działa tylko z nim.');
  if (r.code === null) throw unavailable('CZAS', 'Heartwood nie odpowiedział w czasie, spróbuj ponownie.');
  let status;
  if (r.code === 0) {
    try { status = JSON.parse(r.out); } catch { throw unavailable('NIECZYTELNE', 'Heartwood dał nieczytelną odpowiedź, spróbuj ponownie.'); }
  }
  const folder = status?.folder;
  if (r.code !== 0 || typeof folder?.org !== 'string' || !ORG.test(folder.org) || typeof folder.files !== 'string' || !folder.files) {
    throw new Stan('POZA_FOLDEREM_FIRMY', { komunikat: 'Ta sesja nie działa w folderze firmy Heartwood: nauka z poprawek nic tu nie robi.' });
  }
  return { org: folder.org, files: folder.files };
}

/**
 * Releases a private skill or agent from the company's Heartwood files.
 *
 * Call: `await release(files, { handle, kind, note }, env)`.
 * Expects: the company folder (`folder.files`), a handle without
 * `moj-`, `skill` or `agent` and the release note.
 * Output: `{ok: true, n, id, unchanged}` from the JSON line, or
 * `{ok: false, linie}` with the client's own Polish lines (checks,
 * unsent changes, refusal: exit 1; nothing was released).
 */
export async function release(files, { handle, kind, note }, env) {
  const args = ['skille', 'wydaj', handle, ...(kind === 'agent' ? ['--agent'] : []), '--notatka', note, '--json'];
  const r = await run(args, { cwd: files, env, timeoutMs: 60_000 });
  if (r.code === 0) {
    let j;
    try { j = JSON.parse(r.out.trim().split('\n').pop()); } catch { j = undefined; }
    if (j && typeof j.n === 'number' && typeof j.unchanged === 'boolean') {
      return { ok: true, n: j.n, id: typeof j.id === 'string' ? j.id : null, unchanged: j.unchanged };
    }
    if (j && j.unchanged === true) return { ok: true, n: null, id: typeof j.id === 'string' ? j.id : null, unchanged: true };
  }
  const linie = (r.err || r.out).split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 20);
  return { ok: false, linie: linie.length ? linie : ['heartwood skille wydaj nie odpowiedział.'] };
}
