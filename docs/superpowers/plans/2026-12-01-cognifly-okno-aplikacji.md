# Nowy układ okna aplikacji: plan wdrożenia

> **Dla wykonawców:** WYMAGANY PODSKILL: superpowers:subagent-driven-development (zalecany) albo superpowers:executing-plans. Kroki mają checkboxy (`- [ ]`).

**Cel:** Zastąpić jednokolumnową skrzynkę układem panel boczny + lista + szczegóły, z akcjami w czytelnej liście, formularzami w oknach dialogowych, sekcją „Code review” i trzema trybami szerokości okna.

**Architektura:** Czysta logika (sekcje, tryby i szerokości paneli) w `aplikacja/src/logic/` z testami vitest. Warstwa DOM (`main.html`, `style.css`, `windows/`) buduje na niej szkielet CSS grid z `@media (min-width)`. Kontroler, protokół okna i rpc się nie zmieniają.

**Stos:** Tauri, TypeScript, zwykły HTML i CSS, vitest (środowisko node, bez DOM), Vite.

**Specyfikacja:** `docs/superpowers/specs/2026-12-01-cognifly-okno-aplikacji-design.md` (zatwierdzona 2026-12-01). Wykonawca czyta ją przed pierwszym zadaniem; plan opisuje tylko decyzje, których z niej nie wynika.

## Global Constraints

