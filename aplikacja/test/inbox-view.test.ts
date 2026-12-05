import type { Task, TaskState } from '@cognifly/wspolne/api';
import { describe, expect, it } from 'vitest';
import { displayOrder, isFinished, STATE_BADGES, taskMeta } from '../src/logic/inbox-view.js';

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
});
