/**
 * Gate N1 (spec 3.10, N14): may a company enter `przerwa` or `cdc`?
 *
 * The gate is read-only and per company. It needs two answers from CDC:
 *  (a) `GET {cdcUrl}/health` reports `kontrakt: 2`, `notifications: true`
 *      (the notification inbox works) and `channels: true` (the e-mail and
 *      Discord adapters exist: without them a company entering `cdc` would
 *      lose both channels); `context: true` (the private `me/context`
 *      store) only produces a warning;
 *  (b) the company's `external_channels` setting is `true`, read with
 *      `GET /int/orgs/{org}/settings` (SigV4, operator role).
 *
 * ASSUMPTION (open question Q7, unconfirmed): the field names above are the
 * proposal from the spec, not a published CDC contract. The routes may not
 * exist yet; a failed or malformed answer counts as "not met" (never as ok).
 * The rule `pilot-github-pr` and the flow text are runbook checklist items,
 * not part of this gate.
 */
import { CDC_TIMEOUT_MS } from '@cognifly/wspolne/cdc';
import { signedFetch, type Signer } from '../../serwer/src/heartwood/klient.js';

/** Result of the gate: `brak` blocks, `ostrzezenia` only informs. */
export interface GateResult { ok: boolean; brak: string[]; ostrzezenia: string[] }

/** What the gate asks CDC; both answers are parsed JSON (or a throw). */
export interface GateDeps {
  /** `GET {cdcUrl}/health`. */
  health(): Promise<unknown>;
  /** `GET /int/orgs/{org}/settings` of the company. */
  settings(firma: string): Promise<unknown>;
}

/** Texts of the blocking reasons (Polish, shown to the operator). */
export const BRAK = {
  kontrakt: 'CDC nie zgłasza kontraktu 2 (/health: kontrakt)',
  skrzynka: 'CDC nie zgłasza działającej skrzynki powiadomień (/health: notifications)',
  adaptery: 'CDC nie zgłasza działających kanałów e-mail i Discord (/health: channels); firma straciłaby je po przełączeniu',
  kanaly: 'external_channels wyłączone dla firmy (GET /int/orgs/{org}/settings)',
} as const;

/** Warning shown when CDC has no private context store. */
export const OSTRZEZENIE_KONTEKST = 'brak me/context (CDC nie zgłasza context: true); S13 i S14 odroczone';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Runs a read and turns a failure into a blocking reason.
 *
 * Call: `await ask(() => deps.health(), 'CDC /health')`.
 * Output: the parsed answer and no error, or `null` and a Polish reason.
 */
async function ask(read: () => Promise<unknown>, what: string): Promise<{ body: unknown; error?: string }> {
  try {
    return { body: await read() };
  } catch (e) {
    return { body: null, error: `${what} niedostępne: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Checks the N1 gate of a company.
 *
 * Call: `await checkGate('pilot', deps)`.
 * Expects: a company id and injectable CDC readers.
 * Output: `ok` only when `kontrakt === 2`, `notifications === true`,
 * `channels === true` and the company's `external_channels === true`; `brak` lists every unmet item;
 * `ostrzezenia` has the `me/context` warning when `context !== true`.
 * Never throws: a failed read is an unmet item.
 */
export async function checkGate(firma: string, deps: GateDeps): Promise<GateResult> {
  const brak: string[] = [];
  const ostrzezenia: string[] = [];

  const health = await ask(() => deps.health(), 'CDC /health');
  if (health.error) {
    brak.push(health.error);
  } else {
    const h = isObject(health.body) ? health.body : {};
    if (h.kontrakt !== 2) brak.push(BRAK.kontrakt);
    if (h.notifications !== true) brak.push(BRAK.skrzynka);
    if (h.channels !== true) brak.push(BRAK.adaptery);
    if (h.context !== true) ostrzezenia.push(OSTRZEZENIE_KONTEKST);
  }

  const settings = await ask(() => deps.settings(firma), 'ustawienia firmy w CDC');
  if (settings.error) brak.push(settings.error);
  else if (!isObject(settings.body) || settings.body.external_channels !== true) brak.push(BRAK.kanaly);

  return { ok: brak.length === 0, brak, ostrzezenia };
}

/** Addresses of CDC for the real readers. */
export interface GateEndpoints {
  /** Public CDC address (`GET /ja` gives the same `cdcUrl`). */
  cdcUrl: string;
  /** Address of the operator `/int` API (`CDC_INT_URL`). */
  cdcIntUrl: string;
  region: string;
}

/**
 * Builds the real gate readers.
 *
 * Call: `gateDeps({ cdcUrl, cdcIntUrl, region })`; `fetch` and `sign` are for tests.
 * Expects: `https` addresses (else the reader throws and the gate fails).
 * Output: readers; `/health` is a plain GET, the settings call is
 * SigV4-signed with the operator's own credentials. Each call is cut off
 * after the 25 s CDC limit.
 */
export function gateDeps(
  e: GateEndpoints, o: { fetch?: typeof fetch; sign?: Signer } = {},
): GateDeps {
  const doFetch = o.fetch ?? fetch;
  const within = (f: typeof fetch): typeof fetch => (url, init) => f(url, { ...init, signal: AbortSignal.timeout(CDC_TIMEOUT_MS) });

  /** Reads a JSON answer; a non-2xx status or non-JSON body throws. */
  const json = async (res: Response): Promise<unknown> => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const https = (base: string): string => {
    if (!base.startsWith('https://')) throw new Error('adres CDC musi być https');
    return base.replace(/\/+$/, '');
  };

  return {
    health: async () => json(await within(doFetch)(`${https(e.cdcUrl)}/health`, { method: 'GET' })),
    settings: async (firma) => {
      const send = signedFetch({ region: e.region, sign: o.sign, fetch: within(doFetch) });
      return json(await send('GET', `${https(e.cdcIntUrl)}/int/orgs/${encodeURIComponent(firma)}/settings`));
    },
  };
}
