# Serwer CogniFly usunięty z repo

Zadania, powiadomienia i pliki idą teraz z Platformy, CDC i Heartwood; zdarzenia git
przechodzą przez Konektory i CDC (`source=git`). Własny serwer CogniFly nie jest już potrzebny,
więc z repo zniknęły: `serwer/`, `infra/` (stos CDK `cognifly-test` i skrypty operatora),
skill `github` wtyczki wraz z hookiem i poleceniem `/cognifly:wyslij-komentarz`, ustawienie
`apiUrl` aplikacji oraz runbooki wdrożenia i przepięcia serwera.

## Stos AWS NIE jest zniszczony

Stos `cognifly-test` (konto `167702900577`, `eu-central-1`) nadal istnieje. Jego zniszczenie
wymaga osobnego „tak” Michała i nie jest częścią tej zmiany.

Kod stosu zostaje w historii gita. Ostatni commit z serwerem i `infra/`: `793335c`
(`git show 793335c:infra/lib/stos.ts`). Żeby zniszczyć stos, trzeba albo wejść na ten commit
(`cd infra && npx cdk destroy cognifly-test`), albo użyć `aws cloudformation delete-stack
--stack-name cognifly-test --region eu-central-1`.

Co zapamiętać przed zniszczeniem (z dawnego runbooka wdrożenia):

- tabela DynamoDB `cognifly-test-dane` i pula Cognito `cognifly-test-uzytkownicy`
  (`eu-central-1_ho5yKP9z4`, nieużywana od przepięcia na Platformę) mają politykę RETAIN,
  więc po usunięciu stosu zostają; usuwa się je osobno, po sprawdzeniu, że są niepotrzebne;
- pula Cognito może mieć włączoną ochronę przed usunięciem (`--deletion-protection INACTIVE`);
- stos `heartwood-test` należy do repo Heartwood i nie jest ruszany.

## Wtyczka po usunięciu serwera

CLI `cognifly` czyta firmy i adres CDC z `GET /me` Platformy Identity (`--adres-tozsamosci`),
zadania z CDC. Zostało tylko to, czego konektor `platforma-firmy` nie ma: kontekst pracy
(`pakiet-*`, autozapis, wątki sesji), `podsumowanie` dla hooka startu oraz `skrzynka`.
Usunięty został serwer MCP `cognifly-zadania`: `moje_zadania` i `blokada_pliku` mają
odpowiedniki w konektorze (`zadania_lista`, `pliki_info`), a `pliki_zadania` i
`zadania_dla_pliku` opierały się wyłącznie na endpoincie serwera.
