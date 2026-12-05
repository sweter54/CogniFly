# Przepięcie zadań CogniFly na CDC v2: runbook okna

Instrukcja okna migracji pilota (firma `pilot`), według specu
`docs/superpowers/specs/2026-12-01-cognifly-klient-zadan-cdc-v2-design.md`
(§3.7, §3.8, §3.10). Okno prowadzi jedna osoba. **Nic nie jest wdrażane,
migrowane ani przełączane bez wyraźnego „tak” Michała**: wdrożenie CDK, każdy
skrypt z `--zastosuj` i test dymny z `--wykonaj` to bramki, przy których
zatrzymujesz się i czekasz na zgodę.

Skrypty uruchamia się własną rolą operatora (poświadczenia AWS), nigdy z Lambdy.
Wszystkie (także `test-dymny`) są domyślnie podglądem (nic nie zapisują) i znają
tylko etap `test`; inny `--etap` kończy się błędem.

## Co się zmienia (w skrócie)

- Zadania firmy żyją w CDC; aplikacja i wtyczka czytają je i zmieniają wprost
  tokenem osoby. Serwer CogniFly zostaje konektorem GitHub i trasami
  pomocniczymi; stare trasy zadań w trybie `cdc` odpowiadają 426.
- Tryb jest **per firma**: parametr SSM `/cognifly/test/zadania-w-cdc/<firma>`
  (`stare` | `przerwa` | `cdc`). **Brak parametru znaczy `stare`.** Stos CDK go
  nie tworzy; zakłada go i zmienia wyłącznie skrypt `ustaw-tryb`. Lambdy tylko go
  czytają (cache 30 s).
- Przełączenie pilota nie dotyka innych firm.

## Lista kontrolna przed oknem (bez przerwy w pracy)

Zaznacz każdą pozycję i wpisz, kto ją sprawdził. Okno nie rusza, dopóki
pozycje oznaczone „blokuje” nie są spełnione.

### CDC i Platforma

- [ ] CDC v2 stoi na `cdc-test` (dziś v1). Blokuje: bramka N1 odmówi.
- [ ] Skrzynka powiadomień działa, a `GET <CDC>/health` zwraca `kontrakt: 2`,
      `notifications: true`, `channels: true` i `context: true`. Blokuje (kontrakt,
      skrzynka i kanały); `context` jest tylko ostrzeżeniem (patrz „S13 i S14
      odroczone”). `channels: true` CDC zgłasza dopiero, gdy adaptery e-mail i
      Discord istnieją; do tego czasu firma po przełączeniu straciłaby oba kanały
      (CogniFly wyłącza własne powiadomienia), więc bramka odmawia.
- [ ] `external_channels` dla firmy `pilot` jest włączone
      (`GET /int/orgs/pilot/settings`). Blokuje. Bramka sprawdza ustawienie, nie
      dostarczenie: e-mail i Discord potwierdza się ręcznie w S3 i S7.
- [ ] Reguła `pilot-github-pr` jest wgrana w CDC przez operatora CDC. Jej ciało
      (z `sub` zamiast identyfikatorów osób, bez bramki i bez zapisów):
      `npx tsx infra/skrypty/przenies-do-cdc.ts --firma pilot --wypisz-regule`
- [ ] Tekst przepływu (skill firmy) jest dostępny w CDC. Skill `cognifly` go nie
      powtarza (N25).
- [ ] Brama Platformy ma narzędzia `zadania_wez`, `zadania_stan`,
      `zadania_zwolnij`, `zadania_zmien`, `zadania_oddaj_wynik`, `co_czeka`
      oraz `powiadomienia_lista` i `powiadomienia_przeczytane` (te dwa na liście
      skilla `zadania`).
- [ ] Trasy `me/context` w CDC (Q12). Bez nich okno wolno zamknąć, ale S13 i S14
      są „odroczone” (patrz niżej).
- [ ] Q5 (`sourceKey` w odczycie zadania), Q6 (`powod` w błędach REST), Q9 (lista
      osób) i Q11 (`GET …/events` z treścią): odpowiedzi CDC zapisane. Bez nich
      klient działa, ale „Pracuj nad zadaniem” dla CR jest ograniczone (N5),
      a wznowienie nie zna historii.

### Heartwood (zależności zewnętrzne, nie nasze)

