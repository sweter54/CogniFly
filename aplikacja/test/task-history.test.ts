import { describe, expect, it } from 'vitest';
import { eventText, taskHistory } from '../src/logic/task-history.js';

describe('eventText', () => {
  it.each([
    [{ kind: 'created', data: { state: 'wolne' } }, 'Zadanie utworzone'],
    [{ kind: 'state_changed', data: { from: 'wolne', to: 'w_trakcie' } }, 'Stan: Do wzięcia → W trakcie'],
    [{ kind: 'mail_decision', data: { decision: 'assign' } }, 'Przypisano z maila'],
    [{ kind: 'alarm', data: { kind: 'utknelo' } }, 'Alarm: zadanie utknęło'],
    [{ kind: 'result_added', data: { result: 'r1' } }, 'Dodano wynik'],
    [{ kind: 'cos_nowego' }, 'Zdarzenie: cos_nowego'],
    [{}, 'Zdarzenie'],
    [{ kind: 'state_changed', data: { from: 7, to: 'zrobione' } }, 'Stan: ? → Zrobione ✓'],
  ])('%j', (record, text) => expect(eventText(record)).toBe(text));
});

describe('taskHistory', () => {
  it('sorts newest first and keeps only results with a text', () => {
    const h = taskHistory(
      [{ kind: 'created', at: '2026-12-06T10:00:00Z', actor: 'system:connector-mail' }, { kind: 'alarm', at: '2026-12-17T10:00:00Z', actor: 'system:escalation', data: { kind: 'utknelo' } }],
      [{ at: '2026-12-10T10:00:00Z', author: 'sub-1', text: 'Zestawienie gotowe.\nPlik w folderze.' }, { at: '2026-12-11T10:00:00Z' }],
      [],
    );
    expect(h.events.map((l) => l.text)).toEqual(['Alarm: zadanie utknęło', 'Zadanie utworzone']);
    expect(h.results).toEqual([{ at: '2026-12-10T10:00:00Z', actor: 'sub-1', text: 'Zestawienie gotowe. Plik w folderze.' }]);
  });

  it('cuts long texts and long lists and passes on what is missing', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ kind: 'created', at: `2026-12-01T10:${String(i).padStart(2, '0')}:00Z` }));
    const h = taskHistory(many, [{ at: 'x', text: 'a'.repeat(2000) }], ['wyniki']);
    expect(h.events).toHaveLength(30);
    expect(h.results[0]!.text).toHaveLength(600);
    expect(h.missing).toEqual(['wyniki']);
  });
});
