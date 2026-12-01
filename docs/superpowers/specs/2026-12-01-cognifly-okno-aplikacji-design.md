# CogniFly: nowy układ okna aplikacji (design)

Data: 2026-12-01. Autor: Claude z Michałem. Gałąź: `claude/strange-wilbur-5c17b0` (PR #22, wersja robocza).
Dotyczy tylko warstwy widoku aplikacji Tauri (`aplikacja/`). Nie zmienia kontraktu CDC v2 ani wtyczki.

## 1. Po co

Michał używa aplikacji tak:

1. Widzi w ramce powiadomień, że pojawiło się nowe zadanie.
2. Otwiera małe okno po szybkie podsumowanie.
3. Przegląda zadania, które są na niego, i widzi, czy pracuje nad nimi w Claude.
4. Przechodzi do Claude (nowa sesja albo wejście w istniejącą).
5. Wraca do aplikacji tylko po nowe zadanie albo żeby kogoś przekazać, oddać do akceptacji, odmówić.

Dzisiejszy ekran nie służy temu dobrze. Pokazałem to na żywo w oknie pilota (28 zadań):

- Wszystko jest jedną pionową listą kart. Przy 28 zadaniach nie widać, co jest nowe i co jest moje.
- Przyciski akcji wypełniają kartę kilkoma rzędami, a część etykiet („Przekaż…”, „Nie mogę…”) jest obcięta (zrzut ekranu Michała), czyli nieczytelna.
- Zadania z GitHuba (code review) są wymieszane ze zwykłymi, bez grupowania po PR.
- Okno ma sztywne minimum 640×560, więc nie da się zrobić małego „podsumowania”.
- Formularze (powód, osoba, wynik, akceptujący) rozpychają kartę w liście.

**Sukces** poznamy po tym, że:

- (S1) Żadna etykieta przycisku ani stanu nie jest obcięta przy żadnym dozwolonym rozmiarze okna.
- (S2) Z listy widać jednym spojrzeniem: nowe dla mnie, moje w toku, do akceptacji, alarmy, code review.
- (S3) Z zadania da się wejść do Claude jednym kliknięciem, a obok jest widoczne, czy sesja już istnieje.
- (S4) Okno można zmniejszyć do ok. 420 px szerokości i dalej ono działa (jeden panel naraz).
- (S5) Wszystkie dotychczasowe akcje (biorę, przekaż, oddaj do akceptacji, zakończ sam, nie mogę, zaakceptuj, do poprawy, anuluj, pracuj w Claude, kontynuuj tutaj) są dostępne i działają jak dziś.

## 2. Cele, nie-cele, anty-cele

**Cele:** S1 do S5 oraz osobna sekcja „Code review” (GitHub).

**Nie-cele:**

- Nowe funkcje. Zakres akcji i danych zostaje jak w kontrakcie CDC v2.
- Zmiany w serwerze CogniFly, CDC, wtyczce i Heartwood.
- Ciemny motyw, własne ikony, animacje, ustawienia wyglądu.
- Naprawa połączenia GitHuba z serwerem. To osobne śledztwo (patrz §8, punkt O1). Ten projekt tylko pokazuje to, co aplikacja dostaje.
- Przebudowa ekranów Pliki i Ustawienia poza przeniesieniem ich do nowego panelu bocznego (zawartość zostaje, dostają tylko nową ramkę i reguły rozmiarów).

**Anty-cele (porażka, nawet gdyby „działało”):**

- Jakakolwiek etykieta obcięta wielokropkiem.
- Utrata zaznaczonego zadania lub wpisanego tekstu przy odświeżeniu listy co kilka sekund.
- Poziomy pasek przewijania strony.
- Framework i nowe zależności. Aplikacja ma dziś zero frameworków i tak zostaje.

## 3. Ograniczenia

- Tauri, bez frameworka: zwykły HTML, CSS, TypeScript (`aplikacja/main.html`, `aplikacja/src/style.css`, `aplikacja/src/windows/**`).
- Webview to systemowy WKWebView. Deklarowane minimum to macOS 12.0 (Safari 15.0), ale obecny `style.css` już używa `color-mix` (Safari 16.2), więc **faktyczny próg to WebKit 16.2**. Nowy kod używa tylko cech z WebKit 16.2 lub starszych (`<dialog>`, grid, flex, `line-clamp`, `@media`). Zapytań kontenerowych nie używam, bo `@media` wystarcza (okno = strona). Niespójności `minimumSystemVersion` 12.0 kontra `color-mix` nie naprawiam w tym projekcie (osobna sprawa wydaniowa).
- CSP: `default-src 'self'`, `style-src 'self'`. Brak styli inline w HTML i brak `eval`. Style tylko w pliku CSS, a przez JS tylko właściwości CSS ustawiane na elemencie (np. `style.setProperty('--panel-lista', …)`), co CSP dla `style-src 'self'` dopuszcza dla CSSOM. Builder ma to sprawdzić w pierwszym zadaniu.
- Teksty zadań są danymi: wstawianie wyłącznie przez `textContent` (jak dziś).
- Dostępność: kontrolki na klawiaturę, widoczny fokus, role (`nav`, `main`, `list`, `dialog`), kontrast tekstu co najmniej jak dziś.
- Testy: istnieje vitest. Czysta logika (wybór trybu okna, przycinanie szerokości, grupowanie, filtry) idzie do `aplikacja/src/logic/` z testami. DOM bez testów jednostkowych poza tym, co już jest.

## 4. Podejścia (rozważone)

**A. Tylko porządki w obecnej jednej kolumnie.** Przyciski do menu „…”, GitHub w osobnej zakładce, większa czcionka. Najmniej pracy. Odpada: nie daje podsumowania „na jeden rzut oka” przy 28 zadaniach, a pasek zadań nadal przewija się w nieskończoność.

**B. Panel boczny + lista + szczegóły (jak Linear, Mail, GitHub Desktop).** Trzy panele, które przy zwężaniu okna zwijają się do dwóch i jednego. **Wybrane przez Michała.** Kosztuje najwięcej pracy, ale rozwiązuje czytelność, grupowanie i małe okno naraz.

**C. Jedna kolumna z gęstymi wierszami i akcjami w menu „…”.** Dobre na małe okno, ale rzadkie akcje (przekaż, nie mogę) i oddanie do akceptacji z wynikiem lądują w menu, więc gorzej się je znajduje. Odpada.

**Akcje w szczegółach** (wybór między A: zawijanie przycisków, B: jeden główny przycisk i menu „Więcej”, C: główny przycisk i lista akcji z opisem). **Wybrane C:** pełne etykiety, krótki opis skutku każdej akcji, formularze w oknie dialogowym (arkuszu), nie w karcie.

## 5. Projekt

### 5.1 Układ trzech paneli

```
┌────────────┬──────────────────┬──────────────────────────────┐
│ Panel      │ Lista            │ Szczegóły zadania            │
│ boczny     │                  │                              │
│            │ (zadania wg      │ tytuł, stan, kto/kiedy       │
│ Moje   3   │  zaznaczonej     │ [Otwórz w Claude]            │
│ Nowe   2   │  sekcji)         │ lista akcji z opisami        │
│ Do akc. 1  │                  │ pliki zadania                │
│ Alarmy 1   │                  │                              │
│ ─ GitHub ─ │                  │                              │
│ Code review│                  │                              │
│ ──         │                  │                              │
│ Pliki      │                  │                              │
│ Ustawienia │                  │                              │
└────────────┴──────────────────┴──────────────────────────────┘
```

**Panel boczny** ma sekcje (kolejność stała):

1. **Moje**: zadania `w_trakcie`, których jestem właścicielem (`ownerSub` = ja).
2. **Nowe**: zadania `wolne`, które mogę wziąć (jestem kandydatem albo kandydatów brak), a nad nimi wszystkie nieprzeczytane powiadomienia (licznik sekcji = liczba zadań, powiadomienia mają osobny znaczek).
3. **Do akceptacji**: zadania `do_akceptacji`, w których jestem akceptującym albo zlecającym.
4. **Alarmy**: zadania z flagą `alarm` lub `zwrocone`, w których jestem właścicielem, zlecającym lub akceptującym („dotyczą mnie” = jedna z tych trzech ról).
5. **Wszystkie**: każde otwarte zadanie widoczne dla mnie (siatka bezpieczeństwa: żadne zadanie nie może zniknąć z aplikacji, nawet takie, które nie pasuje do żadnej z sekcji wyżej, np. oddane przeze mnie do akceptacji komuś albo zlecone przeze mnie wolne).
6. **Code review** (grupa „GitHub”): zadania z GitHuba, grupowane po PR. Patrz §5.5.
7. **Pliki** i **Ustawienia**: dotychczasowe ekrany, bez zmian zawartości.
8. **Zakończone** jako zwijana pozycja z licznikiem (zrobione, anulowane), bo dziś są pod listą.

Przy każdej sekcji licznik. Licznik „Nowe” ma wyróżniony kolor, gdy jest większy od zera. Domyślnie po starcie zaznaczone jest **Moje**, a gdy „Nowe” jest niepuste, wskaźnik w panelu bocznym to pokazuje (nie przełączamy sekcji sami, żeby nie zabierać kontroli).

Jedno zadanie może być w kilku sekcjach naraz (np. moje i z alarmem, moje i code review). To widok, nie podział: każda sekcja jest filtrem po tych samych danych z kontrolera i ma własny licznik. Zadanie z code review zostaje więc także w Moje, Nowe itd. zgodnie z rolą; sekcja Code review to dodatkowy widok pogrupowany po PR.

**Lista** pokazuje wiersze zaznaczonej sekcji. Wiersz: tytuł (do 2 linii z podpowiedzią pełnego tekstu), znaczek stanu, flagi (alarm, zwrócone, czeka na), po prawej wskaźnik sesji Claude: „● Claude” (jest wątek lokalny) albo „○ brak sesji”. Wiersz jest zaznaczalny strzałkami, Enter otwiera w szczegółach.

**Szczegóły** pokazują wybrane zadanie: tytuł (pełny), stan, flagi, meta (`taskMeta`), termin, postęp, blok Claude (jak dziś: gdy istnieje wątek, dwa przyciski „Wróć do wątku w Claude” i „Nowy wątek”; inaczej „Pracuj w Claude” albo „Kontynuuj tutaj”), lista pozostałych akcji dostępnych dla roli (z `actionsFor`) i sekcja „Pliki zadania” (dziś `details.task-files`).

### 5.2 Akcje: lista z opisami (wariant C)

Każda akcja to pełnowymiarowy wiersz przycisku: etykieta (pogrubiona) i pod nią jedna linia opisu skutku. Etykiety i opisy zawijają się, nigdy nie są obcinane.

| Akcja | Etykieta | Opis |
|---|---|---|
| biore | Biorę | Zadanie będzie moje |
| przekaz | Przekaż… | Niech zajmie się inna osoba |
| zmien_kandydatow | Zmień kandydatów… | Zmień, kto może wziąć zadanie |
| oddaj_do_akceptacji | Oddaj do akceptacji… | Skończone, niech ktoś sprawdzi |
| zakoncz | Zakończ sam | Zrobione, bez akceptacji |
| nie_moge | Nie mogę… | Zwróć jako wolne, z powodem |
| zaakceptuj | Zaakceptuj | Przyjmij wynik |
| do_poprawy | Do poprawy… | Odeślij z uwagą |
| anuluj | Anuluj zadanie | Zamknij bez wykonania |
| pracuj_w_claude / kontynuuj_tutaj | etykieta z `actionLabel` (jak dziś) | Główny blok nad listą akcji; przy istniejącym wątku obok drugi przycisk „Nowy wątek” (jak dziś) |

Teksty opisów są stałe, polskie, w jednym miejscu (słownik w `logic`), nie pochodzą z danych serwera.

**Potwierdzenia** zostają jak dziś: „Zakończ sam”, „Zaakceptuj” i „Anuluj zadanie” wymagają drugiego kliknięcia (`armed`, pytanie w tym samym wierszu). Pola „Anuluj zadanie” nie zmieniają się.

**Formularze** (powód, wybór osoby, wynik z wyborem akceptującego) otwierają się w **oknie dialogowym** (element `<dialog>`, `showModal()`), nie wewnątrz karty. Dialog ma jedno główne pole, przyciski „Anuluj” i potwierdzający, fokus na pierwszym polu, Esc zamyka. Odświeżenie listy w tle nie zamyka dialogu i nie kasuje wpisanego tekstu (dialog nie jest częścią listy, która jest przebudowywana).

Wybór akceptującego pokazuje się, jak dziś, dopiero po odmowie `ZLY_AKCEPTUJACY` (po poprawce Q6 na serwerze CDC odmowa niesie `powod`, więc ten przypadek działa; ma to potwierdzić ręczny test z §7).

### 5.3 Rozmiary okna i tryby

Okno nie ma osobnego „trybu” w stanie aplikacji: tryb wynika z szerokości i jest liczony w CSS (`@media (min-width)`), a w JS tylko odczytywany (jedna czysta funkcja `layoutMode(width)` do spraw takich jak „czy po kliknięciu wiersza przechodzę do szczegółów”).

| Szerokość okna | Tryb | Zachowanie |
|---|---|---|
| ≥ 900 px | **trzy panele** | panel boczny 200–240 px, lista min. 260 px, szczegóły min. 340 px (razem 800 px, mieści się w 900) |
| 640–899 px | **dwa panele** | panel boczny zwinięty do paska ikon z licznikami (56 px); przycisk ☰ rozwija pełny panel jako nakładkę; lista (min. 220 px) i szczegóły (min. 340 px) obok siebie, razem 616 px, mieści się w 640 |
| < 640 px | **jeden panel naraz** | pasek sekcji u góry (☰ i nazwa sekcji), lista na całą szerokość; kliknięcie wiersza pokazuje szczegóły na całą szerokość z przyciskiem „← Wstecz” |

Okno: domyślny rozmiar 900×720 (jak dziś), **minimum szerokości obniżone z 640 do 420 px**, minimum wysokości 560 → 480. Rozmiar i położenie okna pamięta system (bez zmian).

**Reguły stałe we wszystkich trybach:**

- Etykiety przycisków i znaczków stanu nigdy nie są skracane. Tytuły zadań w liście: maksymalnie 2 linie (`-webkit-line-clamp: 2`), w szczegółach pełne.
- Każdy kontener flex/grid ma `min-width: 0` na dzieciach, a rzędy przycisków `flex-wrap: wrap` (wiersz akcji w §5.2 jest pełnej szerokości, więc zawijanie dotyczy tylko małych grup, np. „Anuluj / Wyślij” w dialogu).
- Przy zwężaniu **szczegóły mają pierwszeństwo przed listą** (zasada z Material 3 i Atlassian): najpierw znika panel boczny, potem lista.
- Zaznaczone zadanie zostaje zaznaczone przy zmianie trybu i przy odświeżeniu danych (zaznaczenie trzymane po `id` zadania, nie po pozycji).
- Rozdzielacze paneli (tylko w trybie trzech paneli) można przeciągać. Szerokości są zapisywane **tylko po przeciągnięciu** w `localStorage` (`cognifly.layout`) i przy wczytaniu **przycinane do aktualnych granic** (min i max z tabeli wyżej oraz do dostępnej szerokości). Dwuklik na rozdzielaczu przywraca domyślną. Uszkodzony lub brakujący zapis daje wartości domyślne.
- Bazowa czcionka rośnie z 14 do 15 px, a rozmiary elementów w `rem`, żeby całość skalowała się razem.

### 5.4 Dane i zachowanie przy odświeżaniu

Kontroler (`controller.ts`) i protokół okna (`protocol.ts`, `InboxView`) **nie zmieniają się**. Widok dostaje te same `tasks`, `notifications`, `threads`, `takenHere`, `savedState` itd.

Nowa czysta warstwa w `aplikacja/src/logic/` (nazwy do ustalenia przez budowniczego, np. `sections.ts`): z `InboxView` i `sub` liczy sekcje (przynależność zadania do Moje, Nowe, Do akceptacji, Alarmy, Code review, Zakończone), liczniki i grupy PR. Test jednostkowy na tabelach przypadków (każda rola × stan z `actionsFor`).

`render(view)` w `inbox.ts` dziś buduje całą listę od nowa. Po zmianie: przebudowuje listę zaznaczonej sekcji i szczegóły **zachowując**: zaznaczone `id`, przewinięcie listy, otwarty dialog i fokus w polu tekstowym (dzisiejsza logika `typingId`/`typingSel` zostaje, tylko przenosi się do dialogu, który i tak nie jest przebudowywany).

### 5.5 Sekcja „Code review” (GitHub)

- Aplikacja pokazuje tu zadania GitHuba. **Rozpoznanie opiera się na `externalKey`, nie na `sourceKey`:** zadania z „Poproś o code review” (`POST /recenzje`) mają `github:review:<repo>#<pr>:<osoba>:<losowe>`, zadania „Dostarcz” mają `github:deliver:<repo>#<pr>:<sha>` (kod: `serwer/src/api/recenzje.ts`, `dostarczenia.ts`). `isCodeReview(task)` = `externalKey` zaczyna się od `github:`; numer PR i repozytorium czytane z tego klucza. `sourceKey` nie jest dziś w odczycie CDC (Q5 nie jest potwierdzone), więc nie polegam na nim.
- Zadania stworzone przez regułę CDC `pilot-github-pr` mogą nie mieć `externalKey` o tym kształcie. Takie zadanie nie jest rozpoznane jako code review i zostaje w zwykłych sekcjach (Moje, Nowe, Wszystkie); nigdy nie znika. Sprawdzenie na żywych danych: O2.
- Grupowanie po PR: nagłówek grupy „repo#numer” (z `externalKey`), pod nim wiersze zadań (np. „Zrób CR”, „Dostarcz PR”).
- Przycisk „Poproś o code review” przenosi się z paska nad skrzynką do nagłówka sekcji „Code review” i otwiera dialog z formularzem (repo, numer PR, recenzenci) zamiast formularza wstawionego w stronę.
- „Dostarcz PR” zostaje zwykłą akcją zadania (bez zmian logiki). Znane ograniczenie z §8 (O1) dotyczy tego, czy serwer rozpozna zadanie.

### 5.6 Co się nie zmienia

- Logowanie (cztery kroki) i jego ekran: na logowaniu nie ma panelu bocznego, formularz jest jedną wyśrodkowaną kolumną; panel boczny pojawia się po zalogowaniu.
- Górny pasek (nazwa, e-mail, „Wyloguj”) zostaje. Zakładki `#nav` zastępuje panel boczny. Paski komunikatów (`#blocked`, `#status`, `#tasks-note`, `#autosave`) zostają nad panelami, na całą szerokość, i zawijają tekst.
- Ekrany Pliki i Ustawienia: ta sama zawartość, wchodzą jako pozycje panelu bocznego i dostają reguły rozmiarów z §5.3 (zawijanie, brak obcinania). Nie przebudowuję drzewa plików.
- Wszystkie rpc (`inbox.refresh`, `task.*`, `review.request`, …) i ich semantyka.
- Powiadomienia: lista nieprzeczytanych jest dziś nad zadaniami. Po zmianie wchodzi do sekcji „Nowe” (nad wierszami zadań), z tymi samymi przyciskami „Pokaż zadanie” i „Przeczytane”. Dotyczy to wszystkich nieprzeczytanych powiadomień, także o zadaniach spoza „Nowe”.
- Nawigacja do zadania (`highlight`, `task.focus`, kliknięcie powiadomienia w zasobniku, „Pokaż zadanie”): okno wybiera **pierwszą sekcję w kolejności Nowe, Moje, Do akceptacji, Alarmy, Wszystkie, w której zadanie jest**, zaznacza je i podświetla na 5 s jak dziś. Zadanie zakończone: sekcja „Zakończone”.

## 6. Jak to może zawieść (i co z tym zrobić)

| # | Co może pójść źle | Odpowiedź |
|---|---|---|
| F1 | Odświeżanie w tle co kilka sekund przebudowuje listę i gubi zaznaczenie, przewinięcie albo wpisany tekst | Zaznaczenie po `id`; formularze w `<dialog>` poza przebudowywaną listą; przewinięcie listy zachowane przy przebudowie; test na czystej funkcji wyboru zaznaczenia po zmianie danych |
| F2 | Zadanie zaznaczone zniknęło z sekcji (np. zakończone przez kogoś innego) | Szczegóły pokazują „To zadanie nie jest już w tej sekcji” z linkiem do sekcji, w której jest (albo „Zakończone”); nic się nie psuje |
| F3 | Okno węższe niż minimum albo zapisane szerokości paneli większe niż okno (po zmianie monitora) | Minimum okna w `tauri.conf.json`; zapisane szerokości przycinane przy wczytaniu i przy zmianie rozmiaru |
| F4 | Starszy WebView nie zna używanej cechy CSS (np. `:has`, `@container`) | Używam tylko `@media (min-width)`, flex, grid, `line-clamp`, `<dialog>`; używam tylko cech z WebKit 16.2 lub starszych (próg faktyczny, patrz §3) |
| F5 | CSP blokuje style ustawiane z JS | Używam `element.style.setProperty` (CSSOM), co przy `style-src 'self'` jest dozwolone; pierwszy test w Tauri dev potwierdza; gdyby nie działało, szerokości paneli zostają przez klasy-kroki zamiast liczb |
| F6 | Wąski tryb ukrywa akcję, którą trzeba wykonać (np. jedyna ścieżka do „Zaakceptuj”) | Wszystkie akcje są w szczegółach w każdym trybie; w jednym panelu szczegóły mają pełną szerokość, więc nic nie jest schowane za menu |
| F7 | Zadanie ma bardzo długi tytuł, długą ścieżkę albo nieciągły ciąg znaków bez spacji | `overflow-wrap: anywhere` na tytułach i ścieżkach; w liście 2 linie z `title` na wierszu; w szczegółach zawija się w całości |
| F8 | Liczniki sekcji rozjeżdżają się z listą (inny filtr w liczniku niż w liście) | Jedna funkcja `sections()` daje i liczniki, i listy; test, że licznik = długość listy dla każdej sekcji |
| F9 | Tekst z danych (tytuł, powód) wstrzykuje HTML | Tylko `textContent`, jak dziś; opisy akcji ze słownika w kodzie, nie z danych |
| F10 | Klawiatura: fokus ginie przy przebudowie listy albo w dialogu | Fokus wraca na wiersz po `id`; dialog używa wbudowanego pułapu fokusu `<dialog>`; Esc zamyka |
| F11 | Zmiana zakłóca działającą skrzynkę, bo `inbox.ts` i `task-actions.ts` są mocno powiązane z szablonem karty | Zmiana warstwowa: najpierw czysta logika sekcji (testy), potem szkielet układu z dotychczasową kartą w szczegółach, dopiero potem akcje i dialogi, każdy krok z działającą aplikacją |
| F12 | Zadanie nie pasuje do żadnej sekcji albo `isCodeReview` go nie rozpoznaje (O2) | Sekcja „Wszystkie” zawiera każde otwarte zadanie; test: suma otwartych zadań = zawartość „Wszystkie” dla wszystkich ról × stanów; Code review może być pusta bez straty |

**Świadomie zostawiam:**

- O1: połączenie GitHuba z serwerem (czy reguła `pilot-github-pr` w CDC jest załadowana, czy webhook dochodzi, czy „Dostarcz PR” odpowiada zadaniom z reguły). To osobne badanie po stronie serwera i CDC. Ten projekt nie próbuje tego naprawiać, tylko pokazuje poprawnie to, co aplikacja dostaje.
- Brak testów wizualnych w CI. Układ sprawdzam ręcznie w oknie dev (trzy szerokości) i zrzutami ekranu.
- Bez trwałego zapisu zaznaczonej sekcji między uruchomieniami (po starcie zawsze „Moje”).

## 7. Sprawdzian końcowy

1. Okno 900×720: trzy panele, wszystkie etykiety widoczne, brak obciętych przycisków.
2. Okno 700 px: panel boczny jako pasek ikon z licznikami, ☰ otwiera nakładkę.
3. Okno 420 px: jedna kolumna, „← Wstecz”, akcje na całą szerokość.
4. „Oddaj do akceptacji…” na zadaniu, które zleciłem sobie sam: pokazuje się wybór akceptującego (Q6), nie „BLAD 400”.
5. Odświeżenie listy w tle przy otwartym dialogu: tekst w polu i zaznaczenie zostają.
6. Wszystkie akcje z tabeli §5.2 działają jak przed zmianą (ręcznie na pilocie: biorę, przekaż, oddaj, zakończ sam, nie mogę, zaakceptuj, do poprawy).
7. Testy vitest: istniejące zielone, nowe testy sekcji i `layoutMode` zielone.

## 8. Otwarte pytania (dla budowniczego i dla Michała)

- O1: czy połączenie GitHuba z serwerem działa po przełączeniu pilota na `cdc` (poza tym projektem).
- O2: jaki `externalKey` mają zadania stworzone przez regułę `pilot-github-pr` w CDC (dane pilota). Dopóki nie wiadomo, nie są rozpoznawane jako code review (patrz §5.5).

## 9. Zostawione budowniczemu

Nazwy plików i funkcji, dokładne kolory i odstępy (zgodnie z istniejącymi zmiennymi `--accent`, `--muted`, `--line`), szczegóły dostępności, kolejność kroków, sposób przeciągania rozdzielaczy (pointer events, bez biblioteki), testy.
