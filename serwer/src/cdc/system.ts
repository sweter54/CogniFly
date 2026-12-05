// Task creation in CDC for the server: as the person (their own token)
// and as the system (SigV4 on the `/int` API, for the GitHub connector).
// Addresses are read at call time: `CDC_URL`, `CDC_INT_URL`, `AWS_REGION`.
import type { Task } from '@cognifly/wspolne/api';
import {
  assertKnownState, CDC_TIMEOUT_MS, cdcClient, CdcError, refusalOf, type CdcClient, type FetchFn, type NewTask,
} from '@cognifly/wspolne/cdc';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { HttpBlad } from '../api/kontekst.js';
import { signedFetch, type Signer } from '../heartwood/klient.js';

/**
 * Creates a task in CDC as the person.
 *
 * Call: `await createTask({ firma, token }, draft)`; `fetchFn` is for tests.
 * Expects: the person's token (as sent to this API) and a draft whose
 * `requester`, if any, is the person's own `sub`.
 * Output: the task (a repeated `externalKey` gives the existing one).
 * Throws: `CdcError`; the address must be `https` and the host of `CDC_URL`.
 */
export async function createTask(
  k: { firma: string; token: string }, draft: NewTask, o: { fetchFn?: FetchFn } = {},
): Promise<Task> {
  return personClient(k, o.fetchFn).create(draft);
}

/**
 * Reads a task from CDC as the person.
 *
 * Call: `await readTask({ firma, token }, 'zad_…')`; `fetchFn` is for tests;
 * `timeoutMs` shortens the 25 s CDC limit (the files route uses 20 s).
 * Expects: the person's token; `CDC_URL` on `https`.
 * Output: the task (CDC decides whether the person may see it).
 * Throws: `CdcError` (404 when missing or invisible).
 */
export async function readTask(
  k: { firma: string; token: string }, id: string, o: { fetchFn?: FetchFn; timeoutMs?: number } = {},
): Promise<Task> {
  return personClient(k, o.fetchFn, o.timeoutMs).task(id);
}

/**
 * Builds the CDC client that acts as the person.
 *
 * Call: `personClient({ firma, token })`; `timeoutMs` is optional.
 * Output: a client for the company on `CDC_URL`, host-checked.
 */
function personClient(k: { firma: string; token: string }, fetchFn?: FetchFn, timeoutMs?: number): CdcClient {
  const cdcUrl = process.env.CDC_URL ?? '';
  return cdcClient({ cdcUrl, allowedHost: hostOf(cdcUrl), org: k.firma, token: async () => k.token, fetchFn, timeoutMs });
}

/**
 * Creates a task in CDC as the system (connector, not a person).
 *
 * Call: `await createSystemTask(firma, draft)`; `fetch` and `sign` are for tests.
 * Expects: `CDC_INT_URL` set and `https` (else it fails fast, `ADRES_CDC`); a draft that may name a
 * trusted `requester`.
 * Output: the task; a repeated `externalKey` gives the existing one.
 * Throws: `CdcError`: status 0 with `CDC_NIEDOSTEPNE` (network, timeout)
 * or `CDC_NIEZGODNE` (v1 answer); otherwise status, `code` and `dane`
 * of the error body. Nothing is sent to an address that is not `https`.
 */
export async function createSystemTask(
  org: string, draft: NewTask, o: { fetch?: typeof fetch; sign?: Signer } = {},
): Promise<Task> {
  const base = (process.env.CDC_INT_URL ?? '').replace(/\/+$/, '');
  if (!base.startsWith('https://')) throw new CdcError(0, { code: 'ADRES_CDC' });
  const send = signedFetch({
    region: process.env.AWS_REGION ?? 'eu-central-1', sign: o.sign, fetch: withTimeout(o.fetch ?? fetch),
  });
  let res: Response;
  let text: string;
  try {
    res = await send('POST', `${base}/int/orgs/${encodeURIComponent(org)}/tasks`, JSON.stringify(draft));
    text = await res.text();
  } catch {
    throw new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' });
  }
  const body = parseObject(text);
  if (!res.ok) {
    const { code, powod, ...dane } = body ?? {};
    throw new CdcError(res.status, {
      code: typeof code === 'string' ? code : undefined, powod: typeof powod === 'string' ? powod : undefined, dane,
    });
  }
  return assertKnownState(body as unknown as Task);
}

/**
 * Turns a failed CDC call into the API error the client expects.
 *
 * Call: `throw asHttpError(e)` in a `catch`.
 * Expects: any caught value.
 * Output: for a `CdcError` an `HttpBlad` with the dictionary `kod`, its
 * data fields and a Polish `komunikat`: 503 for `CDC_NIEDOSTEPNE`, 502
 * for `CDC_NIEZGODNE` and for statuses outside 400..499 or 401 (the
 * person's session is fine; CDC refused), else CDC's own status.
 * Any other value is returned unchanged.
 */
export function asHttpError(e: unknown): unknown {
  if (!(e instanceof CdcError)) return e;
  const { kod, ...data } = refusalOf(e);
  let status = e.status >= 400 && e.status < 500 && e.status !== 401 ? e.status : 502;
  if (kod === 'CDC_NIEDOSTEPNE') status = 503;
  if (kod === 'CDC_NIEZGODNE') status = 502;
  return new HttpBlad(status, kod, { ...data, komunikat: komunikat({ kod, ...data }) });
}

/**
 * Host (with port) of a URL.
 *
 * Call: `hostOf('https://cdc.example.test/x')`.
 * Output: `cdc.example.test`; '' when the text is not a URL.
 */
function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return ''; }
}

/**
 * Adds the 25 s CDC time limit to a fetch.
 *
 * Call: `withTimeout(fetch)`.
 * Output: a fetch that aborts a call running longer than the limit.
 */
function withTimeout(f: typeof fetch): typeof fetch {
  return (url, init) => f(url, { ...init, signal: AbortSignal.timeout(CDC_TIMEOUT_MS) });
}

/**
 * Parses a response text as a JSON object.
 *
 * Call: `parseObject(text)`.
 * Output: the object; null for empty text, other JSON or non-JSON.
 */
function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
