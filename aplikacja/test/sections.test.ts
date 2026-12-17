import type { Task, TaskState } from '@cognifly/wspolne/api';
import { describe, expect, it } from 'vitest';
import { FOCUS_ORDER, followSection, keepSelection, sectionCounts, sectionFor, sectionTasks, SECTION_TITLES, type SectionId } from '../src/logic/sections.js';

const ME = 'sub-me';
const OTHER = 'sub-other';

const t = (n: number, state: TaskState, over: Partial<Task> = {}): Task => ({
  id: `zad_${String(n).padStart(12, '0')}`, org: 'pilot', title: `Zadanie ${n}`, description: '', state, version: 1, candidates: [],
  createdAt: '', updatedAt: '', ...over,
});

const ALL: SectionId[] = ['moje', 'nowe', 'do_akceptacji', 'alarmy', 'wszystkie', 'zakonczone'];
const STATES: TaskState[] = ['wolne', 'w_trakcie', 'do_akceptacji', 'zrobione', 'anulowane'];
const ROLES: Partial<Task>[] = [
  {}, { ownerSub: ME }, { requester: ME }, { acceptorSub: ME }, { candidates: [ME] }, { candidates: [OTHER] },
  { ownerSub: OTHER, requester: OTHER, acceptorSub: OTHER },
];

describe('sections', () => {
  it('every_open_task_is_in_wszystkie_and_closed_only_in_zakonczone', () => {
    for (const sub of [ME, null]) {
      for (const state of STATES) {
        for (const role of ROLES) {
          const task = t(1, state, role);
          const open = state !== 'zrobione' && state !== 'anulowane';
          expect(sectionTasks('wszystkie', [task], sub)).toHaveLength(open ? 1 : 0);
          expect(sectionTasks('zakonczone', [task], sub)).toHaveLength(open ? 0 : 1);
          if (!open) for (const s of ALL.filter((x) => x !== 'zakonczone')) expect(sectionTasks(s, [task], sub)).toEqual([]);
        }
      }
    }
  });

  it('counts_equal_list_lengths', () => {
    const tasks = STATES.flatMap((state, i) => ROLES.map((role, j) => t(i * 10 + j + 1, state, role)));
    const counts = sectionCounts(tasks, ME);
    for (const s of ALL) expect(counts[s]).toBe(sectionTasks(s, tasks, ME).length);
  });

  it('nowe_is_free_tasks_offered_to_me_or_to_everyone', () => {
    expect(sectionTasks('nowe', [t(1, 'wolne'), t(2, 'wolne', { candidates: [ME] }), t(3, 'wolne', { candidates: [OTHER] })], ME).map((x) => x.title))
      .toEqual(['Zadanie 1', 'Zadanie 2']);
    expect(sectionTasks('nowe', [t(1, 'wolne'), t(2, 'wolne', { candidates: [ME] })], null).map((x) => x.title)).toEqual(['Zadanie 1']);
  });

  it('moje_is_my_tasks_in_progress_only', () => {
    expect(sectionTasks('moje', [t(1, 'w_trakcie', { ownerSub: ME }), t(2, 'w_trakcie', { ownerSub: OTHER }), t(3, 'do_akceptacji', { ownerSub: ME })], ME).map((x) => x.title))
      .toEqual(['Zadanie 1']);
    expect(sectionTasks('moje', [t(1, 'w_trakcie', { ownerSub: ME })], null)).toEqual([]);
  });

  it('do_akceptacji_is_for_the_acceptor_and_the_requester', () => {
    const tasks = [t(1, 'do_akceptacji', { acceptorSub: ME }), t(2, 'do_akceptacji', { requester: ME }), t(3, 'do_akceptacji', { acceptorSub: OTHER, requester: OTHER })];
    expect(sectionTasks('do_akceptacji', tasks, ME).map((x) => x.title)).toEqual(['Zadanie 1', 'Zadanie 2']);
  });

  it('alarm_only_for_my_roles', () => {
    const alarm = { kind: 'termin' as const, at: '2026-12-01T10:00:00Z' };
    const mine = t(1, 'w_trakcie', { ownerSub: ME, alarm });
    const foreign = t(2, 'w_trakcie', { ownerSub: OTHER, alarm });
    const returned = t(3, 'wolne', { requester: ME, returned: { note: 'x', by: 'b', at: '' } });
    expect(sectionTasks('alarmy', [mine, foreign, returned], ME).map((x) => x.title)).toEqual(['Zadanie 1', 'Zadanie 3']);
    expect(sectionTasks('wszystkie', [foreign], ME)).toHaveLength(1);
  });

  it('keeps_the_input_order', () => {
    const tasks = [t(3, 'wolne'), t(1, 'wolne'), t(2, 'wolne')];
    expect(sectionTasks('wszystkie', tasks, ME).map((x) => x.title)).toEqual(['Zadanie 3', 'Zadanie 1', 'Zadanie 2']);
  });
});

describe('sectionFor', () => {
  it('follows_the_focus_order', () => {
    expect(FOCUS_ORDER).toEqual(['nowe', 'moje', 'do_akceptacji', 'alarmy', 'wszystkie']);
    expect(sectionFor(t(1, 'wolne'), ME)).toBe('nowe');
    expect(sectionFor(t(1, 'w_trakcie', { ownerSub: ME }), ME)).toBe('moje');
    expect(sectionFor(t(1, 'do_akceptacji', { acceptorSub: ME }), ME)).toBe('do_akceptacji');
    expect(sectionFor(t(1, 'w_trakcie', { ownerSub: OTHER, requester: ME, alarm: { kind: 'termin', at: '' } }), ME)).toBe('alarmy');
    expect(sectionFor(t(1, 'w_trakcie', { ownerSub: OTHER }), ME)).toBe('wszystkie');
  });

  it('closed_tasks_go_to_zakonczone', () => {
    expect(sectionFor(t(1, 'zrobione', { ownerSub: ME }), ME)).toBe('zakonczone');
    expect(sectionFor(t(1, 'anulowane'), ME)).toBe('zakonczone');
  });
});

describe('titles', () => {
  it('every_section_has_a_polish_title', () => {
    expect(SECTION_TITLES).toEqual({
      moje: 'Moje', nowe: 'Nowe', do_akceptacji: 'Do akceptacji', alarmy: 'Alarmy', wszystkie: 'Wszystkie otwarte', zakonczone: 'Zakończone',
    });
  });
});

describe('keepSelection', () => {
  it('keeps_a_visible_selection', () => {
    expect(keepSelection('a', ['a', 'b'])).toEqual({ id: 'a', lost: false });
  });

  it('reports_a_vanished_selection_without_picking_another', () => {
    expect(keepSelection('x', ['a', 'b'])).toEqual({ id: null, lost: true });
  });

  it('no_selection_is_not_lost', () => {
    expect(keepSelection(null, ['a'])).toEqual({ id: null, lost: false });
  });
});

describe('followSection', () => {
  it('stays_when_the_task_is_still_in_the_section', () => {
    expect(followSection('moje', t(1, 'w_trakcie', { ownerSub: ME }), ME)).toBe('moje');
  });

  it('follows_the_task_after_my_own_action_moved_it', () => {
    expect(followSection('nowe', t(1, 'w_trakcie', { ownerSub: ME }), ME)).toBe('moje');
    expect(followSection('moje', t(1, 'do_akceptacji', { requester: ME, ownerSub: ME }), ME)).toBe('do_akceptacji');
    expect(followSection('moje', t(1, 'zrobione', { ownerSub: ME }), ME)).toBe('zakonczone');
  });
});
