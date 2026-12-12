// Shared dictionary of refusals: one Polish text per code, used by the
// app, the plugin CLI and the skill. Pure data, no Node imports.

/** Codes of rule refusals and client-side states (spec §3.4). */
export const ERROR_CODES = [
  'ZAJETE', 'ZLY_STAN', 'NIE_KANDYDAT', 'TYLKO_OSOBA', 'BRAK_UPRAWNIEN', 'WYMAGA_POWODU',
  'ZLY_AKCEPTUJACY', 'ZLY_ADRESAT', 'NIEAKTUALNE', 'WYMAGA_ZGODY', 'BRAK_DOSTEPU_FIRMY',
  'NIE_ZNALEZIONO', 'PRZERWA', 'WYMAGA_AKTUALIZACJI', 'CDC_NIEDOSTEPNE', 'CDC_NIEZGODNE',
  'ZA_DUZO', 'ZA_DLUGI', 'BRAK_MAGAZYNU',
  'BRAK_NADAWCY', 'ZLY_POWOD', 'BRAK_OSOBY', 'INNY_PR', 'ZLE_ZADANIE', 'ZLI_RECENZENCI',
  'ZLY_PR', 'ZLE_REPO', 'ZLY_SHA', 'BRAK_PR', 'PR_ZAMKNIETY', 'ZLY_WATEK',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** A refusal with the fields CDC (or the client) attached to its code. */
export interface Refusal {
  kod: ErrorCode | 'BLAD';
  stan?: string;
  dozwolone?: string[];
  wlasciciel?: string;
  wymagana_rola?: string;
  pole?: string;
  wersja?: number;
  status?: number;
}

type Text = (r: Refusal, cel?: string) => string;

const TEXTS: Record<ErrorCode | 'BLAD', Text> = {
  ZAJETE: (r) => (r.wlasciciel ? `${r.wlasciciel} już to wzięła/wziął.` : 'Zadanie jest już zajęte.'),
  ZLY_STAN: (r, cel) => {
    const head = r.stan ? `Zadanie jest teraz «${r.stan}»` : 'Zadanie jest w innym stanie';
    if (cel) return r.stan ? `${head}, z tego stanu nie przejdzie do «${cel}».` : `${head}, nie przejdzie do «${cel}».`;
    return `${head}. Ta zmiana nie jest teraz możliwa.`;
  },
  NIE_KANDYDAT: () => 'To zadanie jest przypisane do innych osób.',
  TYLKO_OSOBA: () => 'Maszyna może tylko wziąć zadanie, pracować i oddać do akceptacji.',
  BRAK_UPRAWNIEN: (r) => (r.wymagana_rola ? `Tego może dokonać: ${r.wymagana_rola}.` : 'Nie masz uprawnień do tej zmiany.'),
  WYMAGA_POWODU: () => 'Podaj powód.',
  ZLY_AKCEPTUJACY: () =>
    'Akceptować może dowolny członek firmy poza właścicielem zadania. Wskaż, kto ma zaakceptować.',
  ZLY_ADRESAT: () => 'Przekazać można tylko osobie.',
  NIEAKTUALNE: () => 'Ktoś to zmienił; odśwież.',
  WYMAGA_ZGODY: () => 'Najpierw pokaż, co ma się stać; po zgodzie osoby powtórz polecenie ze zgodą.',
  BRAK_DOSTEPU_FIRMY: () => 'Nie masz dostępu do tej firmy w CDC.',
  NIE_ZNALEZIONO: () => 'Nie znaleziono tego zadania (mogło zniknąć albo go nie widzisz).',
  PRZERWA: () => 'Trwa przenoszenie zadań do CDC (przerwa w działaniu). Spróbuj za kilkanaście minut.',
  WYMAGA_AKTUALIZACJI: () => 'Ta wersja CogniFly jest za stara. Zaktualizuj aplikację lub wtyczkę.',
  CDC_NIEDOSTEPNE: () => 'CDC nie odpowiada (może się dopiero budzić). Spróbuj ponownie za chwilę.',
  CDC_NIEZGODNE: () => 'Serwer CDC jeszcze nie na v2.',
  ZA_DUZO: () => 'Masz zapisanych za dużo kontekstów. Usuń któryś i spróbuj ponownie.',
  ZA_DLUGI: () => 'Tekst jest za długi.',
  BRAK_MAGAZYNU: () => 'Serwer CDC nie ma jeszcze magazynu kontekstu pracy.',
  BRAK_NADAWCY: () => 'Tego zadania nie da się odrzucić, bo nie ma nadawcy.',
  ZLY_POWOD: () => 'Podaj krótki powód (do 200 znaków, bez znaków sterujących).',
  BRAK_OSOBY: () => 'Tej osoby nie ma w firmie.',
  INNY_PR: () => 'To zadanie dotyczy innego PR.',
  ZLE_ZADANIE: () => 'To zadanie nie wskazuje repozytorium i numeru PR.',
  ZLI_RECENZENCI: () => 'Wskaż co najmniej jedną osobę z firmy jako recenzenta.',
  ZLY_PR: () => 'Podaj numer PR (liczbę).',
  ZLE_REPO: () => 'Podaj repozytorium w postaci właściciel/nazwa.',
  ZLY_SHA: () => 'Podaj pełny identyfikator commita (40 znaków szesnastkowych).',
  BRAK_PR: () => 'Nie ma takiego PR (albo CogniFly go nie widzi).',
  PR_ZAMKNIETY: () => 'Ten PR jest już zamknięty.',
  ZLY_WATEK: () => 'Nieprawidłowy wątek Claude.',
  BLAD: (r) => (r.status ? `Coś poszło nie tak (błąd serwera ${r.status}).` : 'Coś poszło nie tak. Spróbuj ponownie.'),
};

/**
 * Builds the Polish text of a refusal.
 *
 * Call: `komunikat({ kod: 'ZLY_STAN', stan: 'wolne' }, 'zrobione')`.
 * Expects: a refusal; `cel` is the target state, used by `ZLY_STAN`.
 * Output: the text for the person; an unknown code gives the `BLAD` text.
 */
export function komunikat(r: Refusal, cel?: string): string {
  const text = Object.hasOwn(TEXTS, r.kod) ? TEXTS[r.kod] : TEXTS.BLAD;
  return text(r, cel);
}