- Brak nowych zależności i frameworków. Tylko cechy WebKit 16.2 lub starsze (`<dialog>`, grid, flex, `line-clamp`, `@media`). Bez `@container` i `:has()`.
- CSP: `style-src 'self'`. Style tylko w `style.css`; z JS wolno wyłącznie `element.style.setProperty('--zmienna', …)`. Bez `style="…"` w HTML i bez `eval`.
- Teksty zadań i osób wstawiane wyłącznie przez `textContent`. Opisy akcji są stałymi w kodzie.
- Etykiety przycisków i znaczków stanu nigdy nie są obcinane. Tytuły zadań w liście: maks. 2 linie (`-webkit-line-clamp: 2`) z `title` wiersza.
- Progi: ≥ 900 px trzy panele (boczny 200–240, lista min. 260, szczegóły min. 340); 640–899 px dwa panele (pasek 56, lista min. 220, szczegóły min. 340); < 640 px jeden panel. Minimum okna: szerokość 420, wysokość 480 (`aplikacja/src-tauri/tauri.conf.json`).
- Zapis `localStorage` klucz `cognifly.layout`, tylko po przeciągnięciu rozdzielacza; przy wczytaniu przycinany do granic; błąd lub brak zapisu = wartości domyślne.
- Kolejność sekcji panelu bocznego: Moje, Nowe, Do akceptacji, Alarmy, Wszystkie, Pliki, Ustawienia, Zakończone. Kolejność wyboru sekcji dla zadania: Nowe, Moje, Do akceptacji, Alarmy, Wszystkie (zakończone: Zakończone).
- GitHub nie jest odpowiedzialnością CogniFly (decyzja Michała, spec §2): żadnej sekcji, grupowania ani logiki widoku opartej na `externalKey`/`sourceKey`. Przycisk „Poproś o code review” i jego obsługa w kliencie są usuwane (Task 5); serwerowy `POST /recenzje` zostaje dla projektu konektora.
- Wszystkie dzisiejsze akcje zostają i działają jak dziś (S5 ze specyfikacji), w tym drugie kliknięcie przy „Zakończ sam”, „Zaakceptuj”, „Anuluj zadanie” i dwa przyciski Claude przy istniejącym wątku.
- Uruchomienie: `cd aplikacja && npx vitest run && npx tsc --noEmit`. Aplikacja dev działa w tle (`npm run tauri dev`); HTML i CSS przeładowuje Vite. Nie uruchamiaj jej drugi raz.
- Commity po polsku lub angielsku w stylu repozytorium (`feat(aplikacja): …`), z linią `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Bez pushu.

## Review Focus

Wejścia i warunki, które specyfikacja zakłada, a żadne zadanie nie sprawdza samo z siebie. Każdy ma test w zadaniu wskazanym w nawiasie.

1. Zadanie bez roli użytkownika (oddane przeze mnie komuś do akceptacji, zlecone przeze mnie wolne, `sub = null`) musi być w „Wszystkie”, nigdy nigdzie indziej niewidoczne (Zadanie 1).
2. Odświeżenie danych w tle usuwa zaznaczone zadanie z listy: aplikacja nie wybiera po cichu innego zadania, tylko pokazuje komunikat z sekcją, w której zadanie jest (Zadanie 1, `keepSelection`).
3. Zapisane szerokości paneli większe niż okno albo uszkodzony JSON w `localStorage` nie psują układu (Zadanie 2).
4. Bardzo długi tytuł bez spacji i długa ścieżka zawijają się (`overflow-wrap: anywhere`) i nie dają poziomego paska przewijania na 420 px (Zadanie 2, sprawdzenie ręczne).

---

### Task 1: sekcje panelu bocznego (czysta logika)

**Pliki:**
- Create: `aplikacja/src/logic/sections.ts`
- Test: `aplikacja/test/sections.test.ts`

**Interfaces:**
- Consumes: `Task` z `@cognifly/wspolne/api`; `isFinished` z `./inbox-view.js`.
- Produces (używa Zadanie 3):
  ```ts
  export type SectionId = 'moje' | 'nowe' | 'do_akceptacji' | 'alarmy' | 'wszystkie' | 'zakonczone';
  export const SECTION_TITLES: Record<SectionId, string>;      // „Moje”, „Nowe”, „Do akceptacji”, „Alarmy”, „Wszystkie”, „Zakończone”
  export const FOCUS_ORDER: readonly SectionId[];              // ['nowe','moje','do_akceptacji','alarmy','wszystkie']
  export function inSection(section: SectionId, task: Task, sub: string | null): boolean;
  export function sectionTasks(section: SectionId, tasks: readonly Task[], sub: string | null): Task[];
  export function sectionCounts(tasks: readonly Task[], sub: string | null): Record<SectionId, number>;
  export function sectionFor(task: Task, sub: string | null): SectionId;   // pierwsza z FOCUS_ORDER, w której jest; zakończone → 'zakonczone'
  export function keepSelection(selectedId: string | null, visibleIds: readonly string[]): { id: string | null; lost: boolean };
  ```

**Reguły (dokładnie):**
- `nowe`: `state === 'wolne'` i (`candidates.length === 0` lub `candidates` zawiera `sub`); przy `sub === null` tylko `candidates.length === 0`.
- `moje`: `state === 'w_trakcie'` i `ownerSub === sub` (przy `sub === null` nigdy).
- `do_akceptacji`: `state === 'do_akceptacji'` i (`acceptorSub === sub` lub `requester === sub`).
- `alarmy`: zadanie otwarte z `alarm` lub `returned`, w którym `sub` jest `ownerSub`, `requester` albo `acceptorSub`.
- `wszystkie`: każde zadanie otwarte (`!isFinished`).
- `zakonczone`: `isFinished(task)`.
- `sectionTasks` zachowuje kolejność wejścia. `keepSelection`: `lost = true` i `id = null`, gdy `selectedId` nie ma w `visibleIds`; gdy `selectedId` jest `null`, `lost = false`, `id = null`.

- [ ] **Krok 1: Napisz testy** w `aplikacja/test/sections.test.ts` (fabryka `t(n, state, over)` jak w `inbox-view.test.ts`). Test `every_open_task_is_in_wszystkie`: dla macierzy stan × rola (właściciel, zlecający, akceptujący, kandydat, nikt, `sub = null`) każde otwarte zadanie jest w `sectionTasks('wszystkie', …)`, a zamknięte tylko w `zakonczone`. Test `counts_equal_list_lengths`: `sectionCounts(...)[s]` równa się `sectionTasks(s, …).length` dla każdej sekcji. Test `alarm_only_for_my_roles`: zadanie z `alarm`, którego nie dotyczę, nie jest w `alarmy`, ale jest w `wszystkie`. Testy `sectionFor` (kolejność FOCUS_ORDER, zakończone) i `keepSelection` (brak, obecny, `null`).
- [ ] **Krok 2: Uruchom i potwierdź, że padają:** `cd aplikacja && npx vitest run test/sections.test.ts`. Oczekiwane: FAIL, brak modułu.
- [ ] **Krok 3: Zaimplementuj `sections.ts`** według reguł wyżej.
- [ ] **Krok 4: Uruchom testy:** oczekiwane PASS, a `npx tsc --noEmit` bez błędów.
- [ ] **Krok 5: Commit:** `feat(aplikacja): sekcje skrzynki (czysta logika)`.

---

### Task 2: tryby okna i szerokości paneli (czysta logika)

**Pliki:**
- Create: `aplikacja/src/logic/layout.ts`
- Test: `aplikacja/test/layout.test.ts`

**Interfaces:**
- Produces (używa Zadanie 6):
  ```ts
  export type LayoutMode = 'three' | 'two' | 'one';
  export function layoutMode(width: number): LayoutMode;          // ≥900 'three', ≥640 'two', inaczej 'one'
  export interface Panes { side: number; list: number }            // szerokości w px; szczegóły dostają resztę
  export const DEFAULT_PANES: Panes;                               // { side: 220, list: 320 }
  export const SIDE_RANGE: { min: 200; max: 240 };
  export const LIST_MIN: 260;  export const DETAIL_MIN: 340;
  export function clampPanes(p: Panes, windowWidth: number): Panes;   // side w SIDE_RANGE; list ≥ LIST_MIN i side + list + DETAIL_MIN ≤ windowWidth
  export function parseLayout(raw: string | null): Panes;          // uszkodzone lub brak → DEFAULT_PANES; wartości nie-liczby odrzucane
  export function serializeLayout(p: Panes): string;               // JSON {"side":n,"list":n}
  ```

- [ ] **Krok 1: Napisz testy:** granice `layoutMode` (899 → `two`, 900 → `three`, 639 → `one`, 640 → `two`, 0 i ujemne → `one`); `clampPanes` przycina za szeroki zapis do okna 900 (side + list + 340 ≤ 900), za wąski `list` podnosi do 260, `side` poza 200–240 przycina; `parseLayout` dla `null`, `'{not json'`, `'{"side":"x","list":null}'`, `'[]'`, `'{"side":9999,"list":1}'` zwraca wartości domyślne albo przycięte (nigdy NaN); `serializeLayout` i `parseLayout` robią rundę bez zmian.
- [ ] **Krok 2: Uruchom:** `cd aplikacja && npx vitest run test/layout.test.ts`. Oczekiwane: FAIL.
- [ ] **Krok 3: Zaimplementuj `layout.ts`.** `parseLayout` nie wywołuje `clampPanes` (przycinanie do aktualnego okna robi wywołujący).
- [ ] **Krok 4: PASS i `tsc` czysto.**
- [ ] **Krok 5: Commit:** `feat(aplikacja): tryby okna i przycinanie szerokości paneli`.

---

### Task 3: szkielet układu (trzy panele, lista, szczegóły ze starą kartą)

Po tym zadaniu aplikacja działa w nowym układzie, a szczegóły zadania pokazują dotychczasową kartę (z jej akcjami i formularzami). Akcje i dialogi przebudowuje Zadanie 4.

**Pliki:**
- Modify: `aplikacja/main.html` (zakładki `#nav` zastępuje panel boczny; nowe kontenery), `aplikacja/src/style.css`, `aplikacja/src/windows/main.ts`, `aplikacja/src/windows/screens/inbox.ts`, `aplikacja/src-tauri/tauri.conf.json` (`minWidth` 420, `minHeight` 480)

