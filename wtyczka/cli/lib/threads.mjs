// Local Claude threads of tasks: `~/.cognifly/watki.json` with the shape
// `{firma: {zadanie: {sesja, czas}}}`. Written by `zadanie`, read by the
// app and the autosave hook. Same rules as the other ~/.cognifly files:
// symlinks and non-regular files are refused, writes are atomic (600).
import { THREAD_PATTERN } from '@cognifly/wspolne/api';
import { Stan, czytaj, zapisz } from './sesja.mjs';

/** File name inside the session directory. */
export const THREADS_FILE = 'watki.json';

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
 * Remembers the current Claude session for a task.
 *
 * Call: `rememberThread(kat, 'pilot', 'zad_…', process.env)`.
 * Expects: the session directory, the company, a validated task id
 * and the environment (`CLAUDE_CODE_HOST_SESSION_ID`).
 * Output: `ZAPISANO`; `NIEZNANY` without a valid session id (nothing
 * written: autosave will not cover this session); `ODMOWA` when the
 * file is a symlink or not a regular file (nothing written). Other
 * entries are kept.
 */
export function rememberThread(kat, firma, taskId, env, now = new Date()) {
  const sesja = env.CLAUDE_CODE_HOST_SESSION_ID;
  if (typeof sesja !== 'string' || !THREAD_PATTERN.test(sesja)) return 'NIEZNANY';
  try {
    const all = readThreads(kat);
    const company = isPlain(all[firma]) ? all[firma] : {};
    zapisz(kat, THREADS_FILE, { ...all, [firma]: { ...company, [taskId]: { sesja, czas: now.toISOString() } } });
    return 'ZAPISANO';
  } catch (e) {
    return e instanceof Stan ? e.stan : 'BLAD';
  }
}
