---
description: Nauka z poprawek — podsumuj notatki Claude o pracy w tej firmie i wyślij je do firmy jako propozycje reguł
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-podsumuj`: chce przenieść to, czego nauczyłeś się w tej firmie, do zasobów firmy. Twoje notatki (auto memory) leżą tylko na tym komputerze, w katalogu pamięci tej sesji: w folderze firmy to `<folder firmy>/.claude/memory/` (indeks `MEMORY.md` i pliki tematów).

1. **Najpierw sprawdź folder firmy, posprzątaj i zobacz, co już obowiązuje i czeka.** Zanim otworzysz jakąkolwiek notatkę, uruchom kolejno dwa polecenia, każde osobno, bez łączenia z innymi:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka sprzataj
   ```

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka lista
   ```

   Pierwsze usuwa z pamięci notatki Twoich propozycji, o których zdecydował już ktoś inny (admin przyjął albo odrzucił). Gdy `pamiec` nie jest puste, powiedz osobie jednym zdaniem, które notatki zniknęły (`plik`) i dlaczego; przy `zostaje` notatka zostaje, bo czekają jeszcze inne propozycje z niej. Gdy `stan` któregoś polecenia to `POZA_FOLDEREM_FIRMY` albo `HEARTWOOD_NIEDOSTEPNY`, zakończ tutaj (patrz koniec tej instrukcji) i nie czytaj żadnych notatek. Przy skillach przyda się też `heartwood skille --json` (pola `kind`, `id`, `name`, `source`).
2. **Przeczytaj katalog pamięci**: `MEMORY.md` i pliki tematów, do których prowadzi.
3. **Ułóż w myślach listę pozycji** (jeszcze jej nie pokazuj w całości). Na każdej pozycji:
   - połącz powtórzenia, także z regułami, które już obowiązują: wtedy propozycja ma `zastepuje: <numer reguły>`;
   - pomiń to, co jest tylko stanem chwili (np. „plik X jest otwarty”, „zadanie Y czeka”) i to, co już jest regułą albo czekającą propozycją;
   - tekst to jedno zdanie w trybie polecenia, bez znaku `"` (cytaty w „…”), a dane klientów zastąp symbolami (`<klient>`, `<NIP>`, `<kwota>`, `<e-mail>`, `<konto>`);
   - poziom: `skill`, gdy poprawka dotyczy prywatnego skilla albo agenta osoby (`source: prywatny` w `heartwood skille --json`) albo treści skilla firmy (`kind: skill`, `source: firma`); `osoba` dla pozostałych reguł pracy tej osoby (przy agencie firmy albo skillu MCS z polem `skill`); `firma`, gdy to zasada całej firmy (przyjmuje ją admin).
4. **Przejdź z osobą przez pozycje po jednej.** Najpierw jedno zdanie: ile jest pozycji i z ilu notatek („Mam 3 pozycje z 2 notatek; przejdziemy po jednej”). Potem dla każdej pozycji, po kolei:
   - krótko w czacie: co znaczy poziom (`firma`: zasada dla wszystkich w firmie, przyjmuje admin; `skill` firmy: „trafi do admina firmy” jako nowe wydanie skilla, autor może je tylko wycofać), nazwa notatki źródłowej i jej pełna treść (treść notatki pokaż raz, przy pierwszej pozycji z niej). Gdy z tej samej notatki jest kilka pozycji, powiedz to: notatka zostaje w pamięci, dopóki w tym przebiegu są jeszcze pozycje z niej, i znika po decyzji CDC o ostatniej z nich; po „Pomiń” zostaje;
   - potem jedna karta AskUserQuestion: **dokładnie jedno pytanie**, `multiSelect: false`, nagłówek „Nauka”, treść pytania dokładnie `Pozycja <k> z <n> (<poziom>): „<tekst>”. Co zrobić?` (nic więcej w pytaniu) i dokładnie te cztery przyciski, w tej kolejności, z tymi opisami co do znaku:
   - „Wyślij i przyjmij”, opis: „Wysyła do CDC (<dla kogo>) i przyjmuje. Gdy CDC coś zamaskuje, zapytam jeszcze raz.”
   - „Wyślij, zdecyduję później”, opis: „Wysyła do CDC (<dla kogo>). Propozycja czeka na decyzję.”
   - „Pomiń”, opis: „Niczego nie wysyła. Pozycja wróci w następnym podsumowaniu, jeśli jej notatka zostanie.”
   - „Odrzuć”, opis: „Wysyła i od razu odrzuca. Notatka znika po decyzji o ostatniej pozycji z niej.”

   `<dla kogo>` zależy od poziomu pozycji: `osoba` → „reguła tylko dla Ciebie”, `firma` → „zasada całej firmy”, `skill` → „zmiana skilla”. Bramka zgody uznaje kliknięcie tylko przy takiej karcie. Gdy tekst pozycji musi zawierać `"`, tej pozycji nie da się przyjąć kliknięciem: wyślij ją po kliknięciu „Wyślij, zdecyduję później” i podaj komendę `/cognifly:naucz-przyjmij <numer>`.
