import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

/** How a company's tasks are served: old tables, a pause, or CDC. */
export type TaskMode = 'stare' | 'przerwa' | 'cdc';

/**
 * Route keys of the task routes that leave the server (spec 3.2). In
 * mode `cdc` they answer 426; in `przerwa` the POST ones answer 503.
 */
export const retiredRoutes: readonly string[] = [
  'GET /skrzynka',
  'GET /podsumowanie',
  'GET /zadania/{id}',
  'POST /zadania/{id}/biore',
  'POST /zadania/{id}/stan',
  'POST /zadania/{id}/akceptuj',
  'POST /zadania/{id}/do-poprawy',
  'POST /zadania/{id}/odrzuc',
  'POST /zadania/{id}/usun',
  'POST /zadania/{id}/przekaz',
  'POST /zadania/{id}/watek',
];

/** How long a read value is trusted (ms); an older entry is read again. */
const CACHE_MS = 30_000;

/** After a failed SSM read, how long a stale value is used before trying again (ms). */
const RETRY_MS = 5_000;

/** A company id that is one safe SSM path segment. */
const SAFE_SEGMENT = /^[A-Za-z0-9_.-]{1,64}$/;

const ssm = new SSMClient({});
const cache = new Map<string, { mode: TaskMode; at: number }>();

/**
 * Tells whether a parameter value is a mode.
 *
 * Call: `isMode('cdc')`.
 * Expects: anything.
 * Output: true only for the exact strings `stare`, `przerwa`, `cdc`.
 */
function isMode(v: unknown): v is TaskMode {
  return v === 'stare' || v === 'przerwa' || v === 'cdc';
}

/**
 * Reads the mode parameter of a company from SSM.
 *
 * Call: `await readMode('/cognifly/test/zadania-w-cdc/pilot')`.
 * Expects: a full parameter name.
 * Output: the mode; `stare` for a missing parameter or a bad value.
 * Throws: any other SSM error (the caller decides what to keep).
 */
async function readMode(name: string): Promise<TaskMode> {
  try {
    const r = await ssm.send(new GetParameterCommand({ Name: name }));
    return isMode(r?.Parameter?.Value) ? r.Parameter.Value : 'stare';
  } catch (e) {
    if (e instanceof Error && e.name === 'ParameterNotFound') return 'stare';
    throw e;
  }
}

/**
 * Name of the SSM parameter that holds a company's mode.
 *
 * Call: `modeParameterName('test', 'pilot')`.
 * Expects: a stage name and a company id.
 * Output: `/cognifly/test/zadania-w-cdc/pilot`; null when the stage is
 * empty or the company id is not one safe path segment.
 */
export function modeParameterName(etap: string, firma: string): string | null {
  if (etap === '' || !SAFE_SEGMENT.test(firma)) return null;
  return `/cognifly/${etap}/zadania-w-cdc/${firma}`;
}

/**
 * Mode of a company's tasks.
 *
 * Call: `await taskMode('pilot')` (tests pass `now`, epoch ms).
 * Expects: a company id.
 * Output: the value of SSM `/cognifly/<COGNIFLY_ETAP>/zadania-w-cdc/<firma>`,
 * cached per company; an entry older than 30 s is read again on the
 * next call. A missing parameter, a bad value, an unsafe company id or
 * no `COGNIFLY_ETAP` give `stare` (no flag, old behaviour).
 * Throws: on another SSM error when nothing is known for the company;
 * with an older value known, that value is kept instead and SSM is asked
 * again only after 5 s (not on every request).
 */
export async function taskMode(firma: string, now: number = Date.now()): Promise<TaskMode> {
  const name = modeParameterName(process.env.COGNIFLY_ETAP ?? '', firma);
  if (name === null) return 'stare';
  const known = cache.get(firma);
  if (known && now - known.at <= CACHE_MS) return known.mode;
  try {
    const mode = await readMode(name);
    cache.set(firma, { mode, at: now });
    return mode;
  } catch (e) {
    if (!known) throw e;
    cache.set(firma, { mode: known.mode, at: now - CACHE_MS + RETRY_MS });
    return known.mode;
  }
}
