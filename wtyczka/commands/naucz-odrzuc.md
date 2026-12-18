---
description: Nauka z poprawek — odrzuć propozycje o podanych numerach
argument-hint: <numery propozycji, np. 4>
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-odrzuc $ARGUMENTS`: odrzuca propozycje o numerach `$ARGUMENTS`.

Gdy zamiast numerów są litery (A, B…) pozycji szkicu z `/cognifly:naucz-podsumuj` w tej rozmowie, niczego nie wywołuj: tych pozycji nie ma jeszcze w CDC, więc po prostu usuń je ze szkicu (notatki zostają) i pokaż, które pozycje zostały, razem z dokładnymi słowami do wysłania reszty (np. „napisz »wyślij A, C« albo wpisz `/cognifly:naucz-przyjmij A C`”).

1. Uruchom dokładnie jedno polecenie (te same numery, bez łączenia z innymi poleceniami):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka odrzuc $ARGUMENTS
   ```

2. Pokaż wynik każdego numeru (`wyniki[]`): `OK` albo `komunikat` odmowy.
3. **Notatki pamięci sprząta samo CLI**, żeby odrzucona notatka nie wróciła w następnym podsumowaniu, tylko po decyzji potwierdzonej przez CDC: przy wyniku `OK` pole `pamiec` mówi, którą notatkę usunęło (`plik`, `usunieto`, `linia` w `MEMORY.md`); powiedz to osobie jednym zdaniem. Przy `pamiec.zostaje` notatka zostaje, bo z tej samej notatki czekają jeszcze propozycje o tych numerach; zniknie po decyzji o ostatniej z nich. W trwającym przebiegu `/cognifly:naucz-podsumuj`, gdy z notatki tej propozycji zostały jeszcze pozycje szkicu bez karty, dodaj do wywołania `--zostaw-notatke` (bramka je przepuszcza: flaga tylko zostawia notatkę); wynik ma wtedy `pamiec.zostawiona`. Przy `pamiec.blad` powiedz, że decyzja jest zapisana w CDC, a notatki nie udało się usunąć. Sam nie usuwaj ani nie zmieniaj plików w katalogu pamięci, także gdy wcześniej w rozmowie była o tym mowa.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
