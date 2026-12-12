// Connects the app to CDC: builds the task client from `GET /ja`
// (`cdcUrl`, the company's `tryb`, `sub`), the configured CDC host and
// the session token the CogniFly API uses. In any mode but `cdc` no
// client is built, so no task call can reach CDC.
import type { Mode } from '@cognifly/wspolne/api';
import { CdcError, cdcClient, refusalOf, type CdcClient, type FetchFn } from '@cognifly/wspolne/cdc';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import type { Me } from './api.js';
import { RefusalError } from './errors.js';

/** Code of a CDC 401 that survived a successful token refresh. */
export const CDC_LOGIN_REFUSED = 'CDC_ODMOWA_LOGOWANIA';

/** Text of `CDC_LOGIN_REFUSED` (the CogniFly session itself is fine). */
const CDC_LOGIN_REFUSED_TEXT = 'CDC nie przyjmuje logowania CogniFly. Zadania pojawią się, gdy CDC je przyjmie; jeśli to trwa, zgłoś to administratorowi.';

/** Attempts of one read when CDC does not answer (its database may sleep). */
export const CDC_READ_ATTEMPTS = 2;

/** Tokens of the logged-in person (the `SessionManager`). */
export interface TokenSession {
  accessToken(): Promise<string>;
  forceRefresh(): Promise<string>;
}

/** How the app may reach the company's tasks. */
export type TaskAccess =
  | { kind: 'cdc'; client: CdcClient; sub: string; org: string }
  /** Tasks are being moved to CDC (`stare`, `przerwa`): no CDC calls. */
  | { kind: 'switching'; mode: Exclude<Mode, 'cdc'>; note: string }
  /** The CDC address is missing or not the configured host. */
  | { kind: 'refused'; note: string };

/** Options of `taskAccess`. */
export interface AccessOptions {
  /** The one CDC host of this build (`AppConfig.cdcHost`). */
  cdcHost: string;
  session: TokenSession;
  fetchFn: FetchFn;
  timeoutMs?: number;
}

/**
 * Decides how the app reaches a company's tasks.
 *
 * Call: `taskAccess(me, 'pilot', { cdcHost, session, fetchFn })`.
 * Expects: `GET /ja` of the person and the current company.
 * Output: `switching` when the company's `tryb` is not `cdc` (a
 * company missing from `/ja` counts as `stare`); `refused` when the
 * app has no CDC host, `/ja` gives no `cdcUrl` (own note) or `cdcUrl`
 * is not `https` on exactly that host (nothing is sent, not even the
 * token); else a CDC client
 * with the person's `sub`.
 */
export function taskAccess(me: Me, org: string, opts: AccessOptions): TaskAccess {
  const member = me.companies.find((m) => m.firma === org);
  const mode = member?.tryb ?? 'stare';
  const cdcUrl = member?.cdcUrl ?? '';
  if (mode !== 'cdc') return { kind: 'switching', mode, note: switchingNote(mode) };
  if (!opts.cdcHost) return { kind: 'refused', note: 'Ta wersja aplikacji nie zna adresu CDC. Zaktualizuj aplikację.' };
  if (!cdcUrl.trim()) {
    return { kind: 'refused', note: 'CogniFly nie zna adresu CDC (serwer go nie podał). Spróbuj później albo daj znać prowadzącemu.' };
  }
  if (!isAllowed(cdcUrl, opts.cdcHost)) {
    return { kind: 'refused', note: 'Adres CDC z serwera nie zgadza się z adresem w aplikacji. Zaktualizuj aplikację.' };
  }
  const { token, fetchFn } = cdcTransport(opts.session, opts.fetchFn);
  const client = cdcClient({ cdcUrl, allowedHost: opts.cdcHost, token, org, fetchFn, timeoutMs: opts.timeoutMs });
  return { kind: 'cdc', client, sub: me.sub, org };
}

