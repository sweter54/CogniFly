# CogniFly: ekran „Pliki” przebudowany

Data: 2026-12-05. Decyzja Michała: ekran „Pliki” z menu jest nieczytelny
(„śmietnik”, nie wiadomo, co pokazuje i co konfiguruje); ma być przebudowany
według propozycji.

## 1. Cele

- Po wejściu w „Pliki” od razu wiadomo: czy pliki działają, gdzie leży folder
  firmy na tym komputerze i czy coś wymaga mojej uwagi.
- Konfiguracja (które części plików firmy kopiować na dysk) leży w
  Ustawieniach, nie wśród list roboczych.
- Poznamy, że się udało: ekran ma trzy części (pasek stanu, „Wymaga uwagi”,
  „Pliki na serwerze”); nie ma osobnych sekcji „Przestrzenie” i „Historia
  wersji”; nagłówki nie używają słów „przestrzeń”, „nieśledzone”,
  „tematy”, „pominięte” bez wyjaśnienia; wszystko, co dało się zrobić na
  starym ekranie (wybrać/odznaczyć przestrzeń, rozwiązać konflikt, przenieść
  plik do zadania, zobaczyć historię, pobrać wersję, przywrócić wersję),
  nadal się da.

## 2. Wymagania

1. **Nagłówek:** „Pliki firmy <firma>” (bez firmy: „Pliki”) i „Odśwież”.
2. **Pasek stanu:** kropka i jedno zdanie: „Połączono, wszystko
   zsynchronizowane”, „Wysyłanie: N”, „Pobieranie zmian…”, „Uruchamianie plików…”
   albo powód z dotychczasowego
   komunikatu (baner), gdy pliki nie działają; ścieżka folderu firmy na
   komputerze i „Otwórz w Finderze” (otwiera folder firmy).
3. **„Wymaga uwagi”:** jedna lista, tylko gdy coś jest (konflikty, pliki
   poza zadaniem, odrzucone nazwy). Wiersz: znaczek rodzaju (⚠ konflikt,
   ? poza zadaniem, ⊘ odrzucona nazwa), nazwa pliku (skrócona, pełna w
   tooltipie), jedno zdanie po polsku i akcje dotychczasowe („Pokaż kopię”,
   „Oznacz jako rozwiązane”, „Przenieś do zadania…”). Nagłówek ma licznik.
4. **„Pliki na serwerze”:** wybór przestrzeni (select), „Tylko zablokowane”,
   okruszki i wiersze jak dotąd (akcje: Zablokuj do zadania…, Poproś o
   zwolnienie, Historia, Otwórz w Finderze).
5. **Historia:** panel pod drzewem, widoczny dopiero po kliknięciu
   „Historia” przy pliku, z tytułem „Historia: <plik>”, listą wersji
   (Pobierz kopię, Przywróć) i przyciskiem „Zamknij”. Znika przycisk
   „Wybierz plik…” i sekcja „Historia wersji”.
6. **Ustawienia → „Kopie plików na tym komputerze”:** lista wybranych
   przestrzeni aktywnej firmy (folder, id, stan, „Odznacz” z pytaniem o
   usunięcie folderu), przycisk „Dodaj…” i formularz (przestrzeń, tematy).
   Gdy pliki nie działają: zdanie, że lista będzie dostępna, gdy pliki ruszą.
7. Teksty bez żargonu: „przestrzeń” zostaje w polu formularza (`ws:nazwa`) i
   w selekcie, ale każda sekcja ma jedno zdanie, co robi.

## 3. Najprostsze rozwiązanie

Ten sam moduł `files.ts` rysuje listy, ale pod nowymi nagłówkami i z jednym
wierszem na problem; wybór przestrzeni przenosi się do nowego modułu
`sync-spaces.ts` podpiętego w Ustawieniach (te same wywołania `files.select`,
`files.unselect`). Nowe jest tylko wywołanie `files.revealRoot` (otwarcie
folderu firmy) i czysta funkcja `syncSummary` dla paska stanu.

## 4. Jak to wybuchnie i co z tym robimy

1. **Ustawienia bez uruchomionych plików.** Lista przestrzeni pochodzi z
   demona; gdy go nie ma (wyłączony, brak połączenia), pokazujemy zdanie
   zamiast pustej listy, a „Dodaj…” jest nieaktywne.
2. **Przestrzenie dotyczą firmy aktywnej.** Nagłówek sekcji w Ustawieniach
   mówi, której firmy (nazwa w tytule), żeby nie sugerować, że to
   wszystkie firmy.
3. **Kliknięcie „Odznacz” bez potwierdzenia usuwa dane z dysku.** Zostaje
   dotychczasowe pytanie (dwa kliknięcia); test sprawdza, że przeniesienie
   do Ustawień go nie omija.
