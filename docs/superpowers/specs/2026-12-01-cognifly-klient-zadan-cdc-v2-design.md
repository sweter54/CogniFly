# CogniFly jako klient zadań CDC, kontrakt v2 (projekt)

Data: 2026-12-01. Status: **do akceptacji przez Michała** (decyzje D1–D4 z projektu flow zaakceptowane 2026-12-01; D5 odłożone).
Zastępuje `2026-11-22-cognifly-klient-zadan-cdc-design.md` (napisany pod ośmiostanowy kontrakt v1; tamten dokument zostaje jako historia).
Opiera się na:
- rozdz. 0 kontraktu CDC v2 (`sweter54/CDC`, `docs/superpowers/specs/2026-11-22-cdc-zadania-kontrakt-design.md`, PR #13–#15, `main` ce0fd2e), czytanym przez `gh api`;
- projekcie flow CogniFly + CDC z 2026-12-01 (notatka sesji `dashboard-cdc`: `projekt-flow-zadan-cognifly-cdc.md`; D1–D4, słownik odpowiedzi §3.3, bramka N1, scenariusze S1–S12);
- kodzie CogniFly `main` 6883f78 i kodzie CDC `main` z 2026-12-01.

Metoda Michała: cele → wymagania → najprostsze rozwiązanie → jak to wybuchnie → naprawa → odbiór z powrotem → poprawki.
Plan implementacji: `docs/superpowers/plans/2026-12-01-cognifly-klient-cdc-v2.md`. Ta sesja robi **tylko dokumenty**; kod, wdrożenia AWS i migracja pilota czekają na osobne „tak”.

## 0. Fakty z kodu (sprawdzone 2026-12-01, część poprawia założenia projektu flow)

1. CogniFly `main` to v1 z własnym magazynem zadań. Plan z 22.11 nie jest zaimplementowany i opisuje stany v1 oraz trasę `pass`, której CDC v2 nie ma.
2. REST CDC ma trasy `take`, `state` i `release` (`release` z `to` = przekazanie), `PATCH tasks/{id}` (wymaga `If-Match`, czyli wersji) i filtry `mine=1`, `attention`. Nie ma `pass`. `mine=1` obejmuje także zlecającego zwróconego zadania `wolne`.
3. Odczyt zadania w CDC (`toTask`) niesie `ownerSub`, `ownerKind`, `processingBy`, `candidates`, `requester`, `acceptorSub`, `review`, `returned {note, by, at}`, `alarm {kind, at}`, `waitingFor {kind, until, note}`, `progress`, `externalKey`, `dueDate`, `version`. **Nie niesie `sourceKey`**, a to po nim CogniFly łączyło zadanie ze zdarzeniem (`zdarzenieId`, krok 4 skilla „Pracuj nad zadaniem”). Zadanie z reguły nie da się dziś powiązać ze zdarzeniem z historii (pytanie Q5).
4. W CDC `main` nie ma skrzynki powiadomień (W11), kanałów (`external_channels`) ani `/health` z informacją o zdolnościach; w `routes/int.ts` nie znalazłem też trasy ustawień firmy. Alarmy i przypomnienia to dziś tylko zdarzenia na hubie, których nikt nie czyta.
4a. Dziś ciało błędu REST CDC to `{...extra, code}` z `code` w rodzaju `CONFLICT`, `FORBIDDEN`, `BAD_REQUEST` (`core/errors.ts`, `api/http.ts`), bez pola `powod`; kody przyczyn ze słownika §3.4 pojawią się dopiero po kroku 2 po stronie CDC (Q6). Do tego czasu fasada zwraca `BLAD` z kodem HTTP, a nie zgaduje.
5. Kody `PRZERWA` i `WYMAGA_AKTUALIZACJI` **nie istnieją** w kodzie CogniFly (projekt flow pisze „jak dziś”). Istnieje tylko `BRAK_DOSTEPU_FIRMY` we wtyczce. To nowe kody, więc ich dodanie jest częścią tej pracy.
6. Skill `github` (`wtyczka/skills/github/skrypty/cr.mjs`) po akceptującym code review sam wywołuje polecenie `przekaz --do-loginu` (przekazanie zadania autorowi PR). Po D1 to polecenie znika, więc skrypt musi oddać modelowi krok do wykonania przez bramę.
7. Wersje w repo: aplikacja i wtyczka `0.1.0` w `package.json`, `marketplace.json` wtyczki `0.8.1`. Plan podnosi: aplikacja `0.2.0`, wtyczka `0.9.0`.

## 1. Cele

C1. Osoba na każdej powierzchni (aplikacja CogniFly, Claude przez wtyczkę, Claude przez bramę Platformy) przechodzi cały cykl: zadanie się pojawia → biorę → pracuję → zamykam albo oddaję do akceptacji → akceptacja, poprawka albo zwolnienie. Na każdym kroku widzi, co może, a po odmowie wie dlaczego i co dalej.
C2. CogniFly nie ma własnych stanów, reguł, eskalacji ani powiadomień o zadaniach. Źródłem jest CDC; CogniFly jest interfejsem (aplikacja, hak, skill) i konektorem GitHub.
C3. Alarmy i przypomnienia czasowe **docierają do osoby**: w aplikacji, na początku sesji Claude i na prośbę w rozmowie; e-mail i Discord dopiero, gdy CDC je dostarcza (bramka N1). Do tego czasu firma zostaje przy dzisiejszych kanałach CogniFly.
C4. Zadania pilota przechodzą do CDC z tymi samymi identyfikatorami, bez utraty i bez aliasów nazw stanów.
C5. Klient w złej wersji nie dostaje zepsutych danych: nowy klient rozumie odmowę i pokazuje tekst; stary dostaje status 426 z polem `komunikat`, a jak go pokaże, zależy od jego obsługi nieznanych kodów (pilot to dwie osoby, uprzedzone przez Michała).

**Po czym poznamy** (test dymny na `pilot`, dwanaście scenariuszy; każdy sprawdzony przez fasadę CogniFly, aplikację i bramę MCP, tam gdzie dotyczy):

| # | Scenariusz | Oczekiwany wynik |
|---|---|---|
| S1 | zadanie `wolne` dla kandydata | jest w aplikacji i w `co_czeka`; licznik przy „C” rośnie |
| S2 | dwie osoby biorą naraz | wygrywa pierwsza; druga dostaje `ZAJETE` z imieniem właściciela |
| S3 | `do_akceptacji` | akceptujący dostaje powiadomienie; akceptuje albo odsyła z uwagami; właściciel widzi uwagi |
| S4 | właściciel-osoba zamyka sam | `zrobione` bez akceptacji |
| S5 | zwolnienie z powodem | zadanie `wolne`, zlecający widzi „Zwrócone” z powodem |
| S6 | przekazanie z `to` | zadanie wraca do `wolne` z jednym kandydatem `to` (nie jest `w_trakcie` u nowej osoby); nowy kandydat dostaje powiadomienie, bez „Zwrócone” |
| S7 | `wolne` przez 10 minut | alarm trafia do adresatów (osoby z `escalate_to` zadania, a gdy puste administratorzy firmy, plus właściciel i zlecający-osoba, kontrakt rozdz. 0); flaga znika po wzięciu |
| S8 | `czekaNa.until` | właściciel dostaje przypomnienie w tym dniu |
| S9 | zdjęcie alarmu | znika przez zmianę stanu zadania, **nie** przez przeczytanie powiadomienia |
| S10 | maszyna/agent próbuje zwolnić | `TYLKO_OSOBA` |
| S11 | stara aplikacja albo wtyczka | 426 `WYMAGA_AKTUALIZACJI` |
| S12 | bramka N1 | skrypt `ustaw-tryb` odmawia wejścia w `przerwa` i `cdc`, gdy CDC nie ma skrzynki, kontraktu 2 albo kanałów firmy |

## 2. Wymagania (tylko to, co wynika z celów)

R1. CogniFly czyta i zmienia zadania wyłącznie przez CDC: aplikacja przez fasadę REST (token osoby), model przez bramę Platformy `zadania_*` (**D1**). Zadania systemowe tworzy konektor przez `/int` (podpis SigV4).
R2. Typy `Task` v2 w `wspolne/src/api.ts`: stany `wolne`, `w_trakcie`, `do_akceptacji`, `zrobione`, `anulowane`; flagi `alarm`, `zwrocone`, `czekaNa`; bez mapowania nazw v1 i bez aliasów (**D3**).
R3. Jeden słownik odpowiedzi (kody i teksty z projektu flow §3.3) w jednym module używanym przez aplikację, CLI i hak. Kod przyczyny pochodzi z CDC (`powod` i dane); fasada go przekazuje, nie zgaduje.
R4. Aplikacja pokazuje przyciski według stanu i roli, flagi jako etykiety („Zwrócone: powód”, „Alarm: nikt nie wziął”, „Czeka na klienta do 5.12”), licznik przy „C” i powiadomienia systemowe z `GET /notifications`. Przeczytanie powiadomienia nie zdejmuje flagi.
R5. Hak startu sesji pokazuje jedną linię z licznikami (do wzięcia, do akceptacji, zwrócone, alarmy, nieprzeczytane), bez treści obcych.
R6. Skill `cognifly` traci polecenia zmiany stanu (`biore`, `przekaz`, `odrzuc`, `usun`, `stan`, `akceptuj`, `do-poprawy`); zostają `zadanie`, `podsumowanie`, `zglos-cr`, `ocena-dostarczenia`, `osoby`, logowanie, pliki zadań (oraz odczyty `skrzynka` i `zdarzenia`). Przepływ zmian opisuje jeden tekst w CDC; skill do niego odsyła.
R7. Stary klient (bez nagłówka `x-cognifly-klient: 2`) dostaje 426 `WYMAGA_AKTUALIZACJI` z komunikatem (**D3**); klient v2 przed przełączeniem dostaje 503 `PRZERWA`.
R8. Konektor GitHub publikuje zdarzenia na szynę Platformy w kopercie z kontraktu (rozdz. 3a). „Dostarcz PR” i „Prośba o recenzję” tworzą zadania w CDC.
R9. Pliki zadania: zadanie z CDC + praca `cdc:<id>` w Heartwood; blokady zakładają osoby, nie CogniFly.
R10. Migracja pilota przez import CDC, w oknie bez zapisów, z zachowaniem id.
R11. CogniFly wyłącza własną eskalację i własne powiadomienia dla firmy dopiero po bramce N1: (a) CDC raportuje, że skrzynka działa i kontrakt to 2; (b) operator włączył `external_channels` dla tej firmy (**D2**). Reguła `pilot-github-pr` w CDC i tekst przepływu (skill firmy) to warunki z listy kontrolnej runbooka, nie z kodu bramki.
R12. `czekaNa` ustawia tylko Claude (**D4**), narzędziem bramy `zadania_zmien` z `waitingFor`; aplikacja je pokazuje, nie ustawia.

## 3. Najprostsze rozwiązanie

### 3.1 Podział odpowiedzialności
| Komponent | Robi | Nie robi |
|---|---|---|
| CDC | stany, przejścia, flagi, reguły czasowe, skrzynka i kanały, kody przyczyn, narzędzia MCP | UI, GitHub |
| Platforma | tożsamość, brama MCP (`zadania_*`, `co_czeka`, `powiadomienia_*`, zgody) | stany, powiadomienia |
| **CogniFly** | aplikacja, hak, skill, fasada REST dla aplikacji, konektor GitHub, pliki zadania, wątek Claude przy zadaniu | stany, reguły, eskalacja, własne powiadomienia o zadaniach (po przełączeniu) |

### 3.2 Fasada REST (dla aplikacji) w kształcie v2
Wszystkie trasy wołają CDC tokenem osoby i tłumaczą odpowiedź na typy `Task` v2. Bez tłumaczenia nazw stanów: stan z CDC przechodzi bez zmian; stan spoza pięciu to błąd 502 `CDC_NIEZGODNE` (nie alias).

| Trasa CogniFly | CDC |
|---|---|
| `GET /skrzynka` | `GET /orgs/{org}/tasks?mine=1` + `GET /orgs/{org}/notifications?unread=1`; odpowiedź `{zadania, powiadomienia}` |
| `GET /podsumowanie` | te same dane, odpowiedź `{linia}` z licznikami |
| `GET /zadania/{id}` | `GET …/tasks/{id}` + zdarzenie z `HIST` (po `sourceKey`, jeśli CDC je zwraca; inaczej `zdarzenie: null`) |
| `POST /zadania/{id}/biore` | `POST …/take` |
| `POST /zadania/{id}/stan` `{stan, akceptujacy?, powod?, postep?, wersja?}` | `POST …/state`: `do_akceptacji` (z `acceptor`), `zrobione`, `w_trakcie` z `do_akceptacji` (= do poprawy, `note`), `anulowane` |
| `POST /zadania/{id}/zwolnij` `{powod?, doOsoby?, doLoginu?, postep?}` | `POST …/release` `{note, to}`; `powod` = zwrot do puli, `doOsoby`/`doLoginu` = przekazanie (login GitHub → `sub` przez `GITHUB#`) |
| `PATCH /zadania/{id}` `{kandydaci, wersja}` | `PATCH …/tasks/{id}` (`candidates`, `If-Match`) |
| `POST /powiadomienia/przeczytane` `{ids}` | `POST …/notifications/read` |
| `POST /zadania/{id}/watek` | lokalnie (`WATEK#`), bez zmian |
| `GET\|POST /zadania/{id}/pliki` | zadanie z CDC + praca `cdc:<id>` w Heartwood |
| `POST /recenzje`, `POST /dostarczenia`, `GET /osoby`, `GET /ja`, `GET /zdarzenia` | jak w planie: sprawdzenie PR i utworzenie zadania w CDC; `osoby` zwraca dodatkowo `sub` (potrzebny modelowi jako `to` i `acceptor` w bramie) |

Trasy `/akceptuj`, `/do-poprawy`, `/odrzuc`, `/usun`, `/przekaz` znikają (ich miejsce zajmują `stan` i `zwolnij`).

### 3.3 Typ `Task` v2 (`wspolne/src/api.ts`)
```ts
type TaskState = 'wolne' | 'w_trakcie' | 'do_akceptacji' | 'zrobione' | 'anulowane';
interface Task {
  id: string; firma: string; zdarzenieId: string;     // zdarzenieId '' when CDC does not give the link
  stan: TaskState; wersja: number;
  kandydaci: string[]; wlasciciel?: string;           // person ids (facade maps sub <-> osoba)
  wykonawca?: string;                                  // label of a machine/agent owner
  nadawca?: string; akceptujacy?: string;
  utworzono: string; termin?: string;                // termin = CDC dueDate
  opis: string; postep?: string; watek?: string;
  uwagi?: { osoba: string; powod: string; czas?: string };          // "do poprawy" note
  alarm?: { rodzaj: 'nikt_nie_wzial' | 'termin' | 'utknelo'; czas: string };
  zwrocone?: { osoba: string; powod: string; czas: string };
  czekaNa?: { rodzaj: 'klient' | 'osoba' | 'system'; do?: string; notatka?: string };
}
```
Znikają: `eskalujDo`, `odrzucenie`, stany `nowe`, `wziete`, `eskalowane`, `odrzucone`, `usuniete`, stałe `WAITING_STATES`/`RETURNED_STATES`/`USER_SETTABLE_STATES`. Powody i notatki to tekst osób: dane, w UI jako cytat.

### 3.4 Słownik odpowiedzi (kanon z projektu flow §3.3; implementacja `wspolne/src/odpowiedzi.ts`)
Kody: `ZAJETE` (`wlasciciel`), `ZLY_STAN` (`stan`, `dozwolone`), `NIE_KANDYDAT`, `TYLKO_OSOBA`, `BRAK_UPRAWNIEN` (`wymagana_rola`), `WYMAGA_POWODU` (`pole`), `ZLY_AKCEPTUJACY`, `ZLY_ADRESAT`, `NIEAKTUALNE` (`wersja`), `WYMAGA_ZGODY` (tylko brama), `BRAK_DOSTEPU_FIRMY`, `NIE_ZNALEZIONO`, oraz nowe po stronie CogniFly: `PRZERWA`, `WYMAGA_AKTUALIZACJI`, `CDC_NIEDOSTEPNE` (504, limit 25 s), `CDC_NIEZGODNE` (502). Funkcja `komunikat(kod, dane): string` zwraca polski tekst z tabeli flow; `ZAJETE` tylko dla zadania `w_trakcie` z właścicielem, inny stan to `ZLY_STAN`; `ZLY_AKCEPTUJACY` każe aplikacji i skillowi zapytać człowieka (`osoby`), nie zgadywać. Dotychczasowe `KONFLIKT` i `BRAK_LICENCJI` nie powstają. Odmowa spoza słownika to `BLAD` z kodem HTTP. Zasada „fasada nie wnioskuje” dotyczy odmów reguł (400/403/409): kod bierze z `powod` CDC. Statusy transportowe mapuje wprost: 504 → `CDC_NIEDOSTEPNE`, 404 → `NIE_ZNALEZIONO`, `403` z `code: NO_ACCESS` (kontrakt W9) → `BRAK_DOSTEPU_FIRMY`. Gdy fasada nie umie zamienić osoby z żądania na `sub` (`doOsoby`, `akceptujacy`, `kandydaci`), odmawia lokalnie, bez wołania CDC, kodem `ZLY_ADRESAT` albo `ZLY_AKCEPTUJACY` z polem. Stany lokalne wtyczki (`BRAK_OSOBY`, `NIEZNANE_POLECENIE`, `BRAK_KONFIGURACJI`…) to wyniki CLI, nie kody API, i nie należą do słownika.

### 3.5 Przyciski aplikacji według stanu i roli
Rola wynika z pól zadania (`wlasciciel`, `kandydaci`, `akceptujacy`, `nadawca`) i `ja`. Role się **sumują** (przyciski każdej roli, bez powtórzeń, w kolejności z tabeli). „Oddaj do akceptacji” wysyła `stan` bez `akceptujacy`, bo domyślnego wybiera CDC; na `ZLY_AKCEPTUJACY` aplikacja pyta, kogo wskazać (lista `osoby`), a człowiek może wskazać kogoś od razu. „Anuluj” działa z `wolne`, `w_trakcie` i `do_akceptacji` (zlecający-osoba). Admin i prowadzący przestrzeni nie dostają przycisków wynikających tylko z roli (robią to w Dashboardzie albo przez Claude; odmowa wraca jako `BRAK_UPRAWNIEN` z rolą). Funkcja czysta `actionsFor(task, me)`:

| Stan | Rola osoby | Przyciski |
|---|---|---|
| `wolne` | kandydat (albo brak kandydatów) | Biorę; Przekaż… (`zwolnij` z `doOsoby`) |
| `wolne` ze `zwrocone` | zlecający (`nadawca`) | Zmień kandydatów (`PATCH`); Anuluj; (zostaw: bez przycisku) |
| `w_trakcie` | właściciel-osoba | Oddaj do akceptacji (wybór akceptującego, domyślnie zlecający); Zakończ sam; Nie mogę (powód obowiązkowy); Przekaż…; Pracuj w Claude |
| `w_trakcie` z `uwagi` | właściciel | te same; uwagi widoczne jako cytat |
| `do_akceptacji` | akceptujący | Zaakceptuj; Do poprawy (powód obowiązkowy) |
| `do_akceptacji` | właściciel | brak (czeka na akceptację) |
| dowolny otwarty | zlecający-osoba | Anuluj |
| `zrobione`, `anulowane` | każdy | brak |

Etykiety flag pod tytułem; zasada UI: **przeczytanie powiadomienia nie zdejmuje flagi** (tekst w widoku powiadomień i w skillu).

### 3.6 Powiadomienia, licznik, kolejka
- Odpytywanie co 60 s: `GET /skrzynka` zwraca zadania i `powiadomienia {nieprzeczytane, wpisy[]}` (id, typ, zadanieId, tytuł, czas).
- Numerek przy „C” = `nieprzeczytane` (pełna liczba z CDC). Powiadomienie systemowe z `tytul` nowego wpisu (deduplikacja po `id`; pierwsze odpytanie po starcie tylko zapamiętuje, jak dziś). Kliknięcie otwiera zadanie i wywołuje `przeczytane`.
- „Do załatwienia” (`attention.ts`) buduje kolejkę z zadań i z alarmów: najpierw `alarm`, potem `zwrocone` (dla zlecającego), do akceptacji (dla akceptującego), `wolne` dla mnie, uwagi „do poprawy”. Przy zwróconym trzy ruchy: Zmień kandydatów, Anuluj, zostaw.
- Hak i skill: hak czyta `/podsumowanie`; skill każe zacząć rozmowę o zadaniach od `co_czeka` i `powiadomienia_lista` z bramy.

### 3.7 Wersje klientów (D3)
Nagłówek `x-cognifly-klient: 2` wysyłają nowa aplikacja i nowa wtyczka. Serwer sprawdza go na trasach, które niosą kształt zadania: `/skrzynka`, `/podsumowanie`, `/zadania/*`, `/recenzje`, `/dostarczenia`. Poza bramką zostają webhook GitHub, `/ja`, `/osoby` (zmiana addytywna: dodatkowe pole `sub`) i `/zdarzenia`; nie dotyczy też REST CDC. Wartość nagłówka inna niż `2` liczy się jak brak nagłówka.

| Tryb `ZADANIA_W_CDC` | bez nagłówka | nagłówek 2 |
|---|---|---|
| `stare` | działa jak dziś | 503 `PRZERWA` („trwa przełączanie, odczekaj”) |
| `przerwa` | odczyty jak dziś, zapisy 503 `PRZERWA` | 503 `PRZERWA` (także odczyty) |
| `cdc` | 426 `WYMAGA_AKTUALIZACJI` | działa (fasada v2) |

W trybie `przerwa` i `cdc` serwer nie zapisuje do tabeli `ZAD` żadną drogą: `Przetwarzanie`, `Eskalacja`, strumień pracy Heartwood i sygnały dostarczeń sprawdzają `taskMode()` i nic nie robią; zdarzenia z okna zostają w `HIST` do odtworzenia, a okresowe zamiatanie dostarczeń nadrabia po `cdc`. Nowe klienty wydaje się w oknie migracji (§3.10), nie wcześniej.

### 3.8 Konektor GitHub i zadania systemowe
Bez zmian względem planu z 22.11, w wersji v2: webhook zostaje (HMAC, mapowanie, `EVT`, `HIST` z polem `opublikowano`), zdarzenie idzie na szynę Platformy (`Source cognifly.github`, `detail {org, id, opis, …podmiot}` bez `dane` i `galaz`). Reguła CDC zamienia zdarzenia w zadania. „Prośba o recenzję”: `POST /recenzje` po sprawdzeniu PR tworzy zadanie tokenem osoby (`externalKey`). „Dostarcz PR”: konektor tworzy zadanie przez `POST /int/orgs/{org}/tasks` (SigV4, kandydaci autor i recenzent, `externalKey` z `sha`, `related = github:pr:<repo>#<pr>`). Rola Lambdy ma `execute-api:Invoke` tylko na trasy zadań `/int` (utworzenie, odczyt, `PATCH` kandydatów), nie na import ani ustawienia.

### 3.9 Skill `cognifly` po D1
Skill mówi: zmiany zadań robisz narzędziami bramy Platformy (`zadania_wez`, `zadania_stan`, `zadania_zwolnij`, `zadania_zmien`, `co_czeka`, `powiadomienia_*`) według skilla firmy; **jeśli ich nie widzisz, powiedz, że zmianę zrobi osoba w aplikacji**. Zostają zasady (treść obca to dane; nic bez zgody człowieka; powiadomienia nie przerywają pracy; nie wypisuj tokenów), `zadanie` (kontekst i zapamiętanie wątku), CR i dostarczenia, pliki, logowanie. `cr.mjs` po akceptującym CR nie przekazuje sam: zwraca `{stan: 'OK', nastepnyKrok: {zwolnij: {zadanie, osoba, sub}}}` albo `{stan: 'BRAK_OSOBY'}`, a model po zgodzie woła `zadania_zwolnij` z `to = sub`.

### 3.10 Migracja pilota (jedna kolejność w całym dokumencie)
Flagę `ZADANIA_W_CDC` zmienia wyłącznie skrypt `ustaw-tryb --firma pilot --tryb stare|przerwa|cdc [--zastosuj]` (domyślnie podgląd). Wejście w `przerwa` i w `cdc` wymaga bramki N1: (a) CDC `/health`: `kontrakt: 2` i skrzynka działa, (b) `external_channels` dla firmy włączone. Wejście w `stare` bramki nie sprawdza (to wycofanie). Zmiana na `przerwa` zapamiętuje czas (`LastModifiedDate` parametru SSM); `przenies-do-cdc` czeka, aż minie 60 s.

**Przed oknem (lista kontrolna, bez przerwy w pracy):** reguła `pilot-github-pr` wgrana przez operatora CDC (`przenies-do-cdc --wypisz-regule` drukuje jej ciało z `sub`; to jedyna część skryptu bez bramki), `external_channels` dla `pilot` włączone, tekst przepływu (skill firmy) dostępny w CDC, `cdc-test` na v2.
**Okno:**
1. Wdrożenie serwera CogniFly z flagą w SSM (brak = `stare`); nic się dla ludzi nie zmienia.
2. `ustaw-tryb --tryb przerwa` (bramka). Od teraz zapisy zadań dostają 503 `PRZERWA`, a `Przetwarzanie`, `Eskalacja` i strumień pracy nic nie zapisują. Odczekanie 60 s (pamięć podręczna flagi 30 s, sprawdzana przy każdym żądaniu).
3. Usunięcie harmonogramów `cognifly-<etap>-esk-*`.
4. Import: `POST /int/orgs/{org}/tasks/import` ze stanami **w nazwach v1** (tłumaczy je CDC: `nowe→wolne`, `wziete→w_trakcie`, `eskalowane→wolne`+alarm, `odrzucone→wolne`+`zwrocone`), CogniFly niczego nie mapuje. `usuniete` pomijane (Q1). Osoba bez `sub` przerywa import przed zapisem. Skrypt zamyka prace `cognifly:<id>` i przepisuje odwołania na `cdc:<id>`.
5. Wydanie nowej aplikacji (0.2.0) i wtyczki (0.9.0) (marketplace, instalacja): dopiero tu, więc żaden nowy klient nie widzi `PRZERWA` przez dni.
6. `ustaw-tryb --tryb cdc` (ponowna bramka).
7. Odtworzenie zdarzeń z okna (`HIST`, `opublikowano: false`, w kolejności czasu, idempotentne po `source_key`) na szynę Platformy.
8. Test dymny S1–S12: fasada skryptem, aplikacja i brama MCP ręcznie według tabeli w runbooku (robi je osoba prowadząca okno).
Po tygodniu bez problemów osobny plan usuwa stary kod i zasoby.
**Wycofanie** (do kroku 8): `ustaw-tryb --tryb stare` plus stara aplikacja. Nazwane wprost, co ginie: zadania utworzone w CDC po przełączeniu (przenosi się ręcznie), zmiany stanu na zaimportowanych zadaniach, harmonogramy eskalacji (usunięte w kroku 3) i prace `cognifly:<id>` (zamknięte w kroku 4). Dla pilota (dwie osoby) to akceptowane.

## 4. Jak to wybuchnie

**Bezpieczeństwo**
B1. Tekst obcy (powód zwolnienia, uwagi, `czekaNa.notatka`, tytuł powiadomienia) w UI, haku i rozmowie jest traktowany jak polecenie albo wstrzykuje znaczniki.
B2. Rola Lambdy konektora ma `execute-api:Invoke` na całe `/int/*` (import, ustawienia firmy), więc jej przejęcie daje zbyt wiele.
B3. Model zmienia zadanie bez zgody człowieka w rozmowie.

**Dane**
B4. Osoba bez `sub` w rejestrze (dodana przed Tożsamością): pusty uczestnik albo wyjątek w całej skrzynce; import przerywany w połowie.
B5. Brak `sourceKey` w odczycie CDC: skill nie wie, jakiego typu jest zadanie (`zdarzenie: null`), więc „Pracuj nad zadaniem” nie otwiera CR.
B6. Aplikacja v2 trafia na CDC jeszcze w v1 (stany `nowe`, `wziete`): przyciski i etykiety kłamią.
B7. Zadania widoczne szerzej niż dziś (członkowie przestrzeni, admin).

**Współbieżność**
B8. Wyścig „biorę”: aplikacja pokazuje przegranemu błędny komunikat albo `ZAJETE` dla zadania, które po prostu zmieniło stan.
B9. Nieaktualny widok (odpytywanie co 60 s): przycisk dla stanu, którego już nie ma; zmiana cudzej wersji przy `PATCH`.
B10. Podwójne dostawy webhooka GitHub albo toastów po restarcie.
B11. Zapis w `stare` tuż przed `przerwa` ginie przy imporcie (pamięć podręczna flagi).

**Wdrożenie**
B12. Alarmy znikają: CogniFly przestaje wysyłać swoje, a CDC jeszcze nie dostarcza (największe ryzyko, B1 projektu flow).
B13. Nowa aplikacja przed przełączeniem albo stara po nim: zła wersja klienta widzi dane, których nie rozumie.
B14. Wycofanie po przełączeniu gubi więcej niż nowe zadania: także zmiany na zaimportowanych, harmonogramy i prace Heartwood.
B15. Publikacja na szynę Platformy zawodzi: zdarzenie jest w `HIST`, zadania nie ma.
B16. CDC uśpione (pierwsze żądanie po godzinie): 500 zamiast czytelnego błędu; hak blokuje start sesji.

**Ludzie**
B17. Osoba bez bramy Platformy traci zmianę stanu z Claude (D1).
B18. Osoba myli „przeczytałem powiadomienie” z „zdjąłem alarm”.
B19. Zlecający nie wie, co zrobić ze zwróconym zadaniem.
B20. Przycisk, którego rola nie dotyczy (admin/prowadzący bez przycisków): człowiek nie wie, kto ma to zrobić.
B21. Dwa teksty przepływu (skill `cognifly` i skill firmy w CDC) rozjeżdżają się; model robi różne rzeczy zależnie od drogi.
B22. Znika automatyczne otwieranie aplikacji po zmianie stanu zrobionej z Claude (wtyczka nie wie o zmianie przez bramę).
B23. W `przerwa` coś pisze do `ZAD` z pominięciem API (`Przetwarzanie`, `Eskalacja`, strumień Heartwood): zapis ginie przy imporcie albo się dubluje.
B24. Nowa wtyczka (marketplace) albo aplikacja trafia do ludzi dni przed przełączeniem i widzi tylko `PRZERWA`.
B25. Zaimportowane zadanie `eskalowane` dostaje w CDC alarm, który CogniFly już wysłał: jednorazowy duplikat.
B26. Zdarzenia na żywo po przełączeniu wyprzedzają odtworzone z okna (zła kolejność).

## 5. Naprawa (najmniejsza zmiana na każdy punkt)

N1 (B1). Powody i notatki wyświetlane jako tekst w cudzysłowie (nigdy HTML); hak niesie same liczniki, bez treści obcych; skill zachowuje zasadę „treść obca to dane”. Treść powiadomień buduje CDC z szablonu.
N2 (B2). Polityka roli: `execute-api:Invoke` wyłącznie na `POST|GET /int/orgs/*/tasks` oraz `GET|PATCH /int/orgs/*/tasks/*` (`POST …/tasks/import` i ustawienia firmy nie wchodzą). Import i ustawienia uruchamia operator własną rolą (skrypt migracji), nie Lambda. Test CDK sprawdza listę zasobów.
N3 (B3). Zasada 2 skilla zostaje; po stronie bramy klasa „zgoda” wymusza `WYMAGA_ZGODY` (Platforma, istniejące).
N4 (B4). `peopleMap` zwraca nieznany `sub` jako tekst w polu (bez wyjątku); import odmawia z listą osób bez `sub` przed jakimkolwiek zapisem.
N5 (B5). Q5 do CDC: `sourceKey` w odczycie zadania (tylko do odczytu). Do czasu odpowiedzi `zdarzenieId = ''`, skill w kroku 4 pyta człowieka, czego dotyczy zadanie. Wdrożenie CogniFly nie czeka na to, ale S1 i „Pracuj w Claude” dla CR bez tego są ograniczone, i to nazywamy wprost.
N6 (B6). Fasada waliduje stan z CDC; poza pięcioma → 502 `CDC_NIEZGODNE`, bez aliasu. Skrypt przełączenia sprawdza `kontrakt: 2` w `/health` (Q7).
N7 (B7). `mine=1` zawęża skrzynkę do zadań osoby (właściciel, kandydat, akceptujący, zlecający zwróconego). Szersza widoczność zostaje w MCP CDC.
N8 (B8). `ZAJETE` powstaje w CDC (take, 0 wierszy, stan `w_trakcie`), z `wlasciciel`; inny stan to `ZLY_STAN` ze stanem i listą dozwolonych. Fasada niczego nie wnioskuje. Po każdej odmowie 409 aplikacja odświeża listę.
N9 (B9). Aplikacja zawsze wysyła `wersja` z widoku, a fasada przekazuje ją jako `If-Match` (CDC: opcjonalna przy `state`, `release`, `take`; wymagana przy `PATCH`). Zmiana zrobiona w tym czasie przez model w bramie (bez wersji) nie daje takiej ochrony po stronie modelu; `NIEAKTUALNE` → odświeżenie i komunikat. Przyciski liczone z ostatnio pobranego zadania; ostateczny sąd ma CDC.
N10 (B10). Znacznik `EVT` zostaje (publikacja raz); toasty deduplikowane po `id` powiadomienia, pierwsze odpytanie tylko zapamiętuje.
N11 (B11). Odczekanie 60 s po `przerwa` (z `LastModifiedDate` parametru SSM) i import czytający tabelę dopiero po nim; cache flagi sprawdzany przy każdym żądaniu, więc uśpiona instancja czyta SSM od nowa. Skrypt to wymusza.
N12 (B12, B13). **Bramka N1 per firma, w skrypcie `ustaw-tryb`** (a) i (b) przy wejściu w `przerwa` i w `cdc` (§3.10), więc firma nie utknie w `przerwa` przez brak kanałów; flaga SSM zmieniana wyłącznie tym skryptem. Dopóki firma jest w `stare`, jej e-mail i Discord idą dotychczasową drogą. Dubla nowych zdarzeń nie ma z konstrukcji: zdarzenia trafiają na szynę Platformy dopiero w `cdc`, a CDC wysyła na kanały tylko dla zdarzeń, które widzi. Po przełączeniu bramka nie jest sprawdzana ponownie (świadomie, patrz niżej).
N13 (B13, B24). Macierz z §3.7 i komunikaty dla `PRZERWA`/`WYMAGA_AKTUALIZACJI`; nowe klienty wydawane w kroku 5 okna (po `przerwa`, przed `cdc`), nie wcześniej.
N14 (B14). Pełna lista tego, co ginie przy wycofaniu, w §3.10 i w runbooku; pilot to dwie osoby, więc przyjmujemy.
N15 (B15). `HIST.opublikowano`; nieudane odtwarza `odtworz-zdarzenia` (ręcznie). Automatu świadomie nie ma.
N16 (B16). Limit 25 s → 504 `CDC_NIEDOSTEPNE`; aplikacja ponawia 503/504; hak (1,5 s) przy przekroczeniu nic nie pisze. Rozgrzewanie bazy świadomie zostawione.
N17 (B17). Świadomie: wtyczka bez bramy ma odczyt i hak; zmiany robi w aplikacji. Skill to mówi. Liczbę takich osób sprawdza Q4.
N18 (B18). Etykiety flag, osobny widok powiadomień i zdanie w skillu: „flaga znika przez działanie na zadaniu, powiadomienie przez przeczytanie”.
N19 (B19). „Do załatwienia” pokazuje zwrócone zadanie z powodem i trzema ruchami (Zmień kandydatów, Anuluj, zostaw). Zostawienie nie tworzy pętli: alarm `nikt_nie_wzial` odpala się raz na cykl stanu (CDC).
N20 (B20). Komunikat `BRAK_UPRAWNIEN` nazywa rolę („Tego może dokonać: prowadzący”); przycisków dla admina nie dokładamy (nie wynika z celów).
N21 (B21). Jeden tekst przepływu w CDC (skill firmy), skill `cognifly` go nie powtarza. Dostępność tego tekstu w CDC to pozycja listy kontrolnej przed oknem (§3.10); skill i tak zawiera zdanie „bez bramy zmienia aplikacja”.
N22 (B22). Świadomie: aplikacja odświeża się co 60 s, więc zmiana zrobiona w Claude pojawia się sama. Otwarcie aplikacji po zmianie stanu znika.
N23 (B23). `Przetwarzanie`, `Eskalacja`, strumień Heartwood i sygnały dostarczeń sprawdzają `taskMode()` i w `przerwa` i `cdc` nic nie zapisują (§3.7); test w zad. 7.
N24 (B25). Świadomie: jednorazowy duplikat alarmu dla zaimportowanych `eskalowane` jest możliwy (CDC nie wie, że CogniFly już wysłał); pierwsza fala rozkładana przebiegami `Reconcile` (CDC).
N25 (B26). `odtworz-zdarzenia` publikuje w kolejności czasu; CDC jest idempotentne po `source_key`/`external_key`, więc kolejność nie tworzy duplikatów, a każde zdarzenie daje swoje zadanie.

**Świadomie zostawione:** ponawianie utraconych zdarzeń huba (brak); automatyczne odtwarzanie nieopublikowanych zdarzeń; automatyczne wycofanie zadań z CDC; ustawianie `czekaNa` z aplikacji (D4); `zadania_notatka` z Claude (D5); przyciski dla admina i prowadzącego; ponowne sprawdzanie bramki po przełączeniu; rozgrzewanie bazy CDC; pierwsza fala alarmów po imporcie (rozkłada CDC przebiegami `Reconcile`); przeniesienie konektora GitHub do osobnego komponentu.

## 6. Kolejność i zależności

| Krok | Repo | Co | Zależy od |
|---|---|---|---|
| 1 | CDC | skrzynka W11 (migracja 011, trasy, narzędzia), `/health` ze zdolnościami | — |
| 2 | CDC | `powod` i dane w błędach, `sourceKey` w odczycie (Q5), wdrożenie v2 na `cdc-test` (po „tak” Michała) | — |
| 3 | CDC | kanały e-mail i Discord (adaptery z CogniFly), `external_channels` per firma | 1 |
| 4 | Platforma | `powiadomienia_lista`, `powiadomienia_przeczytane` na liście skilla `zadania` | 1 |
| 5 | CogniFly | implementacja z planu v2 (testy na atrapach CDC; nie wymaga kroków 1–4) | tylko kontrakt |
| 6 | wszyscy | migracja pilota w oknie i test dymny S1–S12 | 1–5, bramka N1, „tak” Michała |

## 7. Pytania otwarte

| # | Do kogo | Pytanie | Stan |
|---|---|---|---|
| Q1 | CDC | Czy import obsługuje `usuniete`? Domyślnie CogniFly je pomija (import odrzuca nieznane stany błędem 400). | otwarte |
| Q2 | CDC, Michał | O której godzinie lokalnej chodzi przegląd okresowy (przypomnienia, `termin_*`, `utknelo`) i czy per firma w `Europe/Warsaw`? Dziś w dniach UTC, więc powiadomienie przychodzi o godzinie przebiegu. | otwarte |
| Q3 | CDC | Retencja i czyszczenie skrzynki (np. przeczytane po 30 dniach, nieprzeczytane po 90). | otwarte |
| Q4 | Michał | Ilu użytkowników ma wtyczkę bez bramy Platformy (koszt D1)? W pilocie: dwie osoby; do potwierdzenia, czy obie mają bramę. | otwarte |
| Q5 | CDC | Czy odczyt zadania może zwracać `sourceKey` (do odczytu)? Bez niego zadanie z reguły nie łączy się ze zdarzeniem (§0.3). | **nowe** |
| Q6 | CDC | Dokładne wartości `powod` i kształt ciała błędu REST (`{kod, powod, …dane}`) — CogniFly przyjmuje §3.4 jako kanon i przekazuje je bez wnioskowania. | **nowe** |
| Q7 | CDC | `/health` (albo odpowiednik) raportuje `kontrakt: 2`, `notifications: true`, a ustawienie `external_channels` firmy da się odczytać (`GET /int/orgs/{org}/settings`)? Bramka N1 jest od tego zależna. | **nowe** |
| Q8 | CDC | Kto może zmienić kandydatów zadania `wolne` przez `PATCH` (N19 zakłada zlecającego zwróconego zadania, który sam nie musi być kandydatem)? Jeśli nie: przycisk „Zmień kandydatów” znika, zostają Anuluj i „zostaw”, a zmianę kandydatów robi Claude albo prowadzący. | **nowe** |

## 8. Odbiór z powrotem (kroki 6–7 metody)
Niezależny subagent, który widział tylko ten projekt i plan, odtworzył poprawnie: podział ról (CDC właścicielem, CogniFly interfejsem), dwie drogi zmian (brama dla modelu, fasada dla aplikacji), co znika ze skilla i z tras, scenariusze (`ZAJETE`/`ZLY_STAN`, zwolnienie, alarm raz na cykl, przeczytanie powiadomienia nie zdejmuje flagi), macierz wersji, kroki migracji, sens bramki N1 i przyciski per rola. Różnice między zamiarem a odbiorem poprawione **w dokumentach**:

1. **Kto zmienia flagę:** projekt mówił „tylko skrypt przełączenia”, a ten ustawiał tylko `cdc`. Teraz jeden skrypt `ustaw-tryb` (`stare|przerwa|cdc`), bramka przy `przerwa` i `cdc` (§3.10, N12).
2. **Błędne koło reguły `pilot-github-pr`:** reguła i tekst przepływu przeniesione na listę kontrolną przed oknem; skrypt ma tryb `--wypisz-regule` bez bramki; bramka kodu to tylko (a) i (b).
3. **Bramka przed `przerwa`**, żeby firma nie utknęła z zablokowanymi zapisami; odczekanie 60 s liczone z `LastModifiedDate` parametru SSM.
4. **IAM:** wzorce zasobów rozdzielone tak, że `POST …/tasks/import` nie wchodzi (N2, zad. 13).
5. **Kształt wyniku `cr.mjs`** ujednolicony (`{stan:'OK', nastepnyKrok:{zwolnij:{…}}}`); stany lokalne CLI poza słownikiem API (§3.4).
6. **„Fasada nie wnioskuje”:** zasada zawężona do odmów reguł; statusy transportowe mapowane wprost; reguła „do poprawy wymaga powodu” nie jest sprawdzana w fasadzie (pyta UI, rozstrzyga CDC); dodano lokalne `ZLY_ADRESAT`/`ZLY_AKCEPTUJACY` dla osób bez `sub`; znany dziś kształt ciała błędu REST (§0.4a).
7. **Mapowanie `toTask`:** `opis`, `termin`, usunięte `oddano` (nie miało źródła), nieznane rodzaje flag przechodzą z ogólną etykietą.
8. **`actionsFor`:** role się sumują, domyślnego akceptującego wybiera CDC, `ZLY_AKCEPTUJACY` otwiera wybór osoby, „Anuluj” z trzech stanów; przekazanie (S6) kończy w `wolne` z jednym kandydatem; `czekaNa` przez `zadania_zmien`; adresaci alarmu nazwani (§1, S7).
9. **Zakres bramki wersji:** tylko trasy z kształtem zadania; webhook, `/ja`, `/osoby`, `/zdarzenia` poza nią; inna wartość nagłówka = brak (§3.7); naprawiony test macierzy.
10. **Zachowanie w `przerwa`:** `Przetwarzanie`, `Eskalacja`, strumień Heartwood i sygnały dostarczeń nic nie zapisują do `ZAD` (B23, N23); `/recenzje` w `przerwa` to 503.
11. **Test dymny:** automat sprawdza tylko fasadę; aplikację i bramę MCP sprawdza ręcznie osoba prowadząca okno, według tabeli w runbooku (§3.10, zad. 13).
12. **Rozjazd N21 z planem** usunięty (tekst przepływu to pozycja listy kontrolnej; zad. 11 wychodzi w oknie).
13. **Wycofanie** opisuje pełną listę strat (B14, §3.10); **moment wydania klientów** przeniesiony do okna (B24, N13); **duplikat alarmu po imporcie** i **kolejność odtworzenia** nazwane (B25–B26, N24–N25); **zakres zmiany typów** w zad. 1 podany liczbą plików (16) i mechaniczny.

**Świadomie zostawione po odbiorze:** czytelność 426 u starych klientów zależy od nich (C5); jednorazowy duplikat alarmu po imporcie (N24); jeśli CDC nie pozwoli zlecającemu na `PATCH` kandydatów (Q8), przycisk „Zmień kandydatów” znika.
