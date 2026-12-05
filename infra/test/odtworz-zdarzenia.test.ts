import { describe, expect, test, vi } from 'vitest';
import type { Zdarzenie } from '@cognifly/wspolne';
import {
  pauseStart, readReplayOptions, replay, selectReplay, type FlagVersion, type HistEntry, type ReplayDeps, type ReplayOptions,
} from '../skrypty/odtworz-zdarzenia.js';

const at = (iso: string) => new Date(iso);
const ev = (id: string, czas: string): Zdarzenie => ({
  id, firma: 'pilot', zrodlo: 'github', typ: 'github.pr.opened', czas, podmiot: { repo: 'a/b' }, opis: id, wymagaPracy: false,
});
const opts = (o: Partial<ReplayOptions> = {}): ReplayOptions => ({
  firma: 'pilot', from: at('2026-12-01T09:00:00Z'), etap: 'test', bus: 'arn:bus', region: 'eu-central-1', apply: true, ...o,
});
const HISTORY: FlagVersion[] = [
  { value: 'stare', at: at('2026-11-01T00:00:00Z') },
  { value: 'przerwa', at: at('2026-12-01T10:00:00Z') },
  { value: 'cdc', at: at('2026-12-01T10:30:00Z') },
];

function fakes(entries: HistEntry[], history: FlagVersion[] = HISTORY) {
  const published: string[] = [];
  const deps = {
    flagHistory: vi.fn(async () => history),
    entries: vi.fn(async () => entries),
    publish: vi.fn<ReplayDeps['publish']>(async (z) => { published.push(z.id); }),
    markPublished: vi.fn<ReplayDeps['markPublished']>(async () => {}),
  } satisfies ReplayDeps;
  const lines: string[] = [];
  return { deps, published, lines, log: (s: string) => lines.push(s) };
}

