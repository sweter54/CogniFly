/**
 * Replays the events recorded during the migration window (spec 3.10, step 7;
 * N18) onto the Platforma bus, so CDC rules turn them into tasks.
 *
 * Only history entries (`HIST`) with an EXPLICIT `opublikowano: false` are
 * published; entries without the field (from the time of mode `stare`) are
 * skipped. Entries older than `--od` or older than the moment the company's
 * flag entered `przerwa` (the start of its latest `przerwa` stretch in the
 * SSM parameter history) are skipped too. Events go out in time order and
 * each is marked `opublikowano: true` right after its publish, so a rerun
 * continues where a failure stopped (CDC is idempotent by key, so a repeated
 * publish makes no duplicate task). The first failure stops the run (code 1)
 * to keep the order.
 *
 * It REFUSES (also in the preview) unless the company's CURRENT flag is `cdc`
 * (step 7 comes after step 6; after a rollback the old events must not go to CDC).
 *
 * DRY RUN BY DEFAULT: without `--zastosuj` it only reads and lists.
 *
 *   --firma <id>      company id (required)
 *   --od <ISO>        earliest event time to replay (required)
 *   --etap <e>        stage; only `test` exists (default `COGNIFLY_ETAP` or `test`)
 *   --szyna <arn>     Platforma bus ARN (or `PLATFORMA_SZYNA`; otherwise
 *                     SSM `/platforma/<etap>/hub/arn`)
 *   --region <r>      region (default eu-central-1)
 *   --zastosuj        really publish and mark
 *
 * Run: npx tsx infra/skrypty/odtworz-zdarzenia.ts --firma pilot --od 2026-12-01T10:00:00Z [--zastosuj]
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { Zdarzenie } from '@cognifly/wspolne';
import { modeParameterName } from '../../serwer/src/cdc/mode.js';
import { knownStage } from './etap.js';

/** Parsed command line. */
export interface ReplayOptions {
  firma: string; from: Date; etap: string; bus: string; region: string; apply: boolean;
}

/** One history entry as read; `opublikowano` is absent in mode `stare`. */
export interface HistEntry { zdarzenie: Zdarzenie; opublikowano?: boolean }

/** One version of the flag parameter. */
export interface FlagVersion { value: string; at: Date }

/** What the script needs from the outside (all injectable for tests). */
export interface ReplayDeps {
  /** Versions of the company's flag parameter (any order). */
  flagHistory(parameter: string): Promise<FlagVersion[]>;
  /** History entries at or after `from` (may include more than needed). */
  entries(firma: string, from: Date): Promise<HistEntry[]>;
  /** Publishes one event on the bus; throws on failure. */
  publish(z: Zdarzenie): Promise<void>;
  /** Marks the entry of the event as published. */
  markPublished(z: Zdarzenie): Promise<void>;
}

/**
 * Parses the command line.
 *
 * Call: `readReplayOptions(process.argv.slice(2), process.env)`.
 * Expects: `--firma` and `--od` (an ISO time).
 * Output: the options; throws a Polish error for a missing or bad value.
 */
export function readReplayOptions(argv: string[], env: NodeJS.ProcessEnv): ReplayOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      firma: { type: 'string' }, od: { type: 'string' }, etap: { type: 'string' }, szyna: { type: 'string' },
      region: { type: 'string' }, zastosuj: { type: 'boolean', default: false },
    },
  });
  if (!values.firma) throw new Error('Brak wartości --firma.');
  const from = new Date(values.od ?? '');
  if (!values.od || Number.isNaN(from.getTime())) throw new Error('--od musi być czasem ISO, np. 2026-12-01T10:00:00Z.');
  return {
    firma: values.firma, from, apply: values.zastosuj === true,
    etap: knownStage(values.etap ?? env.COGNIFLY_ETAP ?? 'test'),
    bus: values.szyna ?? env.PLATFORMA_SZYNA ?? '',
    region: values.region ?? env.AWS_REGION ?? 'eu-central-1',
  };
}

/**
 * Finds when the company's flag entered the current `przerwa` stretch.
 *
 * Call: `pauseStart(versions)`.
 * Output: the time of the first version of the LATEST unbroken run of
 * `przerwa` versions (setting `przerwa` again does not move it); `null`
 * when the flag was never `przerwa`. A rollback to `stare` and a new
 * `przerwa` start a new run: the earlier window was imported again.
 */
export function pauseStart(versions: FlagVersion[]): Date | null {
  let start: Date | null = null;
  let inRun = false;
  for (const v of [...versions].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (v.value === 'przerwa') {
      if (!inRun) start = v.at;
      inRun = true;
    } else {
      inRun = false;
    }
  }
  return start;
}

/**
 * Chooses the events to replay.
 *
 * Call: `selectReplay(entries, from)`.
 * Output: events of entries whose `opublikowano` is exactly `false` and
 * whose time is at or after `from`, oldest first (ties by id).
 */