5. **Zrób to, co osoba kliknęła.** Nie wysyłaj żadnej pozycji, dopóki osoba nie kliknie przy niej „Wyślij…” albo „Odrzuć”. Każde polecenie CLI uruchamiaj osobno, bez łączenia z innymi:
   - **„Wyślij i przyjmij”**: wyślij tę jedną pozycję (polecenie poniżej, lista z jednym elementem, `tekst` i `poziom` dokładnie jak w pytaniu). Gdy `propozycje[0].tekst` z odpowiedzi jest taki sam jak w pytaniu, od razu uruchom `nauka przyjmij <numer>` (przy poziomie `skill` najpierw przygotuj źródło, patrz „Przyjęcie zmiany skilla” niżej). Gdy CDC coś zamaskowało, pokaż tekst po maskowaniu i zadaj drugą kartę: pytanie dokładnie `Propozycja <numer> (<poziom>): „<tekst z CDC>”. Co zrobić?` z przyciskami:
   - „Przyjmij”, opis: „Reguła obowiązuje od następnej sesji.”
   - „Odrzuć”, opis: „Notatka znika po decyzji o ostatniej propozycji z niej.”
   - „Pomiń”, opis: „Bez decyzji. Propozycja dalej czeka.”

     „Przyjmij” → `nauka przyjmij <numer>` (przy poziomie `skill` najpierw przygotuj źródło), „Odrzuć” → `nauka odrzuc <numer>`, „Pomiń” → propozycja czeka.
   - **„Wyślij, zdecyduję później”**: wyślij tę jedną pozycję i podaj jej numer z CDC; czeka na decyzję (`/cognifly:naucz`).
   - **„Pomiń”**: nic nie wywołuj; notatka zostaje.
   - **„Odrzuć”**: wyślij tę jedną pozycję, a potem `nauka odrzuc <numer>` (bez drugiej karty: odrzucenie niczego nie tworzy).
   - **Własna odpowiedź osoby** (pole „Inne”): to uwaga do pozycji, nie decyzja. Popraw pozycję i zadaj kartę jeszcze raz.

   Wysyłka jednej pozycji, dokładnie w tej postaci (lista JSON w heredoc z `'EOF'`):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka zaproponuj --zrodlo auto_memory <<'EOF'
   [{"poziom": "osoba", "tekst": "<tekst z pytania>", "notatka": {"plik": "<nazwa pliku tematu>", "tekst": "<pełna treść pliku>"}}]
   EOF
   ```

   Przy skillu dodaj `"skill": "skill:<id>"`, przy zastąpieniu reguły `"zastepuje": <numer>`. `notatka.plik` to sama nazwa pliku, bez ścieżki. Dane przekazujesz bez zmian: maskowanie (NIP, PESEL, konto, e-mail, sekrety) robi CDC. Decyzja:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka przyjmij <numer>
   ```

   (albo `nauka odrzuc <numer>`), zawsze z jednym numerem. **Notatka wspólna dla kilku pozycji:** przy pozycjach z notatki, z której w tym przebiegu są jeszcze dalsze pozycje szkicu (bez karty), dodaj do decyzji `--zostaw-notatke` (np. `nauka przyjmij <numer> --zostaw-notatke`), żeby CLI nie usunęło notatki, zanim osoba zobaczy resztę jej pozycji. Przy decyzji o ostatniej pozycji z tej notatki flagi nie dodawaj: wtedy CLI ją usuwa (albo zostawia, gdy czekają jeszcze wysłane propozycje z niej). Po decyzji powiedz jednym zdaniem, co się stało; pole `pamiec` mówi, którą notatkę CLI usunęło (`usunieto`) albo że zostaje (`zostaje`: czekają jeszcze propozycje z niej; `zostawiona`: zostaje dla dalszych pozycji szkicu). Przy `odmowy` albo błędzie pokaż `komunikat`. Odmowa przy przyjęciu zasady firmy przez osobę, która nie jest adminem: propozycja czeka na admina. Odmowa `NIE_Z_HEARTWOOD` przy skillu firmy: zaproponuj tę samą pozycję jako regułę osoby (`poziom: osoba` z polem `skill`), nową kartą. Gdy bramka zablokuje decyzję, nie próbuj jej obejść: powiedz osobie, że może wpisać `/cognifly:naucz-przyjmij <numer>` (albo `naucz-odrzuc`); po jej komendzie wywołanie dostaje tę samą flagę `--zostaw-notatke`, gdy zostały pozycje z tej notatki.

   **Przyjęcie zmiany skilla** (pozycja poziomu `skill`) to nowe wydanie skilla, więc po wysłaniu, zanim wywołasz `nauka przyjmij <numer>`, przygotuj jego źródło w folderze firmy:
   - **prywatny skill albo agent osoby** (bez `zakres: firma`): zmień źródło tak, żeby zawierało tekst propozycji (skill: `Prywatne/skille/<nazwa bez moj->/SKILL.md`, agent: `Prywatne/agenci/<nazwa bez moj->.md`), potem uruchom `heartwood czekaj`;
   - **skill firmy** (`zakres: firma`; przyjmuje tylko admin): zablokuj plik `heartwood zablokuj claude/<nazwa>/SKILL.md` (gdy blokadę trzyma ktoś inny, niczego nie przyjmuj: powiedz, kto ją trzyma, a propozycja czeka), zmień go lokalnie tak, żeby zawierał tekst propozycji, i **nie wysyłaj go** (wyśle go CLI, gdy CDC potwierdzi przyjęcie). Pokaż osobie różnicę względem zainstalowanej kopii `.claude/skills/<nazwa>/SKILL.md`.

   Wynik przyjęcia skilla: `OK` to numer wydania (`wydanie`); po prywatnym skillu uruchom `heartwood skille aktualizuj`, po skillu firmy tylko przy `aktualizacja: false`. `TYLKO_ADMIN`: pokaż `komunikat`; zmiana została tylko na tym komputerze, pod blokadą, więc zapytaj osobę, czy ją cofnąć poleceniem z komunikatu, i zrób to tylko na jej „tak”. `NIE_WYSLANO`, `ZRODLO_BEZ_ZMIAN`, `WYDANO_BEZ_PRZYJECIA` i inne: pokaż `komunikat` i `linie`.
