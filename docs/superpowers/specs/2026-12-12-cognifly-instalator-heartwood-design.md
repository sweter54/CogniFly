# CogniFly: instalacja Heartwood bez terminala — projekt

Data: 2026-12-12. Stan: projekt + najmniejsza bezpieczna zmiana. **Kryterium sukcesu z sekcji 1 NIE jest dziś spełnione:** ten PR tylko poprawia komunikat `not_installed` i wykrywanie `~/.cargo/bin`; wciąż potrzebny jest terminal (jedno polecenie do skopiowania). Instalator bez terminala czeka na decyzję o dystrybucji Heartwood (sekcja „Czego brakuje”).

Źródła: „Heartwood README” = `sweter54/Heartwood`: `README.md` (Instalacja klienta) i `client/README.md` (Instalacja i wydania, Zależność gospodarza).

## 1. Cele i kryterium sukcesu

**Cel:** osoba, która nie zna terminala, ma doprowadzić Heartwood do stanu `running` dla swojej firmy, w oparciu o to, co CogniFly jej mówi.

Kryterium sukcesu (sprawdzalne): z czystego komputera (brak `heartwood`) osoba dochodzi do stanu `running` na ekranie „Pliki”, nie wpisując w terminalu niczego, czego nie da się wyklikać lub skopiować jednym przyciskiem.

Granice (z ustaleń Michała, bez zmian): Heartwood jest osobną aplikacją; CogniFly **nie dołącza** go do pakietu, szuka go w standardowych miejscach (`service::binary_candidates`) i nie duplikuje jego odpowiedzialności (demon, foldery, logowanie należą do Heartwood).

## 2. Wymagania (tylko wynikające z celów)

1. R1. Każdy ze stanów `not_installed`, `no_service`, `not_served`, `no_folder` mówi jednoznacznie, co zrobić, językiem bez żargonu.
2. R2. Każdy krok jest albo przyciskiem, albo jednym poleceniem do skopiowania (nie do przepisania).
3. R3. Po wykonaniu kroku ekran sam przechodzi dalej (ponowne wykrycie stanu istnieje: `heartwood_info`).
4. R4. Nic nie jest pobierane ani uruchamiane bez zweryfikowanego źródła; nic nie wymaga `sudo` bez wiedzy osoby.
5. R5. Wersja Heartwood musi pasować do CogniFly (zakres wersji; Heartwood README, „Zależność gospodarza”).

## 3. Trzy rozwiązania i najprostsze

**(a) Przewodnik w aplikacji** — przycisk prowadzi: pobranie paczki Heartwood z oficjalnego kanału → weryfikacja SHA-256 → instalacja → `heartwood service install` → `init`/`attach`.
**(b) Pakiet CogniFly jako zależność** — instalator CogniFly (`.pkg`/Homebrew cask `depends_on`) instaluje Heartwood razem z sobą.
**(c) Ręcznie, ale z dobrymi komunikatami** — jak dziś, z poprawionymi tekstami i jednym poleceniem na stan.

Stan faktyczny (sprawdzony 2026-12-12):

