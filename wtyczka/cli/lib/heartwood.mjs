// Calls of the Heartwood client used by `cognifly nauka`: the company
// of the session folder (`heartwood status --json`) and the release of
// a private skill (`heartwood skille wydaj --json`). The plugin never
// reads `.heartwood/config.toml` itself: the client owns the folder.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { parseRelease } from '@cognifly/wspolne/nauka';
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
 * Releases a private skill or agent, or a company skill (`scope:
 * 'firma'`, `--firma`: the admin; source in `claude/<handle>/`), from the
 * company's Heartwood files.
 *
 * Call: `await release(files, { handle, kind, note, scope }, env)`.
 * Expects: the company folder (`folder.files`), a handle without
 * `moj-`, `skill` or `agent` and the release note.
 * Output: `{ok: true, n, id, unchanged}` from the JSON line, or
 * `{ok: false, linie}` with the client's own Polish lines (checks,
 * unsent changes, refusal: exit 1; nothing was released).
 */
export async function release(files, { handle, kind, note, scope }, env) {
  const args = ['skille', 'wydaj', handle, ...(kind === 'agent' ? ['--agent'] : []), ...(scope === 'firma' ? ['--firma'] : []), '--notatka', note, '--json'];
  const r = await run(args, { cwd: files, env, timeoutMs: 60_000 });
  return parseRelease(r.code, r.out, r.err);
}

/**
 * The client's own lines of a failed call (at most 20).
 *
 * Call: `linesOf(r, 'heartwood wyslij nie odpowiedział.')`.
 */
function linesOf(r, fallback) {
  const linie = (r.err || r.out).split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 20);
  return linie.length ? linie : [fallback];
}

/**
 * Takes the person's own locks on files of the company folder
 * (`heartwood zablokuj <paths>`).
 *
 * Call: `await lock(files, ['/firma/claude/faktury/SKILL.md'], env)`.
 * Output: `{ok, linie}`; on a refusal (e.g. someone else holds a lock) the
 * client's own lines, which name who holds it.
 */
export async function lock(files, paths, env) {
  const r = await run(['zablokuj', ...paths], { cwd: files, env, timeoutMs: 60_000 });
  return r.code === 0 ? { ok: true, linie: [] } : { ok: false, linie: linesOf(r, 'heartwood zablokuj nie odpowiedział.') };
}

/**
 * Files of a list the client still holds: with an unsent change or under
 * the person's lock (`heartwood status --json`, `unsent` and `editing`).
 *
 * Call: `await stillHeld(files, ['/firma/claude/faktury/SKILL.md'], env)`.
 * Output: their paths relative to the company folder; null when the
 * status could not be read.
 */
async function stillHeld(files, paths, env) {
  const r = await run(['status', '--json'], { cwd: files, env, timeoutMs: 10_000 });
  let s;
  try { s = r.code === 0 ? JSON.parse(r.out) : null; } catch { s = null; }
  if (!s) return null;
  const folders = new Map((Array.isArray(s.spaces) ? s.spaces : []).map((x) => [x.space, x.folder]));
  const held = new Set([...(Array.isArray(s.unsent) ? s.unsent : []), ...(Array.isArray(s.editing) ? s.editing : [])]
    .filter((x) => folders.has(x.space) && typeof x.path === 'string')
    .map((x) => join(folders.get(x.space), ...x.path.split('/'))));
  return paths.filter((p) => held.has(p)).map((p) => relative(files, p));
}

/**
 * Sends unsent changes of files and releases their locks
 * (`heartwood wyslij <paths> --release`), then checks with the client's
 * status that none of them is left unsent or locked: the client also
 * exits 0 with „Nie ma niewysłanych zmian” and then keeps the lock.
 *
 * Call: `await push(files, paths, env)`.
 * Output: `{ok, linie}` as `lock`; not ok when a file is still held,
 * with the client's lines and which files.
 */
export async function push(files, paths, env) {
  const r = await run(['wyslij', ...paths, '--release'], { cwd: files, env, timeoutMs: 120_000 });
  if (r.code !== 0) return { ok: false, linie: linesOf(r, 'heartwood wyslij nie odpowiedział.') };
  const held = await stillHeld(files, paths, env);
  if (held === null) return { ok: false, linie: ['Nie udało się sprawdzić w Heartwood, czy zmiany wysłano (heartwood status).'] };
  if (!held.length) return { ok: true, linie: [] };
  return { ok: false, linie: [...linesOf(r, ''), `Heartwood nie wysłał albo nie zwolnił: ${held.join(', ')}.`].filter(Boolean) };
}

/**
 * Sends the source of a company skill Claude edited under the lock
 * (`claude/<handle>/SKILL.md`, design g2 correction 3) and releases the lock.
 *
 * Call: `await pushFirmSkill(files, 'faktury', env)`.
 * Output: `{ok, linie}` as `push`.
 */
export function pushFirmSkill(files, handle, env) {
  return push(files, [join(files, 'claude', handle, 'SKILL.md')], env);
}
