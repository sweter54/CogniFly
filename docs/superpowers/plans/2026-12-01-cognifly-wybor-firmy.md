# CogniFly: wybór firmy i status połączenia: plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Spis firm ze statusami (gotowość, połączenie aktywnej) w Ustawieniach i w panelu bez dostępu do zadań; nigdy ciche przełączanie firmy.

**Architecture:** Czysta funkcja `companyRows` liczy wiersze z danych, które widok już ma albo dostaje nowo (członkostwa, aktywna firma, wyniki licencji). Kontroler tylko sprawdza licencje firm i trzyma wyniki w widoku. Okno rysuje wspólny element listy firm.

**Tech Stack:** TypeScript, Vitest (węzeł, bez DOM), Tauri, WKWebView, bez frameworka.

**Spec:** `docs/superpowers/specs/2026-12-01-cognifly-wybor-firmy-design.md`

## Global Constraints

- Gotowa firma = członek + licencja `active` + tryb `cdc`. Powody po polsku, jeden na wiersz, kolejność: licencja, potem tryb.
- Licencja jednej firmy: limit 8 s; wynik ważny 5 min (`ACCESS_EVERY_MS`); „Odśwież” omija pamięć; błąd jednej firmy nie blokuje reszty.
- Status połączenia (`link`) tylko dla firmy aktywnej: `sprawdzam`, `ok`, `brak`, `odmowa`; nieaktywne mają `''`.
- Wiersze alfabetycznie po `firma`. Spis rysuje się od razu, wyniki dochodzą po kolei.
- Dane z sieci (nazwy firm, identyfikatory osób) tylko przez `textContent`; CSP `style-src 'self'` (stylowanie przez klasy CSS).
- Nie dotykamy Heartwooda ani serwera. Brak nowych zapytań poza `GET /access` dla firm osoby.

## Review Focus

- Nazwa firmy z `<b>` i `&` pokazuje się jako tekst.
- Licencja jednej firmy wisi: pozostałe wiersze i „Odśwież” działają.
- Wynik licencji spóźniony po zmianie firmy lub wylogowaniu jest odrzucany.
- Żadna firma nie jest gotowa: panel z powodami i „Spróbuj ponownie”.
- Zapamiętana firma niegotowa, inna gotowa: start nie przełącza po cichu i nie pokazuje pustej skrzynki.

---

### Task 1: Czyste reguły wierszy i statusu połączenia

**Files:**
- Create: `aplikacja/src/logic/company-rows.ts`, `aplikacja/test/company-rows.test.ts`
- Modify: `aplikacja/src/logic/access.ts` (export `reasonText`), `aplikacja/src/logic/link-state.ts`, `aplikacja/test/access.test.ts`, `aplikacja/test/link-state.test.ts`

**Interfaces:**
- Produces: `reasonText(reason: string): string` (tekst powodu bez przedrostka „Brak dostępu do CogniFly: ”; `accessMessage` z niego korzysta).
- Produces: `type Licence = { state: 'pending' } | { state: 'unchecked' } | { state: 'active' } | { state: 'inactive'; reason: string }`; `type LinkStatus = 'sprawdzam' | 'ok' | 'brak' | 'odmowa' | ''`; `interface CompanyRow { firma: string; osoba: string; active: boolean; ready: boolean; reason: string; link: LinkStatus }`.
- Produces: `companyRows(companies: readonly Membership[], active: string, licences: Readonly<Record<string, Licence>>, link: LinkStatus): CompanyRow[]` (`Membership` jak w `Me.companies` z `api.ts`).
- Produces: `linkStatus(view: LinkView): LinkStatus`; `LinkView` dostaje `chooseCompany: boolean`; `linkState` zwraca `down: true` z tekstem „Wybierz firmę, w której chcesz pracować.” gdy `chooseCompany` (po sprawdzeniu `loggedIn` i `workFolder`, przed `tasksNote`).

- [ ] **Step 1: Testy (czerwone)**
  - `access.test.ts`: `reasonText('NO_LICENCE')` = `'firma nie ma licencji na CogniFly.'`; nieznany kod → `'odmowa dostępu (X_Y).'`; `accessMessage` zachowuje dotychczasowy wynik.
  - `company-rows.test.ts`: `ready_needs_active_licence_and_cdc_mode`; `reason_is_licence_first_then_mode` (np. inactive `NO_LICENCE` + `stare` → powód licencji; active + `stare` → „zadania tej firmy jeszcze nie przeszły do CDC”; active + `przerwa` → „przełączanie zadań w toku”); `missing_licence_is_pending_with_sprawdzam_reason`; `unchecked_reason_is_nie_sprawdzono`; `only_the_active_row_has_a_link`; `rows_are_sorted_by_company_name`; `no_ready_company_gives_all_rows_not_ready`.
  - `link-state.test.ts`: `linkStatus` — `offline` → `brak` (także z notatką); notatka bez offline → `odmowa`; `updatedAt === null` bez błędu → `sprawdzam`; inaczej `ok`; `choose_company_is_a_lost_link_with_its_own_message`; wszystkie istniejące testy dostają `chooseCompany: false` w `view()`.
