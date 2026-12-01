import { describe, expect, it } from 'vitest';
import { autosaveText, parseAutosave, parseThreads, savedStateLabels, shortDateTime } from '../src/logic/work-context.js';

const T1 = 'zad_000000000001';
const T2 = 'zad_000000000002';
const S1 = 'local_1fb5034c-8723-4c40-85c5-981eca105464';

describe('parseThreads', () => {
  it('reads_threads_from_local_file', () => {
    const raw = JSON.stringify({ pilot: { [T1]: { sesja: S1, czas: '2026-12-01T10:00:00Z' }, [T2]: { sesja: 'zle' } }, acme: { [T2]: { sesja: S1 } } });
    expect(parseThreads(raw, 'pilot')).toEqual({ [T1]: S1 });
    expect(parseThreads(raw, 'acme')).toEqual({ [T2]: S1 });
    expect(parseThreads(raw, 'inna')).toEqual({});
  });

  it('any parse error or odd shape gives an empty map', () => {
    for (const raw of ['', '{', 'null', '[]', '"x"', JSON.stringify({ pilot: [] }), JSON.stringify({ pilot: { 'zad_x/../': { sesja: S1 } } })]) {
      expect(parseThreads(raw, 'pilot')).toEqual({});
    }
  });

  it('accepts the plain session id of the first file shape', () => {
    expect(parseThreads(JSON.stringify({ pilot: { [T1]: S1 } }), 'pilot')).toEqual({ [T1]: S1 });
  });
});

describe('autosave indicator', () => {
  const at = new Date(2026, 11, 5, 9, 7).toISOString();

  it('autozapis_indicator_follows_settings_and_state_file_incl_last_error', () => {
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: false, lastSuccess: at })))).toBeNull();
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true })))).toBe('Autozapis włączony');
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true, lastSuccess: at })))).toBe('Autozapis włączony, ostatni zapis: 5.12 09:07');
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true, lastSuccess: at, lastError: 'ZA_DUZO' }))))
      .toBe('Autozapis włączony, ostatni zapis: 5.12 09:07, ostatni błąd: Masz zapisanych za dużo kontekstów. Usuń któryś i spróbuj ponownie.');
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true, lastError: '<b>403</b>\nx' })))).toBe('Autozapis włączony, ostatni błąd: <b>403</b> x');
  });

  it('a broken status file means autosave is off', () => {
    for (const raw of ['', '{', 'null', JSON.stringify({ enabled: 'tak' })]) expect(autosaveText(parseAutosave(raw))).toBeNull();
  });
});

describe('saved state labels', () => {
  it('saved_state_label_shows_date_and_machine_from_cdc_context_list', () => {
    const old = new Date(2026, 11, 4, 18, 30).toISOString();
    const recent = new Date(2026, 11, 5, 9, 7).toISOString();
    const labels = savedStateLabels([
      { zadanie: T1, slot: 'package', zapisano: old, maszyna: 'MacBook Ani' },
      { zadanie: T1, slot: 'snapshot', zapisano: recent, maszyna: 'iMac\nbiuro' },
      { zadanie: T2, slot: 'package', zapisano: 'zle', maszyna: 'x' },
    ]);
    expect(labels).toEqual({ [T1]: 'Zapisany stan pracy: 5.12 09:07, iMac biuro' });
  });

  it('no_context_routes_in_cdc_means_no_label_and_no_error', () => {
    expect(savedStateLabels([])).toEqual({});
  });

  it('shortDateTime pads the time', () => {
    expect(shortDateTime(new Date(2026, 0, 9, 8, 5).toISOString())).toBe('9.1 08:05');
    expect(shortDateTime('x')).toBe('');
  });
});