- [ ] Odwołania `/int` (`refs`) mają sprawdzanie praw w imieniu osoby (acting-as).
      Do tego czasu `PLIKI_ODWOLANIA` **zostaje wyłączone** (nie jest ustawione na
      żadnej Lambdzie): `POST /zadania/{id}/pliki` odpowiada 503
      `PLIKI_WYLACZONE` **w każdym trybie** (`stare` i `cdc`; w `przerwa` 503
      `PRZERWA`), zanim zawoła CDC albo Heartwood, żeby nie ujawniać cudzych
      plików ani odwołań.
- [ ] Heartwood zakłada pracę `cdc:<id>` przy pierwszej blokadzie (kontrakt CDC
      z 22.11 to zakłada; serwer CogniFly nie woła `PUT /work` i nie zakłada ani
      nie zwalnia blokad). Do potwierdzenia po stronie Heartwood.
- [ ] **OTWARTE ZEWNĘTRZNE:** jedyny wyjątek to skrypt `przenies-do-cdc`: dla
      zadania z odwołaniami, którego praca `cdc:<id>` jeszcze nie istnieje (404
      `WORK`), zakłada ją przez `PUT /int/.../work/cdc:<id>` `{writer: null,
      closed: false}` i ponawia odwołanie raz. Heartwood ma potwierdzić, że takie
      założenie pracy (bez blokady, przed pierwszą blokadą) jest dozwolone i nie
      koliduje z późniejszym założeniem przy blokadzie.
- [ ] Kontrakt odwołań opisany jest dziś tylko w worktree Heartwood: ma trafić do
      jego dokumentacji.

### Infrastruktura CogniFly

- [ ] Stos wdrożony (za zgodą Michała) z kontekstem
      `-c nadawca=... -c emailAlarmow=...` (oraz `-c heartwood='{"<firma>":{"intUrl":...,"intApiArn":...}}'`, jeśli
      Heartwood ma działać; mapa firma → jej Heartwood). `cdk synth` i `cdk deploy` robi Michał z poświadczeniami
      AWS; testy syntezują stos offline (`npx vitest run infra`).
- [ ] Parametry SSM CDC i Platformy istnieją, bo stos czyta je przy syntezie:
      `/cdc/test/api-url`, `/cdc/test/int-invoke-arn`, `/platforma/test/hub/arn`.
      CDC nie publikuje osobnego `int-url`: trasy `/int/{proxy+}` leżą na tym samym
      HTTP API (stage `$default`, autoryzator IAM), więc adres `/int` to `api-url`.
      Brakujący parametr albo wartość o złym kształcie (adres bez `https://`, ARN
      szyny bez `arn:aws:events:`, ARN API bez `arn:aws:execute-api:`) daje pustą
      zmienną środowiskową i **żadnego** uprawnienia IAM (nigdy wartość zastępczą
      CDK `dummy-value-for-…`); serwer zawodzi wtedy bezpiecznie. Po wdrożeniu
      sprawdź w konsoli, że `CDC_URL` i `PLATFORMA_SZYNA` nie są puste.
- [ ] Wszystkie Lambdy dotykające zadań mają razem **env `COGNIFLY_ETAP` i
      `ssm:GetParameter`** na `/cognifly/test/zadania-w-cdc/*`: Webhook,
      Przetwarzanie, Eskalacja, Dostarczenia, Api oraz (z kontekstem `heartwood`)
      HeartwoodPraca i HeartwoodZdarzenia. Env bez uprawnienia psuje Lambdę nawet
      w `stare`. Pilnuje tego test `every_lambda_with_cogniflyetap_can_read_the_mode_parameter`.
- [ ] `CDC_URL` i `CDC_INT_URL` ustawione na Lambdach Api i Dostarczenia (obie to
      `api-url` CDC).
- [ ] Webhook ma `PLATFORMA_SZYNA` i `events:PutEvents` wyłącznie na szynie Platformy.
- [ ] `execute-api:Invoke` na CDC `/int` tylko dla Api i Dostarczenia i tylko na
      `POST|GET /int/orgs/*/tasks` oraz `GET|PATCH /int/orgs/*/tasks/*`. Brak
      `POST …/tasks/import` i ustawień firmy: import i ustawienia robi operator
      własną rolą (skrypty).
- [ ] Limity czasu: Lambda 30 s, API Gateway 29 s, wywołania CDC 25 s
      (trasy plików mają budżet 25 s łącznie, w tym odczyt z CDC najwyżej 20 s).
      Niczego nie zmieniamy.

