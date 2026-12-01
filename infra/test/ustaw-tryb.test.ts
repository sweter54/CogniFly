import { describe, expect, test, vi } from 'vitest';
import { BRAK, type GateResult } from '../skrypty/bramka-n1.js';
import type { TaskMode } from '../../serwer/src/cdc/mode.js';
import { readModeOptions, setMode, type ModeDeps, type ModeOptions } from '../skrypty/ustaw-tryb.js';

const OK: GateResult = { ok: true, brak: [], ostrzezenia: [] };
const FAIL: GateResult = { ok: false, brak: [BRAK.kontrakt, BRAK.kanaly], ostrzezenia: [] };

const opts = (o: Partial<ModeOptions> = {}): ModeOptions => ({
  firma: 'pilot', tryb: 'przerwa', etap: 'test', apply: true, force: false, cdcUrl: '', cdcIntUrl: '', region: 'eu-central-1', ...o,
});
const fakes = (gate: GateResult = OK, current: TaskMode = 'przerwa') => {
  const deps = { gate: vi.fn(async () => gate), readMode: vi.fn(async () => current), writeParameter: vi.fn(async () => {}) } satisfies ModeDeps;
  const lines: string[] = [];
  return { deps, lines, log: (s: string) => lines.push(s) };
};

describe('setMode', () => {
  test('set_mode_przerwa_refused_when_gate_fails_and_flag_untouched', async () => {
    const f = fakes(FAIL);
    expect(await setMode(opts({ tryb: 'przerwa' }), f.deps, f.log)).toBe(1);
    expect(f.deps.writeParameter).not.toHaveBeenCalled();
    expect(f.lines.join('\n')).toContain(BRAK.kontrakt);
    expect(f.lines.join('\n')).toContain(BRAK.kanaly);
  });

  test('set_mode_cdc_refused_when_gate_fails', async () => {
    const f = fakes(FAIL);
    expect(await setMode(opts({ tryb: 'cdc' }), f.deps, f.log)).toBe(1);
    expect(f.deps.writeParameter).not.toHaveBeenCalled();
  });

  test('set_mode_stare_needs_no_gate', async () => {
    const f = fakes(FAIL);
    expect(await setMode(opts({ tryb: 'stare' }), f.deps, f.log)).toBe(0);
    expect(f.deps.gate).not.toHaveBeenCalled();
    expect(f.deps.writeParameter).toHaveBeenCalledWith('/cognifly/test/zadania-w-cdc/pilot', 'stare');
  });

  test('set_mode_dry_run_writes_nothing', async () => {
    for (const tryb of ['stare', 'przerwa', 'cdc'] as const) {
      const f = fakes(OK);
      expect(await setMode(opts({ tryb, apply: false }), f.deps, f.log)).toBe(0);
      expect(f.deps.writeParameter).not.toHaveBeenCalled();
    }
  });

  test('set_mode_is_per_firma_and_writes_only_that_parameter', async () => {
    const f = fakes(OK);
    expect(await setMode(opts({ firma: 'pilot', tryb: 'cdc' }), f.deps, f.log)).toBe(0);
    expect(f.deps.gate).toHaveBeenCalledWith('pilot');
    expect(f.deps.writeParameter).toHaveBeenCalledTimes(1);
    expect(f.deps.writeParameter).toHaveBeenCalledWith('/cognifly/test/zadania-w-cdc/pilot', 'cdc');
  });

  test('ustaw_tryb_is_per_firma_and_writes_only_that_parameter', async () => {
    const f = fakes(OK);
    expect(await setMode(opts({ firma: 'inna', tryb: 'przerwa' }), f.deps, f.log)).toBe(0);
    expect(f.deps.writeParameter).toHaveBeenCalledWith('/cognifly/test/zadania-w-cdc/inna', 'przerwa');
    const bad = fakes(OK);
    expect(await setMode(opts({ firma: '../pilot' }), bad.deps, bad.log)).toBe(1);
    expect(bad.deps.gate).not.toHaveBeenCalled();
    expect(bad.deps.writeParameter).not.toHaveBeenCalled();
  });

  test('gate_warnings_are_printed_and_do_not_block', async () => {
    const f = fakes({ ok: true, brak: [], ostrzezenia: ['brak me/context'] });
    expect(await setMode(opts({ tryb: 'cdc' }), f.deps, f.log)).toBe(0);
    expect(f.lines.join('\n')).toContain('brak me/context');
  });
});

describe('entering cdc needs the current mode przerwa', () => {
  test('set_mode_cdc_refused_from_stare_or_cdc_and_flag_untouched', async () => {
    for (const current of ['stare', 'cdc'] as const) {
      const f = fakes(OK, current);
      expect(await setMode(opts({ tryb: 'cdc' }), f.deps, f.log)).toBe(1);
      expect(f.deps.writeParameter).not.toHaveBeenCalled();
      expect(f.lines.join('\n')).toContain(`obecny tryb to "${current}"`);
    }
  });

  test('set_mode_cdc_from_stare_with_wymus_is_allowed_and_loud_also_in_dry_run', async () => {
    const dry = fakes(OK, 'stare');
    expect(await setMode(opts({ tryb: 'cdc', force: true, apply: false }), dry.deps, dry.log)).toBe(0);
    expect(dry.lines.join('\n')).toContain('UWAGA --WYMUS');
    expect(dry.deps.writeParameter).not.toHaveBeenCalled();
    const f = fakes(OK, 'stare');
    expect(await setMode(opts({ tryb: 'cdc', force: true }), f.deps, f.log)).toBe(0);
    expect(f.deps.writeParameter).toHaveBeenCalledWith('/cognifly/test/zadania-w-cdc/pilot', 'cdc');
  });

  test('wymus_does_not_bypass_the_gate', async () => {
    const f = fakes(FAIL, 'stare');
    expect(await setMode(opts({ tryb: 'cdc', force: true }), f.deps, f.log)).toBe(1);
    expect(f.deps.writeParameter).not.toHaveBeenCalled();
  });

  test('przerwa_and_stare_do_not_read_the_current_mode', async () => {
    const f = fakes(OK, 'cdc');
    await setMode(opts({ tryb: 'przerwa' }), f.deps, f.log);
    await setMode(opts({ tryb: 'stare' }), f.deps, f.log);
    expect(f.deps.readMode).not.toHaveBeenCalled();
  });
});

describe('readModeOptions', () => {
  test('defaults_to_a_preview_and_checks_the_mode', () => {
    expect(readModeOptions(['--firma', 'pilot', '--tryb', 'cdc'], {})).toMatchObject({ apply: false, etap: 'test', tryb: 'cdc' });
    expect(readModeOptions(['--firma', 'pilot', '--tryb', 'cdc', '--zastosuj'], { COGNIFLY_ETAP: 'test' })).toMatchObject({ apply: true, etap: 'test', force: false });
    expect(readModeOptions(['--firma', 'pilot', '--tryb', 'cdc', '--wymus'], {}).force).toBe(true);
    expect(() => readModeOptions(['--firma', 'pilot', '--tryb', 'cdc', '--etap', 'prod'], {})).toThrow(/Nieznany etap/);
    expect(() => readModeOptions(['--firma', 'pilot', '--tryb', 'nowy'], {})).toThrow(/--tryb/);
    expect(() => readModeOptions(['--tryb', 'cdc'], {})).toThrow(/--firma/);
  });
});