**Interfaces:**
- Consumes: `sectionTasks`, `sectionCounts`, `sectionFor`, `keepSelection`, `SECTION_TITLES`, `SectionId` (Zadanie 1); `Screen` z `protocol.ts`; `item(task)` w `inbox.ts` (obecny budowniczy karty z `#task-template`).
- Produces: nowy ekran skrzynki. `InboxScreen` zyskuje `select(section: SectionId): void`. `main.ts` przełącza ekrany panelem bocznym: pozycje `Pliki` i `Ustawienia` wołają `go('files')` i `go('settings')`, pozycje sekcji wołają `go('inbox')` i `inbox.select(section)`.

**Struktura HTML** (po zalogowaniu; ekran logowania bez panelu bocznego):
`<div id="app">` zawiera `<aside id="sidebar">` (lista przycisków sekcji z licznikami `.count`, na końcu Pliki, Ustawienia, Zakończone) oraz `<main>` z `#panes`. W ekranie skrzynki: `#list-pane` (`<ul id="rows">`, powiadomienia nad wierszami w sekcji „Nowe”) i `#detail-pane` (puste zadanie: komunikat „Wybierz zadanie z listy”). Paski `#blocked`, `#status`, `#tasks-note`, `#autosave` zostają nad `#app`, na całą szerokość. Górny pasek: nazwa, e-mail, „Wyloguj” (bez `#nav`).