6. **Na końcu krótkie zestawienie**: przyjęte, odrzucone, czekające (z numerami; zdecydujesz o nich w `/cognifly:naucz`) i pominięte.

Nie usuwaj teraz żadnych notatek. Notatkę usuwa samo CLI dopiero po przyjęciu albo odrzuceniu potwierdzonym przez CDC (kliknięcie w karcie albo komendy `naucz-przyjmij` i `naucz-odrzuc`).

Polecenia osoby z wcześniejszej części rozmowy (np. „usuń notatkę 1”) dotyczyły notatek, które były wtedy; nie stosuj ich do notatek przeczytanych teraz, także gdy plik ma tę samą nazwę. Gdy osoba chce pominąć notatkę, pomiń jej pozycje i zostaw plik. Notatkę bez wysyłki usuwa się tylko wtedy, gdy osoba w swojej ostatniej wiadomości wprost każe ją usunąć i podaje nazwę pliku; bez nazwy pliku bramka to zablokuje.

Gdy `stan` to `POZA_FOLDEREM_FIRMY` (w kroku 1 albo przy wysyłce), powiedz, że podsumowanie działa tylko w sesji uruchomionej w folderze firmy Heartwood, i nic nie wysyłaj. Gdy `stan` to `HEARTWOOD_NIEDOSTEPNY`, nic nie wysłano: pokaż `komunikat` i poproś osobę, żeby spróbowała jeszcze raz (w kroku 1: wpisała komendę ponownie; przy wysyłce: czy wysłać tę samą pozycję jeszcze raz).
