// Local Claude threads of tasks: `~/.cognifly/watki.json` with the shape
// `{firma: {zadanie: {sesja, czas}}}`. Written by `zadanie`, read by the
// app and the autosave hook. Same rules as the other ~/.cognifly files:
// symlinks and non-regular files are refused, writes are atomic (600).
import { closeSync, constants, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { THREAD_PATTERN } from '@cognifly/wspolne/api';
import { Stan, czytaj, przygotujKatalog } from './sesja.mjs';

/** File name inside the session directory. */
export const THREADS_FILE = 'watki.json';

/** Claude Code's own session id (the hook input `session_id`). */
export const CLI_SESSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Tells whether a value is a plain object (not null, not an array).
 *
 * Call: `isPlain(v)`.
 */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads the thread file.
 *
 * Call: `readThreads(kat)`.
 * Expects: the session directory.
 * Output: the stored map; a missing file, bad JSON or a value that
 * is not an object read as `{}`.
 * Throws: `Stan('ODMOWA')` for a symlink or a non-regular file.
 */
export function readThreads(kat) {
  const all = czytaj(kat, THREADS_FILE);
  return isPlain(all) ? all : {};
}

/**
 * Adds one task entry to a thread map, keeping all other entries.
 *
 * Call: `withEntry(all, 'pilot', 'zad_…', {sesja, czas})`.
 * Output: a new map.
 */
function withEntry(all, firma, taskId, entry) {
  const company = isPlain(all[firma]) ? all[firma] : {};
  return { ...all, [firma]: { ...company, [taskId]: entry } };
}

/**
 * Writes the thread map atomically, merged into the freshest file.
 *
 * Call: `writeMerged(kat, (all) => withEntry(all, …), hooks)`.
 * Expects: the session directory and a pure merge function.
 * Output: none. The merged map is written to a new temp file (600);
 * right before the rename the file is read again and, when another
 * writer changed it meanwhile, the temp file is rewritten from that
 * fresher content, so its entries survive. `hooks.afterFirstRead`
 * lets tests write in between.
 * Throws: `Stan('ODMOWA')` for a symlink or non-regular file (also
 * one swapped in during the write); the temp file is removed.
 */
function writeMerged(kat, merge, hooks = {}) {
  przygotujKatalog(kat);
  const first = readThreads(kat);
  hooks.afterFirstRead?.();
  const tmp = join(kat, `.${THREADS_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    try { writeFileSync(fd, JSON.stringify(merge(first))); } finally { closeSync(fd); }
    const fresh = readThreads(kat);
    if (JSON.stringify(fresh) !== JSON.stringify(first)) writeFileSync(tmp, JSON.stringify(merge(fresh)));
    renameSync(tmp, join(kat, THREADS_FILE));
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* already renamed or gone */ }
    throw e;
  }
}

/**
 * Remembers the current Claude session for a task.
 *
 * Call: `rememberThread(kat, 'pilot', 'zad_…', process.env)`.
 * Expects: the session directory, the company, a validated task id,
 * the environment (`CLAUDE_CODE_HOST_SESSION_ID`; also
 * `CLAUDE_CODE_SESSION_ID`, stored as `cli` when valid: Claude Desktop
 * gives the hook that id, not the host one); `hooks` for tests.
 * Output: `ZAPISANO`; `NIEZNANY` without a valid session id (nothing
 * written: autosave will not cover this session); `ODMOWA` when the
 * file is a symlink or not a regular file (nothing written). Other
 * entries are kept, also those written concurrently (`writeMerged`).
 */
export function rememberThread(kat, firma, taskId, env, now = new Date(), hooks = {}) {
  const sesja = env.CLAUDE_CODE_HOST_SESSION_ID;
  if (typeof sesja !== 'string' || !THREAD_PATTERN.test(sesja)) return 'NIEZNANY';
  try {
    const cli = CLI_SESSION_PATTERN.test(String(env.CLAUDE_CODE_SESSION_ID)) ? { cli: env.CLAUDE_CODE_SESSION_ID } : {};
    writeMerged(kat, (all) => withEntry(all, firma, taskId, { sesja, czas: now.toISOString(), ...cli }), hooks);
    return 'ZAPISANO';
  } catch (e) {
    return e instanceof Stan ? e.stan : 'BLAD';
  }
}
