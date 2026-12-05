// Icons of the task actions: path data of 24x24 line icons (drawn with
// `currentColor`, so they follow the button text). Pure data, no DOM.
import type { Action } from './actions.js';

/** Actions plus the extra "Nowy wątek" button and the folder buttons of the Pliki screen. */
export type IconName = Action | 'nowy_watek' | 'folder_otworz' | 'folder_zmien' | 'folder_domyslny' | 'odswiez';

/** A circle of radius 9 as path data. */
const CIRCLE = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z';

/** Path data (`d` attributes) of each icon. */
export const ACTION_ICONS: Record<IconName, readonly string[]> = {
  biore: [CIRCLE, 'M12 8v8M8 12h8'],
  przekaz: ['M5 12h14M13 6l6 6-6 6'],
  zmien_kandydatow: ['M4 7h16M4 12h10M4 17h7'],
  oddaj_do_akceptacji: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
  zakoncz: [CIRCLE, 'M8 12.5l3 3 5-6'],
  nie_moge: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  zaakceptuj: ['M5 12l5 5L20 7'],
  do_poprawy: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'],
  anuluj: [CIRCLE, 'M9 9l6 6M15 9l-6 6'],
  pracuj_w_claude: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
  kontynuuj_tutaj: ['M7 5l12 7-12 7z'],
  nowy_watek: ['M12 5v14M5 12h14'],
  folder_otworz: ['M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1', 'M3 10h19l-2.2 8.2a2 2 0 0 1-1.9 1.5H5a2 2 0 0 1-2-2z'],
  folder_zmien: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v3', 'M3 7v10a2 2 0 0 0 2 2h6', 'M14.5 20.5l.7-3.2 5.6-5.6a1.5 1.5 0 0 1 2.1 2.1l-5.6 5.6z'],
  folder_domyslny: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M15 14H9m3-3l-3 3 3 3'],
  odswiez: ['M21 12a9 9 0 1 1-3-6.7', 'M21 4v5h-5'],
};
