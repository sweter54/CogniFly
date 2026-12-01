/**
 * Moves the pilot's tasks from CogniFly (`ZAD`) to CDC (spec 3.10, steps 3-4).
 *
 * Run it with your OWN operator role, never from Lambda (the Lambda role has
 * no right to `POST /int/.../tasks/import`).
 *
 * DRY RUN BY DEFAULT: without `--zastosuj` it only reads (DynamoDB, EventBridge
 * Scheduler, SSM) and prints the plan; Heartwood and CDC are not called.
 *
 * With `--zastosuj` it REFUSES unless the company's flag is `przerwa` and was
 * set at least 60 s ago (SSM `LastModifiedDate`; N13: the flag cache is 30 s).
 * Before any write it checks that every person on the tasks has a `sub`; the
 * missing ones are listed and nothing is written. Then:
 *  1. `POST /int/orgs/{org}/tasks/import` with `{tasks: [...]}`. State names
 *     stay v1 (`nowe`, `wziete`, `eskalowane`, `odrzucone`...): CDC translates
 *     them, CogniFly maps nothing. `usuniete` tasks are skipped (Q1);
 *  2. deletes the `cognifly-<etap>-esk-*` schedules (their time was read
 *     first and travels as `escalateAt` of `nowe` tasks);
 *  3. per imported task: work references `cognifly:<id>` -> `cdc:<id>` in
 *     Heartwood, then the old work is closed.
 * Every step is idempotent: after a failure run it again (CDC skips ids it
 * already has).
 *
 * `--wypisz-regule` only prints the body of the CDC rule `pilot-github-pr`
 * with `sub`s instead of person ids (no gate, no flag check, no writes).
 *
 *   --firma <id>                company id (required)
 *   --etap <e>                  stage (default `COGNIFLY_ETAP` or `test`)
 *   --cdc-int-url <url>         CDC `/int` address (or `CDC_INT_URL`)
 *   --heartwood-int-url <url>   Heartwood `/int` address (or `HEARTWOOD_INT_URL`)
 *   --grupa-eskalacji <g>       schedule group (default `cognifly-<etap>-eskalacje`)
 *   --osoba-michal <id>         person of the rule (default `michal`)
 *   --region <r>                SigV4 region (default eu-central-1)
 *   --wypisz-regule             print the rule and stop
 *   --zastosuj                  really write
 *
 * Run: npx tsx infra/skrypty/przenies-do-cdc.ts --firma pilot [--zastosuj]
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { Regula } from '@cognifly/wspolne';
import type { TaskV1, TaskStateV1 } from '@cognifly/wspolne/v1';
import { modeParameterName, type TaskMode } from '../../serwer/src/cdc/mode.js';
import { IntError, type IntClient } from '../../serwer/src/heartwood/klient.js';
import { regulaPilota } from './zasiej-pilot.js';

/** How long the flag must have been `przerwa` before an import (N13). */
export const MIN_PAUSE_MS = 60_000;
/** Largest batch CDC imports in one call (`IMPORT_MAX`). */
export const IMPORT_BATCH = 500;
/** Longest task title CDC accepts. */
const TITLE_MAX = 300;

/** Parsed command line. */
export interface MigrateOptions {
  firma: string; etap: string; apply: boolean; printRule: boolean; personOfRule: string;
  cdcIntUrl: string; heartwoodIntUrl: string; scheduleGroup: string; region: string;
}

/** The flag as SSM reports it. */
export interface FlagInfo { value: TaskMode | null; modifiedAt: Date | null }

/** One escalation schedule; `at` is its fire time (ISO) when readable. */
export interface EscalationSchedule { name: string; taskId: string; at: string | null }

/** One task in the CDC import body (v1 state name, subs as people). */
export interface ImportTask {
  id: string; title: string; description: string; state: TaskStateV1;
  ownerSub?: string; candidates: string[]; requester?: string; acceptorSub?: string;
  rejection?: { note: string; by: string; at: string };
  escalateTo?: string[]; escalateAt?: string;
  createdAt: string; updatedAt: string;
  events: { at: string; actor: string; kind: string; data: Record<string, unknown> }[];
}

/** CDC's answer to an import. */
export interface ImportResult { imported: string[]; skipped: { id: string; reason: string; field?: string }[] }

/** The Heartwood calls the script uses. */
export type WorkClient = Pick<IntClient, 'getWorkFiles' | 'putWorkRef' | 'deleteWorkRef' | 'putWork'>;

