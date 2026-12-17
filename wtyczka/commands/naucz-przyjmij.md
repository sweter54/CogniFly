---
description: Nauka z poprawek — przyjmij propozycje o podanych numerach
argument-hint: <numery propozycji, np. 3 5 7>
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-przyjmij $ARGUMENTS`: przyjmuje propozycje o numerach `$ARGUMENTS`.

Gdy zamiast numerów są litery (A, B…) pozycji szkicu z `/cognifly:naucz-podsumuj`, niczego nie wywołuj: wyjaśnij, że szkic nie jest jeszcze w CDC, a numery do przyjęcia nada CDC po wysłaniu.

1. **Propozycje poziomu `skill`** (sprawdź je w liście, którą już widziałeś w tej sesji): przyjęcie to nowe wydanie prywatnego skilla albo agenta osoby.
   - Najpierw zmień jego źródło w Heartwood tak, żeby zawierało tekst propozycji: skill w `Prywatne/skille/<nazwa bez moj->/SKILL.md`, agent w `Prywatne/agenci/<nazwa bez moj->.md` (folder firmy).
   - Potem uruchom `heartwood czekaj`, żeby zmiana trafiła na serwer.
2. **Przyjmij** wszystkie numery jednym poleceniem, dokładnie w tej postaci (te same numery, bez łączenia z innymi poleceniami). Bramka zgody przepuszcza tylko jedno takie wywołanie na jedną wpisaną komendę:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka przyjmij $ARGUMENTS
   ```

3. **Pokaż wynik każdego numeru** (`wyniki[]`):
   - `OK`: przyjęta; przy regule jej numer i tekst, przy skillu numer wydania (`wydanie`). Po przyjęciu skilla pokaż osobie, co zmieniłeś w źródle, i uruchom `heartwood skille aktualizuj`.
   - `WYDANO_BEZ_PRZYJECIA`: pokaż `komunikat` dosłownie (wydanie jest zrobione, przyjęcie trzeba powtórzyć tą samą komendą).
   - `NIE_WYDANO`, `ZRODLO_BEZ_ZMIAN` i inne: pokaż `komunikat` i `linie`; propozycja czeka dalej.
4. **Sprzątanie pamięci**, tylko dla wyników `OK` (CDC potwierdziło przyjęcie): w katalogu pamięci tej sesji (w folderze firmy `<folder firmy>/.claude/memory/`) usuń plik tematu o nazwie `propozycja.notatka.plik` i jego linię w `MEMORY.md`.
   - Gdy pliku już nie ma, nic nie rób.
   - Nie usuwaj niczego innego: ani notatek innych propozycji, ani notatek wyników innych niż `OK`.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
