import { describe, expect, it } from 'vitest';
import { CHROME, clampPanes, DEFAULT_PANES, DETAIL_MIN, layoutMode, LIST_MIN, parseLayout, serializeLayout, SIDE_RANGE, sideCompact } from '../src/logic/layout.js';

describe('layoutMode', () => {
  it('switches_at_900_and_640', () => {
    expect(layoutMode(1400)).toBe('three');
    expect(layoutMode(900)).toBe('three');
    expect(layoutMode(899)).toBe('two');
    expect(layoutMode(640)).toBe('two');
    expect(layoutMode(639)).toBe('one');
    expect(layoutMode(420)).toBe('one');
  });

  it('zero_negative_and_nan_widths_are_one_panel', () => {
    expect(layoutMode(0)).toBe('one');
    expect(layoutMode(-5)).toBe('one');
    expect(layoutMode(Number.NaN)).toBe('one');
  });
});

describe('clampPanes', () => {
  it('keeps_values_that_fit', () => {
    expect(clampPanes({ side: 220, list: 320 }, 1200)).toEqual({ side: 220, list: 320 });
  });

  it('forces_side_into_its_range', () => {
    expect(clampPanes({ side: 100, list: 320 }, 1200).side).toBe(SIDE_RANGE.min);
    expect(clampPanes({ side: 500, list: 320 }, 1200).side).toBe(SIDE_RANGE.max);
  });

  it('raises_a_too_narrow_list_to_its_minimum', () => {
    expect(clampPanes({ side: 220, list: 50 }, 1200).list).toBe(LIST_MIN);
  });

  it('leaves_room_for_the_detail_pane_in_a_small_window', () => {
    const p = clampPanes({ side: 240, list: 900 }, 900);
    expect(p.side + p.list + DETAIL_MIN + CHROME).toBeLessThanOrEqual(900);
    expect(p.list).toBeGreaterThanOrEqual(LIST_MIN);
  });

  it('the_default_panes_fit_a_900_px_window_without_a_sideways_scrollbar', () => {
    const p = clampPanes(DEFAULT_PANES, 900);
    expect(p.side + p.list + DETAIL_MIN + CHROME).toBeLessThanOrEqual(900);
  });
});

describe('parseLayout', () => {
  it('missing_or_broken_storage_gives_the_defaults', () => {
    for (const raw of [null, '', '{not json', '[]', 'null', '"x"', '{"side":"x","list":null}', '{"side":1}']) {
      expect(parseLayout(raw)).toEqual(DEFAULT_PANES);
    }
  });

  it('never_returns_nan_or_infinity', () => {
    for (const raw of ['{"side":1e999,"list":5}', '{"side":-1,"list":-1}']) {
      const p = parseLayout(raw);
      expect(Number.isFinite(p.side) && Number.isFinite(p.list)).toBe(true);
    }
  });

  it('round_trips_a_valid_layout', () => {
    expect(parseLayout(serializeLayout({ side: 230, list: 300 }))).toEqual({ side: 230, list: 300 });
    expect(serializeLayout({ side: 230, list: 300 })).toBe('{"side":230,"list":300}');
  });
});

describe('sideCompact', () => {
  it('uses the icon sidebar below 1100 px, including the default 900 px window', () => {
    expect(sideCompact(900)).toBe(true);
    expect(sideCompact(1099)).toBe(true);
    expect(sideCompact(1100)).toBe(false);
    expect(sideCompact(1440)).toBe(false);
  });

  it('treats a broken width as small (icons, never an overflowing sidebar)', () => {
    expect(sideCompact(Number.NaN)).toBe(true);
    expect(sideCompact(0)).toBe(true);
    expect(sideCompact(-5)).toBe(true);
  });
});