### Klienty (blokady wydania, robi człowiek)

- [x] **`DEFAULT_CONFIG.cdcHost`** w `aplikacja/src/logic/config.ts` ustawiony na
      `a2hjmzbju3.execute-api.eu-central-1.amazonaws.com` (host z SSM `/cdc/test/api-url`,
      2026-12-01). Przy zmianie adresu CDC zmień go razem z zakresem Tauri.
- [x] Zakres HTTP Tauri (`http:default.allow` w
      `aplikacja/src-tauri/capabilities/background.json`) obejmuje adres CDC.
      Wzorzec `https://*.execute-api.*.amazonaws.com/*` wystarcza tylko dla hosta
      API Gateway; inny host trzeba dopisać (test `capabilities_allow_cdc_host`).
- [ ] Wtyczka: `konfiguruj --adres-cdc <host>` wskazuje ten sam host.
- [ ] Wersje do wydania w kroku 5: aplikacja `0.2.0`, wtyczka `0.9.0`.
      Wydajemy je **dopiero w kroku 5 okna**, nie wcześniej (B15).

### Skrypty gotowe do uruchomienia

- [ ] Poświadczenia operatora AWS, adresy w środowisku: `CDC_URL` i `CDC_INT_URL`
      (to ten sam adres, `api-url` CDC) oraz `HEARTWOOD_INT_URL`.
- [ ] Krótkie okno ciszy przed `przerwa` (patrz krok 2): zdarzenia GitHub w drodze.

## Okno: kroki 1–8

Kolejność jest jedna. Zatrzymaj się na każdym „tak Michała”.

**1. Wdrożenie serwera CogniFly** (`cdk deploy` w `infra`, za zgodą Michała).
Flagi w SSM nie ma, więc wszystkie firmy są w `stare`; dla ludzi bez zmian.

**2. Przerwa.** Najpierw **cisza**: odczekaj kilka minut od ostatniej pracy
w GitHub i Heartwood, żeby nic nie było w drodze. Zdarzenia opublikowane na
szynie CogniFly w `stare`, a przetworzone już po przełączeniu, są pomijane i nie
są zapisywane. Zdarzenia Heartwood w `przerwa` i `cdc` są odrzucane (reguły CDC
czytają Heartwood wprost z szyny): odtworzyć da się tylko zdarzenia GitHub.

```bash
npx tsx infra/skrypty/ustaw-tryb.ts --firma pilot --tryb przerwa
```

```bash
npx tsx infra/skrypty/ustaw-tryb.ts --firma pilot --tryb przerwa --zastosuj
```

Bramka N1 (kontrakt 2, skrzynka, `channels`, `external_channels`) musi być spełniona; inaczej
skrypt wypisuje braki, kończy kodem 1 i nie rusza flagi. Brak `me/context` to tylko
ostrzeżenie. Od teraz zapisy zadań dają 503 `PRZERWA`, a `Przetwarzanie`,
`Eskalacja`, strumień pracy Heartwood i sygnały dostarczeń nic nie zapisują.
Zmiana zapamiętuje czas (`LastModifiedDate` parametru). **Odczekaj 65 s**
(60 s plus 5 s zapasu na rozjazd zegarów; cache flagi to 30 s). `przenies-do-cdc`
sam odmówi, jeśli minęło mniej.

**3 i 4. Import, potem harmonogramy i odwołania** robi jeden skrypt, krokami idempotentnymi
(kolejność: import → usunięcie harmonogramów tylko potwierdzonych zadań tej firmy →
przepisanie odwołań)
(po błędzie uruchom go ponownie; CDC pomija identyfikatory, które już ma):

```bash
npx tsx infra/skrypty/przenies-do-cdc.ts --firma pilot
```

```bash
npx tsx infra/skrypty/przenies-do-cdc.ts --firma pilot --zastosuj
```

Z `--zastosuj` skrypt odmawia, dopóki flaga nie jest `przerwa` od co najmniej 65 s.
Przed zapisem sprawdza, że każda osoba na zadaniach ma `sub` i że nikt z `escalateTo`
nie jest nieaktywny (lista winnych, nic nie zapisane). Potem:

1. import `POST /int/orgs/pilot/tasks/import` ze stanami w nazwach v1 (tłumaczy
   je CDC; `usuniete` pominięte, Q1);
