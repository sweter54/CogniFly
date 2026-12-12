// Autosave of the work context: the opt-in flag
// (`~/.cognifly/ustawienia.json`), the per-session state files
// (`~/.cognifly/autozapis/<sesja>.json`), the command `autozapis` and
// the hook run (`runAutosave`). The hook never prints anything and
// never throws: errors go only to the state file of its session.
import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { THREAD_PATTERN } from '@cognifly/wspolne/api';
import { Stan, czytaj, katalog, przygotujKatalog, usun, zapisz } from './sesja.mjs';
import { openCdc } from './cdc-session.mjs';
import { CLI_SESSION_PATTERN, readThreads } from './threads.mjs';
import { cdc } from './work.mjs';
import { buildSnapshot } from './snapshot.mjs';

/** Settings file of the person (global, not per company). */
export const SETTINGS_FILE = 'ustawienia.json';

/** Directory of the per-session state files. */
export const STATE_DIR = 'autozapis';

/** Shortest time between two attempts of one session, in ms. */
export const THROTTLE_MS = 60_000;

/** How much of the transcript end the hook reads, in bytes. */
export const TAIL_BYTES = 200_000;

/** The hook's own time limit, in ms (the CDC client gets what is left). */
export const DEADLINE_MS = 2_800;

/** State files older than this (by `proba`) are deleted, in ms. */
export const STATE_TTL_MS = 90 * 86_400_000;

/** Most state files deleted in one run. */
export const PRUNE_LIMIT = 50;

/**
 * Tells whether a value is a plain object (not null, not an array).
 *
 * Call: `isPlain(v)`.
 */
const isPlain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads the settings file.
 *
 * Call: `readSettings(kat)`.
 * Expects: the session directory.
 * Output: the stored object; a missing file or bad JSON read as `{}`.
 * Throws: `Stan('ODMOWA')` for a symlink or a non-regular file.
 */
export function readSettings(kat) {
  const settings = czytaj(kat, SETTINGS_FILE);
  return isPlain(settings) ? settings : {};
}

/**
 * Switches autosave on or off, keeping other settings.
 *
 * Call: `setAutosave(kat, true)`.
 * Expects: the session directory. Consent is the skill's job; this is
 * only the transport.
 * Output: `{stan: 'OK', wlaczony}`.
 * Throws: `Stan('ODMOWA')` for a symlink or a non-regular file.
 */
export function setAutosave(kat, on) {
  zapisz(kat, SETTINGS_FILE, { ...readSettings(kat), autozapis: on });
  return { stan: 'OK', wlaczony: on };
}

/**
 * Lists the state files of all sessions.
 *
 * Call: `readStates(kat)`.
 * Output: `[{name, state}]` for the parsed state files; symlinked or
 * broken files are skipped.
 * Throws: `Stan('ODMOWA')` when the state directory is a symlink or
 * not a directory.
 */
function readStates(kat) {
  const dir = join(kat, STATE_DIR);
  let st;
  try { st = lstatSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Stan('ODMOWA');
  const states = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    try {
      const state = czytaj(dir, name);
      if (isPlain(state)) states.push({ name, state });
    } catch { /* a symlink: not followed */ }
  }
  return states;
}

/**
 * Deletes state files whose last attempt is older than 90 days.
 *
 * Call: `pruneStates(kat, states, new Date())`.
 * Expects: the result of `readStates`.
 * Output: how many files were deleted (at most `PRUNE_LIMIT`); a file
 * without a valid `proba` is kept, a symlink is never followed and
 * any failure is ignored (pruning is housekeeping).
 */
function pruneStates(kat, states, now) {
  let deleted = 0;
  for (const { name, state } of states) {
    if (deleted >= PRUNE_LIMIT) break;
    const last = at(state.proba);
    if (last === -Infinity || now.getTime() - last <= STATE_TTL_MS) continue;
    try { usun(join(kat, STATE_DIR), name); deleted++; } catch { /* leave it */ }
  }
  return deleted;
}

/**
 * Time of a state field as a number, for ordering.
 *
 * Call: `at(state.proba)`.
 * Output: ms since the epoch; `-Infinity` for a missing or bad time.
 */
function at(value) {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? -Infinity : ms;
}

/**
 * Newest state by a time field.
 *
 * Call: `newest(states, 'ostatniSukces')`.
 * Output: the state with the latest value of the field, or undefined.
 */
function newest(states, field) {
  return states.filter((s) => at(s[field]) > -Infinity).sort((a, b) => at(b[field]) - at(a[field]))[0];
}

