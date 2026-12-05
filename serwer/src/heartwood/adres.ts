import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import type { FileServer } from '@cognifly/wspolne/api';

/** How long a read value is trusted (ms); an older entry is read again. */
const CACHE_MS = 30_000;

/** After a failed SSM read, how long a stale value is used before trying again (ms). */
const RETRY_MS = 5_000;

/** A company id that is one safe SSM path segment. */
const SAFE_SEGMENT = /^[A-Za-z0-9_.-]{1,64}$/;

const ssm = new SSMClient({});
const cache = new Map<string, { server: FileServer | undefined; at: number }>();

/**
 * Name of the SSM parameter that holds a company's file server.
 *
 * Call: `fileServerParameterName('test', 'pilot')`.
 * Expects: a stage name and a company id.
 * Output: `/cognifly/test/heartwood/pilot`; null when the stage is empty
 * or the company id is not one safe path segment.
 */
export function fileServerParameterName(etap: string, firma: string): string | null {
  if (etap === '' || !SAFE_SEGMENT.test(firma)) return null;
  return `/cognifly/${etap}/heartwood/${firma}`;
}

/**
 * Parses the value of the parameter.
 *
 * Call: `parse('{"url":"https://…","wsUrl":"wss://…"}')`.
 * Expects: any text.
 * Output: `{ url, wsUrl }` (only these two fields) or `undefined` for text
 * that is not JSON or whose `url` is not `https://…` or `wsUrl` not `wss://…`.
 */
function parse(text: string): FileServer | undefined {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return undefined; }
  if (typeof v !== 'object' || v === null) return undefined;
  const { url, wsUrl } = v as Record<string, unknown>;
  if (typeof url !== 'string' || !url.startsWith('https://') || url.length <= 8) return undefined;
  if (typeof wsUrl !== 'string' || !wsUrl.startsWith('wss://') || wsUrl.length <= 6) return undefined;
  return { url, wsUrl };
}

/**
 * File server (Heartwood) of a company, for `GET /ja`.
 *
 * Call: `await fileServer('pilot')` (tests pass `now`, epoch ms).
 * Expects: a company id.
 * Output: the address from SSM `/cognifly/<COGNIFLY_ETAP>/heartwood/<firma>`
 * cached per company for 30 s; `undefined` for a missing parameter, a bad
 * value (logged without the value), an unsafe company id or no
 * `COGNIFLY_ETAP`. Never throws: on an SSM failure the last known value is
 * kept (asked again after 5 s) or there is none.
 */
export async function fileServer(firma: string, now: number = Date.now()): Promise<FileServer | undefined> {
  const name = fileServerParameterName(process.env.COGNIFLY_ETAP ?? '', firma);
  if (name === null) return undefined;
  const known = cache.get(firma);
  if (known && now - known.at <= CACHE_MS) return known.server;
  try {
    const r = await ssm.send(new GetParameterCommand({ Name: name }));
    const text = r?.Parameter?.Value ?? '';
    const server = parse(text);
    if (server === undefined && text !== '') console.error('Adres serwera plików nieczytelny, pominięto', firma);
    cache.set(firma, { server, at: now });
    return server;
  } catch (e) {
    if (e instanceof Error && e.name === 'ParameterNotFound') {
      cache.set(firma, { server: undefined, at: now });
      return undefined;
    }
    console.error('Adres serwera plików niedostępny', firma, e instanceof Error ? e.name : 'blad');
    cache.set(firma, { server: known?.server, at: now - CACHE_MS + RETRY_MS });
    return known?.server;
  }
}