2. usuwa harmonogramy eskalacji **wyłącznie zadań tej firmy, które CDC potwierdziło**.
   Harmonogramy innych firm i takie, których nie dało się odczytać, zostają;
   skrypt wypisuje, ile ich zostawił;
3. przepisuje odwołania Heartwood `cognifly:<id>` na `cdc:<id>` i zamyka stare prace.
   Heartwood zakłada pracę `cdc:<id>` dopiero przy pierwszej blokadzie, więc przed
   nią `PUT …/work/cdc:<id>/refs` odpowiada 404 `reason: WORK`. Wtedy skrypt (tylko
   z `--zastosuj`) zakłada pracę `PUT /int/orgs/pilot/work/cdc:<id>`
   `{writer: null, closed: false}`, wypisuje linię „Praca cdc:<id>: nie istniała
   w Heartwood, założono ją” i ponawia odwołanie **jeden raz**. Ponowne uruchomienie
   jest bezpieczne (praca już jest, nic nie zakłada drugi raz). Gdy założenie albo
   ponowienie się nie uda, przebieg kończy się kodem 1, a stara praca zostaje
   otwarta z odwołaniem: uruchom skrypt ponownie po wyjaśnieniu błędu.

**Zaległa eskalacja.** Zadania wypisane w linii „Zaległa eskalacja” mają
`escalateAt = teraz`: CDC podniesie dla nich alarm `nikt_nie_wzial` przy najbliższym
przebiegu `Reconcile` (okresowa Lambda CDC; częstotliwość niepotwierdzona). Operator
tylko sprawdza, czy na tych identyfikatorach pojawił się `task.alarm`
(aplikacja, `co_czeka` albo `GET /orgs/pilot/tasks/<id>`). Przy ponownym uruchomieniu
lista zawiera też zadania, które CDC już ma (szum). Jednorazowy duplikat alarmu,
który CogniFly już wysłał, jest możliwy (B20, N20).

**5. Wydanie klientów.** Dopiero teraz: aplikacja `0.2.0` i wtyczka `0.9.0`
(marketplace, instalacja). Przed tym krokiem trzeba mieć ustawione `cdcHost`,
zakres Tauri i `--adres-cdc` (patrz lista kontrolna).

**6. Przełączenie na CDC.** Obecny tryb musi być `przerwa` (inaczej skrypt odmawia,
bo import nie odbyłby się); `--wymus` to świadome ominięcie tego wymogu i skrypt
mówi o tym wprost, a bramka N1 działa także z `--wymus`.

```bash
npx tsx infra/skrypty/ustaw-tryb.ts --firma pilot --tryb cdc
```

```bash
npx tsx infra/skrypty/ustaw-tryb.ts --firma pilot --tryb cdc --zastosuj
```

Od teraz stare trasy zadań odpowiadają 426 `WYMAGA_AKTUALIZACJI`, nowe klienty
czytają CDC. Bramka nie jest sprawdzana ponownie po przełączeniu (świadomie).

**7. Odtworzenie zdarzeń z okna.** Skrypt odmawia (także w podglądzie), jeśli
**bieżąca** flaga firmy nie jest `cdc`; `--etap` musi być `test`. Odtwarza tylko
wpisy `HIST` z jawnym `opublikowano: false`, od chwili wejścia w `przerwa` (albo
późniejszego `--od`), w kolejności czasu; wpisy bez pola (z `stare`) są pomijane.
Pierwszy błąd zatrzymuje przebieg (kod 1); uruchom ponownie, CDC jest idempotentne
po kluczach.

```bash
npx tsx infra/skrypty/odtworz-zdarzenia.ts --firma pilot --od 2026-12-01T10:00:00Z
```

```bash
npx tsx infra/skrypty/odtworz-zdarzenia.ts --firma pilot --od 2026-12-01T10:00:00Z --zastosuj
```

(`--od` to czas wejścia w `przerwa`: `LastModifiedDate` parametru, widoczny np. w
`aws ssm get-parameter-history`.) Zdarzenia na żywo po przełączeniu mogą wyprzedzić odtworzone; kolejność
nie tworzy duplikatów. Automatu ponawiania nie ma (świadomie).

**8. Test dymny S1–S14** (poniżej). Kolumnę „klient CDC” robi skrypt, resztę
osoba prowadząca okno.

## Test dymny S1–S14

