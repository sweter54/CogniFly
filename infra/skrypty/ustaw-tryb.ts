/**
 * Sets the task mode of ONE company: the only way to change the flag.
 *
 * The flag is the SSM parameter `/cognifly/<etap>/zadania-w-cdc/<firma>`
 * (`stare|przerwa|cdc`, a missing parameter means `stare`). Entering
 * `przerwa` or `cdc` needs the N1 gate (`checkGate`); `stare` (rollback)
 * needs none. Entering `cdc` also needs the CURRENT mode to be `przerwa`
 * (otherwise the import of step 4 would be skipped); `--wymus` overrides it
 * and says so loudly. When the gate is not met the script prints the unmet items,
 * exits with code 1 and leaves the parameter untouched.
 *
 * DRY RUN BY DEFAULT: without `--zastosuj` it only reads CDC (gate) and
 * prints what it would do. Run it with your own operator role, never from
 * Lambda.
 *
 *   --firma <id>      company id (required)
 *   --tryb <t>        `stare`, `przerwa` or `cdc` (required)
 *   --etap <e>        stage; only `test` exists (default `COGNIFLY_ETAP` or `test`)
 *   --cdc-url <url>   CDC address for `/health` (or `CDC_URL`)
 *   --cdc-int-url <u> CDC `/int` address (or `CDC_INT_URL`)
 *   --region <r>      SigV4 region (default eu-central-1)
 *   --wymus           allow `cdc` although the current mode is not `przerwa`
 *   --zastosuj        really write the parameter
 *
 * Run: npx tsx infra/skrypty/ustaw-tryb.ts --firma pilot --tryb przerwa [--zastosuj]
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { modeParameterName, type TaskMode } from '../../serwer/src/cdc/mode.js';
import { checkGate, gateDeps, type GateResult } from './bramka-n1.js';
import { knownStage } from './etap.js';

/** The modes a company can be set to. */
export const MODES: readonly TaskMode[] = ['stare', 'przerwa', 'cdc'];

/** Parsed command line. */
export interface ModeOptions {
  firma: string; tryb: TaskMode; etap: string; apply: boolean; force: boolean;
  cdcUrl: string; cdcIntUrl: string; region: string;
}

/** What the script needs from the outside (all injectable for tests). */
export interface ModeDeps {
  /** The N1 gate of the company. */
  gate(firma: string): Promise<GateResult>;
  /** The current mode of the company (`stare` when the parameter is missing). */
  readMode(parameter: string): Promise<TaskMode>;
  /** Writes (overwrites) one SSM parameter as a plain string. */
  writeParameter(name: string, value: string): Promise<void>;
}

/**
 * Parses the command line.
 *
 * Call: `readModeOptions(process.argv.slice(2), process.env)`.
 * Expects: `--firma` and `--tryb`.
 * Output: the options; throws a Polish error for a missing or bad value.
 */
export function readModeOptions(argv: string[], env: NodeJS.ProcessEnv): ModeOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      firma: { type: 'string' }, tryb: { type: 'string' }, etap: { type: 'string' },
      'cdc-url': { type: 'string' }, 'cdc-int-url': { type: 'string' }, region: { type: 'string' },
      zastosuj: { type: 'boolean', default: false }, wymus: { type: 'boolean', default: false },
    },
  });
  if (!values.firma) throw new Error('Brak wartości --firma.');
  const tryb = values.tryb as TaskMode | undefined;
  if (!tryb || !MODES.includes(tryb)) throw new Error('--tryb musi być jednym z: stare, przerwa, cdc.');
  return {
    firma: values.firma, tryb, apply: values.zastosuj === true, force: values.wymus === true,
    etap: knownStage(values.etap ?? env.COGNIFLY_ETAP ?? 'test'),
    cdcUrl: values['cdc-url'] ?? env.CDC_URL ?? '',
    cdcIntUrl: values['cdc-int-url'] ?? env.CDC_INT_URL ?? '',
    region: values.region ?? env.AWS_REGION ?? 'eu-central-1',
  };
}

