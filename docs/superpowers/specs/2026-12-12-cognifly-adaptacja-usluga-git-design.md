# CogniFly: adaptacja do usługi Git (etap 5) — projekt

Data: 2026-12-12. Źródło: kontrakt usługi Git v2 (repo Konektory, PR #26, gałąź `claude/konektor-github-etap0`:
`2026-12-12-usluga-git-kontrakt.md`, `…-design.md`). Michał zaakceptował kontrakt i zlecił adaptację.

## 1. Cele

C1. CogniFly nie ma własnej integracji GitHub. Webhooki, ocena łańcucha, obserwacja dostarczeń i skill `github` są w usłudze Git.
C2. Aplikacja pokazuje zadania i powiadomienia z CDC o `source=git` tak samo jak inne i otwiera „Pracuj w Claude” z id zadania.
C3. `serwer/` (Lambda, DynamoDB, webhook, Discord/e-mail) znika; nic w aplikacji ani wtyczce go nie woła.
C4. Bez migracji wstecz: trwające dostarczenia trzeba zaakceptować ponownie (kontrakt P2).

Poznamy po tym, że: w repo nie ma `serwer/`, `infra/` stosu serwera ani słowa `github` poza opisem historii; testy aplikacji, wspólnych i wtyczki są zielone; na pilocie zadanie z `git.review_requested` pojawia się w aplikacji i otwiera sesję.

## 2. Wymagania (tylko to, co wynika z celów)

R1. Aplikacja zamiast `GET /ja` (serwer) bierze firmy, `sub`, adres CDC i adres Heartwood z Platformy (`/me`, `orgs[].endpoints`).
R2. Wybór recenzenta (`GET /osoby`) znika z aplikacji: „poproś o recenzję” to narzędzie `git_popros_o_recenzje` w sesji, a zadanie recenzji tworzy CDC z webhooka.
R3. Wspólny typ zdarzenia ma źródło `git` zamiast `github`/`gitlab`.
R4. Wtyczka: usunięte skill `github`, `review-dane.mjs`, `cr.mjs`, hak blokujący `wyslij` i `/cognifly:wyslij-komentarz`. Skille `git-*` dostarcza etap 4 (MCS), nie wtyczka.
R5. Usunięte: `serwer/`, trasy GitHub, stos serwera w `infra/`, dokumenty o webhooku, tryb zadań `stare`.

## 3. Najprostsze rozwiązanie (trzy plasterki)

- **P1 (można zrobić teraz, bez Gita):** aplikacja przechodzi z `/ja` i `/osoby` na Platformę i CDC; znika tryb `stare` i wybór recenzenta.
- **P2 (po etapach 1–4 na pilocie):** usunięcie `serwer/`, `infra`, części wtyczki, `ZRODLA`.
- **P3:** sprawdzenie widoku zadań dla `source=git` (etykieta źródła, ikona); „Pracuj w Claude” już działa z id zadania.

## 4. Jak to wybuchnie

1. Usunięcie `serwer/` przed etapami 1–4 odbiera firmie recenzje (nic ich nie zastępuje).
2. `/me` Platformy nie ma pól, które dziś daje `/ja` (`osoba` jako nazwa, adres Heartwood).
3. Firma przełączana w jednym kroku (P1 kontraktu): webhook CogniFly i GitHub App naraz → podwójne zdarzenia albo luka.
4. Zniszczenie stosu AWS serwera to zmiana na AWS i utrata danych historii zdarzeń.
5. Stare wersje aplikacji i wtyczki wołają usuniętego serwera.
6. Zadanie `git.*` bez pól, które widok dziś zakłada (tytuł, repo).
7. Wtyczka bez haka: agent może opublikować komentarz bez zgody, jeśli skill usługi nie ma jeszcze bramki.

## 5. Naprawa (najmniejsza zmiana)

1. P2 startuje dopiero po „etap 4 na pilocie”; P1 jest od niego niezależne.
2. Przed P1 potwierdzić kontrakt `/me` z Platformą; brakujące pole to zgłoszenie do Platformy, nie obejście w aplikacji.
3. Kolejność przełączenia firmy trzyma kontrakt (usunięcie webhooka CogniFly, potem instalacja App); aplikacja nic tu nie robi.
4. Zniszczenie stosu serwera tylko po osobnym „tak” Michała; w kodzie usuwamy wyłącznie źródła.
5. Aplikacja już przy P1 przestaje wołać `apiUrl`; stara wersja po P2 pokaże błąd połączenia (świadomie, bez migracji).
6. Widok bierze tytuł z CDC; brak pola to pusty tytuł z id (sprawdza P3).
7. Hak i komenda odchodzą dopiero razem z wejściem skilli `git-*` (ten sam moment co P2); **świadomie zostawiam** brak haka w oknie między nimi.

## 6. Odpowiedzi sesji głównej (sprawdzone w kodzie `origin/main`, nie na żywo) i wynik P1

- Platforma `GET /me` zwraca `{ sub, email, orgs: [{ org, name, status, role, licences, instances, endpoints{cdc, heartwood, …} }] }`. **Nazwy osoby nie ma**, jest tylko `email`; adres Heartwood jest jednym URL-em (bez adresu WebSocket).
- Platforma `GET /orgs/{org}/people` (stronicowane, czyta każdy członek) daje `{ sub, email, name?, role, status }`.
- CDC nie ma ogólnej listy osób (tylko członkowie przestrzeni i `acceptors` zadania).

**P1 zrobione** (gałąź `claude/adaptacja-p1`, na bazie PR #28):
- `ApiClient` woła `identityUrl` + `/me` i `/orgs/{org}/people`; token dostępu, bez nagłówka `X-Cognifly-Firma`; stare `/ja` i `/osoby` nie są wołane.
- `osoba` = `name` z listy osób po własnym `sub`, inaczej e-mail. `tryb` = `cdc` dla `status: active`, inaczej `przerwa`; tryb `stare` nie powstaje. `cdcUrl` jest per firma (`endpoints.cdc`).
- Wybór kandydatów zostaje (osoby z Platformy, aktywne).
- **P1b zrobione:** RPC `people.allowed`. Dla „Oddaj do akceptacji” lista to `GET /tasks/{id}/acceptors` (CDC), dla „Przekaż” i „Zmień kandydatów” to członkowie przestrzeni zadania (`spaceId`, `GET /spaces/{id}/members`). Gdy CDC nie zawęża (zadanie bez przestrzeni, pusta lista, odmowa, brak odpowiedzi), okno pokazuje całą listę firmy, a decyzję i tak podejmuje CDC przy wysłaniu.
- Pole `heartwood` z `/ja` znika: Platforma nie daje adresu WebSocket, a po #28 aplikacja korzysta z usługi Heartwood. Kolumna „serwer plików” w ustawieniach jest pusta do osobnej zmiany.
- `apiUrl` w konfiguracji jest już nieużywane; usunięcie w P2 razem z `serwer/`.
- Zakładam, że `/me` jest na tym samym adresie co `/access` (`identityUrl`). Nie sprawdzone na żywo.

## 7. Poza zakresem

Aplikacja nie rejestruje GitHub App, nie trzyma tokenów dostawcy ani nie ocenia łańcucha. Nie dodajemy flag ani trybu zgodności.