**Wiersz listy:** `<li class="row-task" data-id data-state>` z tytułem (2 linie), znaczkiem stanu, flagami (`flagLabels`), po prawej „● Claude” (jest `view.threads[task.id]`) albo „○ brak sesji”. Wiersz jest przyciskiem (fokus i Enter wybierają). Zaznaczenie trzymane po `id` w zmiennej modułu; po `render` użyj `keepSelection` i przy `lost` pokaż w szczegółach „To zadanie nie jest już w tej sekcji” z przyciskiem do `sectionFor(...)`.

- [ ] **Krok 1: Szkielet HTML i CSS.** Przebuduj `main.html` zgodnie ze strukturą wyżej. CSS: `#app { display: grid; grid-template-columns: var(--side) minmax(var(--list-min), var(--list)) minmax(var(--detail-min), 1fr); }` z domyślnymi zmiennymi na `:root`; `@media (max-width: 899px)` zwija panel boczny do 56 px (tylko ikony i liczniki, etykiety w `title`) i ustawia `--list-min: 220px`; `@media (max-width: 639px)` jeden panel (`#detail-pane` ukryty, dopóki wiersz nie wybrany, wtedy lista ukryta). Podnieś bazową czcionkę do 15 px i rozmiary nowych elementów w `rem`. `.row-task .title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }`.
- [ ] **Krok 2: `tauri.conf.json`:** `minWidth: 420`, `minHeight: 480`.
- [ ] **Krok 3: `inbox.ts`.** Dodaj stan `section` (domyślnie `'moje'`) i `selectedId`; w `render(view)` licz `sectionCounts` i `sectionTasks(section, …)`; rysuj wiersze, liczniki i szczegóły (`item(task)` w `#detail-pane`). Przenieś nasłuch kliknięcia odczytu powiadomień (`opened`) na wybór wiersza. `highlight(taskId)` i `task.focus` wybierają `sectionFor(task, view.sub)`, zaznaczają zadanie i podświetlają jego wiersz na 5 s (klasa `.flash` z istniejącego `flasher`, wyszukiwanie po `.row-task`). Zachowaj logikę `typingId` (formularz w szczegółach nie może być przebudowany w trakcie pisania: przebudowuj szczegóły tylko gdy zmienił się `id`, `version` zadania lub widok przy braku fokusu w polu tekstowym).
- [ ] **Krok 4: `main.ts`.** Usuń `byId('nav')` i `.tab`; sidebar pokazuj tylko gdy `!needsSetup(view)`; oznaczaj aktywną pozycję (`data-active`). Pliki i Ustawienia dalej renderują ekrany `#screen-files`, `#screen-settings` w `#panes` (ich zawartość bez zmian; dodaj im reguły zawijania z Global Constraints).
- [ ] **Krok 5: Sprawdzenia automatyczne:** `cd aplikacja && npx vitest run && npx tsc --noEmit` (wszystko zielone).
- [ ] **Krok 6: Sprawdzenie ręczne w oknie dev** (zrzut ekranu po każdym): 900×720 trzy panele; ~700 px pasek ikon; ~450 px jedna kolumna i wybór wiersza pokazuje szczegóły. Wpisz w formularz „Nie mogę…” tekst i poczekaj na odświeżenie listy: tekst zostaje. Tytuł bez spacji o 200 znakach nie daje poziomego paska przewijania.
- [ ] **Krok 7: Commit:** `feat(aplikacja): układ panel boczny + lista + szczegóły`.