- [ ] **Step 2: Uruchom, potwierdź czerwone:** `node_modules/.bin/vitest run --project @cognifly/aplikacja aplikacja/test/company-rows.test.ts aplikacja/test/link-state.test.ts aplikacja/test/access.test.ts`
- [ ] **Step 3: Implementacja** według sygnatur wyżej; teksty powodów dokładnie jak w Global Constraints i w specyfikacji.
- [ ] **Step 4: Uruchom ten sam zestaw, zielone.**
- [ ] **Step 5: Commit** `feat(aplikacja): rules of company rows and link status`.

### Task 2: Kontroler: licencje firm, wybór przy starcie

**Files:**
- Modify: `aplikacja/src/logic/controller.ts`, `aplikacja/src/logic/access.ts` (parametr `timeoutMs` w `checkAccess`), `aplikacja/src/windows/protocol.ts`, `aplikacja/test/controller.test.ts`, `aplikacja/test/access.test.ts`

**Interfaces:**
- Consumes: `Licence`, `companyRows` nie (okno liczy wiersze), `checkAccess`, `ACCESS_EVERY_MS` z Task 1 i `access.ts`.
- Produces: `InboxView` dostaje `companies: Membership[]` (z `GET /ja`), `company: string` (aktywna), `licences: Record<string, Licence>`, `chooseCompany: boolean`; wartości początkowe `[]`, `''`, `{}`, `false`; `chooseCompany` zerowane przy zmianie firmy i wylogowaniu.
- Produces: `checkAccess(fetchFn, identityUrl, accessToken, company, timeoutMs?)` (domyślnie jak dziś).
- Produces: metoda `company.status` w `Methods`: `{ params: { force?: boolean }; result: { ok: true } }`; po niej widok niesie wyniki.

- [ ] **Step 1: Testy (czerwone)** w `controller.test.ts` (ten sam sposób budowy kontrolera i portów co sąsiednie testy):
  - `company_status_checks_every_company_and_fills_the_view` (trzy firmy, wyniki aktywna/nieaktywna z `NO_LICENCE`).
  - `a_company_that_does_not_answer_is_unchecked_and_the_others_are_kept`.
  - `company_status_uses_the_cache_for_five_minutes_and_force_skips_it`.
  - `a_result_arriving_after_a_company_switch_is_dropped`.
  - `a_result_arriving_after_logout_is_dropped`.
  - `start_with_a_stored_company_not_in_cdc_and_another_in_cdc_asks_for_a_choice` (widok: `chooseCompany: true`, bez zadań, demon plików zatrzymany, firma nie zmieniona).
  - `start_with_a_stored_company_in_cdc_keeps_it` i `start_with_one_company_still_switches_to_it`.
  - `choose_company_is_cleared_by_a_company_change`.
  - `access.test.ts`: `check_access_passes_the_timeout`.
- [ ] **Step 2: Uruchom, czerwone:** `node_modules/.bin/vitest run --project @cognifly/aplikacja aplikacja/test/controller.test.ts aplikacja/test/access.test.ts`
- [ ] **Step 3: Implementacja** w `controller.ts`:
  - `private async refreshLicences(force: boolean): Promise<void>`: dla firm z `this.me.companies`, które nie mają świeżego wyniku (chyba że `force`), ustaw `pending`, sprawdź równolegle `checkAccess` z limitem 8000 ms; wynik `active` lub `inactive` z kodem; brak odpowiedzi → `unchecked`; `LoginRequiredError` kończy sesję jak w `runAccessCheck`; wynik odrzucany, gdy epoka lub firma aktywna się zmieniła; każdy wynik od razu przez `update`.
  - Wywołanie `refreshLicences(false)` po udanym `loadIdentity`; handler `'company.status'`.
  - `fitCompany`: gdy zapamiętana firma jest na liście, jej `tryb !== 'cdc'` i inna firma ma `tryb === 'cdc'` → `update({ ...NO_TASKS, chooseCompany: true })`, `stopFiles`, log, zwrot `'choose'`. W gałęzi „nie jesteś członkiem, wiele firm” dodatkowo `chooseCompany: true`. `switchCompany` i wylogowanie ustawiają `chooseCompany: false` i aktualizują `company`.