/**
 * Status of autosave (`autozapis stan`).
 *
 * Call: `autosaveStatus(kat)`.
 * Also deletes state files older than 90 days (`pruneStates`).
 * Output: `{stan: 'OK', wlaczony, ostatniSukces?, ostatniBlad?}`: the
 * newest success of any session, and the error of the newest attempt
 * of any session (an error is cleared by a later success of its
 * session).
 * Throws: `Stan('ODMOWA')` for a symlinked file or directory.
 */
export function autosaveStatus(kat, now = new Date()) {
  const wlaczony = readSettings(kat).autozapis === true;
  const files = readStates(kat);
  pruneStates(kat, files, now);
  const states = files.map((f) => f.state).filter((st) => at(st.proba) === -Infinity || now.getTime() - at(st.proba) <= STATE_TTL_MS);
  const success = newest(states, 'ostatniSukces')?.ostatniSukces;
  const error = newest(states, 'proba')?.ostatniBlad;
  return {
    stan: 'OK', wlaczony,
    ...(typeof success === 'string' ? { ostatniSukces: success } : {}),
    ...(typeof error === 'string' && error ? { ostatniBlad: error } : {}),
  };
}

/**
 * Deletes all autosave snapshots of the person in CDC.
 *
 * Call: `await clearSnapshots(deps)` for `autozapis wyczysc`.
 * Expects: `deps` from `sessionDeps(ctx)`.
 * Output: `{stan: 'OK', usunieto}` with the number of deleted
 * snapshots of the command's company (packages stay).
 * Throws: `Stan`; the count so far is in `dane.usunieto`.
 */
export async function clearSnapshots(deps) {
  const { client } = await openCdc(deps);
  const { items } = await cdc(() => client.contextList());
  let usunieto = 0;
  try {
    for (const item of items.filter((i) => i.slot === 'snapshot')) {
      await cdc(() => client.contextDelete(item.zadanie, 'snapshot'));
      usunieto++;
    }
  } catch (e) {
    if (e instanceof Stan) throw new Stan(e.stan, { ...e.dane, usunieto });
    throw e;
  }
  return { stan: 'OK', usunieto };
}

/**
 * Ids under which the hook may know its session.
 *
 * Call: `sessionIds(input, env)`.
 * Output: the valid ids of the hook input (`session_id`) and the
 * environment (`CLAUDE_CODE_HOST_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`).
 */
function sessionIds(input, env) {
  const all = [input.session_id, env.CLAUDE_CODE_HOST_SESSION_ID, env.CLAUDE_CODE_SESSION_ID];
  return all.filter((id) => typeof id === 'string' && (THREAD_PATTERN.test(id) || CLI_SESSION_PATTERN.test(id)));
}

/**
 * Finds the task a session works on (reverse lookup in `watki.json`).
 *
 * Call: `findBinding(threads, ids)`.
 * Expects: the thread map `{firma: {zadanie: {sesja, czas, cli?}}}`
 * and the session ids from `sessionIds`.
 * Output: `{firma, zadanie, sesja}` of the entry with the newest
 * `czas` (a session linked to several tasks), or null.
 */
export function findBinding(threads, ids) {
  let best = null;
  for (const [firma, tasks] of Object.entries(threads)) {
    if (!isPlain(tasks)) continue;
    for (const [zadanie, entry] of Object.entries(tasks)) {
      if (!isPlain(entry) || typeof entry.sesja !== 'string' || !THREAD_PATTERN.test(entry.sesja)) continue;
      if (!ids.includes(entry.sesja) && !(typeof entry.cli === 'string' && ids.includes(entry.cli))) continue;
      if (!best || at(entry.czas) > best.at) best = { firma, zadanie, sesja: entry.sesja, at: at(entry.czas) };
    }
  }
  return best && { firma: best.firma, zadanie: best.zadanie, sesja: best.sesja };
}

/**
 * Reads the end of a transcript file.
 *
 * Call: `readTail('/…/sesja.jsonl', 200_000)`.
 * Output: the last `bytes` bytes as text; when the file is longer,
 * the first (cut) line is dropped.
 * Throws: `Stan('BRAK_ZAPISU_SESJI')` when the path is not a readable
 * regular file.
 */