/**
 * Checks the CDC address from `/ja` against the configured host.
 *
 * Call: `isAllowed(cdcUrl, 'cdc.example')`.
 * Output: true only for an `https` URL without credentials on that
 * host (the client checks the same before every call).
 */
function isAllowed(cdcUrl: string, host: string): boolean {
  try {
    const u = new URL(cdcUrl);
    return u.protocol === 'https:' && !u.username && !u.password && u.host === host.trim().toLowerCase();
  } catch {
    return false;
  }
}

/**
 * What the app shows instead of tasks while they move to CDC.
 *
 * Call: `switchingNote('stare')`.
 * Output: the `PRZERWA` text during the break, else the switching
 * text.
 */
export function switchingNote(mode: Exclude<Mode, 'cdc'>): string {
  if (mode === 'przerwa') return komunikat({ kod: 'PRZERWA' });
  return 'Przełączanie zadań: zadania tej firmy przechodzą do CDC. Pojawią się tutaj po przełączeniu.';
}

/**
 * Token and fetch for the CDC client with one refresh per rejection.
 *
 * Call: `cdcTransport(session, fetchFn)`.
 * Expects: the session manager and the app's fetch.
 * Output: `token()` gives the session token, or a refreshed one when
 * CDC just answered 401 to that very token (the client asks again
 * once after a 401); `fetchFn` notes the rejected token.
 */
export function cdcTransport(session: TokenSession, fetchFn: FetchFn): { token: () => Promise<string>; fetchFn: FetchFn } {
  let rejected: string | null = null;
  const token = async (): Promise<string> => {
    const current = await session.accessToken();
    return current === rejected ? session.forceRefresh() : current;
  };
  const noting: FetchFn = async (url, init) => {
    const response = await fetchFn(url, init);
    if (response.status === 401) rejected = bearerOf(init);
    return response;
  };
  return { token, fetchFn: noting };
}

/**
 * Reads the bearer token a request was sent with.
 *
 * Call: `bearerOf(init)`.
 * Output: the token, or `null` without one.
 */
function bearerOf(init: RequestInit): string | null {
  const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
  return auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
}

/**
 * Runs a CDC read again when CDC did not answer in time.
 *
 * Call: `await readWithRetry(() => client.mine())`.
 * Expects: a read that may be repeated.
 * Output: the read's result.
 * Throws: the last `CDC_NIEDOSTEPNE` after `CDC_READ_ATTEMPTS`
 * tries; any other error at once.
 */
export async function readWithRetry<T>(op: () => Promise<T>, attempts = CDC_READ_ATTEMPTS): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await op();
    } catch (e) {
      if (i >= attempts || !(e instanceof CdcError && e.powod === 'CDC_NIEDOSTEPNE')) throw e;
    }
  }
}

/**
 * Turns a CDC failure into the app's error.
 *
 * Call: `throw cdcFailure(e, 'zrobione')`.
 * Expects: anything thrown by a CDC call; `cel` = the target state
 * (used by the `ZLY_STAN` text).
 * Output: a 401 that survived a successful refresh means CDC does
 * not accept the CogniFly login (not an ended session): a
 * `RefusalError` `CDC_ODMOWA_LOGOWANIA` with its text, the session
 * is kept. A refresh that really fails throws `LoginRequiredError`
 * from the token source, which is passed on unchanged (logout).
 * Other `CdcError`s give a `RefusalError` with the dictionary code
 * and its Polish text (`komunikat(refusalOf(e))`); anything else is
 * unchanged.
 */
export function cdcFailure(e: unknown, cel?: string): unknown {
  if (!(e instanceof CdcError)) return e;
  if (e.status === 401) return new RefusalError(CDC_LOGIN_REFUSED, CDC_LOGIN_REFUSED_TEXT);
  const refusal = refusalOf(e);
  return new RefusalError(refusal.kod, komunikat(refusal, cel));
}
