import { describe, expect, it } from 'vitest';
import { autosaveFailed, autosaveText, parseAutosave, parseThreads, savedStateLabels, savedWorkRows, shortDateTime, workRows } from '../src/logic/work-context.js';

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
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true })))).toBe('Stan pracy zapisuje się sam');
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true, lastSuccess: at })))).toBe('Stan pracy zapisuje się sam, ostatni zapis: 5.12 09:07');
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true, lastSuccess: at, lastError: 'ZA_DUZO' }))))
      .toBe('Stan pracy zapisuje się sam, ostatni zapis: 5.12 09:07, ostatni błąd: Masz zapisanych za dużo kontekstów. Usuń któryś i spróbuj ponownie.');
    expect(autosaveText(parseAutosave(JSON.stringify({ enabled: true, lastError: '<b>403</b>\nx' })))).toBe('Stan pracy zapisuje się sam, ostatni błąd: <b>403</b> x');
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

describe('savedWorkRows', () => {
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();

  it('one_row_per_task_with_its_newest_save_and_newest_first', () => {
    const rows = savedWorkRows([
      { zadanie: T1, slot: 'package', zapisano: at(4, 18, 30), maszyna: 'MacBook Ani' },
      { zadanie: T1, slot: 'snapshot', zapisano: at(5, 9, 7), maszyna: 'iMac\nbiuro' },
      { zadanie: T2, slot: 'package', zapisano: at(5, 10, 0), maszyna: 'Mac mini' },
    ]);
    expect(rows).toEqual([
      { taskId: T2, at: at(5, 10, 0), when: '5.12 10:00', machine: 'Mac mini' },
      { taskId: T1, at: at(5, 9, 7), when: '5.12 09:07', machine: 'iMac biuro' },
    ]);
  });

  it('entries_with_a_bad_task_id_or_time_are_dropped_and_nothing_gives_nothing', () => {
    expect(savedWorkRows([{ zadanie: 'x/../', slot: 'package', zapisano: at(5, 9, 0), maszyna: 'a' }, { zadanie: T1, slot: 'package', zapisano: 'zle', maszyna: 'b' }])).toEqual([]);
    expect(savedWorkRows([])).toEqual([]);
  });

  it('the_machine_name_is_one_short_line', () => {
    const [row] = savedWorkRows([{ zadanie: T1, slot: 'package', zapisano: at(5, 9, 0), maszyna: `${'x'.repeat(100)}\n<b>` }]);
    expect(row!.machine.length).toBeLessThanOrEqual(60);
    expect(row!.machine).not.toContain('\n');
  });

  it('the_labels_are_made_from_the_same_rows', () => {
    expect(savedStateLabels([{ zadanie: T1, slot: 'package', zapisano: at(5, 9, 7), maszyna: 'iMac' }])).toEqual({ [T1]: 'Zapisany stan pracy: 5.12 09:07, iMac' });
  });
});

describe('workRows', () => {
  const saved = [{ taskId: T1, at: 'x', when: '5.12 09:07', machine: 'iMac' }, { taskId: T2, at: 'y', when: '4.12 17:40', machine: 'Mac mini' }];
  const task = (id: string, title: string) => ({ id, org: 'pilot', title, description: '', state: 'w_trakcie', version: 1, candidates: [], createdAt: '', updatedAt: '' }) as never;

  it('each_row_gets_the_task_title_and_a_line_with_time_and_machine', () => {
    expect(workRows(saved, [task(T1, 'Przygotować ofertę')])).toEqual([
      { taskId: T1, title: 'Przygotować ofertę', text: '5.12 09:07 · iMac' },
      { taskId: T2, title: 'Zadanie spoza listy', text: '4.12 17:40 · Mac mini' },
    ]);
  });
});

describe('autosaveFailed', () => {
  it('is_true_only_for_an_enabled_autosave_whose_last_try_failed', () => {
    expect(autosaveFailed(parseAutosave(JSON.stringify({ enabled: true, lastError: 'ZA_DUZO' })))).toBe(true);
    expect(autosaveFailed(parseAutosave(JSON.stringify({ enabled: true, lastSuccess: '2026-12-05T08:07:00Z' })))).toBe(false);
    expect(autosaveFailed(parseAutosave(JSON.stringify({ enabled: false, lastError: 'x' })))).toBe(false);
  });
});
