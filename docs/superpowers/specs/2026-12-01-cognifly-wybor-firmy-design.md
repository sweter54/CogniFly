# CogniFly: wybór firmy i status połączenia (projekt)

Data: 2026-12-01. Dotyczy aplikacji desktopowej (`aplikacja/`). Projekt wynika z rozmowy z Michałem: dziś wybór firmy robi się chaotyczny, a okno bez połączenia nie mówi, co zrobić.

## 1. Cele

1. Osoba widzi **spis swoich firm**. Przy każdej: nazwę, własny identyfikator w firmie, czy firma jest **gotowa** do pracy w CogniFly i dlaczego nie, oraz która firma jest aktywna.
2. Dla **aktywnej** firmy widać stan połączenia: połączona, brak połączenia, odmowa.
3. Aplikacja **nigdy nie pracuje po cichu w niewłaściwej firmie**. Jeśli zapamiętana firma nie jest gotowa, a inna jest, pokazuje spis i prosi o wybór.
4. Okno bez dostępu do zadań (panel z logiem) mówi, **co zrobić**: zalogować się, wybrać gotową firmę albo spróbować ponownie.

Po czym poznamy, że się udało:
- Konto z trzema firmami (`pilot`, `pilot-ksiegowosc`, `pilot-bearly`) pokazuje trzy wiersze z prawdziwymi statusami.
- Zapamiętana `pilot-bearly` po starcie daje spis z prośbą o wybór, a nie pustą skrzynkę ani błąd 403.
- Wybranie `pilot` otwiera skrzynkę z zadaniami.

Poza zakresem: zadania ze wszystkich firm naraz (decyzja: jedna firma naraz), adres Heartwooda dla każdej firmy (Platforma go nie publikuje), ciągłe odpytywanie firm nieaktywnych.

## 2. Wymagania (tylko to, co wynika z celów)

- **Gotowa** firma: osoba jest jej członkiem, licencja CogniFly jest aktywna (`GET /access?product=cognifly&org=<firma>`) i tryb zadań to `cdc` (z `GET /ja`). Każdy inny wynik ma jeden polski powód: „brak licencji”, „licencja wygasła”, „zadania tej firmy jeszcze nie przeszły do CDC”, „przełączanie zadań w toku” (tryb `przerwa`), „nie sprawdzono” (brak odpowiedzi).
- Status połączenia dotyczy tylko firmy aktywnej i pochodzi z ostatniego pobrania zadań. Firmy nieaktywne pokazują wyłącznie gotowość.
- Spis stoi w dwóch miejscach: w Ustawieniach (zamiast listy rozwijanej) i w panelu bez dostępu do zadań. To jeden wspólny element.
- Wybór firmy używa istniejącej akcji `config.setCompany`. Wiersze niegotowe nie dają się wybrać i pokazują powód.
- Licencje trzech firm sprawdzane przy otwarciu spisu i po „Odśwież”; wynik ważny 5 minut (jak dziś `ACCESS_EVERY_MS`).
- Przy starcie: zapamiętana firma niegotowa i przynajmniej jedna inna gotowa → spis z prośbą „Wybierz firmę”, bez przełączania. Jedna firma na koncie zostaje jak dziś (przełączenie na jedyną).
- Panel bez dostępu do zadań: sesja wygasła lub unieważniona → ekran logowania z powodem (już działa). Firma niegotowa → spis. Brak sieci → „Spróbuj ponownie”.
- Teksty fiksowe po polsku. Nazwy firm i identyfikatory osób to dane: wstawiane przez `textContent`.

### Doprecyzowania (po odczycie projektu przez niezależnego czytelnika)

- **Wiersz** `{ firma, osoba, active, ready, reason, link }`: `osoba` to identyfikator osoby w tej firmie z `GET /ja`; `reason` to polski powód niegotowości (pusty, gdy gotowa); `link` dotyczy tylko firmy aktywnej: `sprawdzam` (przed pierwszym pobraniem zadań), `ok`, `brak` (sieć lub serwer nie odpowiedział) albo `odmowa` (serwer odpowiedział odmową, np. brak licencji); firmy nieaktywne mają `link` pusty.
- **Brak sieci a błąd serwera:** brak odpowiedzi lub przekroczenie 8 s to „nie sprawdzono” (licencja) i `brak` (połączenie). Każda odpowiedź Identity lub CDC, także odmowna, jest rozstrzygająca i daje konkretny powód lub `odmowa`.
- **Start bez żadnej gotowej firmy** (zapamiętana niegotowa i żadna inna gotowa): okno pokazuje panel „Żadna firma nie jest gotowa” z tym samym spisem (powody) i „Spróbuj ponownie”.
- **Kolejność i czas:** wiersze w kolejności alfabetycznej po nazwie firmy. Spis rysuje się od razu z `/ja`, a każdy wiersz ma „sprawdzam…” do czasu wyniku; wyniki dochodzą po kolei, nic nie czeka na najwolniejszą firmę. „Odśwież” jest wyłączony i pokazuje „Sprawdzam…” do końca sprawdzania.
- **Sesja wygasła lub unieważniona:** bez zmian względem dzisiejszych powodów (`TOKEN_REVOKED`, `ACCOUNT_DISABLED`, `NOT_MEMBER` i ich polskie teksty z `access.ts`); ekran logowania pokazuje ten tekst.
- **Ekran „Pliki” dla firm innych niż `pilot`:** zostaje dzisiejszy komunikat; nie dodajemy nowego.

