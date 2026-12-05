import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { taskMode, type TaskMode } from '../cdc/mode.js';
import { asHttpError, readTask } from '../cdc/system.js';
import { tozsamosc } from '../dane/konfiguracja.js';
import { pobierzZadanie } from '../dane/kolejka.js';
import {
  intClient, intUrlOf, IntError, type CallOptions, type IntClient, type WorkFilesResponse, type WorkRefTarget,
} from '../heartwood/klient.js';
import { workIdOf } from '../heartwood/praca.js';
import { HttpBlad, obiektJson, type Kontekst, type Odpowiedz } from './kontekst.js';
import { jestUczestnikiem, sprawdzId } from './zadania.js';

/** CDC limit of the files routes (ms): API Gateway cuts a request at 29 s. */
export const FILES_CDC_TIMEOUT_MS = 20_000;

/** Total time of a files request (ms), under API Gateway's 29 s. */
export const FILES_BUDGET_MS = 25_000;

/** Polish texts of the local codes of these routes. */
const KOMUNIKATY = {
  PLIKI_WYLACZONE: 'Dodawanie odwołań do plików jest teraz wyłączone.',
  PLIKI_NIEDOSTEPNE: 'Pliki zadania są chwilowo niedostępne. Spróbuj ponownie za chwilę.',
  BRAK_PRACY: 'To zadanie nie ma jeszcze pracy na plikach. Najpierw zablokuj dla niego jakiś plik.',
} as const;

/** Prefix of the Heartwood work id of a task kept in CDC. */
const CDC_WORK_PREFIX = 'cdc:';

/** Longest file path accepted in a reference (characters). */
const MAX_PATH = 1024;

/** Resolves a Heartwood `sub` to a person id of the company (or null). */
type Resolver = (sub: string | null) => Promise<string | null>;

/**
 * Builds the Heartwood client of one company from the environment.
 *
 * Call: `klientHeartwood('pilot')`.
 * Expects: `HEARTWOOD_INT` (JSON map company -> address, set only with
 * the `heartwood` context) and `AWS_REGION`.
 * Output: an `IntClient` of that company's own Heartwood, or null when
 * the company has none configured.
 */
export function klientHeartwood(firma: string): IntClient | null {
  const url = intUrlOf(firma, process.env.HEARTWOOD_INT);
  if (!url) return null;
  return intClient({ url, region: process.env.AWS_REGION ?? 'eu-central-1' });
}

/**
 * Tells whether an entry's space may be shown to the caller.
 *
 * Call: `widoczna('user:sub-x', 'sub-me')`.
 * Expects: a Heartwood space id and the caller's `sub`.
 * Output: true for shared spaces and the caller's own private space.
 */
function widoczna(przestrzen: string, sub: string): boolean {
  return !przestrzen.startsWith('user:') || przestrzen === `user:${sub}`;
}

/**
 * Builds a resolver from Heartwood `sub`s to person ids of a company.
 *
 * Call: `const kto = resolver(firma); await kto(sub)`.
 * Expects: a company id.
 * Output: a cached function giving the person id or null (unknown).
 */
function resolver(firma: string): Resolver {
  const pamiec = new Map<string, Promise<string | null>>();
  return (sub) => {
    if (sub === null) return Promise.resolve(null);
    if (!pamiec.has(sub)) pamiec.set(sub, tozsamosc(sub).then((f) => f?.[firma] ?? null));
    return pamiec.get(sub)!;
  };
}

/**
 * Starts the shared time budget of one files request.
 *
 * Call: `const left = budget()` at the start of the request.
 * Output: a function giving the milliseconds left of the 25 s budget.
 */
function budget(): () => number {
  const end = Date.now() + FILES_BUDGET_MS;
  return () => Math.max(0, end - Date.now());
}

/**
 * Builds a local error of these routes with its Polish text.
 *
 * Call: `throw blad(503, 'PLIKI_NIEDOSTEPNE')`.
 * Output: an `HttpBlad` with `komunikat`.
 */
function blad(status: number, kod: keyof typeof KOMUNIKATY): HttpBlad {
  return new HttpBlad(status, kod, { komunikat: KOMUNIKATY[kod] });
}

/**
 * Turns a failed Heartwood call into the API error.
 *
 * Call: `throw heartwoodBlad(e)`.
 * Expects: any caught value (`IntError`, abort, network error).
 * Output: 404 with reason `WORK` as `BRAK_PRACY`, other 404 as
 * `NIE_ZNALEZIONO`, 400 as `ZLE_DANE`; everything else, including the
 * deadline abort, as 503 `PLIKI_NIEDOSTEPNE`, logged with the error's
 * name and HTTP status only (never its message: it may carry tokens).
 */
