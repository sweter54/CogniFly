---
description: Nauka z poprawek — cofnij regułę albo skill do poprzedniej (lub podanej) wersji
argument-hint: regula <numer> [wersja] | skill <nazwa> [wydanie] [--firma] | agent <nazwa> [wydanie]
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-cofnij $ARGUMENTS`:
- `regula <numer>`: reguła wraca do poprzedniej wersji;
- `regula <numer> <wersja>`: przypina podaną wersję reguły, także nowszą (powrót po cofnięciu);
- `skill <nazwa>` (albo `agent <nazwa>`): prywatny skill osoby wraca do wydania sprzed przypiętego;
- `skill <nazwa> <wydanie>` (albo `agent <nazwa> <wydanie>`): przypina podane wydanie, także nowsze (powrót po cofnięciu);
- `skill <nazwa> [wydanie] --firma`: to samo dla skilla firmy (tylko admin firmy). Znacznik `--firma` odróżnia go od prywatnego skilla o tej samej nazwie. CLI samo przywraca źródło w `claude/<nazwa>/` pod blokadą i je wysyła.

1. Uruchom dokładnie jedno polecenie (te same argumenty, bez łączenia z innymi poleceniami):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka cofnij $ARGUMENTS
   ```

2. Pokaż wynik:
   - `OK` przy regule: jej numer, przypiętą wersję `regula.n` (poprzednio `poprzednio`, najwyższa `regula.versions`) i tekst;
   - `OK` przy skillu: przypięte wydanie `n` (poprzednio `poprzednio`). CLI samo pobrało to wydanie na ten komputer i przywróciło jego treść w źródle (`zrodlo`):
     - `PRZYWROCONE`: źródło (`zrodlo.sciezka`) ma teraz treść wydania `n`; przy prywatnym uruchom `heartwood czekaj`, żeby zmiana źródła trafiła na serwer (przy `--firma` CLI już ją wysłało i zwolniło blokadę), i powiedz osobie, że następne wydanie nie przywróci cofniętej zmiany;
     - `ZGODNE`: źródło już miało treść wydania `n`;
     - `NIE_PRZYWROCONO`: pokaż `zrodlo.komunikat` dosłownie. Źródła nie zmieniaj sam; gdy osoba zdecyduje, co w nim zostawić, zmień je według jej decyzji.
   - `NIE_MA_WCZESNIEJSZEJ`, `NIE_MA_WYDANIA`, `NIE_MA_WERSJI`, `TYLKO_ADMIN` (skill firmy cofa tylko admin), `NIE_Z_HEARTWOOD` i inne odmowy: `komunikat`.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
