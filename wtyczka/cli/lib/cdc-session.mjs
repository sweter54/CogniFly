// CDC client for one company: `GET /ja` of the CogniFly API gives the
// person's `sub`, the CDC address and the company's mode; the person's
// token goes only to `https` on the configured `cdcHost` (wspolne/cdc).
// Errors leave as `Stan` with the shared Polish texts (`komunikat`).
import { cdcClient, CdcError, refusalOf } from '@cognifly/wspolne/cdc';
import { ERROR_CODES, komunikat } from '@cognifly/wspolne/odpowiedzi';
import { Stan } from './sesja.mjs';

/** Text when `cdcHost` is not configured. */
const NO_CDC_HOST = 'Brak adresu CDC w konfiguracji wtyczki. Uruchom: cognifly konfiguruj --adres-api … --klient … --adres-cdc <host>.';

/** Text when `/ja` gives no CDC address at all (server not configured). */
const NO_CDC_URL = 'CogniFly nie zna adresu CDC (serwer go nie podał); nic nie wysłano. Spróbuj później albo daj znać prowadzącemu.';

/** Text when `/ja` points to a host other than the configured one. */
const FOREIGN_HOST = 'Adres CDC podany przez serwer nie zgadza się z adresem w konfiguracji wtyczki (konfiguruj --adres-cdc); nic nie wysłano.';

/** Text when the person is in several companies and chose none. */
const CHOOSE_COMPANY = 'Należysz do kilku firm w CogniFly: wskaż firmę (`--firma <id>`, w narzędziach MCP argument `firma`) '
  + 'albo ustaw domyślną poleceniem `cognifly konfiguruj --firma <id>` (z pozostałymi parametrami konfiguracji).';

/** Text when the company is not yet on CDC (mode `stare`): the plugin works only with CDC. */
const NOT_ON_CDC = 'Ta firma nie jest jeszcze w CDC, a wtyczka obsługuje tylko firmy w CDC. Zadania są na razie dostępne tylko w aplikacji CogniFly.';

/** Longest server text passed on as `komunikat`. */
const MAX_SERVER_TEXT = 500;

/**
 * Builds the CLI state of a dictionary refusal.
 *
 * Call: `refusalState(refusalOf(error))`.
 * Expects: a refusal `{kod, ...fields}` of the shared dictionary.
 * Output: `{...fields, stan: kod, komunikat}`; the task state that
 * `ZLY_STAN` carries is `stanZadania` (it must not replace the code).
 * `BLAD` keeps the HTTP status as `kod: 'HTTP_<status>'` like the
 * other CLI errors.
 */
export function refusalState(refusal) {
  const { kod, status, stan: stanZadania, ...fields } = refusal;
  const text = komunikat(refusal);
  if (kod === 'BLAD') return { stan: 'BLAD', kod: status ? `HTTP_${status}` : 'CDC', komunikat: text };
  return { ...fields, ...(stanZadania !== undefined ? { stanZadania } : {}), stan: kod, komunikat: text };
}

/**
 * Maps a failed CogniFly API answer to a CLI state.
 *
 * Call: `apiFailure(r)` after the status-specific checks.
 * Expects: `{status, json}` of `zSesja`.
 * Output: a dictionary code in `kod` (e.g. 503 `PRZERWA`, 426
 * `WYMAGA_AKTUALIZACJI`, 400 `ZLY_ADRESAT`) gives that state with its
 * fields and the server's own `komunikat` (a string, cut to 500
 * characters) or else the dictionary's Polish text; a bare 426 gives
 * `WYMAGA_AKTUALIZACJI`; anything else `{stan: 'BLAD', kod}` (with the
 * server's `komunikat` when it sent one).
 */
export function apiFailure(r) {
  const kod = typeof r.json?.kod === 'string' ? r.json.kod : '';
  const own = typeof r.json?.komunikat === 'string' && r.json.komunikat.trim() ? r.json.komunikat.trim().slice(0, MAX_SERVER_TEXT) : '';
  if (ERROR_CODES.includes(kod)) {
    const { kod: _k, komunikat: _t, ...dane } = r.json; // eslint-disable-line no-unused-vars
    const state = refusalState(refusalOf(new CdcError(r.status, { powod: kod, dane })));
    return own ? { ...state, komunikat: own } : state;
  }
  if (r.status === 426) return refusalState({ kod: 'WYMAGA_AKTUALIZACJI' });
  return { stan: 'BLAD', kod: kod || `HTTP_${r.status}`, ...(own ? { komunikat: own } : {}) };
}

/**
 * Turns any error of a CDC call into a `Stan`.
 *
 * Call: `throw asStan(e)` in a catch.
 * Expects: any thrown value.
 * Output: a `Stan` as is; `CdcError` 401 (after the one refresh) as
 * `WYMAGA_LOGOWANIA`, a refused CDC address as `BLAD`/`ADRES_CDC`,
 * others via `refusalOf` with the Polish text; else `NIEOCZEKIWANY`.
 */
