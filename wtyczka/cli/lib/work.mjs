// CLI commands that read tasks and the person's private work context
// straight from CDC: `skrzynka`, `podsumowanie`, `zadanie` and
// `pakiet-zapisz|pakiet-pokaz|pakiet-usun`. Texts from people and CDC
// are passed on as data, never interpreted.
import { hostname } from 'node:os';
import { classifyTasks, summaryLine } from '@cognifly/wspolne/podsumowanie';
import { Stan } from './sesja.mjs';
import { asStan, openCdc } from './cdc-session.mjs';
import { rememberThread } from './threads.mjs';

/** Largest `zadanie` output, in characters of its JSON. */
export const MAX_OUTPUT_CHARS = 30_000;

/** How many of the newest results and history records `zadanie` shows. */
const LAST_RESULTS = 5;
const LAST_EVENTS = 10;

/** Event id inside a task's `sourceKey` (`<source>:<type>:<evt_…>`). */
const EVENT_ID = /^evt_[0-9a-f]{24}$/;

/** Description of a review task: exactly the PR address (as the server parses it). */
const PR_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/([1-9][0-9]*)$/;

/** Longest stdin text read by `pakiet-zapisz`, in UTF-16 units. */
const MAX_STDIN = 200_000;

/**
 * Tells whether a summary error must reach the hook instead of an
 * empty line.
 *
 * Call: `isLoud(e)`.
 * Output: true for `WYMAGA_LOGOWANIA`, `ODMOWA` and a licence refusal
 * of Identity/API (`BRAK_DOSTEPU_FIRMY` with `powod`); the hook shows
 * only the last one.
 */
function isLoud(e) {
  if (!(e instanceof Stan)) return false;
  return ['WYMAGA_LOGOWANIA', 'ODMOWA'].includes(e.stan) || (e.stan === 'BRAK_DOSTEPU_FIRMY' && Boolean(e.dane?.powod));
}

/**
 * Keeps an event without data from outsiders: no `dane`, no branch name.
 *
 * Call: `odchudz(zdarzenie)`.
 * Expects: an event of the CogniFly API (any value).
 * Output: `id, czas, typ, zrodlo, opis, podmiot (without galaz),
 * wymagaPracy`; a non-object as is.
 */
export function odchudz(z) {
  if (!z || typeof z !== 'object') return z;
  const { dane, podmiot, ...reszta } = z; // eslint-disable-line no-unused-vars
  const wynik = {};
  for (const k of ['id', 'czas', 'typ', 'zrodlo', 'opis']) if (k in reszta) wynik[k] = reszta[k];
  if (podmiot && typeof podmiot === 'object') { const { galaz, ...p } = podmiot; wynik.podmiot = p; } // eslint-disable-line no-unused-vars
  if ('wymagaPracy' in reszta) wynik.wymagaPracy = reszta.wymagaPracy;
  return wynik;
}

/**
 * Runs a CDC call and turns its failure into a `Stan`.
 *
 * Call: `await cdc(() => client.task(id))`.
 * Output: the call's result.
 * Throws: `Stan` from `asStan`.
 */
export async function cdc(run) {
  try { return await run(); } catch (e) { throw asStan(e); }
}

/**
 * Runs an optional read: a failure does not stop the command.
 *
 * Call: `await optional(() => client.results(id), [], missing, 'wyniki')`.
 * Expects: the fallback value, the list collecting failed parts and
 * the part's name.
 * Output: the result, or the fallback (the name added to `missing`).
 */
async function optional(run, fallback, missing, name) {
  try { return await run(); } catch { missing.push(name); return fallback; }
}

/**
 * Inbox: the person's tasks with the "what waits for me" groups.
 *
 * Call: `await inbox(deps)` for `cognifly skrzynka`.
 * Expects: `deps` from `sessionDeps(ctx)`.
 * Output: `{stan: 'OK', zadania, grupy}`; `grupy` holds task ids per
 * group of `classifyTasks` (read-only view for people without the
 * gateway).
 * Throws: `Stan` (see `openCdc`, `asStan`).
 */
export async function inbox(deps) {
  const { client, sub } = await openCdc(deps);
  const zadania = await cdc(() => client.mine());
  const groups = classifyTasks(zadania, sub);
  const grupy = Object.fromEntries(Object.entries(groups).map(([k, list]) => [k, list.map((t) => t.id)]));
  return { stan: 'OK', zadania, grupy };
}