---

### Task 4: akcje jako lista z opisami i formularze w oknach dialogowych

**Pliki:**
- Create: `aplikacja/src/logic/action-info.ts`, `aplikacja/test/action-info.test.ts`
- Modify: `aplikacja/main.html` (jeden `<dialog id="action-dialog">`; usuń `.reason-form`, `.person-form`, `.submit-form` z `#task-template`), `aplikacja/src/windows/screens/task-actions.ts`, `aplikacja/src/style.css`

**Interfaces:**
- Produces:
  ```ts
  export const ACTION_HINTS: Record<Action, string>;   // opisy z §5.2 specyfikacji, polskie, stałe
  ```
  `Action` z `./actions.js`. Opisy: biore „Zadanie będzie moje”, przekaz „Niech zajmie się inna osoba”, zmien_kandydatow „Zmień, kto może wziąć zadanie”, oddaj_do_akceptacji „Skończone, niech ktoś sprawdzi”, zakoncz „Zrobione, bez akceptacji”, nie_moge „Zwróć jako wolne, z powodem”, zaakceptuj „Przyjmij wynik”, do_poprawy „Odeślij z uwagą”, anuluj „Zamknij bez wykonania”, pracuj_w_claude „Otwórz sesję Claude dla tego zadania”, kontynuuj_tutaj „Kontynuuj od zapisanego stanu”.
- `task-actions.ts` zachowuje publiczne `wireActions(li, task, ctx)` i typy (`Outcome`, `Act`, `Report`, `CardContext`).

**Zachowanie:** każda akcja to wiersz pełnej szerokości: etykieta (`actionLabel`) pogrubiona i pod nią opis z `ACTION_HINTS` (zawijany, nigdy obcinany). Blok Claude jest pierwszy; przy istniejącym wątku dwa wiersze („Wróć do wątku w Claude” i „Nowy wątek”). „Zakończ sam”, „Zaakceptuj”, „Anuluj zadanie” zachowują `armed` (drugie kliknięcie, pytanie w tym samym wierszu). „Biorę” i akcje Claude wykonują się od razu. Pozostałe (powód, osoba, wynik z akceptującym) otwierają **jedno** `<dialog>` z jednym głównym polem i przyciskami „Anuluj” i potwierdzającym; `showModal()`, fokus na pierwszym polu, Esc zamyka. Szkic (`drafts` po `task.id`) i logika `ZLY_AKCEPTUJACY` (`needsAcceptorChoice`) zostają jak dziś, ale pola żyją w dialogu, więc odświeżenie listy w tle ich nie przebudowuje. Dialog zamyka się po sukcesie; po błędzie zostaje otwarty z komunikatem w statusie.

