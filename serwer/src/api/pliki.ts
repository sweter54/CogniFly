import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { taskMode, type TaskMode } from '../cdc/mode.js';
import { asHttpError, readTask } from '../cdc/system.js';
import { tozsamosc } from '../dane/konfiguracja.js';
import { pobierzZadanie } from '../dane/kolejka.js';
import {
  intClient, IntError, type IntClient, type WorkFilesResponse, type WorkRefTarget,
} from '../heartwood/klient.js';
import { workIdOf } from '../heartwood/praca.js';
import { HttpBlad, obiektJson, type Kontekst, type Odpowiedz } from './kontekst.js';
import { jestUczestnikiem, sprawdzId } from './zadania.js';

/** CDC limit of the files routes (ms): API Gateway cuts a request at 29 s. */
export const FILES_CDC_TIMEOUT_MS = 20_000;

/** Prefix of the Heartwood work id of a task kept in CDC. */
const CDC_WORK_PREFIX = 'cdc:';

/** Longest file path accepted in a reference (characters). */
const MAX_PATH = 1024;

/** Resolves a Heartwood `sub` to a person id of the company (or null). */
type Resolver = (sub: string | null) => Promise<string | null>;

/**
 * Builds the Heartwood client from the environment.
 *
 * Call: `klientHeartwood()`.
 * Expects: `HEARTWOOD_INT_URL` (set only with the `heartwood` context)
 * and `AWS_REGION`.
 * Output: an `IntClient`, or null when the URL is not configured.
 */
export function klientHeartwood(): IntClient | null {
  const url = process.env.HEARTWOOD_INT_URL;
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
 * Checks that the caller sees a task and names its Heartwood work.
 *
 * Call: `await dostepDoPracy(k, id, tryb)`.
 * Expects: the company's mode; in `cdc` the caller's token is used.
 * Output: `cdc:<id>` in `cdc` (the task is read from CDC as the person
 * within 20 s; any CDC refusal comes out as the equal `HttpBlad`);
 * `cognifly:<id>` otherwise (candidate, owner or acceptor only).
 * Throws: 404 `NIE_ZNALEZIONO`, 403 `BRAK_DOSTEPU`, and CDC refusals.
 */
async function dostepDoPracy(k: Kontekst, id: string | undefined, tryb: TaskMode): Promise<string> {
  const zadanie = sprawdzId(id);
  if (tryb === 'cdc') {
    try {
      await readTask(k, zadanie, { timeoutMs: FILES_CDC_TIMEOUT_MS });
    } catch (e) {
      throw asHttpError(e);
    }
    return `${CDC_WORK_PREFIX}${zadanie}`;
  }
  const stare = await pobierzZadanie(k.firma, zadanie);
  if (!stare) throw new HttpBlad(404, 'NIE_ZNALEZIONO');
  if (!jestUczestnikiem(stare, k.osoba)) throw new HttpBlad(403, 'BRAK_DOSTEPU');
  return workIdOf(stare.id);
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
 * Throws: 404 `NIE_ZNALEZIONO`, 403 `BRAK_DOSTEPU`, 503 `PLIKI_WYLACZONE`,
 * and in `cdc` the CDC refusals (`CDC_NIEDOSTEPNE` after 20 s, ...).
 */
export async function pliki(
  k: Kontekst, id: string | undefined, klient: IntClient | null,
): Promise<Odpowiedz> {
  const tryb = await taskMode(k.firma);
  const praca = await dostepDoPracy(k, id, tryb);
  if (!klient) throw new HttpBlad(503, 'PLIKI_WYLACZONE');
  const r = await klient.getWorkFiles(k.firma, praca);
  const osoba = resolver(k.firma);
  const { blokady, zmiany, odwolania } = await ksztaltPlikow(k, osoba, r);
  const zadanie = sprawdzId(id);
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
 * Turns a failed Heartwood reference call into the API error.
 *
 * Call: `throw heartwoodBlad(e)`.
 * Expects: any caught value.
 * Output: 404 (no such work or file) as `NIE_ZNALEZIONO`, 400 (too
 * many references) as `ZLE_DANE`; anything else unchanged.
 */
function heartwoodBlad(e: unknown): unknown {
  if (!(e instanceof IntError)) return e;
  if (e.status === 404) return new HttpBlad(404, 'NIE_ZNALEZIONO', { komunikat: komunikat({ kod: 'NIE_ZNALEZIONO' }) });
  if (e.status === 400) return new HttpBlad(400, 'ZLE_DANE');
  return e;
}

/**
 * POST /zadania/{id}/pliki: adds or removes a file reference of a task.
 *
 * Call: `await plikiZmien(kontekst, id, surowaTresc, klientHeartwood())`.
 * Expects: `{space, path, usun?}` (see `celOdwolania`) from a person who
 * sees the task (as in `pliki`); a Heartwood client (else 503).
 * Output: 200 `{zadanie, space, path, usunieto}` after
 * `PUT|DELETE /int/orgs/{org}/work/<work>/refs` (`cdc:<id>` in `cdc`,
 * `cognifly:<id>` in `stare`). CogniFly never sets the writer.
 * Throws: 503 `PRZERWA` in mode `przerwa`, 400 `ZLE_DANE`, 404
 * `NIE_ZNALEZIONO`, 503 `PLIKI_WYLACZONE`, and the errors of `pliki`.
 */
export async function plikiZmien(
  k: Kontekst, id: string | undefined, surowe: string | null | undefined, klient: IntClient | null,
): Promise<Odpowiedz> {
  const tryb = await taskMode(k.firma);
  if (tryb === 'przerwa') throw new HttpBlad(503, 'PRZERWA', { komunikat: komunikat({ kod: 'PRZERWA' }) });
  const { cel, usun } = celOdwolania(k, surowe);
  const praca = await dostepDoPracy(k, id, tryb);
  if (!klient) throw new HttpBlad(503, 'PLIKI_WYLACZONE');
  try {
    await (usun ? klient.deleteWorkRef : klient.putWorkRef).call(klient, k.firma, praca, cel);
  } catch (e) {
    throw heartwoodBlad(e);
  }
  return { status: 200, body: { zadanie: sprawdzId(id), space: cel.space, path: cel.path, usunieto: usun } };
}