/**
 * Settles a promise or fails at a deadline.
 *
 * Call: `await byDeadline(promise, Date.now() + 1000)`.
 * Output: the promise's value.
 * Throws: its error, or `Stan('BLAD_SIECI')` at the deadline (the
 * timer does not keep the process alive).
 */
function byDeadline(promise, deadline) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Stan('BLAD_SIECI')), Math.max(0, deadline - Date.now()));
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Counters line for the session start hook.
 *
 * Call: `await summary(deps, deadline)` for `cognifly podsumowanie`.
 * Expects: `deps` and the time (ms epoch) by which all work ends;
 * `/ja` runs under the context's signal, CDC gets the rest.
 * Output: `{stan: 'OK', linia}` with counts only (no task text);
 * `linia: ''` when the mode is not `cdc`, on timeout, when CDC is
 * unavailable or on any other error of the summary itself.
 * Throws: `Stan` `BRAK_DOSTEPU_FIRMY`, `WYMAGA_LOGOWANIA`, `ODMOWA`.
 */
export async function summary(deps, deadline) {
  try {
    const { client, sub } = await openCdc(deps, { timeoutMs: Math.max(1, deadline - Date.now()) });
    const [tasks, inboxState] = await byDeadline(Promise.all([client.mine(), client.notifications()]), deadline);
    const g = classifyTasks(tasks, sub);
    const linia = summaryLine({
      doWziecia: g.doWziecia.length, doAkceptacji: g.doAkceptacji.length, zwrocone: g.zwrocone.length,
      alarmy: g.alarmy.length, nieprzeczytane: inboxState.unread,
    });
    return { stan: 'OK', linia };
  } catch (e) {
    if (isLoud(e)) throw e;
    return { stan: 'OK', linia: '' };
  }
}

/**
 * Event id behind a task.
 *
 * Call: `eventIdOf(task)`.
 * Expects: a task from CDC.
 * Output: `{id}` with the last `:` segment of `sourceKey` when it is an
 * `evt_…` id. Without `sourceKey` (CDC does not return it yet) a task
 * whose `description` is exactly `https://github.com/<repo>/pull/<n>`
 * (the strict shape of the server) gives `{pr: {repo, pr}}`: a review
 * task, the event itself unknown. Else null.
 */
function eventIdOf(task) {
  if (typeof task?.sourceKey === 'string') {
    const id = task.sourceKey.split(':').pop();
    return EVENT_ID.test(id) ? { id } : null;
  }
  const m = PR_URL.exec(typeof task?.description === 'string' ? task.description : '');
  return m ? { pr: { repo: m[1], pr: Number(m[2]) } } : null;
}

/**
 * Reads the event summary of the CogniFly API.
 *
 * Call: `await eventSummary(deps, 'evt_…')`.
 * Output: the slimmed event (`odchudz`) or null when not found.
 * Throws: `Stan('BLAD')` on another answer (caught by `optional`).
 */
async function eventSummary(deps, id) {
  const r = await deps.api('GET', `/zdarzenia/${id}`);
  if (r.status === 200) return odchudz(r.json);
  if (r.status === 404) return null;
  throw new Stan('BLAD', { kod: `HTTP_${r.status}` });
}

/**
 * Tells whether the task changed state or owner after a context save.
 *
 * Call: `changedSince(events, '2026-12-01T10:00:00Z')`.
 * Expects: history records of CDC (`{kind, at, data}`) and the
 * context's `zapisano`.
 * Output: true when a `state_changed` record is newer than `zapisano`
 * (CDC reports owner changes, take and release, only as state changes;
 * comments and updates do not count; `updatedAt` is not used).
 */
export function changedSince(events, zapisano) {
  const saved = Date.parse(zapisano);
  if (Number.isNaN(saved)) return false;
  return events.some((e) => {
    const at = Date.parse(e?.at);
    return e?.kind === 'state_changed' && !Number.isNaN(at) && at > saved;
  });
}

/**
 * Reads one context slot, adding `starszy`.
 *
 * Call: `await contextOf(client, id, 'package', events, missing, 'pakiet')`.
 * Output: `{tekst, zapisano, maszyna, starszy}` or null (none; a
 * failed read adds the name to `missing`).
 */