describe('replay', () => {
  test('replay_publishes_unpublished_once_in_time_order', async () => {
    const f = fakes([
      { zdarzenie: ev('evt_c', '2026-12-01T10:20:00.000Z'), opublikowano: false },
      { zdarzenie: ev('evt_a', '2026-12-01T10:05:00.000Z'), opublikowano: false },
      { zdarzenie: ev('evt_b', '2026-12-01T10:10:00.000Z'), opublikowano: false },
    ]);
    expect(await replay(opts(), f.deps, f.log)).toBe(0);
    expect(f.published).toEqual(['evt_a', 'evt_b', 'evt_c']);
    expect(f.deps.markPublished).toHaveBeenCalledTimes(3);
    expect(f.deps.markPublished.mock.calls.map((c) => c[0].id)).toEqual(['evt_a', 'evt_b', 'evt_c']);
    // a second run reads no unpublished entries (they are marked), so nothing goes out again
    const again = fakes([]);
    expect(await replay(opts(), again.deps, again.log)).toBe(0);
    expect(again.deps.publish).not.toHaveBeenCalled();
  });

  test('replay_ignores_entries_without_the_flag_and_before_przerwa', async () => {
    const f = fakes([
      { zdarzenie: ev('evt_stare', '2026-12-01T10:05:00.000Z') },
      { zdarzenie: ev('evt_done', '2026-12-01T10:06:00.000Z'), opublikowano: true },
      { zdarzenie: ev('evt_przed', '2026-12-01T09:59:59.000Z'), opublikowano: false },
      { zdarzenie: ev('evt_ok', '2026-12-01T10:07:00.000Z'), opublikowano: false },
    ]);
    expect(await replay(opts({ from: at('2026-12-01T09:00:00Z') }), f.deps, f.log)).toBe(0);
    expect(f.published).toEqual(['evt_ok']);
    expect(f.deps.entries).toHaveBeenCalledWith('pilot', at('2026-12-01T10:00:00Z'));
  });

  test('od_later_than_przerwa_wins', async () => {
    const f = fakes([
      { zdarzenie: ev('evt_a', '2026-12-01T10:05:00.000Z'), opublikowano: false },
      { zdarzenie: ev('evt_b', '2026-12-01T10:15:00.000Z'), opublikowano: false },
    ]);
    expect(await replay(opts({ from: at('2026-12-01T10:10:00Z') }), f.deps, f.log)).toBe(0);
    expect(f.published).toEqual(['evt_b']);
  });

  test('dry_run_publishes_and_marks_nothing', async () => {
    const f = fakes([{ zdarzenie: ev('evt_a', '2026-12-01T10:05:00.000Z'), opublikowano: false }]);
    expect(await replay(opts({ apply: false }), f.deps, f.log)).toBe(0);
    expect(f.deps.publish).not.toHaveBeenCalled();
    expect(f.deps.markPublished).not.toHaveBeenCalled();
    expect(f.lines.join('\n')).toContain('evt_a');
  });

  test('a_failed_publish_stops_the_run_keeps_the_order_and_marks_nothing_more', async () => {
    const f = fakes([
      { zdarzenie: ev('evt_a', '2026-12-01T10:05:00.000Z'), opublikowano: false },
      { zdarzenie: ev('evt_b', '2026-12-01T10:06:00.000Z'), opublikowano: false },
      { zdarzenie: ev('evt_c', '2026-12-01T10:07:00.000Z'), opublikowano: false },
    ]);
    f.deps.publish.mockImplementation(async (z) => { if (z.id === 'evt_b') throw new Error('FailedEntryCount'); f.published.push(z.id); });
    expect(await replay(opts(), f.deps, f.log)).toBe(1);
    expect(f.published).toEqual(['evt_a']);
    expect(f.deps.markPublished).toHaveBeenCalledTimes(1);
  });

  test('refuses_unless_the_current_flag_is_cdc_also_in_dry_run', async () => {
    const entries: HistEntry[] = [{ zdarzenie: ev('evt_a', '2026-12-01T10:05:00.000Z'), opublikowano: false }];
    const rolledBack: FlagVersion[] = [...HISTORY, { value: 'stare', at: at('2026-12-01T11:00:00Z') }];
    for (const history of [rolledBack, HISTORY.slice(0, 2)]) {
      for (const apply of [true, false]) {
        const f = fakes(entries, history);
        expect(await replay(opts({ apply }), f.deps, f.log)).toBe(1);
        expect(f.deps.publish).not.toHaveBeenCalled();
        expect(f.deps.entries).not.toHaveBeenCalled();
        expect(f.lines.join('\n')).toContain('obecny tryb');
      }
    }
  });

  test('refuses_when_the_flag_was_never_przerwa', async () => {
    const f = fakes([{ zdarzenie: ev('evt_a', '2026-12-01T10:05:00.000Z'), opublikowano: false }], [{ value: 'cdc', at: at('2026-11-01T00:00:00Z') }]);
    expect(await replay(opts(), f.deps, f.log)).toBe(1);
    expect(f.deps.publish).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  test('pauseStart_is_the_start_of_the_latest_unbroken_przerwa_run', () => {
    expect(pauseStart(HISTORY)).toEqual(at('2026-12-01T10:00:00Z'));
    expect(pauseStart([...HISTORY].reverse())).toEqual(at('2026-12-01T10:00:00Z'));
    const retried: FlagVersion[] = [
      ...HISTORY, { value: 'stare', at: at('2026-12-02T08:00:00Z') },
      { value: 'przerwa', at: at('2026-12-03T08:00:00Z') }, { value: 'przerwa', at: at('2026-12-03T08:05:00Z') },
    ];
    expect(pauseStart(retried)).toEqual(at('2026-12-03T08:00:00Z'));
    expect(pauseStart([{ value: 'cdc', at: at('2026-12-01T00:00:00Z') }])).toBeNull();
  });

  test('selectReplay_needs_an_explicit_false', () => {
    const e = (opublikowano?: boolean): HistEntry => ({ zdarzenie: ev('evt_x', '2026-12-01T10:05:00.000Z'), ...(opublikowano === undefined ? {} : { opublikowano }) });
    expect(selectReplay([e(), e(true)], at('2026-12-01T00:00:00Z'))).toEqual([]);
    expect(selectReplay([e(false)], at('2026-12-01T00:00:00Z'))).toHaveLength(1);
  });

  test('readReplayOptions_needs_firma_and_an_iso_od', () => {
    expect(readReplayOptions(['--firma', 'pilot', '--od', '2026-12-01T10:00:00Z'], {})).toMatchObject({ apply: false, etap: 'test', bus: '' });
    expect(() => readReplayOptions(['--firma', 'pilot'], {})).toThrow(/--od/);
    expect(() => readReplayOptions(['--firma', 'pilot', '--od', 'wczoraj'], {})).toThrow(/--od/);
    expect(() => readReplayOptions(['--od', '2026-12-01T10:00:00Z'], {})).toThrow(/--firma/);
    expect(() => readReplayOptions(['--firma', 'pilot', '--od', '2026-12-01T10:00:00Z', '--etap', 'prod'], {})).toThrow(/Nieznany etap/);
  });
});