/** What the script needs from the outside (all injectable for tests). */
export interface MigrateDeps {
  readFlag(parameter: string): Promise<FlagInfo>;
  readTasks(firma: string): Promise<TaskV1[]>;
  readPeople(firma: string): Promise<{ osoba: string; sub?: string }[]>;
  listEscalations(): Promise<EscalationSchedule[]>;
  deleteEscalation(name: string): Promise<void>;
  importTasks(firma: string, tasks: ImportTask[]): Promise<ImportResult>;
  work: WorkClient;
  now(): Date;
}

/**
 * Parses the command line.
 *
 * Call: `readMigrateOptions(process.argv.slice(2), process.env)`.
 * Expects: `--firma`.
 * Output: the options; throws a Polish error when `--firma` is missing.
 */
export function readMigrateOptions(argv: string[], env: NodeJS.ProcessEnv): MigrateOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      firma: { type: 'string' }, etap: { type: 'string' }, 'cdc-int-url': { type: 'string' },
      'heartwood-int-url': { type: 'string' }, 'grupa-eskalacji': { type: 'string' },
      'osoba-michal': { type: 'string' }, region: { type: 'string' },
      'wypisz-regule': { type: 'boolean', default: false }, zastosuj: { type: 'boolean', default: false },
    },
  });
  if (!values.firma) throw new Error('Brak wartości --firma.');
  const etap = values.etap ?? env.COGNIFLY_ETAP ?? 'test';
  return {
    firma: values.firma, etap, apply: values.zastosuj === true, printRule: values['wypisz-regule'] === true,
    personOfRule: values['osoba-michal'] ?? 'michal',
    cdcIntUrl: values['cdc-int-url'] ?? env.CDC_INT_URL ?? '',
    heartwoodIntUrl: values['heartwood-int-url'] ?? env.HEARTWOOD_INT_URL ?? '',
    scheduleGroup: values['grupa-eskalacji'] ?? `cognifly-${etap}-eskalacje`,
    region: values.region ?? env.AWS_REGION ?? 'eu-central-1',
  };
}

/**
 * Tells why the flag does not allow an import.
 *
 * Call: `flagProblem({ value: 'przerwa', modifiedAt }, new Date())`.
 * Output: a Polish reason, or `null` when the flag is `przerwa` and was set
 * at least `MIN_PAUSE_MS` ago.
 */
export function flagProblem(flag: FlagInfo, now: Date): string | null {
  if (flag.value !== 'przerwa') return `flaga firmy to "${flag.value ?? 'stare'}", import wymaga "przerwa"`;
  if (!flag.modifiedAt) return 'brak czasu ostatniej zmiany flagi (LastModifiedDate)';
  const age = now.getTime() - flag.modifiedAt.getTime();
  return age >= MIN_PAUSE_MS ? null : `flaga jest "przerwa" dopiero od ${Math.max(0, Math.floor(age / 1000))} s, trzeba co najmniej 60 s`;
}

/**
 * Reads the fire time out of a Scheduler `at(...)` expression.
 *
 * Call: `scheduleTime('at(2026-12-01T10:00:00)')`.
 * Output: the ISO time (UTC), or `null` for any other expression.
 */