function heartwoodBlad(e: unknown): HttpBlad {
  if (e instanceof IntError && e.status === 404) {
    return e.reason === 'WORK'
      ? blad(404, 'BRAK_PRACY')
      : new HttpBlad(404, 'NIE_ZNALEZIONO', { komunikat: komunikat({ kod: 'NIE_ZNALEZIONO' }) });
  }
  if (e instanceof IntError && e.status === 400) return new HttpBlad(400, 'ZLE_DANE');
  const name = e instanceof Error ? e.name : typeof e;
  console.error(`Heartwood: ${name} status ${e instanceof IntError ? e.status : '-'}`);
  return blad(503, 'PLIKI_NIEDOSTEPNE');
}

/**
 * Runs a Heartwood call within what is left of the request budget.
 *
 * Call: `await zHeartwood(left, (o) => klient.getWorkFiles(f, w, o))`.
 * Expects: the budget from `budget()`.
 * Output: the call's result; the call gets a signal that aborts when the
 * budget ends. Failures come out as `heartwoodBlad` says.
 */
async function zHeartwood<T>(left: () => number, call: (o: CallOptions) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), left());
  try {
    return await call({ signal: controller.signal });
  } catch (e) {
    throw heartwoodBlad(e);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks that the caller sees a task and names its Heartwood work.
 *
 * Call: `await dostepDoPracy(k, id, tryb, left)`.
 * Expects: the company's mode and the budget; in `cdc` the caller's token
 * is used.
 * Output: the validated task id and its work: `cdc:<id>` in `cdc` (the
 * task is read from CDC as the person within min(20 s, budget left); any
 * CDC refusal comes out as the equal `HttpBlad`); `cognifly:<id>`
 * otherwise (candidate, owner or acceptor only).
 * Throws: 404 `NIE_ZNALEZIONO`, 403 `BRAK_DOSTEPU`, and CDC refusals.
 */
async function dostepDoPracy(
  k: Kontekst, id: string | undefined, tryb: TaskMode, left: () => number,
): Promise<{ zadanie: string; praca: string }> {
  const zadanie = sprawdzId(id);
  if (tryb === 'cdc') {
    try {
      await readTask(k, zadanie, { timeoutMs: Math.min(FILES_CDC_TIMEOUT_MS, left()) });
    } catch (e) {
      throw asHttpError(e);
    }
    return { zadanie, praca: `${CDC_WORK_PREFIX}${zadanie}` };
  }
  const stare = await pobierzZadanie(k.firma, zadanie);
  if (!stare) throw new HttpBlad(404, 'NIE_ZNALEZIONO');
  if (!jestUczestnikiem(stare, k.osoba)) throw new HttpBlad(403, 'BRAK_DOSTEPU');
  return { zadanie, praca: workIdOf(stare.id) };
}

/**
 * Shapes the Heartwood files of a work for the client.
 *
 * Call: `await ksztaltPlikow(k, osoba, odpowiedzHeartwood)`.
 * Expects: Heartwood's answer and a resolver of `sub`s to person ids.
 * Output: `{blokady, zmiany, odwolania}`; other people's private spaces
 * are left out of all three.
 */
async function ksztaltPlikow(k: Kontekst, osoba: Resolver, r: WorkFilesResponse) {
  const blokady = await Promise.all(r.locks.filter((l) => widoczna(l.space, k.sub)).map(async (l) => ({
    przestrzen: l.space, sciezka: l.path, folder: l.folder, kto: await osoba(l.by), kiedy: l.at,
  })));
  const zmiany = await Promise.all(r.versions.filter((v) => widoczna(v.space, k.sub)).map(async (v) => ({
    przestrzen: v.space, sciezka: v.path, seq: v.seq, rodzaj: v.kind, autor: await osoba(v.author), kiedy: v.at,
  })));
  const odwolania = (r.refs ?? []).filter((o) => widoczna(o.space, k.sub)).map((o) => ({
    przestrzen: o.space, sciezka: o.path, seq: o.seq, usuniete: o.deleted, kiedy: o.at,
  }));
  return { blokady, zmiany, odwolania };
}

/**
 * GET /zadania/{id}/pliki: locks and changes of a task, from Heartwood.
 *
 * Call: `await pliki(kontekst, id, klientHeartwood())`.
 * Expects: a person who sees the task (mode `cdc`: CDC says so when read
 * with the caller's token; else candidate, owner or acceptor, 403
 * otherwise); a client, or null when Heartwood is not configured (503).
 * Output: `{zadanie, pisze, zamkniete, blokady[], zmiany[]}` with person
 * ids; other people's private spaces are left out. Mode `cdc` reads work
 * `cdc:<id>` (Heartwood part only; several lockers are possible), adds
 * `odwolania[]` (`{przestrzen, sciezka, seq, usuniete, kiedy}`) and gives
 * `pisze: null`, `zamkniete: false` (CogniFly no longer sets the writer).
 * The whole request has 25 s: CDC gets at most 20 s, Heartwood what is
 * left (an aborted or failed Heartwood call is 503 `PLIKI_NIEDOSTEPNE`).
 * Throws: 404 `NIE_ZNALEZIONO`, 403 `BRAK_DOSTEPU`, 503 `PLIKI_WYLACZONE`,
 * 503 `PLIKI_NIEDOSTEPNE`, and in `cdc` the CDC refusals
 * (`CDC_NIEDOSTEPNE` after 20 s, ...).
 */
export async function pliki(
  k: Kontekst, id: string | undefined, klient: IntClient | null,
): Promise<Odpowiedz> {
  const left = budget();
  const tryb = await taskMode(k.firma);
  const { zadanie, praca } = await dostepDoPracy(k, id, tryb, left);
  if (!klient) throw new HttpBlad(503, 'PLIKI_WYLACZONE');
  const r = await zHeartwood(left, (o) => klient.getWorkFiles(k.firma, praca, o));
  const osoba = resolver(k.firma);
  const { blokady, zmiany, odwolania } = await ksztaltPlikow(k, osoba, r);
  if (tryb === 'cdc') {
    return { status: 200, body: { zadanie, pisze: null, zamkniete: false, blokady, zmiany, odwolania } };
  }
  return { status: 200, body: { zadanie, pisze: await osoba(r.writer), zamkniete: r.closed, blokady, zmiany } };
}

/**
 * Reads and checks the body of `POST /zadania/{id}/pliki`.
 *
 * Call: `celOdwolania(k, surowe)`.
 * Expects: JSON `{space, path, usun?}`; `space` is `ws:<id>` or the
 * caller's own `user:<sub>`, `path` a non-empty text, `usun` a boolean.
 * Output: the reference and whether to remove it.
 * Throws: 400 `ZLY_JSON` or `ZLE_DANE`.
 */
function celOdwolania(k: Kontekst, surowe: string | null | undefined): { cel: WorkRefTarget; usun: boolean } {
  const b = obiektJson(surowe);
  const { space, path, usun } = b;
  const wlasna = space === `user:${k.sub}`;
  const wspolna = typeof space === 'string' && /^ws:[^\s/]{1,128}$/.test(space);
  const sciezka = typeof path === 'string' && path.length > 0 && path.length <= MAX_PATH;
  if (!(wlasna || wspolna) || !sciezka || (usun !== undefined && typeof usun !== 'boolean')) {
    throw new HttpBlad(400, 'ZLE_DANE');
  }
  return { cel: { space: space as string, path: path as string }, usun: usun === true };
}

/**
 * POST /zadania/{id}/pliki: adds or removes a file reference of a task.
 *
 * Call: `await plikiZmien(kontekst, id, surowaTresc, klientHeartwood())`.
 * Expects: `{space, path, usun?}` (see `celOdwolania`) from a person who
 * sees the task (as in `pliki`); a Heartwood client (else 503).
 * In every mode (`stare` and `cdc`; `przerwa` answers 503 `PRZERWA`
 * first) the route is closed (503 `PLIKI_WYLACZONE`, before any CDC or
 * Heartwood call) unless the env `PLIKI_ODWOLANIA` is `1`, read at call
 * time. Reason: Heartwood's `/int` refs routes check no rights, so
 * any person who sees the task could name a `ws:` file they cannot read
 * (404 vs 204 tells whether it exists) and show it to the other
 * participants. Open it only once Heartwood can act as the person.
 * Output: 200 `{zadanie, space, path, usunieto}` after
 * `PUT|DELETE /int/orgs/{org}/work/<work>/refs` (`cdc:<id>` in `cdc`,
 * `cognifly:<id>` in `stare`). CogniFly never sets the writer. Heartwood
 * (not CogniFly) creates the work `cdc:<id>` at the first lock; before
 * that a reference gets 404 `BRAK_PRACY`.
 * Throws: 503 `PRZERWA` in mode `przerwa`, 400 `ZLE_DANE`, 404
 * `NIE_ZNALEZIONO` or `BRAK_PRACY`, 503 `PLIKI_WYLACZONE`, 503
 * `PLIKI_NIEDOSTEPNE`, and the errors of `pliki`.
 */
export async function plikiZmien(
  k: Kontekst, id: string | undefined, surowe: string | null | undefined, klient: IntClient | null,
): Promise<Odpowiedz> {
  const left = budget();
  const tryb = await taskMode(k.firma);
  if (tryb === 'przerwa') throw new HttpBlad(503, 'PRZERWA', { komunikat: komunikat({ kod: 'PRZERWA' }) });
  if (process.env.PLIKI_ODWOLANIA !== '1') throw blad(503, 'PLIKI_WYLACZONE');
  const { cel, usun } = celOdwolania(k, surowe);
  const { zadanie, praca } = await dostepDoPracy(k, id, tryb, left);
  if (!klient) throw new HttpBlad(503, 'PLIKI_WYLACZONE');
  await zHeartwood(left, (o) => (
    usun ? klient.deleteWorkRef(k.firma, praca, cel, o) : klient.putWorkRef(k.firma, praca, cel, o)
  ));
  return { status: 200, body: { zadanie, space: cel.space, path: cel.path, usunieto: usun } };
}
