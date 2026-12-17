---
description: Nauka z poprawek — usuń obowiązującą regułę o podanym numerze
argument-hint: <numer reguły>
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-usun $ARGUMENTS`: usuwa regułę numer `$ARGUMENTS`. Reguła przestaje się ładować, a jej wersje zostają w CDC. Zasadę firmy usuwa tylko admin.

1. Uruchom dokładnie jedno polecenie (ten sam numer, bez łączenia z innymi poleceniami):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka usun $ARGUMENTS
   ```

2. Przy `OK` potwierdź usunięcie (działa od następnej sesji). Przy odmowie pokaż `komunikat`.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