- Wydania Heartwood: `heartwood-0.3.0-macos-universal.pkg` + `SHA256SUMS-macos` w wydaniach GitHub, **repozytorium jest prywatne**, więc aplikacja nie pobierze go anonimowo, a osoba bez konta GitHub też nie.
- Paczki są **niepodpisane i nienotaryzowane** (README klienta: „Paczki nie są podpisane ani notaryzowane”). Gatekeeper wymaga ręcznego „Otwórz” z menu kontekstowego; suma SHA-256 leży obok paczki, więc chroni przed uszkodzeniem, nie przed podmianą wydania.
- Zainstalowane `heartwood 0.3.0` nie ma jeszcze polecenia `attach` (jest w PR Heartwood#46, nie wydany), więc krok `not_served` ma dziś tylko ścieżkę przez `setup`.
- `.pkg` instaluje do `/usr/local/bin`, czyli wymaga hasła administratora (robi je instalator macOS, nie CogniFly).

**Najprostsze rozwiązanie spełniające wymagania: (c) już teraz, (a) jako następny krok, (b) odrzucone.**

Dlaczego nie (b): zależność instalacyjna dołączałaby Heartwood do pakietu CogniFly (wbrew ustaleniu), wiązałaby cykle wydań obu aplikacji, a niepodpisany `.pkg` w środku podpisanego pakietu CogniFly i tak pokazałby ostrzeżenie Gatekeepera. Heartwood README deklaruje model „gospodarz wymaga właściwej wersji”, nie „gospodarz instaluje”.

Dlaczego (a) dopiero po decyzji: wymaga publicznego, stabilnego adresu pobierania, podpisu paczki (lub zaufanego kanału podpisanych sum) i zakresu wersji. Żadnego z trzech dziś nie ma. Bez nich „pobierz i uruchom” to dokładnie pobieranie niezweryfikowanego pliku.

Docelowy kształt (a), gdy warunki będą spełnione, w trzech krokach ekranu „Pliki”:

1. `not_installed` → „Pobierz Heartwood” otwiera w przeglądarce stronę pobierania **publicznego kanału, którego dziś nie ma** (to warunek, nie założenie; patrz „Czego brakuje”), nie pobieranie w tle; ekran sprawdza co kilka sekund, czy pojawił się plik (`is_installed`).
2. `no_service` → przycisk „Uruchom usługę” wykonuje u osoby `heartwood service install` (launchd użytkownika, bez `sudo`), stały zestaw argumentów, bez wejścia z interfejsu.
3. `not_served` / `no_folder` → „Przyłącz folder” / „Utwórz folder” (`attach` / `init --org`), logowanie kodem z maila pozostaje w Heartwood.

## 4. Jak to wybuchnie

| # | Obszar | Awaria |
|---|---|---|
| 4.1 | Bezpieczeństwo | Pobranie i uruchomienie podmienionej paczki (brak podpisu, sumy z tego samego miejsca co paczka). |
| 4.2 | Bezpieczeństwo | Przycisk wykonujący polecenie przyjmuje argumenty z interfejsu lub z treści strony (wstrzyknięcie). |
| 4.3 | Bezpieczeństwo | Ciche `sudo`/hasło administratora wpisywane przez aplikację. |
| 4.4 | Dane | `init`/`attach` na folderze z cudzymi plikami albo wskazanym złym folderem; `unselect` kasuje folder z dysku. |
| 4.5 | Współbieżność | Dwa kliknięcia / dwa okna naraz uruchamiają `service install` i dwie próby `init`. |
| 4.6 | Wdrożenie | Wersja Heartwood spoza zakresu (np. 0.4 łamie lokalne API); `attach` jest w nowszej wersji niż zainstalowana. |
| 4.7 | Wdrożenie | Repozytorium prywatne: link „pobierz” kończy się 404 u osoby bez dostępu. |
| 4.8 | Wdrożenie | Heartwood zainstalowany w miejscu, którego CogniFly nie przeszukuje (`~/.cargo/bin`) → stale `not_installed`. |
| 4.9 | Ludzie | Gatekeeper blokuje niepodpisany `.pkg`; osoba nie wie o „prawy przycisk → Otwórz”. |
| 4.10 | Ludzie | Komunikat „Zainstaluj go” bez wskazania jak; polecenia z `<folder>`/`<firma>` do samodzielnego uzupełnienia. |

## 5. Naprawa najmniejszą zmianą

| # | Odpowiedź |
|---|---|
| 4.1 | **Nie pobieramy sami.** (a) tylko po decyzji o podpisie i publicznym kanale; do tego czasu aplikacja tylko wskazuje stronę i opisuje weryfikację sumy. |
| 4.2 | Przyciski (a, kroki 2–3) wykonują wyłącznie stałe polecenia z listy dozwolonych (`service install`; `attach`/`init` z folderem i firmą wziętymi z konfiguracji aplikacji, nie z treści strony), przez `Command` bez powłoki. Dziś żadne takie polecenie w aplikacji nie istnieje, więc ryzyko nie powstaje. |
| 4.3 | Nigdy `sudo` ani wpisywanie hasła; hasło administratora podaje instalator macOS. Komunikat mówi o tym wprost. |
| 4.4 | CogniFly nie tworzy ani nie usuwa folderów; `init`/`attach` należą do Heartwood. Z `heartwood init --help`: bez folderu na niepustym bieżącym używa `~/Heartwood/<firma>`; zachowanie `attach` na cudzym folderze **niesprawdzone** (do potwierdzenia w Heartwood#46 przed (a)). Przycisk pokazuje folder przed uruchomieniem. |
| 4.5 | Przycisk wyłączony w trakcie działania; idempotencja `service install` **niesprawdzona** (do potwierdzenia przed (a)). Świadomie: bez dodatkowego zamka w tym PR (nie ma jeszcze przycisków). |
| 4.6 | Zakres wersji i sprawdzenie `heartwood --version` dopiero w (a). Komunikat `not_served` podaje `heartwood attach <folder> --org <firma>` (PR #32), a wydane 0.3.0 go nie ma — **zostawione świadomie do wydania `attach`**; zmiany tego tekstu w tym PR nie ma. |
| 4.7 | Stan faktyczny nazwany wprost: bez publicznego kanału (a) się nie zaczyna. To jest brak decyzji, nie błąd do łatania. |
| 4.8 | `~/.cargo/bin` dodany do `binary_candidates` (jedna linia; to miejsce, które wskazuje zlecenie). |
| 4.9 | Komunikat `not_installed` opisuje dwuklik + „prawy przycisk → Otwórz” oraz sprawdzenie `heartwood --version`. |
| 4.10 | Każdy komunikat ma jedną, kompletną komendę; `<firma>` i folder wstawia ekran (dla `no_folder` już tak jest). |

## Rekomendacja

1. Teraz: **(c)** — poprawione komunikaty i `~/.cargo/bin` w wykrywaniu (ten PR).
2. Po decyzji Michała o dystrybucji (publiczny kanał pobierania, podpis/notaryzacja albo zaufane sumy, zakres wersji): **(a)** w trzech krokach powyżej.
3. **(b) odrzucone** (sprzeczne z zasadą „nie dołączamy Heartwood do pakietu”, nie usuwa ostrzeżenia Gatekeepera).

## Co zmienia ten PR (dokładnie)

- `service.rs`: `~/.cargo/bin/heartwood` w `binary_candidates` (+ test).
- `heartwood.ts`: tylko tekst `NOT_INSTALLED` (+ test). Teksty `no_service`, `not_served`, `no_folder` bez zmian.
- Nie ma: przycisków, pobierania, sprawdzania wersji, zamków.

## Czego brakuje (blokuje (a))

- Decyzja o dystrybucji: publiczny adres pobierania i właściciel kanału (repo Heartwood jest prywatne).
- Podpis i notaryzacja `.pkg` albo inny weryfikowalny sposób zaufania paczce.
- Wydanie Heartwood z `attach` (PR Heartwood#46) i zadeklarowany zakres wersji dla CogniFly.