export function asStan(e) {
  if (e instanceof Stan) return e;
  if (!(e instanceof CdcError)) return new Stan('BLAD', { kod: 'NIEOCZEKIWANY' });
  if (e.status === 401) return new Stan('WYMAGA_LOGOWANIA');
  if (e.code === 'ADRES_CDC') return new Stan('BLAD', { kod: 'ADRES_CDC', komunikat: FOREIGN_HOST });
  const { stan, ...dane } = refusalState(refusalOf(e));
  return new Stan(stan, dane);
}

/**
 * Picks the company of the command from the `/ja` list.
 *
 * Call: `pickCompany(me.firmy, 'pilot')`.
 * Expects: the `firmy` array (any value) and the chosen company
 * ('' = none chosen).
 * Output: the matching entry; without a choice the only entry;
 * undefined when the person has no (such) company.
 * Throws: `Stan('WYBIERZ_FIRME', {komunikat, firmy})` when there are
 * several companies and none was chosen (not "no access").
 */
function pickCompany(firmy, chosen) {
  const list = Array.isArray(firmy) ? firmy.filter((f) => f && typeof f.firma === 'string') : [];
  if (chosen) return list.find((f) => f.firma === chosen);
  if (list.length > 1) throw new Stan('WYBIERZ_FIRME', { komunikat: CHOOSE_COMPANY, firmy: list.map((f) => f.firma) });
  return list[0];
}

/**
 * Token source for the CDC client: the stored session's token, and
 * after a 401 from CDC one refresh (shared by parallel calls).
 *
 * Call: `const { token, fetchFn } = tokenSource(deps)`.
 * Expects: `deps.session()` → `{sesja, odswiezono}`,
 * `deps.refresh(sesja)` → new session, optional `deps.fetchFn`.
 * Output: `token()` for `cdcClient` and the `fetchFn` that notices a
 * 401. When the session was already refreshed now, a 401 ends with
 * `Stan('WYMAGA_LOGOWANIA')` instead of a second refresh.
 */
function tokenSource(deps) {
  const base = deps.fetchFn ?? ((url, init) => fetch(url, init));
  let current = null, refreshed = null, saw401 = false;
  const fetchFn = async (url, init) => {
    const response = await base(url, init);
    if (response.status === 401) saw401 = true;
    return response;
  };
  const token = async () => {
    current ??= deps.session();
    const { sesja, odswiezono } = await current;
    if (!saw401) return sesja.accessToken;
    refreshed ??= odswiezono ? Promise.reject(new Stan('WYMAGA_LOGOWANIA')) : deps.refresh(sesja);
    return (await refreshed).accessToken;
  };
  return { token, fetchFn };
}

/**
 * Opens the CDC client of the command's company.
 *
 * Call: `const { client, sub, firma } = await openCdc(deps, { timeoutMs })`.
 * Expects: `deps` from `sessionDeps(ctx)` (`api`, `session`,
 * `refresh`, `company`, `cdcHost`, optional `fetchFn`).
 * Output: the client (each call throws `CdcError`; wrap with
 * `asStan`), the person's `sub` and the company.
 * Throws: `Stan` — `WYMAGA_AKTUALIZACJI`/`PRZERWA` (with `komunikat`)
 * from the API, `BRAK_DOSTEPU` (403), `BRAK_DOSTEPU_FIRMY` (company
 * not in `/ja`), `WYBIERZ_FIRME` (several companies, none chosen),
 * `PRZELACZANIE` (mode other than `cdc`, CDC not called; own text for
 * `stare` = company not on CDC yet, the migration text for `przerwa`), `BRAK_KONFIGURACJI` (no `cdcHost`), `BLAD`/`ADRES_CDC`
 * with its own text when `/ja` gives no CDC address, session errors.
 */
export async function openCdc(deps, { timeoutMs } = {}) {
  const r = await deps.api('GET', '/ja');
  if (r.status === 403) throw new Stan('BRAK_DOSTEPU');
  if (r.status !== 200) {
    const { stan, ...dane } = apiFailure(r);
    throw new Stan(stan, dane);
  }
  const entry = pickCompany(r.json?.firmy, deps.company);
  if (!entry) throw new Stan('BRAK_DOSTEPU_FIRMY', { komunikat: komunikat({ kod: 'BRAK_DOSTEPU_FIRMY' }) });
  if (entry.tryb !== 'cdc') {
    throw new Stan('PRZELACZANIE', { komunikat: entry.tryb === 'stare' ? NOT_ON_CDC : komunikat({ kod: 'PRZERWA' }) });
  }
  if (!deps.cdcHost) throw new Stan('BRAK_KONFIGURACJI', { komunikat: NO_CDC_HOST });
  const cdcUrl = typeof r.json.cdcUrl === 'string' ? r.json.cdcUrl.trim() : '';
  if (!cdcUrl) throw new Stan('BLAD', { kod: 'ADRES_CDC', komunikat: NO_CDC_URL });
  const { token, fetchFn } = tokenSource(deps);
  const client = cdcClient({
    cdcUrl, allowedHost: deps.cdcHost, token, org: entry.firma, fetchFn,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  return { client, sub: typeof r.json.sub === 'string' ? r.json.sub : '', firma: entry.firma };
}