- [ ] **Krok 1: Test:** `action-info.test.ts` sprawdza, że `ACTION_HINTS` ma wpis dla każdej akcji z `Action` (lista kluczy równa zestawowi z `actions.ts`) i że żaden opis nie jest pusty.
- [ ] **Krok 2: Uruchom (FAIL), zaimplementuj `action-info.ts`, uruchom (PASS).**
- [ ] **Krok 3: Przebuduj `task-actions.ts`** zgodnie z zachowaniem wyżej. Funkcje `reasonForm`, `personForm`, `submitForm`, `sendSubmit`, `fillPeople` zostają, tylko operują na elementach dialogu zamiast `li`.
- [ ] **Krok 4: CSS** wierszy akcji i dialogu (`dialog::backdrop`, szerokość `min(92vw, 28rem)`).
- [ ] **Krok 5: Automatyczne:** `npx vitest run && npx tsc --noEmit`.
- [ ] **Krok 6: Ręcznie na pilocie** (każda akcja z tabeli §5.2 specyfikacji, zrzut ekranu szczegółów na 340 px: żadna etykieta ani opis nie jest obcięty). „Oddaj do akceptacji” na zadaniu zleconym sobie pokazuje wybór akceptującego (poprawka Q6 jest wdrożona), nie „BLAD 400”. Odświeżenie listy przy otwartym dialogu nie kasuje wpisanego tekstu.
- [ ] **Krok 7: Commit:** `feat(aplikacja): akcje z opisami i formularze w oknie dialogowym`.

---

### Task 5: usunięcie „Poproś o code review” z aplikacji

Decyzja Michała (2026-12-01, po zatwierdzeniu planu): GitHub nie jest odpowiedzialnością CogniFly, a przycisk też ma wylecieć; prośby o review będą sprawą skilla w Claude. Zadanie usuwa całą funkcję z klienta. Serwer (`POST /recenzje`) zostaje bez zmian: należy do osobnego projektu konektora.

**Pliki:**
- Delete: `aplikacja/src/windows/screens/review-request.ts`
- Modify: `aplikacja/main.html` (usuń `#review-open`, `#review-form` i cały formularz), `aplikacja/src/windows/main.ts` (usuń import i `mountReviewRequest`), `aplikacja/src/windows/protocol.ts` (usuń `'review.request'`), `aplikacja/src/logic/controller.ts` (usuń handler `review.request` i `requestReview`), `aplikacja/src/logic/api.ts` (usuń `requestReview` i pomocnik odczytu id zadania prośby, jeśli nie jest już używany), `aplikacja/src/style.css` (usuń reguły wyłącznie dla formularza prośby, jeśli takie są)
- Modify tests: `aplikacja/test/controller.test.ts` (usuń przypadki `review.request`, w tym w macierzach licencji i parametrów), `aplikacja/test/api.test.ts` (usuń testy `requestReview`)

**Zachowanie:** nic w aplikacji nie wysyła `POST /recenzje`; `grep -rn "review.request\|requestReview\|review-open\|review-form" aplikacja/src aplikacja/test aplikacja/main.html` nie zwraca niczego. Reszta rpc działa bez zmian.

- [ ] **Krok 1: Usuń testy** funkcji (to jedyne „testy” tego zadania: ich zniknięcie ma być jedyną zmianą wyniku), potem kod z wymienionych plików. Bez nowych testów: usuwamy zachowanie.
- [ ] **Krok 2: Sprawdzenia:** `cd aplikacja && npx vitest run && npx tsc --noEmit` zielone; `grep` z zachowania wyżej puste.
- [ ] **Krok 3: Commit:** `refactor(aplikacja): usuń prośbę o code review z klienta (GitHub poza CogniFly)`.

---

### Task 6: rozdzielacze, nakładka paska bocznego i tryb jednego panelu

**Pliki:**
- Modify: `aplikacja/src/windows/main.ts` (lub nowy `aplikacja/src/windows/layout-controls.ts`, jeśli `main.ts` przekroczy ok. 200 linii), `aplikacja/main.html`, `aplikacja/src/style.css`