export function scheduleTime(expression: string | undefined): string | null {
  const m = /^at\((\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\)$/.exec(expression ?? '');
  return m ? `${m[1]}.000Z` : null;
}

/**
 * Makes the title of an imported task.
 *
 * Call: `titleOf('Nowy PR #12\nszczegóły', 'zad_…')`.
 * Output: the first non-empty line of the description, cut to 300
 * characters; `Zadanie <id>` when there is none.
 */
export function titleOf(opis: string, id: string): string {
  const line = opis.split('\n').map((l) => l.trim()).find((l) => l !== '');
  return line ? [...line].slice(0, TITLE_MAX).join('') : `Zadanie ${id}`;
}

/** People of a task that have no `sub`: person id -> task ids. */
export type MissingSubs = Map<string, Set<string>>;

/**
 * Turns the tasks into the CDC import body.
 *
 * Call: `buildImport(tasks, subOf, deadlines)`.
 * Expects: `subOf` maps a person id to its `sub`; `deadlines` maps a task id
 * to the fire time of its escalation schedule.
 * Output: `tasks` (v1 state names unchanged; people as `sub`; `usuniete`
 * left out; `escalateTo` for `nowe` and `eskalowane`; `escalateAt` for
 * `nowe` when a schedule time is known) and `missing`, the people without
 * a `sub` (their entry in `tasks` holds the person id and must not be sent).
 */
export function buildImport(
  tasks: TaskV1[], subOf: Map<string, string>, deadlines: Map<string, string>,
): { tasks: ImportTask[]; missing: MissingSubs } {
  const missing: MissingSubs = new Map();
  const out: ImportTask[] = [];
  for (const t of tasks) {
    if (t.stan === 'usuniete') continue;
    const sub = (osoba: string): string => {
      const s = subOf.get(osoba);
      if (s) return s;
      missing.set(osoba, (missing.get(osoba) ?? new Set()).add(t.id));
      return osoba;
    };
    const escalates = t.stan === 'nowe' || t.stan === 'eskalowane';
    const deadline = t.stan === 'nowe' ? deadlines.get(t.id) : undefined;
    out.push({
      id: t.id, title: titleOf(t.opis, t.id), description: t.opis, state: t.stan,
      candidates: t.kandydaci.map(sub),
      ...(t.wlasciciel ? { ownerSub: sub(t.wlasciciel) } : {}),
      ...(t.nadawca ? { requester: sub(t.nadawca) } : {}),
      ...(t.akceptujacy ? { acceptorSub: sub(t.akceptujacy) } : {}),
      ...(t.odrzucenie ? { rejection: { note: t.odrzucenie.powod, by: sub(t.odrzucenie.osoba), at: t.odrzucenie.czas ?? t.utworzono } } : {}),
      ...(escalates && t.eskalujDo?.length ? { escalateTo: t.eskalujDo.map((e) => sub(e.osoba)) } : {}),
      ...(deadline ? { escalateAt: deadline } : {}),
      createdAt: t.utworzono, updatedAt: t.utworzono,
      events: [{ at: t.utworzono, actor: t.nadawca ? sub(t.nadawca) : 'system:import', kind: 'created', data: { source: 'cognifly-import' } }],
    });
  }
  return { tasks: out, missing };
}

/**
 * Prints the people without a `sub` and returns whether there were any.
 *
 * Call: `reportMissing(missing, log)`.
 * Output: true when `missing` is not empty (the caller must stop).
 */
function reportMissing(missing: MissingSubs, log: (s: string) => void): boolean {
  if (missing.size === 0) return false;
  log('Osoby bez sub (uzupełnij rejestr osób z Tożsamości; nic nie zostało zapisane):');
  for (const [osoba, ids] of missing) log(`- ${osoba}: ${[...ids].join(', ')}`);
  return true;
}

/**
 * Builds the rule `pilot-github-pr` with `sub`s.
 *
 * Call: `ruleWithSubs(regulaPilota('michal'), subOf)`.
 * Output: the rule with every person id replaced by its `sub`, and the ids
 * that have none.
 */
export function ruleWithSubs(rule: Regula, subOf: Map<string, string>): { rule: Regula; missing: string[] } {
  const missing: string[] = [];
  const map = (osoby: string[] | undefined) => osoby?.map((o) => {
    const s = subOf.get(o);
    if (!s) missing.push(o);
    return s ?? o;
  });
  const out: Regula = {
    ...rule,
    powiadom: { ...rule.powiadom, ...(rule.powiadom.osoby ? { osoby: map(rule.powiadom.osoby) } : {}) },
    ...(rule.przydziel ? { przydziel: { ...rule.przydziel, ...(rule.przydziel.osoby ? { osoby: map(rule.przydziel.osoby) } : {}) } } : {}),
  };
  return { rule: out, missing };
}

/**
 * Moves one task's Heartwood work from `cognifly:<id>` to `cdc:<id>`.
 *
 * Call: `await moveWork(client, 'pilot', 'zad_…')`.
 * Expects: the task is already in CDC.
 * Output: how many references moved. Each reference is added to the new
 * work first, then removed from the old one; the old work is then closed
 * (writer none). A task without old work (404) is left alone. References
 * to deleted files are not moved. Throws on any other Heartwood error.
 */
export async function moveWork(work: WorkClient, org: string, taskId: string): Promise<number> {
  const oldId = `cognifly:${taskId}`;
  const newId = `cdc:${taskId}`;
  let files;
  try {
    files = await work.getWorkFiles(org, oldId);
  } catch (e) {
    if (e instanceof IntError && e.status === 404) return 0;
    throw e;
  }
  let moved = 0;
  for (const r of files.refs ?? []) {
    if (r.deleted) continue;
    await work.putWorkRef(org, newId, { space: r.space, path: r.path });
    await work.deleteWorkRef(org, oldId, { space: r.space, path: r.path });
    moved += 1;
  }
  if (!files.closed) await work.putWork(org, oldId, { writer: null, closed: true });
  return moved;
}

/**
 * Prints the rule `pilot-github-pr` with `sub`s.
 *
 * Call: `await printRule(options, deps, log)`.
 * Output: exit code 0, or 1 (nothing printed) when a person has no `sub`.
 * Reads the people registry only: no gate, no flag, no writes.
 */
async function printRule(o: MigrateOptions, deps: MigrateDeps, log: (s: string) => void): Promise<number> {
  const subOf = subMap(await deps.readPeople(o.firma));
  const { rule, missing } = ruleWithSubs(regulaPilota(o.personOfRule), subOf);
  if (missing.length > 0) {
    log(`Brak sub dla: ${[...new Set(missing)].join(', ')}`);
    return 1;
  }
  log(JSON.stringify(rule, null, 2));
  return 0;
}

/**
 * Maps person ids to `sub`s.
 *
 * Call: `subMap(people)`.
 * Output: a map without the people that have no `sub`.
 */
function subMap(people: { osoba: string; sub?: string }[]): Map<string, string> {
  return new Map(people.flatMap((p) => (p.sub ? [[p.osoba, p.sub] as [string, string]] : [])));
}

/**
 * Plans and (with `apply`) runs the migration of one company.
 *
 * Call: `await migrate(options, deps, log)`.
 * Expects: parsed options; fakes in tests, real deps in `main`.
 * Output: the exit code: 0 = done or previewed, 1 = refused, a person
 * without `sub`, an invalid task or a failed step. Without `apply` nothing
 * is written anywhere. See the file comment for the order of the writes.
 */
export async function migrate(o: MigrateOptions, deps: MigrateDeps, log: (s: string) => void = console.log): Promise<number> {
  if (o.printRule) return printRule(o, deps, log);
  const parameter = modeParameterName(o.etap, o.firma);
  if (parameter === null) {
    log(`Niepoprawna firma "${o.firma}" albo etap "${o.etap}".`);
    return 1;
  }
  log(`Przeniesienie zadań firmy "${o.firma}" do CDC: ${o.apply ? 'ZASTOSOWANIE' : 'PODGLĄD (nic nie jest zapisywane; dodaj --zastosuj)'}`);

  const problem = flagProblem(await deps.readFlag(parameter), deps.now());
  if (problem && o.apply) {
    log(`Odmowa: ${problem}. Ustaw tryb skryptem ustaw-tryb i poczekaj 60 s.`);
    return 1;
  }
  if (problem) log(`Uwaga: ${problem} (z --zastosuj byłaby odmowa).`);

  const [tasks, people, schedules] = await Promise.all([deps.readTasks(o.firma), deps.readPeople(o.firma), deps.listEscalations()]);
  const deadlines = new Map(schedules.flatMap((s) => (s.at ? [[s.taskId, s.at] as [string, string]] : [])));
  const built = buildImport(tasks, subMap(people), deadlines);
  if (reportMissing(built.missing, log)) return 1;

  log(`Zadań w ZAD: ${tasks.length}, do importu: ${built.tasks.length}, pominięte (usuniete): ${tasks.length - built.tasks.length}.`);
  log(`Harmonogramy eskalacji do usunięcia: ${schedules.length}.`);
  if (!o.apply) {
    log('Odwołania cognifly:<id> -> cdc:<id> i zamknięcie starych prac wykonam po imporcie.');
    return 0;
  }
  return execute(o, deps, built.tasks, schedules, log);
}

/**
 * Runs the writes: import, schedules, work references.
 *
 * Call: `await execute(options, deps, tasks, schedules, log)`.
 * Expects: the checks of `migrate` passed.
 * Output: the exit code (1 when any task is `invalid` in CDC or any later
 * step failed; the steps for the other tasks still run).
 */
async function execute(
  o: MigrateOptions, deps: MigrateDeps, tasks: ImportTask[], schedules: EscalationSchedule[], log: (s: string) => void,
): Promise<number> {
  let failed = false;
  const inCdc: string[] = [];
  for (let i = 0; i < tasks.length; i += IMPORT_BATCH) {
    const r = await deps.importTasks(o.firma, tasks.slice(i, i + IMPORT_BATCH));
    inCdc.push(...r.imported, ...r.skipped.filter((s) => s.reason === 'exists').map((s) => s.id));
    for (const s of r.skipped) {
      if (s.reason === 'exists') continue;
      failed = true;
      log(`Import odrzucony: ${s.id} (${s.reason}${s.field ? `, pole ${s.field}` : ''})`);
    }
    log(`Import: ${r.imported.length} nowych, ${r.skipped.filter((s) => s.reason === 'exists').length} już było w CDC.`);
  }

  for (const s of schedules) {
    try {
      await deps.deleteEscalation(s.name);
    } catch (e) {
      failed = true;
      log(`Harmonogram ${s.name}: nie usunięto (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  log(`Harmonogramy eskalacji: przetworzono ${schedules.length}.`);

  for (const id of inCdc) {
    try {
      const moved = await moveWork(deps.work, o.firma, id);
      if (moved > 0) log(`Praca ${id}: przepisano ${moved} odwołań, stara praca zamknięta.`);
    } catch (e) {
      failed = true;
      log(`Praca ${id}: błąd (${e instanceof Error ? e.message : String(e)}); uruchom skrypt ponownie.`);
    }
  }
  log(failed ? 'Zakończono z błędami (kod 1).' : 'Gotowe.');
  return failed ? 1 : 0;
}

/**
 * Builds the real dependencies.
 *
 * Call: `await realMigrateDeps(options)`.
 * Expects: the operator's AWS credentials in the environment and, for
 * `--zastosuj`, both `/int` addresses.
 * Output: dependencies bound to the company in `options`.
 */
async function realMigrateDeps(o: MigrateOptions): Promise<MigrateDeps> {
  if (o.apply && !(o.cdcIntUrl.startsWith('https://') && o.heartwoodIntUrl.startsWith('https://'))) {
    throw new Error('--zastosuj wymaga adresów https: --cdc-int-url (CDC_INT_URL) i --heartwood-int-url (HEARTWOOD_INT_URL).');
  }
  // Dynamic imports: server modules read env (table, region) lazily.
  const { wszystkieZadania } = await import('../../serwer/src/dane/kolejka.js');
  const { rejestrOsob } = await import('../../serwer/src/dane/konfiguracja.js');
  const { intClient, signedFetch } = await import('../../serwer/src/heartwood/klient.js');
  const { GetParameterCommand, SSMClient } = await import('@aws-sdk/client-ssm');
  const sch = await import('@aws-sdk/client-scheduler');
  const ssm = new SSMClient({ region: o.region });
  const scheduler = new sch.SchedulerClient({ region: o.region });
  const prefix = `cognifly-${o.etap}-esk-`;
  const send = signedFetch({ region: o.region });

  return {
    readFlag: async (name) => {
      try {
        const r = await ssm.send(new GetParameterCommand({ Name: name }));
        const v = r.Parameter?.Value;
        return { value: v === 'stare' || v === 'przerwa' || v === 'cdc' ? v : null, modifiedAt: r.Parameter?.LastModifiedDate ?? null };
      } catch (e) {
        if (e instanceof Error && e.name === 'ParameterNotFound') return { value: null, modifiedAt: null };
        throw e;
      }
    },
    readTasks: wszystkieZadania,
    readPeople: rejestrOsob,
    listEscalations: async () => {
      const out: EscalationSchedule[] = [];
      let token: string | undefined;
      do {
        const page = await scheduler.send(new sch.ListSchedulesCommand({ GroupName: o.scheduleGroup, NamePrefix: prefix, NextToken: token }));
        for (const s of page.Schedules ?? []) {
          if (!s.Name) continue;
          const one = await scheduler.send(new sch.GetScheduleCommand({ Name: s.Name, GroupName: o.scheduleGroup }));
          out.push({ name: s.Name, taskId: s.Name.slice(prefix.length), at: scheduleTime(one.ScheduleExpression) });
        }
        token = page.NextToken;
      } while (token);
      return out;
    },
    deleteEscalation: async (name) => {
      try {
        await scheduler.send(new sch.DeleteScheduleCommand({ Name: name, GroupName: o.scheduleGroup }));
      } catch (e) {
        if (!(e instanceof sch.ResourceNotFoundException)) throw e;
      }
    },
    importTasks: async (firma, tasks) => {
      const base = o.cdcIntUrl.replace(/\/+$/, '');
      if (!base.startsWith('https://')) throw new Error('Brak adresu CDC /int (https): --cdc-int-url albo CDC_INT_URL.');
      const res = await send('POST', `${base}/int/orgs/${encodeURIComponent(firma)}/tasks/import`, JSON.stringify({ tasks }));
      if (!res.ok) throw new Error(`Import: HTTP ${res.status}`);
      return (await res.json()) as ImportResult;
    },
    work: intClient({ url: o.heartwoodIntUrl, region: o.region }),
    now: () => new Date(),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  (async () => {
    const o = readMigrateOptions(process.argv.slice(2), process.env);
    process.exitCode = await migrate(o, await realMigrateDeps(o));
  })().catch((e) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  });
}