export function readTail(path, bytes = TAIL_BYTES) {
  let fd;
  try {
    if (typeof path !== 'string' || !path) throw new Error('no path');
    fd = openSync(path, 'r');
    const size = fstatSync(fd);
    if (!size.isFile()) throw new Error('not a file');
    const start = Math.max(0, size.size - bytes);
    const buffer = Buffer.alloc(size.size - start);
    for (let done = 0; done < buffer.length;) {
      const n = readSync(fd, buffer, done, buffer.length - done, start + done);
      if (n === 0) break;
      done += n;
    }
    const text = buffer.toString('utf8');
    if (start === 0) return text;
    const newline = text.indexOf('\n');
    return newline === -1 ? '' : text.slice(newline + 1);
  } catch {
    throw new Stan('BRAK_ZAPISU_SESJI');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Short label of an error for the state file.
 *
 * Call: `errorLabel(e)`.
 * Output: the `Stan` state, with its `kod` after a colon (e.g.
 * `BLAD:HTTP_500`); never a message, token or text.
 */
function errorLabel(e) {
  const state = e instanceof Stan ? e.stan : 'BLAD';
  const kod = e instanceof Stan && typeof e.dane?.kod === 'string' ? `:${e.dane.kod}` : '';
  return `${state}${kod}`.replace(/[^A-Za-z0-9_:]/g, '').slice(0, 60) || 'BLAD';
}

/**
 * Settles a promise or fails at a deadline.
 *
 * Call: `await within(promise, 2000)`.
 * Throws: its error, or `Stan('LIMIT_CZASU')` after `ms` (the timer
 * does not keep the process alive).
 */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Stan('LIMIT_CZASU')), Math.max(1, ms));
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Builds the snapshot of the session and stores it in CDC.
 *
 * Call: `await saveSnapshot(binding, input, makeDeps, deadline, tailBytes, now)`.
 * Throws: `Stan` (transcript unreadable, CDC refusal, timeout).
 */
async function saveSnapshot(binding, input, makeDeps, deadline, tailBytes, now) {
  const transcript = readTail(input.transcript_path, tailBytes);
  const machine = hostname();
  const tekst = buildSnapshot(transcript, { now, machine, cwd: typeof input.cwd === 'string' ? input.cwd : '' });
  const deps = makeDeps(binding.firma);
  // Same Identity check as the CLI (cached 5 min, own 500 ms budget inside the hook's deadline).
  await deps.access?.((await deps.session()).sesja);
  const { client } = await openCdc(deps, { timeoutMs: Math.max(1, deadline - Date.now()) });
  await cdc(() => client.contextPut(binding.zadanie, 'snapshot', { tekst, maszyna: machine }));
}

/**
 * The hook run for `Stop`, `PreCompact` and `SessionEnd`.
 *
 * Call: `await runAutosave({ input, env, makeDeps })`.
 * Expects: `input` the parsed hook input (`session_id`,
 * `transcript_path`, `hook_event_name`, `cwd`); `makeDeps(firma)`
 * gives the session operations of a company (`sessionDeps`).
 * Order, cheap checks first: opt-in on, session linked to a task
 * (newest link), throttle (60 s per session, not for `SessionEnd`);
 * only then the transcript end is read, masked, cut and saved with
 * `contextPut(task, 'snapshot')`. The attempt time is written before
 * the work (so a parallel hook backs off) and the result after:
 * `ostatniSukces` on success (clearing `ostatniBlad`; state files
 * older than 90 days are then pruned), else
 * `ostatniBlad`. Writes nothing to stdout or stderr and never throws.
 * Output: a short outcome (`WYLACZONY`, `NIEPOWIAZANA`, `DLAWIK`,
 * `ZAPISANO` or the error label); only tests read it.
 */
export async function runAutosave({ input, env, makeDeps, now = () => new Date(), tailBytes = TAIL_BYTES, deadlineMs = DEADLINE_MS }) {
  const deadline = Date.now() + deadlineMs;
  try {
    const kat = katalog(env);
    if (readSettings(kat).autozapis !== true) return 'WYLACZONY';
    const binding = findBinding(readThreads(kat), sessionIds(input, env));
    if (!binding) return 'NIEPOWIAZANA';
    przygotujKatalog(kat);
    const dir = join(kat, STATE_DIR);
    przygotujKatalog(dir);
    const previous = czytaj(dir, `${binding.sesja}.json`);
    const kept = isPlain(previous) ? { ostatniSukces: previous.ostatniSukces, ostatniBlad: previous.ostatniBlad } : {};
    const since = now().getTime() - at(previous?.proba);
    if (input.hook_event_name !== 'SessionEnd' && since >= 0 && since < THROTTLE_MS) return 'DLAWIK';
    const proba = now().toISOString();
    zapisz(dir, `${binding.sesja}.json`, { ...kept, proba });
    try {
      await within(saveSnapshot(binding, input, makeDeps, deadline, tailBytes, now()), deadline - Date.now());
      zapisz(dir, `${binding.sesja}.json`, { proba, ostatniSukces: now().toISOString() });
      try { pruneStates(kat, readStates(kat), now()); } catch { /* housekeeping only */ }
      return 'ZAPISANO';
    } catch (e) {
      const label = errorLabel(e);
      zapisz(dir, `${binding.sesja}.json`, { proba, ostatniSukces: kept.ostatniSukces, ostatniBlad: label });
      return label;
    }
  } catch (e) {
    return errorLabel(e);
  }
}