async function contextOf(client, id, slot, events, missing, name) {
  const entry = await optional(() => client.contextGet(id, slot), null, missing, name);
  return entry ? { ...entry, starszy: changedSince(events, entry.zapisano) } : null;
}

/**
 * Length of a value as JSON.
 *
 * Call: `size(out)`.
 */
const size = (v) => JSON.stringify(v).length;

/** Marker left at the end of a shortened text. */
const CUT_MARK = '\n[ucięto]';

/**
 * Shortens one text field from its end until the output fits.
 *
 * Call: `shrinkField(out, out.zadanie, 'description', max)`.
 * Expects: the whole output (for its size) and the object holding
 * the field.
 * Output: true when the field was a string (it is now cut and marked
 * `[ucięto]`, or '' when nothing of it can stay), else false.
 */
function shrinkField(out, holder, field, max) {
  if (!holder || typeof holder[field] !== 'string') return false;
  while (size(out) > max && holder[field].length > 0) {
    const keep = Math.max(0, holder[field].length - (size(out) - max) - CUT_MARK.length - 16);
    holder[field] = keep > 0 ? holder[field].slice(0, keep) + CUT_MARK : '';
  }
  return true;
}

/**
 * Shortens a context slot's text; drops the slot when it is emptied
 * and the output still does not fit.
 *
 * Call: `shrinkSlot(out, 'autozapis', max)`.
 */
function shrinkSlot(out, key, max) {
  if (!shrinkField(out, out[key], 'tekst', max)) return;
  if (out[key].tekst === '' && size(out) > max) out[key] = null;
}

/**
 * Caps the `zadanie` output at `max` characters of JSON.
 *
 * Call: `capOutput(out)`.
 * Expects: the output of `taskDetails` before printing.
 * Output: the same object, at most `max` characters, cut in this
 * order: history (oldest first), autosave text, results (oldest
 * first), package text (last of the work context), then the task
 * `description` and the event `opis` (event dropped if still too
 * long). Cut parts are listed in `obcieto`.
 */
export function capOutput(out, max = MAX_OUTPUT_CHARS) {
  const cut = new Set();
  const note = (name) => { cut.add(name); out.obcieto = [...cut]; };
  const over = () => size(out) > max;
  while (over() && out.historia.length) { out.historia.shift(); note('historia'); }
  if (over() && out.autozapis) { note('autozapis'); shrinkSlot(out, 'autozapis', max); }
  while (over() && out.wyniki.length) { out.wyniki.shift(); note('wyniki'); }
  if (over() && out.pakiet) { note('pakiet'); shrinkSlot(out, 'pakiet', max); }
  if (over() && shrinkField(out, out.zadanie, 'description', max)) note('opis_zadania');
  if (over() && shrinkField(out, out.zdarzenie, 'opis', max)) note('zdarzenie');
  if (over() && out.zdarzenie) { out.zdarzenie = null; note('zdarzenie'); }
  return out;
}

/**
 * Everything Claude needs to work on (or resume) a task.
 *
 * Call: `await taskDetails(deps, id, env)` for `cognifly zadanie zad_…`.
 * Expects: a validated task id; `env.CLAUDE_CODE_HOST_SESSION_ID`.
 * Output: `{stan: 'OK', zadanie, wyniki (last 5), historia (last 10),
 * pakiet, autozapis, kontekst?, zdarzenie, watek, niepobrane?,
 * obcieto?}` within 30 000 characters. `kontekst: 'BRAK_PAKIETU'` when
 * there is no package; `zdarzenie` is read only for a known
 * `sourceKey`, else — for a description that is exactly a PR address —
 * `{typ: 'nieznany', podmiot: {repo, pr}}`; `watek` tells whether the thread was saved locally
 * (`ZAPISANO`, `NIEZNANY`, `ODMOWA`). All texts are data.
 * Throws: `Stan` when the task itself cannot be read.
 */