**Pierwsze wywołanie `/int` (bramka w kroku 2 albo pierwszy przebieg testu) potwierdza
też semantykę ścieżek IAM HTTP API** (klucz trasy `ANY /int/{proxy+}` a konkretna
ścieżka w zasobie `…/*/POST/int/orgs/*/tasks`). Jeśli **każde** wywołanie `/int`
jest odmawiane (403), to jest pierwsza rzecz do sprawdzenia: ARN-y zasobów w polityce
Lambdy kontra to, co autoryzator IAM CDC faktycznie porównuje.

Skrypt (domyślnie podgląd planu, wywołania tylko z `--wykonaj`; tokeny i `sub`
z zmiennych środowiska, nigdy z kodu):

```bash
npx tsx infra/skrypty/test-dymny.ts --firma pilot
```

```bash
CDC_URL=... CDC_INT_URL=$CDC_URL COGNIFLY_API_URL=... \
CDC_TOKEN_A=... CDC_SUB_A=... CDC_TOKEN_B=... CDC_SUB_B=... CDC_TOKEN_MASZYNA=... \
npx tsx infra/skrypty/test-dymny.ts --firma pilot --wykonaj
```

Skrypt tworzy zadania `[dymny <przebieg>] …` i na końcu anuluje je (to, czego CDC
nie pozwoli anulować, wypisuje do ręcznego sprzątania). S7 zostawia jedno zadanie
i drukuje jego identyfikator: **po 10 minutach** uruchom skrypt ponownie z
`--s7-zadanie zad_…`, wtedy S7 sprawdza alarm, a S9 pokazuje, że przeczytanie
powiadomienia go nie zdejmuje, a wzięcie zadania zdejmuje. S12 używa bramki N1
w trybie tylko do odczytu.

Wpisz wynik każdej kolumny i **kto sprawdził** (osoba, data). „Odroczone” wpisuje
się tylko dla S13 i S14 i tylko według reguły niżej.

| Scenariusz | klient CDC (skrypt) | aplikacja (ręcznie) | brama MCP (ręcznie) | kto sprawdził |
|---|---|---|---|---|
| S1 zadanie `wolne` dla kandydata | kandydat widzi je w `mine` | jest na liście, licznik przy „C” rośnie | jest w `co_czeka` | |
| S2 dwie osoby biorą naraz | jeden wygrywa, drugi `ZAJETE` z właścicielem | komunikat z imieniem właściciela | `zadania_wez`: to samo | |
| S3 `do_akceptacji` | powiadomienie w skrzynce, odesłanie z uwagami, akceptacja | akceptujący widzi zadanie, właściciel uwagi; **e-mail albo Discord faktycznie doszły** | `zadania_stan` | |
| S4 właściciel-osoba zamyka sam | `zrobione` bez akceptacji | przycisk działa | `zadania_stan` | |
| S5 zwolnienie z powodem | `wolne`, zlecający ma flagę „zwrócone” z powodem | „Zwrócone” z powodem | `zadania_zwolnij` | |
| S6 przekazanie z `to` | `wolne` z jednym kandydatem, bez „zwrócone”, powiadomienie | nowy kandydat widzi zadanie | `zadania_zwolnij` z `to` | |
| S7 `wolne` przez 10 minut | zadanie ma alarm `nikt_nie_wzial` (drugi przebieg) | flaga alarmu; **e-mail albo Discord z alarmem doszły do adresatów** | `co_czeka` | |
| S8 `czekaNa.until` | (brak; klient go nie ustawia) | | `zadania_zmien` z datą; przypomnienie w tym dniu | |
| S9 zdjęcie alarmu | przeczytanie nie zdejmuje, wzięcie zdejmuje | flaga znika po wzięciu | | |
| S10 maszyna próbuje zwolnić | `TYLKO_OSOBA` | | agent: `zadania_zwolnij` odmowa | |
| S11 stara aplikacja i wtyczka | `GET /skrzynka` → 426 `WYMAGA_AKTUALIZACJI` | stara aplikacja: komunikat o aktualizacji | stara wtyczka: to samo | |
| S12 bramka N1 | `checkGate` spełniona (tylko odczyt) | | | |
| S13 kontynuacja na innej maszynie | wyniki, historia i pakiet czytelne dla właściciela, inna osoba 404 | „Kontynuuj tutaj” zamiast „Wróć do wątku”, etykieta „Zapisany stan pracy” | maszyna B: sesja streszcza stan; warianty: bez pakietu, wstrzyknięta instrukcja (ostrzeżenie, nie wykonuje), pakiet starszy od zmiany zadania, inna osoba nie widzi pakietu | |
| S14 autozapis | migawka zapisana i odczytana jako dane, inna osoba 404 | wskaźnik „Autozapis włączony” | hook na Claude Desktop (sekcja niżej): zamknięcie laptopa po 5 minutach zostawia autozapis z zamaskowanymi sekretami; przy wyłączonym nic nie jest zapisane | |

