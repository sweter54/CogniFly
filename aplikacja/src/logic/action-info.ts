// One-line description of what each task action does (shown under the
// label in the detail pane). Fixed Polish text: never data from CDC.
import type { Action } from './actions.js';

/** What happens when the person uses the action. */
export const ACTION_HINTS: Record<Action, string> = {
  biore: 'Zadanie będzie moje',
  przekaz: 'Niech zajmie się inna osoba',
  zmien_kandydatow: 'Zmień, kto może wziąć zadanie',
  oddaj_do_akceptacji: 'Skończone, niech ktoś sprawdzi',
  zakoncz: 'Zrobione, bez akceptacji',
  nie_moge: 'Zwróć jako wolne, z powodem',
  zaakceptuj: 'Przyjmij wynik',
  do_poprawy: 'Odeślij z uwagą',
  anuluj: 'Zamknij bez wykonania',
  pracuj_w_claude: 'Otwórz sesję Claude dla tego zadania',
  kontynuuj_tutaj: 'Kontynuuj od zapisanego stanu',
};

/** Hint of the "Nowy wątek" button that sits next to "Wróć do wątku w Claude". */
export const NEW_THREAD_HINT = 'Zacznij od nowa, bez poprzedniego wątku';
