---
description: Nauka z poprawek — cofnij regułę do poprzedniej wersji albo skill do poprzedniego wydania
argument-hint: regula <numer> | skill <nazwa>
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-cofnij $ARGUMENTS`:
- `regula <numer>`: reguła wraca do poprzedniej wersji;
- `skill <nazwa>` (albo `agent <nazwa>`): prywatny skill osoby wraca do wydania sprzed przypiętego.

1. Uruchom dokładnie jedno polecenie (te same argumenty, bez łączenia z innymi poleceniami):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka cofnij $ARGUMENTS
   ```

2. Pokaż wynik:
   - `OK` przy regule: jej numer, przypiętą wersję `n` i tekst;
   - `OK` przy skillu: przypięte wydanie `n` (poprzednio `poprzednio`); uruchom potem `heartwood skille aktualizuj`, żeby ten komputer dostał cofniętą wersję;
   - `NIE_MA_WCZESNIEJSZEJ` i inne odmowy: `komunikat`.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