### S13 i S14 „odroczone”

Gdy CDC nie ma tras `me/context` (Q12: brak `context: true` w `/health`, a skrypt
dla `put` dostaje 404/501), S13 i S14 oznacza się **„odroczone”** (skrypt pomija je
z komunikatem). Okno wolno wtedy zamknąć, ale R14 (kontynuacja na innej maszynie)
jest niespełnione i wraca do osobnej decyzji. Bez tras „odroczone” to jedyny
dopuszczalny wpis w tych wierszach; z trasami wiersze muszą mieć wynik.

## Czego skrypt nie sprawdzi: ręczne sprawdzenia S13 i S14 na Claude Desktop

Tego nie da się zweryfikować offline (testy idą na atrapach). Osoba prowadząca
okno sprawdza na żywo, na Claude Desktop:

1. **Pola wejścia haka autozapisu.** Hook dostaje na wejściu `session_id` oraz
   `transcript_path`; potwierdź, że te nazwy pól są prawdziwe w używanej wersji.
2. **`SessionEnd` i limit 5 s.** Potwierdź, że `SessionEnd` honoruje limit 5 s
   (hook ma własny limit 3 s i zawsze kończy kodem 0 bez stderr) i że zamknięcie
   sesji nie zawiesza się.
3. **Zgodność identyfikatora sesji.** CLI bierze go ze zmiennej
   `CLAUDE_CODE_HOST_SESSION_ID` (postać `local_<uuid>`), hook z własnego wejścia
   (`session_id`), a istnieje też `CLAUDE_CODE_SESSION_ID`. Wpis `watki.json` jest
   znaleziony przez hook tylko wtedy, gdy te identyfikatory są tym samym. Jeśli nie,
   autozapis nie obejmie sesji (cicha porażka): sprawdź w pliku
   `~/.cognifly/watki.json` i `~/.cognifly/autozapis/<sesja>.json` po jednej sesji
   (`autozapis stan`).
4. **Wskaźnik: `set_badge` czy tytuł tacki.** Aplikacja pokazuje licznik przez
   `set_badge` i tytuł tacki; ostatni piszący wygrywa. Sprawdź na docelowym
   systemie, który z nich jest widoczny i czy się odświeża (po następnym renderze
   się goi).
5. **`PLIKI_ODWOLANIA`.** Potwierdź, że `POST /zadania/{id}/pliki` odpowiada 503
   `PLIKI_WYLACZONE` w każdym trybie (także `stare`), dopóki Heartwood nie doda sprawdzania praw; włączenie wymaga
   decyzji Michała po potwierdzeniu po stronie Heartwood, nie samej zmiany zmiennej.
6. **Zaległe eskalacje.** Dla identyfikatorów z linii „Zaległa eskalacja”
   `przenies-do-cdc` sprawdź `task.alarm` po przebiegu `Reconcile` CDC. Jeśli alarmu
   nie ma długo po przebiegu, zgłoś to operatorowi CDC; ręcznie nie tworzysz alarmu.
7. **Dostarczenie e-maila i Discorda** w S3 i S7 (bramka N1 sprawdza, że CDC zgłasza
   `channels: true` i że ustawienie jest włączone, nie samo dostarczenie).

## Wycofanie

Możliwe do końca tygodnia obserwacji (do osobnego planu sprzątania starego kodu):

```bash
npx tsx infra/skrypty/ustaw-tryb.ts --firma pilot --tryb stare --zastosuj
```

`stare` nie wymaga bramki. Do tego stara aplikacja i stara wtyczka (nowe klienty
zostają w „przełączaniu”). Po wycofaniu `odtworz-zdarzenia` odmówi (flaga nie jest
`cdc`), czyli stare zdarzenia nie trafią do CDC.

**Co ginie przy wycofaniu:**

