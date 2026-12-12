# CogniFly: skille i agenci firmy (2026-12-11)

Zlecenie Michała: „zlec cognifly adaptacje oraz stworzenie panelu pobierana wysylania zmiany w skillach oraz
wybierania agentow spisywania ich listowania oraz wybierania ich podczas wybierania sesji w claude dla zadania”.

Podstawa: repozytorium skilli i agentów jest już scalone w CDC (PR sweter54/CDC#38, migracja 023), Heartwood
(klient `heartwood skille`, PR #41 i #43, trasy `snapshot`/`download`) i Platformie (limity planu, `endpoints`
w `/me`, PR #42). Ustalenia: notatka `2026-12-11-repozytorium-skilli-v2.md` (v4, punkt 3, 3.9–3.12).

Słowniczek:
- **MCS**: katalog skilli i agentów naszej firmy w Platformie. Admin firmy instaluje z niego pozycje w CDC.
- **Źródło**: pliki, które się edytuje w Heartwood (`claude/…` firmy albo `Prywatne/skille|agenci/…`).
- **Wydanie (wersja)**: niezmienna kopia źródła w CDC z numerem 1, 2, 3…; jedna jest przypięta.
- **Pozycja na dysku**: to, czego używa Claude, w `<folder firmy>/.claude/skills/<nazwa>/` albo
  `<folder firmy>/.claude/agents/<nazwa>.md`. Zapisuje je tylko klient Heartwood.
- **Nazwa na dysku**: uchwyt z CDC; dla pozycji prywatnych `moj-<uchwyt>`; dla pozycji MCS uchwyt bez końcówki
  `-v<n>`. Klient Heartwood ustawia `name:` we frontmatterze na tę samą nazwę, więc Claude Code zna agenta
  pod nazwą na dysku.

## Stan dziś (sprawdzony w kodzie, `origin/main` każdego repo)

- **CDC (REST, `/orgs/{org}/…`, token dostępu osoby z tej samej puli Cognito):**
  - `GET agents`: agenci, których osoba widzi (firma i jej prywatni, także wyłączeni), z `id`, `handle`,
    `scope firma|osoba`, `source heartwood|katalog|wlasny`, `status aktywny|wylaczony`, `pinnedRelease`,
    `version`.
  - `PATCH agents/{id}` z `If-Match: <version>`, body `{status}`. Firma: tylko admin (`403 FORBIDDEN`,
    `reason ADMIN_ONLY`). Osoba: tylko właściciel. Włączenie własnej pozycji sprawdza limit planu
    (`403 PLAN_LIMIT {limit, kind}`, `403 NOT_IN_PLAN`, `503 SOURCE_UNAVAILABLE {source: platforma}` po 7 dniach
    bez Platformy). Konflikt wersji: `409 VERSION_CONFLICT`.
  - `POST releases/preview {kind: skill|agent, scope: firma|osoba, handle}` → `{exists, item?, pinned?, files[],
    diff, pending[], checks[{code, message, path?}], agentsUsing[]}`. Podgląd nie odrzuca; problemy są
    w `checks` (m.in. `LIMIT`, `BLOKADA`).
  - `POST releases {kind, scope, handle, files: [{path, versionId, sha256, author?}], note?}` → `201 {item,
    release}`, wydanie przypięte. Odrzuca `422 RELEASE_CHECKS {checks}` (w tym `BLOKADA` i `ZLA_SUMA`),
    `409 CONFLICT`, `403`, `503`. Źródło: firma `ws:claude` (`<uchwyt>/`, `_agenci/<uchwyt>.md`, tylko admin),
    osoba `user:<sub>` (`skille/<uchwyt>/`, `agenci/<uchwyt>.md`, tylko właściciel).
  - **Nie ma** pojęcia „wybranego agenta osoby” ani trasy, z której klient odczyta limity planu.
- **Heartwood klient:** `heartwood --config <cfg> --folder <folder firmy> skille --json` (lista, bez demona,
  jedna linia JSON `{firms:[{org, folder, items[{name, kind, source, installed, released, state}], foreign,
  above, warnings, notice, error}], personal}`) i `… skille aktualizuj [nazwa]` (tylko tekst; z nazwą bierze tę
  pozycję i skille agenta). Stany: `nowy`, `aktualny`, `do aktualizacji`, `do usunięcia` (wyłączone, usunięte
  i wycofane to `do usunięcia`, aż `aktualizuj` je skasuje). Zmienione lokalnie pliki przenosi do
  `.claude/kopie/`. Kod wyjścia 1 przy błędzie.
- **Heartwood demon:** gniazdo ma `send {paths, all, comment?, keepLock, space?}`; aplikacja nie przepuszcza go
  dziś (`ALLOWED` w `socket.rs`). `status` podaje przestrzenie na tym komputerze (`spaces`) i niewysłane zmiany
  (`pending`, z przestrzenią i ścieżką). `files {space, folder}` podaje zawartość folderu.
- **Platforma:** `/me` nie podaje limitów skilli i agentów. Konektor `platforma-firmy` ma tylko odczyt list.
- **Claude Desktop:** link `claude://code/new` ma tylko `q` i `folder` (bez parametru agenta). Claude Code
  szuka agentów w `.claude/agents/` od folderu sesji w górę i przeładowuje je w trakcie sesji. Agenta można
  wskazać w treści (`@agent-<nazwa>`) albo kluczem `agent` w ustawieniach folderu (cała sesja jako ten agent;
  dla aplikacji desktopowej nieudokumentowane).
- **CogniFly dziś:** „Pracuj w Claude” otwiera sesję w **folderze pracy** (`config.workFolder`), a nie w folderze
  firmy (`companyRoot`, np. `<praca>/Pliki/<firma>`). Skille i agenci firmy leżą w `<folder firmy>/.claude/`,
  więc dziś sesja ich nie widzi. `/ja` CogniFly nie podaje roli w firmie. Aplikacja zna `sub` osoby (`/ja`).

## 1. Cele

- **C1. Adaptacja:** sesja Claude dla zadania startuje w folderze firmy, więc widzi skille i agentów tej firmy.
- **C2. Lista:** osoba widzi w aplikacji skille i agentów swojej firmy: nazwa, rodzaj, źródło (firma, MCS,
  prywatny, a osobno „nie z Heartwood”), wersja zainstalowana, wersja wydana, stan.
- **C3. Pobieranie:** osoba jednym przyciskiem pobiera nowe wersje (wszystko albo jedną pozycję).
- **C4. Wysyłanie zmian:** osoba, która zmieniła źródło skilla albo agenta, wysyła zmiany do Heartwood i wydaje
  nową wersję dokładnie tej treści, którą zobaczyła w podglądzie. Firma: admin. Prywatne: właściciel.
- **C5. Agenci:** osoba widzi agentów firmy i swoich prywatnych, ich stan (aktywny, wyłączony), włącza albo
  wyłącza agenta, do którego ma prawo, w granicach planu, i wybiera swojego domyślnego agenta.
- **C6. Wybór agenta do zadania:** przy „Pracuj w Claude” osoba wybiera agenta (albo „bez agenta”), a sesja
  startuje w folderze firmy z tym agentem.

Po czym poznamy (test w pilot-ksiegowosc, po wdrożeniu repozytorium na test):
1. Malwina otwiera ekran „Skille i agenci”: widzi wiersz `zamkniecie-miesiaca`, rodzaj skill, źródło firma,
   zainstalowana „—”, wydana 1, stan `nowy`.
2. Klika „Pobierz wszystko”: wiersz ma stan `aktualny`, folder jest w `<folder firmy>/.claude/skills/`.
3. Michał zmienia `claude/zamkniecie-miesiaca/SKILL.md`. W sekcji „Źródła” klika przy nim „Wydaj”, potem
   „Wyślij zmiany”, widzi podgląd (zmieniony plik, autor, sprawdzenia) i klika „Wydaj wersję”. U Malwiny po
   odświeżeniu stan `do aktualizacji`.
4. Malwina wyłącza swojego prywatnego agenta i włącza drugiego; przy przekroczeniu planu widzi komunikat
   o limicie z liczbą.
5. Malwina przy zadaniu klika „Pracuj w Claude”, wybiera agenta `ksiegowa`: Claude Desktop otwiera sesję
   w folderze firmy z treścią zaczynającą się od `@agent-ksiegowa`.

## 2. Wymagania

- **W1.** Folder sesji = folder firmy, gdy jest gotowy (punkt 3a); inaczej jak dziś folder pracy.
- **W2.** Aplikacja uruchamia klienta Heartwood (`skille --json`, `skille aktualizuj [nazwa]`) z tym samym
  plikiem konfiguracji i binarką co demon, z folderem firmy, bez powłoki.
- **W3.** Aplikacja czyta z CDC listę agentów, zmienia ich `status` i robi podgląd i wydanie (te same zasady co
  klient zadań: tylko `https` na hoście z konfiguracji, token osoby).
- **W4.** Wydanie: lista źródeł, podgląd z CDC, wysłanie niewysłanych zmian (demon), potwierdzenie, wydanie
  z listą plików z podglądu.
- **W5.** Agent do zadania: tylko agent, który jest na dysku firmy. Wybór pamiętany lokalnie dla firmy.
- **W6.** O prawach decyduje CDC (admin, właściciel, limity); aplikacja pokazuje jej odmowę po polsku.

## 3. Najprostsze rozwiązanie

### a) Adaptacja sesji (W1)

- **Folder firmy jest gotowy**, gdy nadzorca Heartwood ma stan `running`, a jego `root` jest równy
  `companyRoot(workFolder, firma, filesFolders)`.
- `claudeLink(taskId, folder, title?, agent?)`: `folder` to folder firmy, gdy jest gotowy, inaczej `workFolder`
  (dziś). Treść jak dziś: `Pracuj nad zadaniem CogniFly <id>` i opcjonalnie `. Nazwij tę sesję: „<tytuł>”.`;
  z agentem na początku `@agent-<nazwa> ` (spacja).

### b) Ekran „Skille i agenci” (C2, C3)

Nowy ekran w pasku bocznym obok „Pliki”, zawsze dla bieżącej firmy (zmiana firmy czyści ekran). Trzy sekcje:
„Na tym komputerze”, „Agenci”, „Źródła”. Odświeżany przy wejściu na ekran i przyciskiem odświeżania (ikona jak
w „Pliki”), bez odpytywania w tle (v4: pracownik dowiaduje się o nowościach na pytanie).

**Komenda Tauri `heartwood_skills { update: null | "" | "<nazwa>" }`:**
- `null` → `skille --json`, czas do 30 s; `""` → `skille aktualizuj`; `"<nazwa>"` → `skille aktualizuj <nazwa>`,
  oba do 300 s.
- Binarka i plik konfiguracji z tej samej funkcji co start demona (`prepare`), `--folder` = `root` nadzorcy.
  Argumenty tablicą, bez powłoki. Wyjście do 1 MiB.
- Nazwa przechodzi regułę nazwy na dysku `^(moj-)?[a-z0-9][a-z0-9-]{0,62}$` (w TS i w Rust).
- Wynik: `{code, stdout}`; dla listy JSON parsowany w TS. Z `--folder` klient zwraca dokładnie jedną firmę;
  inna liczba to błąd „Nie udało się odczytać listy skilli”.

**Sekcja „Na tym komputerze”** (z `skille --json`):
- Tabela `items`: nazwa, rodzaj, źródło, zainstalowana, wydana, stan.
- Nad tabelą `notice` albo `error` jako jedna skrócona linia (to dane).
- Pod tabelą zwinięta lista „Nie z Heartwood” (`foreign`, `above`, `personal`) tylko do odczytu i ostrzeżenia
  (`warnings`).
- „Pobierz wszystko” (aktywne, gdy jest wiersz inny niż `aktualny`) i przy wierszu `nowy`, `do aktualizacji`
  przycisk „Pobierz” (dla agenta klient dociąga jego skille). W trakcie: „Pobieranie…”, przyciski nieaktywne.
  Po zakończeniu lista odświeża się, a tekst klienta (linie „zainstalowany”, „przeniesiono do …”) pokazuje się
  pod przyciskiem.

### c) Agenci (C5)

- Wiersze z CDC `GET agents`, połączone z listą klienta po nazwie na dysku (osoba: `moj-<handle>`; katalog:
  `handle` bez `-v<n>`; reszta: `handle`).
- Kolumny: nazwa, zakres (firma/prywatny), źródło, wydana wersja, stan (aktywny/wyłączony), na dysku (tak, gdy
  wiersz klienta ma `installed` i stan inny niż `do usunięcia`).
- Przełącznik „aktywny”: `PATCH agents/{id} {status}` z `If-Match`. Polskie teksty odmów: `ADMIN_ONLY`
  („Agentów firmy włącza i wyłącza admin firmy”), `PLAN_LIMIT` („Plan pozwala na N aktywnych agentów; wyłącz
  innego”), `NOT_IN_PLAN`, `SOURCE_UNAVAILABLE` („CDC nie może sprawdzić planu w Platformie; spróbuj później”),
  `VERSION_CONFLICT` (lista się odświeża, „Agent zmienił się w międzyczasie”). Wyłączenie zwalnia miejsce
  w limicie; agent zniknie z dysku przy najbliższym „Pobierz”.
- **Domyślny agent:** przy każdym agencie na dysku przycisk opcji „domyślny” (plus „bez agenta”). Zapamiętany
  lokalnie dla firmy. Ten sam zapis zmienia wybór przy zadaniu (punkt e): jedno pojęcie, ostatni wybór.

### d) Źródła: wysyłanie zmian i wydanie wersji (C4)

- **Lista źródeł** (demon): przestrzenie z `status.spaces`:
  - `ws:claude`, jeśli jest na tym komputerze: `files {space: 'ws:claude', folder: ''}` → foldery (skille
    firmy), oraz `files {…, folder: '_agenci'}` → pliki `*.md` (agenci firmy);
  - `user:<sub>` (Prywatne): `files {folder: 'skille'}` → foldery, `files {folder: 'agenci'}` → pliki `*.md`.
  - Nazwy, które nie pasują do reguły uchwytu, są pomijane.
- Podpis sekcji: „Źródła do edycji. Claude używa wersji pobranych w sekcji wyżej.”
- Przy źródle znacznik „niewysłane zmiany”, gdy `status.pending` ma wpis tej przestrzeni pod jego ścieżką.
- **„Wydaj” przy źródle** otwiera okno:
  1. Gdy są niewysłane zmiany: przycisk „Wyślij zmiany” (demon `send {paths, space, keepLock: false}`;
     `send` dochodzi do `ALLOWED`, czas 120 s). Po wysłaniu dalej.
  2. CDC `POST releases/preview` (scope `firma` dla `ws:claude`, `osoba` dla `user:<sub>`).
  3. Okno pokazuje: pliki z autorami, różnicę względem przypiętej wersji, sprawdzenia, agentów używających
     skilla, a z `pending` — kto edytuje który plik („Ania edytuje SKILL.md od 10:12”).
  4. „Wydaj wersję” jest aktywne, gdy `checks` jest puste. Każde sprawdzenie (także `BLOKADA`, `LIMIT`) blokuje
     przycisk i jest wypisane z komunikatem CDC. Blokada innej osoby: „Poproś <osoba> o wysłanie albo zwolnienie
     pliku” (w aplikacji nie łamiemy cudzych blokad).
  5. Wydanie: `POST releases` z tablicą `files` z podglądu bez zmian (`path`, `versionId`, `sha256`, `author`)
     i notatką. Odmowa `422` pokazuje nowe `checks` i każe zrobić podgląd jeszcze raz.
  6. Po wydaniu: „Wydano wersję N. Osoby dostaną ją po kliknięciu Pobierz.” i odświeżenie ekranu.
- Kto może: decyduje CDC (`ADMIN_ONLY` dla nie-admina w firmie). Aplikacja nie zna roli, więc pokazuje „Wydaj”
  przy źródłach `ws:claude` każdemu, kto ma tę przestrzeń na komputerze.

### e) Wybór agenta przy „Pracuj w Claude” (C6)

- Wznowienie zapamiętanego wątku (`threadLink`) bez zmian i bez wyboru.
- Nowa sesja: przy przycisku lista wyboru (czytana przy otwarciu, `skille --json`):
  - „bez agenta”;
  - agenci z `installed ≠ null` i stanem `aktualny` albo `do aktualizacji`;
  - agenci w stanie `nowy` z dopiskiem „pobierz”: wybranie pobiera go (`skille aktualizuj <nazwa>`), a potem
    otwiera sesję.
  - Wstępnie zaznaczony ostatni wybór dla firmy (punkt c), jeśli jest na liście.
- Folder firmy niegotowy: zamiast listy napis „Pliki firmy nie są gotowe” i sesja bez agenta w folderze pracy.
- Link według punktu a.

## 4. Jak to wybuchnie

1. **Folder firmy nie jest gotowy** (Heartwood nie działa, inny folder): sesja w złym folderze albo Claude Desktop
   odrzuca folder.
2. **Wtyczka CogniFly i autozapis** zakładają folder pracy (ścieżki w migawce względem `cwd`).
3. **Wstrzyknięcie:** nazwa agenta albo uchwyt z danych (CDC, dysk, demon) trafia do treści linku albo do
   argumentów procesu.
4. **Uruchomienie procesu:** zła binarka, inny plik konfiguracji niż demona, zawieszenie, ogromne wyjście.
5. **Klient Heartwood bez adresu CDC** (`notice`), z błędem CDC albo ze zmienionym JSON (inna wersja klienta).
6. **Pobranie nadpisuje zmiany osoby** w `.claude/skills/…`.
7. **Pobranie przerwane** (limit czasu) w połowie.
8. **Wydanie innej treści niż w podglądzie:** ktoś wysyła zmianę między podglądem a wydaniem.
9. **Pół-zmiany:** wydanie, gdy w źródle są niewysłane pliki (moje albo cudze).
10. **Brak prawa:** nie-admin klika „Wydaj” przy źródle firmy albo przełącza agenta firmy.
11. **Limity:** włączenie agenta ponad plan; Platforma niedostępna dłużej niż karencja.
12. **Wyścig wersji:** agent zmieniony w CDC między odczytem a przełączeniem.
13. **`@agent-…` nie działa** w aplikacji desktopowej tak, jak zakładamy (Claude deleguje zamiast prowadzić
    całą sesję jako agent, albo nie rozpoznaje).
14. **Agent wybrany, ale znika** z dysku albo jest wyłączony przed otwarciem sesji.
15. **Dwie firmy:** lista albo domyślny agent z innej firmy po zmianie firmy.
16. **Prywatność:** nazwy prywatnych pozycji w logach aplikacji.
17. **Długie operacje** blokują okno.
18. **Ludzie:** osoba nie wie, że po wydaniu trzeba kliknąć „Pobierz”; myli źródło w `claude/` ze skillem,
    którego używa Claude.

## 5. Naprawa

1. Gotowość według 3a; bez niej link z folderem pracy jak dziś i bez wyboru agenta.
2. Wtyczka nie zależy od folderu (sprawdzone: `cwd` służy tylko do skracania ścieżek w migawce). Bez zmian.
3. Nazwa na dysku i uchwyt przechodzą regułę `^(moj-)?[a-z0-9][a-z0-9-]{0,62}$` w TS i Rust; inaczej odmowa.
   Proces dostaje argumenty tablicą, bez powłoki. Do treści linku idzie tylko sprawdzona nazwa.
4. Binarka i plik konfiguracji z `prepare` (jak demon), czasy 30/300 s, wyjście do 1 MiB; przekroczenie to
   `TIMEOUT`/`BAD_RESPONSE` z polskim tekstem.
5. `notice`/`error` jako jedna linia nad tabelą. Nieznany kształt JSON albo kod 1 bez JSON: „Nie udało się
   odczytać listy skilli. Sprawdź, czy Heartwood jest aktualny.”
6. Robi to klient Heartwood (kopie w `.claude/kopie/…`). Aplikacja pokazuje jego linię „przeniesiono do …”.
7. Klient zapisuje każdą pozycję przez folder tymczasowy i `rename`; przerwanie zostawia stare albo nowe.
   Aplikacja mówi „Pobieranie przerwane; kliknij Pobierz jeszcze raz” i odświeża listę.
8. Wydanie wysyła `files` z `versionId` z podglądu; CDC pobiera dokładnie te wersje.
9. Najpierw „Wyślij zmiany” (moje), potem podgląd. Cudze niewysłane zmiany dają `BLOKADA`: przycisk nieaktywny,
   tekst z nazwą osoby. **Zostawiamy świadomie:** aplikacja nie łamie cudzych blokad (admin może przez skill
   `platforma` albo Pliki).
10. CDC odmawia (`ADMIN_ONLY`), aplikacja pokazuje tekst. **Zostawiamy świadomie:** nie-admin widzi przycisk,
    bo `/ja` nie podaje roli.
11. Odmowa CDC z liczbą limitu i tekst dla `SOURCE_UNAVAILABLE`. **Zostawiamy świadomie:** aplikacja nie
    pokazuje „n/limit” z góry (nie ma trasy).
12. `If-Match` z wersją; `VERSION_CONFLICT` odświeża listę z tekstem.
13. **Do sprawdzenia na żywo przed scaleniem:** czy `@agent-<nazwa>` w treści prowadzi sesję jako agent. Jeśli
    tylko deleguje, i tak działa (agent robi zadanie); wynik wpisujemy do tego projektu. **Zostawiamy
    świadomie:** nie piszemy klucza `agent` do ustawień folderu firmy, bo zmieniłby każdą sesję w tym folderze
    (także równoległe).
14. Lista wyboru czytana przy otwarciu; agenci `do usunięcia` (wyłączeni, usunięci) nie są na liście.
15. Ekran i domyślny agent zawsze dla bieżącej firmy; zmiana firmy czyści ekran (jak „Pliki”).
16. Do logu idą tylko kody błędów, bez nazw pozycji.
17. Wywołania asynchroniczne; przyciski „Pobieranie…”/„Wysyłanie…”/„Wydawanie…” i nieaktywne do końca.
18. Komunikat po wydaniu i podpis sekcji „Źródła” (punkt 3d).

## Poza zakresem (świadomie)

- Włączanie i wyłączanie **skilli** z aplikacji (zlecenie mówi o wyborze agentów; skille admin wyłącza przez skill
  `platforma` albo CDC).
- Kopiowanie agenta do innej firmy, agenci na całe konto (v4 punkt 5: w przyszłości).
- Instalacja i podbijanie pozycji z katalogu MCS (admin robi to w CDC; Platforma nie ma tych tras).
- Ustawianie odbiorców (`who`, `users`), przypinanie starszej wersji, usuwanie wydań i pozycji.
- Tworzenie nowego źródła z aplikacji: nowy skill to nowy folder w Heartwood (przez Pliki albo Claude'a).
- Zmiany w CDC, Heartwood i Platformie: nie są potrzebne (demon ma już `send`; zmienia się tylko lista
  przepuszczanych komend w aplikacji).

## Pytanie do Michała

- **Q1.** Wybór agenta przez `@agent-<nazwa>` na początku treści linku (rekomendacja, bez zmian w plikach osoby)
  czy przez klucz `agent` w `<folder firmy>/.claude/settings.local.json` (cała sesja jako agent, ale także każda
  inna sesja w tym folderze)?

## Wytłumaczenie z powrotem (kroki 6–7)

Niezależny subagent, który znał tylko ten dokument, opowiedział go poprawnie w głównym przebiegu. Poprawione
w tekście po jego uwagach: jedna reguła nazwy; „nazwa na dysku” zdefiniowana (równa `name:`); tytuł sesji zostaje
w treści; skąd lista wyboru agentów i co z agentami spoza dysku; jedno pojęcie „domyślny = ostatni wybór”;
definicja gotowości folderu firmy; `BLOKADA` jako sprawdzenie blokujące i co przy cudzej blokadzie; skąd
aplikacja wie o niewysłanych zmianach (`status.pending`); kształt `files` w wydaniu; `send` istnieje w demonie;
skąd lista źródeł i `sub`; klucz łączenia agentów CDC z dyskiem; wyłączeni agenci poza listą wyboru; skille bez
przełącznika (poza zakresem); słowniczek z MCS; test 3 opisuje „Wydaj” w sekcji „Źródła”; `firms` z jedną firmą;
tekst dla `SOURCE_UNAVAILABLE`; usunięte pytanie Q2 (jeden ekran jest w projekcie); osobne czasy dla listy
i pobierania oraz co przy przerwaniu.


## Aktualizacja 2026-12-12 (po briefingu o mechanice CDC/Heartwood)

- Rola jest znana: CDC `GET /orgs/{org}/me` zwraca `role` (`admin|member`). Ekran „Źródła” pokazuje „Wydaj…” dla źródeł prywatnych (zawsze) i firmowych tylko adminowi; gdy CDC roli nie poda, nic nie jest ukrywane (CDC i tak odmówi `ADMIN_ONLY`). Wcześniejsze zdanie, że aplikacja roli nie zna, jest nieaktualne.
- Folder sesji dla zadania to `<root>/<firma>` (tam leży `.claude/`), zmiana firmy oznacza nową sesję; zgodne z implementacją.
- Znana luka poza CogniFly: blokady zadań `cdc:<id>` dają 403 `NOT_WRITER`, dopóki nikt nie ustawia `writer` przez `PUT /int/orgs/{org}/work/{workId}`. To decyzja po stronie CDC/Heartwood, aplikacja jej nie obchodzi.
- Brak w CDC tras „wybrany agent osoby” i „limity dla klienta”: domyślny agent zostaje lokalny, limit widać tylko z odmowy `PLAN_LIMIT` lub `checks: LIMIT`.

- Prawa per pozycja (CDC PR #43, niescalony i niewdrożony): `canEdit`, `canRelease`, `reason` na pozycjach `GET agents|skills|me/items`. CogniFly używa ich, gdy są: „Wydaj…” zależy od `canRelease`, przełącznik agenta jest wyłączony przy `canEdit === false`. Gdy pól brak (starszy CDC) albo pozycji jeszcze nie ma w CDC (pierwsze wydanie), wraca do roli z `/me`, a odmowa CDC jest ostateczna. Flagi nie obejmują prawa zapisu w Heartwood, limitu planu ani dostępności źródła.
