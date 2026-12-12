// CDC client for one company: `GET /me` of Platforma Identity gives the
// person's `sub`, their companies and the CDC address of each; the person's
// token goes only to `https` on the configured `cdcHost` (wspolne/cdc).
// Errors leave as `Stan` with the shared Polish texts (`komunikat`).
import { cdcClient, CdcError, refusalOf } from '@cognifly/wspolne/cdc';
import { ERROR_CODES, komunikat } from '@cognifly/wspolne/odpowiedzi';
import { Stan } from './sesja.mjs';

/** Text when `cdcHost` is not configured. */
const NO_CDC_HOST = 'Brak adresu CDC w konfiguracji wtyczki. Uruchom: cognifly konfiguruj --adres-tozsamosci … --klient … --adres-cdc <host>.';

/** Text when `/me` gives no CDC address for the company. */
const NO_CDC_URL = 'CogniFly nie zna adresu CDC (Platforma go nie podała); nic nie wysłano. Spróbuj później albo daj znać prowadzącemu.';

/** Text when `/me` points to a host other than the configured one. */
const FOREIGN_HOST = 'Adres CDC podany przez Platformę nie zgadza się z adresem w konfiguracji wtyczki (konfiguruj --adres-cdc); nic nie wysłano.';

/**
 * Builds the CLI state of a dictionary refusal.
 *
 * Call: `refusalState(refusalOf(error))`.
 * Expects: a refusal `{kod, ...fields}` of the shared dictionary.
 * Output: `{stan: kod, ...fields, komunikat}`; `BLAD` keeps the
 * HTTP status as `kod: 'HTTP_<status>'` like the other CLI errors.
 */
export function refusalState(refusal) {
  const { kod, status, ...fields } = refusal;
  const text = komunikat(refusal);
  if (kod === 'BLAD') return { stan: 'BLAD', kod: status ? `HTTP_${status}` : 'CDC', komunikat: text };
  return { stan: kod, ...fields, komunikat: text };
}

/**
 * Maps a failed Identity answer to a CLI state.
 *
 * Call: `apiFailure(r)` after the status-specific checks.
 * Expects: `{status, json}` of `zSesja`.
 * Output: a dictionary code in `kod` (e.g. 503 `PRZERWA`, 426
 * `WYMAGA_AKTUALIZACJI`, 400 `ZLY_ADRESAT`) gives that state with its
 * fields and Polish text; a bare 426 gives `WYMAGA_AKTUALIZACJI`;
 * anything else `{stan: 'BLAD', kod}`.
 */
export function apiFailure(r) {
  const kod = typeof r.json?.kod === 'string' ? r.json.kod : '';
  if (ERROR_CODES.includes(kod)) {
    const { kod: _k, komunikat: _t, ...dane } = r.json; // eslint-disable-line no-unused-vars
    return refusalState(refusalOf(new CdcError(r.status, { powod: kod, dane })));
  }
  if (r.status === 426) return refusalState({ kod: 'WYMAGA_AKTUALIZACJI' });
  return { stan: 'BLAD', kod: kod || `HTTP_${r.status}` };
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
 * Picks the company of the command from the `/me` list.
 *
 * Call: `pickCompany(me.orgs, 'pilot')`.
 * Expects: the `orgs` array (any value) and the chosen company
 * ('' = none chosen).
 * Output: the matching entry; without a choice the only entry;
 * otherwise undefined.
 */
function pickCompany(orgs, chosen) {
  const list = Array.isArray(orgs) ? orgs.filter((f) => f && typeof f.org === 'string') : [];
  if (chosen) return list.find((f) => f.org === chosen);
  return list.length === 1 ? list[0] : undefined;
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
 * Expects: `deps` from `sessionDeps(ctx)` (`api` = Identity, `session`,
 * `refresh`, `company`, `cdcHost`, optional `fetchFn`).
 * Output: the client (each call throws `CdcError`; wrap with
 * `asStan`), the person's `sub` and the company.
 * Throws: `Stan` — `WYMAGA_AKTUALIZACJI`/`PRZERWA` (with `komunikat`)
 * from the API, `BRAK_DOSTEPU` (403), `BRAK_DOSTEPU_FIRMY` (company
 * not in `/me` or not `active`), `BRAK_KONFIGURACJI` (no `cdcHost`), `BLAD`/`ADRES_CDC`
 * with its own text when `/me` gives no CDC address, session errors.
 */
export async function openCdc(deps, { timeoutMs } = {}) {
  const r = await deps.api('GET', '/me');
  if (r.status === 403) throw new Stan('BRAK_DOSTEPU');
  if (r.status !== 200) {
    const { stan, ...dane } = apiFailure(r);
    throw new Stan(stan, dane);
  }
  const entry = pickCompany(r.json?.orgs, deps.company);
  if (!entry || entry.status !== 'active') throw new Stan('BRAK_DOSTEPU_FIRMY', { komunikat: komunikat({ kod: 'BRAK_DOSTEPU_FIRMY' }) });
  if (!deps.cdcHost) throw new Stan('BRAK_KONFIGURACJI', { komunikat: NO_CDC_HOST });
  const cdcUrl = typeof entry.endpoints?.cdc === 'string' ? entry.endpoints.cdc.trim() : '';
  if (!cdcUrl) throw new Stan('BLAD', { kod: 'ADRES_CDC', komunikat: NO_CDC_URL });
  const { token, fetchFn } = tokenSource(deps);
  const client = cdcClient({
    cdcUrl, allowedHost: deps.cdcHost, token, org: entry.org, fetchFn,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  return { client, sub: typeof r.json.sub === 'string' ? r.json.sub : '', firma: entry.org };
}