/**
 * Sets (or previews) the mode of one company.
 *
 * Call: `await setMode(options, deps, log)`.
 * Expects: parsed options; `deps` are the real ones in `main`, fakes in tests.
 * Output: the exit code. 0 = done or previewed, 1 = gate not met or the
 * company id is not a safe parameter segment. The gate runs for `przerwa`
 * and `cdc` also in the preview (it only reads). Exactly one parameter,
 * the company's own, is written, and only with `apply`.
 */
export async function setMode(o: ModeOptions, deps: ModeDeps, log: (s: string) => void = console.log): Promise<number> {
  const name = modeParameterName(o.etap, o.firma);
  if (name === null) {
    log(`Niepoprawna firma "${o.firma}" albo etap "${o.etap}": nie ma takiego parametru.`);
    return 1;
  }
  log(`Tryb zadań firmy "${o.firma}" -> ${o.tryb}: ${o.apply ? 'ZASTOSOWANIE' : 'PODGLĄD (nic nie jest zapisywane; dodaj --zastosuj)'}`);

  if (o.tryb === 'cdc') {
    const current = await deps.readMode(name);
    if (current !== 'przerwa' && !o.force) {
      log(`Odmowa: obecny tryb to "${current}", do \`cdc\` wchodzi się z \`przerwa\` (po imporcie). Flaga nietknięta.`);
      return 1;
    }
    if (current !== 'przerwa') log(`UWAGA --WYMUS: obecny tryb to "${current}", pomijam wymóg \`przerwa\` przed \`cdc\`; import mógł się nie odbyć.`);
  }

  if (o.tryb !== 'stare') {
    const gate = await deps.gate(o.firma);
    for (const w of gate.ostrzezenia) log(`Ostrzeżenie: ${w}`);
    if (!gate.ok) {
      log('Bramka N1 niespełniona, flaga nietknięta. Brakuje:');
      for (const b of gate.brak) log(`- ${b}`);
      return 1;
    }
    log('Bramka N1 spełniona.');
  } else {
    log('Powrót do `stare`: bez bramki.');
  }

  if (!o.apply) {
    log(`Zapisałbym ${name} = ${o.tryb}.`);
    return 0;
  }
  await deps.writeParameter(name, o.tryb);
  log(`Zapisano ${name} = ${o.tryb}.`);
  return 0;
}

/**
 * Builds the real dependencies (CDC reads, SSM write).
 *
 * Call: `await realModeDeps(options)`.
 * Expects: AWS credentials of the operator in the environment.
 * Output: a gate bound to the CDC addresses and an SSM writer.
 */
async function realModeDeps(o: ModeOptions): Promise<ModeDeps> {
  const { GetParameterCommand, PutParameterCommand, SSMClient } = await import('@aws-sdk/client-ssm');
  const ssm = new SSMClient({ region: o.region });
  const cdc = gateDeps({ cdcUrl: o.cdcUrl, cdcIntUrl: o.cdcIntUrl, region: o.region });
  return {
    gate: (firma) => checkGate(firma, cdc),
    readMode: async (name) => {
      try {
        const v = (await ssm.send(new GetParameterCommand({ Name: name }))).Parameter?.Value;
        return v === 'przerwa' || v === 'cdc' ? v : 'stare';
      } catch (e) {
        if (e instanceof Error && e.name === 'ParameterNotFound') return 'stare';
        throw e;
      }
    },
    writeParameter: async (name, value) => {
      await ssm.send(new PutParameterCommand({ Name: name, Value: value, Type: 'String', Overwrite: true }));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  (async () => {
    const o = readModeOptions(process.argv.slice(2), process.env);
    process.exitCode = await setMode(o, await realModeDeps(o));
  })().catch((e) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  });
}