4. **Folder firmy nie istnieje jeszcze na dysku** („Otwórz w Finderze” przed
   pierwszą synchronizacją): komunikat z kodu `OPEN_FAILED`, bez wyjątku w
   oknie.
5. **Brak folderu pracy lub firmy:** „Otwórz w Finderze” odpowiada
   `NOT_LOCAL`; pasek stanu pokazuje powód z banera.
6. **Historia otwarta, a plik znika po odświeżeniu listy.** Panel historii
   jest niezależny od odświeżania drzewa; zamyka go przycisk lub zmiana
   firmy.
7. **Wiele problemów naraz (setki).** Lista „Wymaga uwagi” ma ten sam limit
   co dziś (to, co zwraca demon); bez nowego stronicowania (poza zakresem).
8. **Utrata funkcji.** „Wybierz plik…” do historii znika; historię nadal
   otwiera przycisk „Historia” przy pliku w drzewie (plik poza zsynchronizowaną
   przestrzenią był i tak niedostępny z tego ekranu). Świadomie.

## 4a. Doprecyzowania (po odczycie zwrotnym)

- **Pierwszeństwo stanów paska:** powód z banera (pliki nie działają) → „Uruchamianie
  plików…” (brak statusu) → „Wysyłanie: N” (suma niewysłanych ze wszystkich
  przestrzeni) → „Pobieranie zmian…” (jakaś przestrzeń za serwerem) → „Połączono,
  wszystko zsynchronizowane”.
- **Wyjaśnienia zamiast żargonu** (jedno zdanie pod nagłówkiem):
  „Pliki na serwerze”: „Przestrzeń to dział plików firmy (np. wspólne albo
  prywatne); wybierz, którą przeglądasz.” „Wymaga uwagi”: „Te pliki nie wysłały się
  same albo ktoś zmienił je równolegle.” W Ustawieniach: „Wybierz, które działy
  (przestrzenie) plików firmy <firma> kopiować do folderu na dysku. Tematy są
  opcjonalne: ograniczają kopię do wybranych tematów.”
- **Rodzaje problemów:** ⚠ konflikt (dwie osoby zmieniły ten sam plik; zostaje
  kopia), ? poza zadaniem (nowy plik lokalny bez blokady lub poza tematem; się nie
  wyśle), ⊘ odrzucona nazwa (serwer jej nie przyjmuje; jest propozycja nazwy lub
  podpowiedź). Teksty powodu pochodzą z demona (po polsku).
- **`files.revealRoot`** to wywołanie tylko aplikacji (bez zmian demona): otwiera
  folder firmy w Finderze. Kody błędów: `NO_ROOT` (brak folderu pracy lub firmy,
  komunikat „Folder plików tej firmy jest jeszcze niedostępny — wybierz folder pracy w
  Ustawieniach.”) i `OPEN_FAILED` (system odmówił, np. folder jeszcze nie istnieje).
- **Panel historii po zniknięciu pliku:** pokazuje ostatnio wczytane wersje, bez
  samoczynnego odświeżania; zamyka go „Zamknij”, ponowne „Historia” przy innym pliku
  lub zmiana firmy.
- **„Wymaga uwagi”** znika, gdy lista jest pusta.
- **Odświeżanie:** pasek i listy odświeżają się co 15 s, dopóki ekran jest pokazany;
  „Odśwież” wymusza jedno odświeżenie.
- **Ustawienia:** sekcja „Kopie plików na tym komputerze” jest ostatnia, pod „Pliki
  firm”. Stan przestrzeni to „Zsynchronizowane”, „Pobieranie zmian…” lub „Wysyłanie:
  N”. Bez wybranej firmy: zdanie „Wybierz firmę.” zamiast listy.
- **Wyjątek od „wszystko nadal się da”:** wybór pliku do historii spoza drzewa (patrz
  4.8); w celach to jedyny wyjątek.

## 4b. Korekta po uwadze Michała („małe, oczywiste, czytelne konfiguracje”)

Konfiguracja plików ma być jedną rzeczą per organizacja: **jaki jest serwer i gdzie
na dysku leży repozytorium plików tej organizacji**. Dlatego:

- Ustawienia → „Pliki firm”: wiersz firmy to nazwa, serwer, folder (z „Zmień
  folder…” i, gdy wybrany, „Domyślny”). Domyślnie `<folder pracy>/Pliki/<firma>`.
  Wybór zapisuje się per firma (`filesFolders`) i dotyczy też demona (zmiana folderu
  aktywnej firmy restartuje go).
- Lista przestrzeni (które działy kopiować) nie jest już osobną sekcją na wierzchu:
  to zwinięte „Wybrane przestrzenie” (zaawansowane) pod listą firm.
- Wykluczanie z gita dotyczy tylko układu aplikacji (`<folder pracy>/Pliki/…`); folder
  wskazany przez osobę jest jej własnością.

## 5. Poza zakresem

Zmiany demona plików, stronicowanie, edycja tematów istniejącej przestrzeni.
