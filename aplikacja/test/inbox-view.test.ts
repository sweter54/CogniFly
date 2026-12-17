import type { Task, TaskState } from '@cognifly/wspolne/api';
import { describe, expect, it } from 'vitest';
import { displayOrder, isFinished, matchesQuery, STATE_BADGES, taskMark, taskMeta } from '../src/logic/inbox-view.js';

const t = (n: number, state: TaskState, over: Partial<Task> = {}): Task => ({
  id: `zad_${String(n).padStart(12, '0')}`, org: 'pilot', title: `Zadanie ${n}`, description: '', state, version: 1, candidates: [],
  createdAt: '', updatedAt: '', ...over,
});

describe('displayOrder', () => {
  it('moves finished tasks to the end, keeping CDC order in groups', () => {
    const tasks = [t(1, 'zrobione'), t(2, 'wolne'), t(3, 'anulowane'), t(4, 'w_trakcie')];
    expect(displayOrder(tasks).map((x) => x.id)).toEqual([t(2, 'wolne').id, t(4, 'wolne').id, t(1, 'wolne').id, t(3, 'wolne').id]);
  });

  it('does not change the input array', () => {
    const tasks = [t(1, 'zrobione'), t(2, 'wolne')];
    displayOrder(tasks);
    expect(tasks[0]!.state).toBe('zrobione');
  });
});

describe('isFinished', () => {
  it('is true only for zrobione and anulowane', () => {
    expect(isFinished(t(1, 'zrobione'))).toBe(true);
    expect(isFinished(t(1, 'anulowane'))).toBe(true);
    expect(isFinished(t(1, 'do_akceptacji'))).toBe(false);
  });

  it('every one of the five states has a badge', () => {
    expect(Object.keys(STATE_BADGES).sort()).toEqual(['anulowane', 'do_akceptacji', 'w_trakcie', 'wolne', 'zrobione']);
  });
});

describe('taskMeta', () => {
  it('names the owner, the acceptor and the progress', () => {
    const names = (s: string) => ({ 'sub-a': 'ania', 'sub-b': 'bartek' })[s] ?? s;
    expect(taskMeta(t(1, 'do_akceptacji', { ownerSub: 'sub-a', acceptorSub: 'sub-b', progress: 'prawie\ngotowe' }), names))
      .toBe('osoba: ania · akceptuje: bartek · postęp: prawie gotowe');
    expect(taskMeta(t(1, 'w_trakcie', { ownerSub: 'm', processingBy: { kind: 'agent', id: 'a', label: 'Agent CR' } }))).toBe('pracuje: Agent CR');
    expect(taskMeta(t(1, 'wolne'))).toBe('');
  });

  it('says "Ty" for the signed-in owner instead of repeating their name', () => {
    expect(taskMeta(t(1, 'w_trakcie', { ownerSub: 'sub-me' }), (s) => s, 'sub-me')).toBe('osoba: Ty');
    expect(taskMeta(t(1, 'w_trakcie', { ownerSub: 'sub-a' }), (s) => s, 'sub-me')).toBe('osoba: sub-a');
  });
});

describe('taskMark', () => {
  const base = { id: 'zad_0123456789ab', createdAt: '2026-12-11T10:00:00' } as Task;
  it('shows_the_end_of_the_id_and_the_creation_day', () => {
    expect(taskMark(base, undefined, new Date('2026-12-17T10:00:00'))).toBe('#89ab · 11.12');
  });
  it('puts_the_person_first_and_adds_the_year_of_an_older_task', () => {
    expect(taskMark(base, 'Ty', new Date('2026-12-17T10:00:00'))).toBe('Ty · #89ab · 11.12');
    expect(taskMark(base, 'Ania', new Date('2027-01-02T10:00:00'))).toBe('Ania · #89ab · 11.12.2026');
    expect(taskMark(base, 'Ty', new Date('2026-12-17T10:00:00'), false)).toBe('Ty · 11.12');
    expect(taskMark(base, undefined, new Date('2026-12-17T10:00:00'), false)).toBe('11.12');
  });
  it('keeps_only_the_id_when_the_date_is_unreadable', () => {
    expect(taskMark({ ...base, createdAt: 'x' })).toBe('#89ab');
  });
});

describe('matchesQuery', () => {
  const t = { id: 'zad_0123456789ab', title: 'Zestawienie niezapłaconych faktur', state: 'w_trakcie', ownerSub: 'sub-ania' } as Task;
  const names = (sub: string) => (sub === 'sub-ania' ? 'Ania Nowak' : sub);
  it('an_empty_text_matches_everything', () => {
    expect(matchesQuery(t, '')).toBe(true);
    expect(matchesQuery(t, '   ')).toBe(true);
  });
  it('every_word_must_occur_in_title_id_person_or_state_in_any_case', () => {
    expect(matchesQuery(t, 'FAKTUR ania', names)).toBe(true);
    expect(matchesQuery(t, '89ab', names)).toBe(true);
    expect(matchesQuery(t, 'w trakcie', names)).toBe(true);
    expect(matchesQuery(t, 'faktur piotr', names)).toBe(false);
  });
  it('ty_finds_the_own_tasks', () => {
    expect(matchesQuery(t, 'ty', names, 'sub-ania')).toBe(true);
    expect(matchesQuery(t, 'ty', names, 'sub-inny')).toBe(false);
  });
});