- [ ] **Step 4: Uruchom ten sam zestaw, zielone, potem całość:** `node_modules/.bin/vitest run --project @cognifly/aplikacja` (wszystkie przechodzą) i `npx tsc --noEmit -p aplikacja`.
- [ ] **Step 5: Commit** `feat(aplikacja): licence status of every company and a choice at start`.

### Task 3: Okno: spis firm w Ustawieniach i w panelu

**Files:**
- Create: `aplikacja/src/windows/screens/company-list.ts`
- Modify: `aplikacja/main.html`, `aplikacja/src/style.css`, `aplikacja/src/windows/main.ts`, `aplikacja/src/windows/screens/settings.ts`
- Test: `aplikacja/test/company-rows.test.ts` (dopisane przypadki tekstów statusu) — DOM sprawdzamy ręcznie (Task 4)

**Interfaces:**
- Consumes: `companyRows`, `CompanyRow`, `linkStatus`, `linkState` (z `chooseCompany`), widok z nowymi polami, RPC `company.status`, `config.setCompany`.
- Produces: `renderCompanyList(root: HTMLElement, rows: CompanyRow[], pick: (firma: string) => void): void`; `statusText(row: CompanyRow): string` w `logic/company-rows.ts` (aktywna: „aktywna · połączona / brak połączenia / odmowa / sprawdzam połączenie…”; nieaktywna: „gotowa” albo powód).

- [ ] **Step 1: Test (czerwony)** `status_text_of_a_row`: aktywna z `ok` → „aktywna · połączona”; aktywna `brak` → „aktywna · brak połączenia”; nieaktywna gotowa → „gotowa”; nieaktywna niegotowa → powód.
- [ ] **Step 2: Implementacja:**
  - `statusText` w `company-rows.ts`.
  - `company-list.ts`: lista `<ul class="companies">`, wiersz: nazwa (`<strong>`), `osoba`, tekst statusu (`textContent`); przycisk „Wybierz” tylko dla wiersza gotowego i nieaktywnego; aktywny wiersz oznaczony `data-active="true"`; niegotowy `data-ready="false"`.
  - `main.html`: w Ustawieniach zamiast „Firma” i listy rozwijanej `<div id="company-list">` i przycisk „Odśwież” (`#company-refresh`); w panelu `#screen-nolink` dodaj `<div id="nolink-companies">`, przycisk „Zmień firmę” zmień na „Ustawienia”.
  - `style.css`: klasy `.companies`, `.companies li` (siatka: nazwa, osoba, status, przycisk), `[data-active="true"]`, `[data-ready="false"]` (przygaszone).
  - `main.ts`: `renderCompanies()` liczy wiersze z widoku (`companyRows(view.companies, view.company, view.licences, linkStatus(view))`) i rysuje w obu miejscach; wywoływana w `go`, `apply`; przy wejściu do Ustawień lub panelu raz wywołuje `company.status` (bez `force`); „Odśwież” wywołuje z `force: true` i jest wyłączony ze statusem „Sprawdzam…” do zmiany widoku; wybór wiersza = `config.setCompany`, potem odświeżenie widoku. `renderChrome` używa `linkState` z `chooseCompany`.
  - `settings.ts`: usuń `renderCompany`, `changeCompany` i obsługę `#company-select`.
- [ ] **Step 3: Testy i typy:** `node_modules/.bin/vitest run --project @cognifly/aplikacja` i `npx tsc --noEmit -p aplikacja`, zielone.
- [ ] **Step 4: Commit** `feat(aplikacja): company list with statuses in settings and in the no-link panel`.

### Task 4: Przebudowa i sprawdzenie w oknie

**Files:** brak zmian w kodzie.

- [ ] **Step 1:** `cd aplikacja && npm run tauri build -- --bundles app`; zamknij aplikację, zainstaluj do `/Applications/CogniFly.app` (stara wersja do katalogu roboczego), uruchom.
- [ ] **Step 2: Ręcznie (Michał):** start z zapamiętaną `pilot-bearly` pokazuje spis i prośbę o wybór; wybór `pilot` otwiera skrzynkę; Ustawienia pokazują trzy wiersze z prawdziwymi statusami; wyłączenie internetu pokazuje panel z „Spróbuj ponownie”.
- [ ] **Step 3:** Poprawki z zauważonych usterek w osobnym commicie; push dopiero za zgodą.