**Interfaces:**
- Consumes: `layoutMode`, `clampPanes`, `parseLayout`, `serializeLayout`, `DEFAULT_PANES`, `SIDE_RANGE`, `LIST_MIN`, `DETAIL_MIN` (Zadanie 2).
- Produces: `mountLayout(): void` (jedno wywołanie w `main()`).

**Zachowanie:**
- Tryb `three`: dwa rozdzielacze (`role="separator"`, `tabindex="0"`) przeciągane pointer events (`setPointerCapture`), strzałki ←/→ zmieniają o 8 px. Przeciągnięcie ustawia `--side` i `--list` przez `style.setProperty` na `#app` i po zakończeniu zapisuje `serializeLayout` do `localStorage` (w `try/catch`). Dwuklik przywraca `DEFAULT_PANES` i usuwa zapis. Przy starcie i przy każdym `resize` wartości wchodzą przez `clampPanes(parseLayout(zapis), innerWidth)`; nic się nie zapisuje przy samym `resize`.
- Tryb `two`: przycisk ☰ w pasku ikon otwiera pełny panel boczny jako nakładkę (`#sidebar[data-open="true"]`), zamyka klik poza nim i Esc; wybór sekcji też zamyka.
- Tryb `one`: wybór wiersza pokazuje szczegóły na całą szerokość z przyciskiem „← Wstecz” (wraca do listy, zaznaczenie zostaje); przy zwężeniu do `one` z już wybranym zadaniem pokazuje się szczegóły (szczegóły mają pierwszeństwo), a przy rozszerzeniu do `two`/`three` oba panele są widoczne.

- [ ] **Krok 1: Zaimplementuj `mountLayout`** według zachowania wyżej (logika liczb tylko przez funkcje z Zadania 2).
- [ ] **Krok 2: Automatyczne:** `npx vitest run && npx tsc --noEmit`.
- [ ] **Krok 3: Ręcznie, trzy szerokości (sprawdzian §7 specyfikacji, punkty 1 do 3 i 5):** 900 px (przeciągnij rozdzielacz, uruchom aplikację ponownie: szerokość zapamiętana; dwuklik: domyślna), 700 px (☰ otwiera nakładkę), 420 px (lista, wiersz, „← Wstecz”). Wymuś uszkodzony zapis (`localStorage.setItem('cognifly.layout','{x')` w konsoli webview) i uruchom ponownie: układ domyślny, bez błędu w konsoli.
- [ ] **Krok 4: Commit:** `feat(aplikacja): rozdzielacze, nakładka paska bocznego i tryb jednego panelu`.

---

### Task 7: sprawdzian końcowy

**Pliki:**
- Modify: `docs/superpowers/specs/2026-12-01-cognifly-okno-aplikacji-design.md` (tylko dopisek „Odbiór” na końcu, jeśli sprawdzian wykaże odstępstwa)

- [ ] **Krok 1:** `cd aplikacja && npx vitest run && npx tsc --noEmit`; z korzenia repozytorium pełny zestaw testów pakietów, których dotknięto (`aplikacja`).
- [ ] **Krok 2:** Przejdź sprawdzian z §7 specyfikacji punkt po punkcie na aplikacji dev i w raporcie napisz dla każdego punktu: sprawdzone (jak) albo niesprawdzone (czemu).
- [ ] **Krok 3:** Sprawdź w konsoli webview, że nie ma naruszeń CSP (`Refused to apply inline style`) i błędów JS.
- [ ] **Krok 4:** Jeśli jakiś punkt nie działa lub odbiega od specyfikacji, dopisz sekcję „Odbiór” w specyfikacji (co odbiega i czemu), nie zmieniając zatwierdzonego tekstu.
- [ ] **Krok 5: Commit** (jeśli była zmiana): `docs: odbiór układu okna`.
