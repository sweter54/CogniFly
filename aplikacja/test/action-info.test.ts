import { describe, expect, it } from 'vitest';
import { actionLabel, type Action } from '../src/logic/actions.js';
import { ACTION_HINTS, dialogStillValid } from '../src/logic/action-info.js';

const ALL: Action[] = [
  'biore', 'przekaz', 'zmien_kandydatow', 'oddaj_do_akceptacji', 'zakoncz', 'nie_moge', 'zaakceptuj', 'do_poprawy', 'anuluj', 'pracuj_w_claude', 'kontynuuj_tutaj',
];

describe('ACTION_HINTS', () => {
  it('has_a_non_empty_polish_hint_for_every_action', () => {
    expect(Object.keys(ACTION_HINTS).sort()).toEqual([...ALL].sort());
    for (const a of ALL) expect(ACTION_HINTS[a].trim().length).toBeGreaterThan(5);
  });

  it('hints_do_not_repeat_the_label', () => {
    for (const a of ALL) expect(ACTION_HINTS[a]).not.toBe(actionLabel(a, false));
  });
});

describe('dialogStillValid', () => {
  it('a_dialog_belongs_to_the_task_shown_now', () => {
    expect(dialogStillValid(null, null)).toBe(true);
    expect(dialogStillValid(null, 'a')).toBe(true);
    expect(dialogStillValid('a', 'a')).toBe(true);
    expect(dialogStillValid('a', 'b')).toBe(false);
    expect(dialogStillValid('a', null)).toBe(false);
  });
});