## 3. Najprostsze rozwiązanie

- Czysta funkcja `companyRows(companies, active, access, poll)` w `logic/`: z listy członkostw, aktywnej firmy, wyników licencji i ostatniego pobrania zadań liczy wiersze `{ firma, osoba, active, ready, reason, link }`. Testowana bez DOM.
- Kontroler: nowa akcja `company.status` sprawdza licencje wszystkich firm osoby (równolegle, z limitem czasu, błąd jednej firmy nie blokuje reszty) i zwraca wiersze. Widok dostaje pole `companies` z wierszami.
- Okno: jeden element `company-list` rysuje wiersze. Używają go Ustawienia i panel bez zadań.
- Start: istniejące `fitCompany` dostaje trzeci wynik „niegotowa, wybierz” zamiast przełączania po cichu.

## 4. Jak to wybuchnie

1. Sprawdzenie licencji jednej firmy wisi lub pada.
2. Token wygasł w trakcie sprawdzania (401).
3. Osoba przełącza firmę w trakcie pobierania zadań.
4. Osoba klika wiersz firmy niegotowej.
5. Żadna firma nie jest gotowa.
6. Po zmianie firmy demon plików startuje dla firmy bez serwera plików (dziś błąd 403 „zgłasza się jako firma pilot”).
7. Nazwa firmy lub identyfikator osoby z sieci zawiera znaki specjalne.
8. Otwarcie spisu wysyła kilka zapytań o licencję za każdym razem.
9. Zapamiętany wybór przeżywa reinstalację i wskazuje firmę, której nie chcemy (dzisiejszy chaos).
10. Panel bez zadań, a sesja wygasła w tej samej chwili.

## 5. Naprawa (najmniejsza zmiana na punkt)

1. Limit czasu 8 s na firmę; wynik „nie sprawdzono”, reszta wierszy normalna, „Odśwież” ponawia.
2. Istniejąca obsługa 401: jedno odświeżenie tokenu, potem wylogowanie z powodem i ekran logowania.
3. Istniejące porównanie epoki (`isCurrent`): spóźniony wynik po zmianie firmy jest odrzucany.
4. Wiersz niegotowy jest wyłączony i pokazuje powód; nie ma akcji do obsłużenia.
5. Panel mówi „Żadna firma nie jest gotowa” i zostawia „Spróbuj ponownie”; spis pokazuje powody.
6. **Świadomie zostawiam.** Heartwood jest jeden dla całej aplikacji. Dla firm innych niż `pilot` ekran „Pliki” pokazuje dotychczasowy komunikat. Wymaga osobnej decyzji Platformy (adres serwera plików na firmę).
7. Dane wstawiane przez `textContent`, test z `<b>` i `&` w nazwie.
8. Wynik licencji w pamięci 5 minut; „Odśwież” omija pamięć.
9. Zapamiętana firma jest walidowana przy każdym starcie regułą „gotowa” (cel 3).
10. Istniejąca kolejność: wylogowanie wygrywa, panel znika razem z całym widokiem.

## 6. Podejścia rozważone

- **A (wybrane):** spis ze statusami sprawdzanymi przy otwarciu i po „Odśwież”; połączenie tylko dla firmy aktywnej.
- B: wszystkie firmy odpytywane w tle co minutę. Odrzucone: wiele zbędnych zapytań, a aktywna jest jedna firma.
- C: spis tylko z `/ja`. Odrzucone: pokazuje tryb, nie „online”.

## 7. Do sprawdzenia po wdrożeniu

Michał otwiera aplikację po reinstalacji z zapamiętaną `pilot-bearly` i widzi spis; wybiera `pilot`; widzi skrzynkę. Potem odłącza internet i widzi panel z „Spróbuj ponownie”.