export function selectReplay(entries: HistEntry[], from: Date): Zdarzenie[] {
  return entries
    .filter((e) => e.opublikowano === false && new Date(e.zdarzenie.czas).getTime() >= from.getTime())
    .map((e) => e.zdarzenie)
    .sort((a, b) => new Date(a.czas).getTime() - new Date(b.czas).getTime() || a.id.localeCompare(b.id));
}

/**
 * Replays (or previews) the unpublished events of a company.
 *
 * Call: `await replay(options, deps, log)`.
 * Expects: parsed options; fakes in tests, real deps in `main`.
 * Output: the exit code: 0 = done or previewed, 1 = the current flag is not
 * `cdc`, no `przerwa` in the flag history or a failed publish or mark (the run stops there). Without
 * `apply` nothing is published or marked.
 */
export async function replay(o: ReplayOptions, deps: ReplayDeps, log: (s: string) => void = console.log): Promise<number> {
  const parameter = modeParameterName(o.etap, o.firma);
  if (parameter === null) {
    log(`Niepoprawna firma "${o.firma}" albo etap "${o.etap}".`);
    return 1;
  }
  log(`Odtworzenie zdarzeń firmy "${o.firma}": ${o.apply ? 'ZASTOSOWANIE' : 'PODGLĄD (nic nie jest publikowane; dodaj --zastosuj)'}`);
  const versions = await deps.flagHistory(parameter);
  const current = [...versions].sort((a, b) => a.at.getTime() - b.at.getTime()).at(-1)?.value;
  if (current !== 'cdc') {
    log(`Odmowa: obecny tryb to "${current ?? 'stare'}", odtwarzanie wchodzi po przełączeniu na \`cdc\`.`);
    return 1;
  }
  const paused = pauseStart(versions);
  if (!paused) {
    log('Odmowa: w historii flagi nie ma wpisu "przerwa", nie wiadomo, od kiedy odtwarzać.');
    return 1;
  }
  const from = paused.getTime() > o.from.getTime() ? paused : o.from;
  log(`Od ${from.toISOString()} (--od ${o.from.toISOString()}, przerwa od ${paused.toISOString()}).`);

  const events = selectReplay(await deps.entries(o.firma, from), from);
  log(`Do odtworzenia: ${events.length}.`);
  for (const z of events) {
    if (!o.apply) {
      log(`- ${z.czas} ${z.typ} ${z.id}`);
      continue;
    }
    try {
      await deps.publish(z);
      await deps.markPublished(z);
    } catch (e) {
      log(`Zatrzymano na ${z.id}: ${e instanceof Error ? e.message : String(e)}. Uruchom skrypt ponownie.`);
      return 1;
    }
    log(`ok: ${z.czas} ${z.typ} ${z.id}`);
  }
  return 0;
}

/**
 * Builds the real dependencies.
 *
 * Call: `await realReplayDeps(options)`.
 * Expects: the operator's AWS credentials; the bus ARN from the options or
 * SSM `/platforma/<etap>/hub/arn` (read only when `--zastosuj`).
 * Output: dependencies for DynamoDB, SSM and EventBridge.
 */
async function realReplayDeps(o: ReplayOptions): Promise<ReplayDeps> {
  // Dynamic imports: server modules read env (table, region) lazily.
  const { nieopublikowane, oznaczOpublikowane } = await import('../../serwer/src/dane/historia.js');
  const { platformEntry } = await import('../../serwer/src/wejscie/koperta.js');
  const { EventBridgeClient, PutEventsCommand } = await import('@aws-sdk/client-eventbridge');
  const { GetParameterCommand, GetParameterHistoryCommand, SSMClient } = await import('@aws-sdk/client-ssm');
  const ssm = new SSMClient({ region: o.region });
  const eb = new EventBridgeClient({ region: o.region });
  let bus = o.bus;

  return {
    flagHistory: async (name) => {
      const out: FlagVersion[] = [];
      let token: string | undefined;
      do {
        const page = await ssm.send(new GetParameterHistoryCommand({ Name: name, NextToken: token }));
        for (const p of page.Parameters ?? []) if (p.Value !== undefined && p.LastModifiedDate) out.push({ value: p.Value, at: p.LastModifiedDate });
        token = page.NextToken;
      } while (token);
      return out;
    },
    entries: async (firma, from) => (await nieopublikowane(firma, from)).map((zdarzenie) => ({ zdarzenie, opublikowano: false })),
    publish: async (z) => {
      bus ||= (await ssm.send(new GetParameterCommand({ Name: `/platforma/${o.etap}/hub/arn` }))).Parameter?.Value ?? '';
      if (!bus) throw new Error('brak ARN szyny Platformy (--szyna, PLATFORMA_SZYNA albo SSM)');
      const r = await eb.send(new PutEventsCommand({ Entries: [platformEntry(z, bus)] }));
      if ((r.FailedEntryCount ?? 0) > 0) throw new Error('PutEvents: FailedEntryCount > 0');
    },
    markPublished: oznaczOpublikowane,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  (async () => {
    const o = readReplayOptions(process.argv.slice(2), process.env);
    process.exitCode = await replay(o, await realReplayDeps(o));
  })().catch((e) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  });
}
