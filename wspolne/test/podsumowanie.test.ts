import { describe, expect, test } from 'vitest';
import type { Task } from '../src/api.js';
import { classifyTasks, summaryLine } from '../src/podsumowanie.js';

const NOTE = { note: 'n', by: 'b', at: 't' };

/** A minimal valid v2 task. */
function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id, org: 'pilot', title: 'T', description: '', state: 'wolne', version: 1,
    candidates: [], createdAt: 't', updatedAt: 't', ...over,
  };
}

const ids = (list: Task[]): string[] => list.map((t) => t.id);

describe('classifyTasks', () => {
  test('summary_line_names_the_fix_it_group', () => {
    expect(summaryLine({ doWziecia: 0, doAkceptacji: 0, zwrocone: 0, alarmy: 0, nieprzeczytane: 0, doPoprawy: 2 })).toBe('CogniFly: 2 do poprawy');
  });

  test('classify_counts_each_group_for_sub', () => {
    const tasks = [
      task('take', { candidates: ['me', 'x'] }),
      task('foreign', { candidates: ['x'] }),
      task('nobody'),
      task('accept', { state: 'do_akceptacji', acceptorSub: 'me', ownerSub: 'x' }),
      task('accept-other', { state: 'do_akceptacji', acceptorSub: 'x' }),
      task('returned', { returned: NOTE, requester: 'me', candidates: ['x'] }),
      task('returned-other', { returned: NOTE, requester: 'x' }),
      task('alarm', { alarm: { kind: 'termin', at: 't' }, state: 'w_trakcie', ownerSub: 'me' }),
      task('alarm-foreign', { alarm: { kind: 'termin', at: 't' }, state: 'w_trakcie', ownerSub: 'x', requester: 'x' }),
      task('alarm-done', { alarm: { kind: 'termin', at: 't' }, state: 'zrobione' }),
      task('fix', { state: 'w_trakcie', ownerSub: 'me', review: NOTE }),
      task('fix-other', { state: 'w_trakcie', ownerSub: 'x', review: NOTE }),
      task('working', { state: 'w_trakcie', ownerSub: 'me' }),
    ];
    const out = classifyTasks(tasks, 'me');
    expect(ids(out.doWziecia)).toEqual(['take', 'nobody', 'returned-other']); // nobody named: anyone may take it
    expect(ids(out.doAkceptacji)).toEqual(['accept']);
    expect(ids(out.zwrocone)).toEqual(['returned']);
    expect(ids(out.alarmy)).toEqual(['alarm']); // only where the person is owner, requester or acceptor
    expect(ids(out.doPoprawy)).toEqual(['fix']);
  });

  test('classify_task_may_belong_to_several_groups', () => {
    const t = task('both', { candidates: ['me'], requester: 'me', returned: NOTE, alarm: { kind: 'nikt_nie_wzial', at: 't' } });
    const out = classifyTasks([t], 'me');
    expect(ids(out.doWziecia)).toEqual(['both']);
    expect(ids(out.zwrocone)).toEqual(['both']);
    expect(ids(out.alarmy)).toEqual(['both']);
  });

  test('classify_empty_list_and_empty_sub_give_empty_groups', () => {
    const empty = { doWziecia: [], doAkceptacji: [], zwrocone: [], alarmy: [], doPoprawy: [] };
    expect(classifyTasks([], 'me')).toEqual(empty);
    expect(classifyTasks([task('a', { candidates: [''], requester: '', returned: NOTE })], '')).toEqual(empty);
  });
});

describe('summaryLine', () => {
  const zero = { doWziecia: 0, doAkceptacji: 0, zwrocone: 0, alarmy: 0, nieprzeczytane: 0 };

  test('summary_line_skips_zeros_and_has_no_task_text', () => {
    expect(summaryLine({ ...zero, doAkceptacji: 2, zwrocone: 1, alarmy: 1, nieprzeczytane: 3 })).toBe(
      'CogniFly: 2 do akceptacji, 1 zwrócone, 1 alarm, 3 nieprzeczytane',
    );
    expect(summaryLine({ ...zero, doWziecia: 4 })).toBe('CogniFly: 4 do wzięcia');
  });

  test('summary_line_pluralizes_alarms_in_polish', () => {
    expect(summaryLine({ ...zero, alarmy: 2 })).toBe('CogniFly: 2 alarmy');
    expect(summaryLine({ ...zero, alarmy: 5 })).toBe('CogniFly: 5 alarmów');
    expect(summaryLine({ ...zero, alarmy: 12 })).toBe('CogniFly: 12 alarmów');
    expect(summaryLine({ ...zero, alarmy: 22 })).toBe('CogniFly: 22 alarmy');
  });

  test('summary_line_empty_when_all_zero', () => {
    expect(summaryLine(zero)).toBe('');
  });

  test('summary_line_fits_160', () => {
    const big = { doWziecia: 10 ** 12, doAkceptacji: 10 ** 12, zwrocone: 10 ** 12, alarmy: 10 ** 12, nieprzeczytane: 10 ** 12 };
    const line = summaryLine(big);
    expect(line.length).toBeLessThanOrEqual(160);
    expect(line.startsWith('CogniFly: ')).toBe(true);
    expect(summaryLine({ ...zero, alarmy: Number.NaN, doWziecia: -3, zwrocone: Number.POSITIVE_INFINITY })).toBe('');
  });
});
