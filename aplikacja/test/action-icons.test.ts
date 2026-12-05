import { describe, expect, it } from 'vitest';
import { ACTION_ICONS, type IconName } from '../src/logic/action-icons.js';
import { actionLabel, type Action } from '../src/logic/actions.js';
import { ACTION_HINTS } from '../src/logic/action-info.js';

const ACTIONS: Action[] = [
  'biore', 'przekaz', 'zmien_kandydatow', 'oddaj_do_akceptacji', 'zakoncz', 'nie_moge', 'zaakceptuj', 'do_poprawy', 'anuluj', 'pracuj_w_claude', 'kontynuuj_tutaj',
];

describe('ACTION_ICONS', () => {
  it('every_action_the_new_thread_button_and_the_folder_buttons_have_an_icon_of_path_data', () => {
    const names: IconName[] = [...ACTIONS, 'nowy_watek', 'folder_otworz', 'folder_zmien', 'folder_domyslny', 'odswiez'];
    expect(Object.keys(ACTION_ICONS).sort()).toEqual([...names].sort());
    for (const n of names) {
      expect(ACTION_ICONS[n].length).toBeGreaterThan(0);
      for (const d of ACTION_ICONS[n]) expect(d).toMatch(/^M[-\d., a-zA-Z]+$/);
    }
  });
});

describe('labels and hints', () => {
  it('returning_a_task_is_called_zwroc_with_a_hint_that_says_what_happens', () => {
    expect(actionLabel('nie_moge', false)).toBe('Zwróć…');
    expect(ACTION_HINTS.nie_moge).toBe('Oddaj zadanie z powodem; wróci jako wolne');
  });
});