- zadania utworzone w CDC po przełączeniu (przenosi się ręcznie),
- zmiany stanu na zaimportowanych zadaniach,
- harmonogramy eskalacji (usunięte w krokach 3 i 4 po imporcie; po wycofaniu nie ma ich kto odtworzyć),
- prace Heartwood `cognifly:<id>` (zamknięte w krokach 3 i 4; odwołania wskazują `cdc:<id>`),
- zdarzenia Heartwood z `przerwa` i `cdc` (odrzucone, nigdzie niezapisane),
- zdarzenia z szyny CogniFly przetworzone po przełączeniu (pominięte),
- konteksty robocze (pakiet, autozapis) zostają w CDC i są niewidoczne dla starej
  wtyczki.

Ponowny import po wycofaniu tylko po sprawdzeniu zadań w CDC: jest idempotentny po
identyfikatorze, ale nadpisałby zmiany. Zaległe eskalacje wracają przy imporcie
(`escalateAt = teraz`); lista po ponownym uruchomieniu zawiera też zadania, które
CDC już ma. Dla pilota (dwie osoby) akceptowane.

## Znane pozostałości (z dziennika zadań)

- **Zewnętrzne, Heartwood:** brak sprawdzania praw acting-as na `/int refs`
  (stąd `PLIKI_ODWOLANIA` wyłączone, także w trybie `stare`); założenie pracy
  `cdc:<id>` przy pierwszej blokadzie; założenie pracy `cdc:<id>` przez skrypt
  migracji przy odwołaniach (do potwierdzenia); kontrakt odwołań tylko w worktree
  Heartwood.
- **Blokada wydania:** wtyczka: `konfiguruj --adres-cdc` (`cdcHost` aplikacji ustawiony, zakres Tauri
  go obejmuje, pilnuje tego test).
- **Ręczne sprawdzenie S13/S14** na Claude Desktop (sekcja wyżej).
- **Wolne zadania w CDC v1:** stan spoza pięciu daje `CDC_NIEZGODNE` i aplikacja
  pokazuje „serwer CDC jeszcze nie na v2”; zadania się nie renderuje.
- **Serwer (świadome):** `GET /zdarzenia/{id}` przegląda historię firmy (koszt
  nieograniczony, izolacja najemców zachowana); `taskMode` przy błędzie SSM trzyma
  starą wartość, ale pyta SSM ponownie najwcześniej po 5 s; ponowienie po
  timeoutcie CDC tworzy drugie zadanie recenzji (losowa część klucza); powód
  dostarczenia `BRAK_OSOBY` to tylko ślad w `HIST`; **luka (Q5):** „Dostarcz PR”
  dla zadań CR tworzonych przez regułę `pilot-github-pr` po przełączeniu odpowiada
  400 `ZLE_ZADANIE` (brak starych wpisów i `sourceKey`); działa dla zadań
  zgłoszonych przez `POST /recenzje` i zaimportowanych.
- **Wtyczka (świadome):** budżet 40 s CLI obejmuje tylko wywołania API CogniFly
  (`zadanie` to do trzech kolejnych rund CDC po 25 s); `watki.json` nie jest
  przycinany; literalny `\` w ścieżce POSIX jest traktowany jak separator (tylko wyświetlanie nazwy); maskowanie sekretów
  jest niedoskonałe (nadmaskowanie prozy „klucz: …” akceptowane); zagnieżdżony
  `claude` dziedziczy `CLAUDE_CODE_HOST_SESSION_ID` i może nadpisać migawkę rodzica;
  dławik 60 s nie jest atomowy.
- **Aplikacja (świadome):** `controller.ts` ma ~1900 linii; brak lokalnego limitu długości powodu; skrzynka czyta
  jedną stronę; TOCTOU dowiązań w plikach `~/.cognifly/`; test zakresu Tauri jest
  aktywny, bo `cdcHost` jest ustawiony.
- **Zostawione w specu:** kontekst zakończonego zadania wygasa po 90 dniach; zgoda
  na autozapis jako konwencja skilla; nazwa komputera może zawierać imię osoby;
  brak automatycznego odtwarzania i wycofania; bramka nie jest ponownie sprawdzana
  po przełączeniu; pierwsza fala alarmów po imporcie; migracja wątków `WATEK#`.
- **Uwaga z przebiegu prac:** jeden z wykonawców raz uruchomił zbudowane CLI na
  prawdziwej sesji `~/.cognifly` (jedno odczytowe `GET /ja`, nic nie zapisane,
  token niewypisany).