export async function taskDetails(deps, id, env) {
  const { client, firma } = await openCdc(deps);
  const zadanie = await cdc(() => client.task(id));
  const missing = [];
  const source = eventIdOf(zadanie);
  const eventId = source?.id;
  const [results, events, fetched] = await Promise.all([
    optional(() => client.results(id), [], missing, 'wyniki'),
    optional(() => client.events(id), [], missing, 'historia'),
    eventId ? optional(() => eventSummary(deps, eventId), null, missing, 'zdarzenie') : null,
  ]);
  // No `sourceKey`: a PR address in the description names the PR, but the event type is unknown.
  const zdarzenie = fetched ?? (source?.pr ? { typ: 'nieznany', podmiot: source.pr } : null);
  const [pakiet, autozapis] = await Promise.all([
    contextOf(client, id, 'package', events, missing, 'pakiet'),
    contextOf(client, id, 'snapshot', events, missing, 'autozapis'),
  ]);
  const watek = rememberThread(deps.kat, firma, id, env);
  const out = {
    stan: 'OK', zadanie, wyniki: results.slice(-LAST_RESULTS), historia: events.slice(-LAST_EVENTS),
    pakiet, autozapis, ...(pakiet ? {} : { kontekst: 'BRAK_PAKIETU' }), zdarzenie, watek,
    ...(missing.length ? { niepobrane: missing } : {}),
  };
  return capOutput(out);
}

/**
 * Reads the text for `pakiet-zapisz` from stdin.
 *
 * Call: `await readStdin(process.stdin)`.
 * Expects: a readable stream; a terminal gives ''.
 * Output: the text, at most `MAX_STDIN` units (more cannot fit CDC's
 * limit anyway; the rest is dropped and the result marked too long).
 */
export async function readStdin(stream) {
  if (!stream || stream.isTTY) return '';
  let text = '';
  stream.setEncoding('utf8');
  for await (const chunk of stream) {
    text += chunk;
    if (text.length > MAX_STDIN) { stream.destroy(); return text.slice(0, MAX_STDIN + 1); }
  }
  return text;
}

/**
 * Saves the handover package of a task (`pakiet-zapisz`).
 *
 * Call: `await packageSave(deps, id, text)`.
 * Expects: a validated task id and the text from stdin.
 * Output: `{stan: 'ZAPISANO', zadanie, maszyna}` (machine name from
 * the computer, cut by the client to 60 characters).
 * Throws: `Stan('ZLE_PARAMETRY')` for an empty text; `ZA_DLUGI`
 * (local), `BRAK_MAGAZYNU` (CDC 404/501), `ZA_DUZO` (CDC 409) and
 * others with their Polish text.
 */
export async function packageSave(deps, id, text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Stan('ZLE_PARAMETRY');
  const { client } = await openCdc(deps);
  const maszyna = hostname();
  await cdc(() => client.contextPut(id, 'package', { tekst: text, maszyna }));
  return { stan: 'ZAPISANO', zadanie: id, maszyna };
}

/**
 * Shows both context slots of a task (`pakiet-pokaz`).
 *
 * Call: `await packageShow(deps, id)`.
 * Output: `{stan: 'OK', pakiet, autozapis}` (each `{tekst, zapisano,
 * maszyna}` or null), or `{stan: 'BRAK_PAKIETU'}` when both are
 * missing. Texts are data.
 * Throws: `Stan` when CDC refuses the read.
 */
export async function packageShow(deps, id) {
  const { client } = await openCdc(deps);
  const [pakiet, autozapis] = await Promise.all([
    cdc(() => client.contextGet(id, 'package')),
    cdc(() => client.contextGet(id, 'snapshot')),
  ]);
  if (!pakiet && !autozapis) return { stan: 'BRAK_PAKIETU' };
  return { stan: 'OK', pakiet, autozapis };
}

/**
 * Deletes one context slot (`pakiet-usun [--autozapis]`).
 *
 * Call: `await packageDelete(deps, id, true)`.
 * Expects: `snapshot` true for the autosave slot, else the package.
 * Output: `{stan: 'USUNIETO', zadanie, slot}`; a missing slot is fine.
 * Throws: `Stan` when CDC refuses.
 */
export async function packageDelete(deps, id, snapshot) {
  const { client } = await openCdc(deps);
  const slot = snapshot ? 'snapshot' : 'package';
  await cdc(() => client.contextDelete(id, slot));
  return { stan: 'USUNIETO', zadanie: id, slot };
}
