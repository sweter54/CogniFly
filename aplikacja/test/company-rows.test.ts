import { describe, expect, it } from 'vitest';
import { companyRows, type Licence } from '../src/logic/company-rows.js';
import type { Membership } from '../src/logic/api.js';

const m = (firma: string, tryb: Membership['tryb']): Membership => ({ firma, osoba: `${firma}-osoba`, tryb });
const ACTIVE: Licence = { state: 'active' };

describe('companyRows', () => {
  it('ready_needs_active_licence_and_cdc_mode', () => {
    const rows = companyRows(
      [m('a', 'cdc'), m('b', 'cdc'), m('c', 'stare'), m('d', 'przerwa')], 'a',
      { a: ACTIVE, b: { state: 'inactive', reason: 'NO_LICENCE' }, c: ACTIVE, d: ACTIVE }, 'ok',
    );
    expect(rows.map((r) => [r.firma, r.ready])).toEqual([['a', true], ['b', false], ['c', false], ['d', false]]);
  });

  it('reason_is_licence_first_then_mode', () => {
    const rows = companyRows(
      [m('a', 'stare'), m('b', 'stare'), m('c', 'przerwa'), m('d', 'cdc')], 'd',
      { a: { state: 'inactive', reason: 'NO_LICENCE' }, b: ACTIVE, c: ACTIVE, d: ACTIVE }, 'ok',
    );
    const reason = (f: string): string => rows.find((r) => r.firma === f)!.reason;
    expect(reason('a')).toBe('firma nie ma licencji na CogniFly.');
    expect(reason('b')).toBe('zadania tej firmy jeszcze nie przeszły do CDC');
    expect(reason('c')).toBe('przełączanie zadań w toku');
    expect(reason('d')).toBe('');
  });

  it('missing_licence_is_pending_with_sprawdzam_reason', () => {
    const [row] = companyRows([m('a', 'cdc')], 'b', {}, '');
    expect(row).toMatchObject({ ready: false, reason: 'sprawdzam…' });
    expect(companyRows([m('a', 'cdc')], 'b', { a: { state: 'pending' } }, '')[0]!.reason).toBe('sprawdzam…');
  });

  it('unchecked_reason_is_nie_sprawdzono', () => {
    expect(companyRows([m('a', 'cdc')], 'b', { a: { state: 'unchecked' } }, '')[0]).toMatchObject({ ready: false, reason: 'nie sprawdzono' });
  });

  it('only_the_active_row_has_a_link', () => {
    const rows = companyRows([m('a', 'cdc'), m('b', 'cdc')], 'b', { a: ACTIVE, b: ACTIVE }, 'brak');
    expect(rows.map((r) => [r.firma, r.active, r.link])).toEqual([['a', false, ''], ['b', true, 'brak']]);
  });

  it('rows_are_sorted_by_company_name', () => {
    expect(companyRows([m('pilot', 'cdc'), m('pilot-bearly', 'cdc'), m('acme', 'cdc')], 'pilot', {}, '').map((r) => r.firma))
      .toEqual(['acme', 'pilot', 'pilot-bearly']);
  });

  it('no_ready_company_gives_all_rows_not_ready', () => {
    const rows = companyRows([m('a', 'stare'), m('b', 'przerwa')], 'a', { a: ACTIVE, b: ACTIVE }, 'odmowa');
    expect(rows.every((r) => !r.ready)).toBe(true);
    expect(rows).toHaveLength(2);
  });

  it('carries_the_person_id_and_leaves_names_untouched', () => {
    const [row] = companyRows([{ firma: '<b>x</b>&', osoba: 'o<i>', tryb: 'cdc' }], '<b>x</b>&', { '<b>x</b>&': ACTIVE }, 'ok');
    expect(row).toMatchObject({ firma: '<b>x</b>&', osoba: 'o<i>', active: true, ready: true });
  });
});
