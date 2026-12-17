---
description: Nauka z poprawek — przyjmij propozycje o podanych numerach
argument-hint: <numery propozycji, np. 3 5 7>
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-przyjmij $ARGUMENTS`: przyjmuje propozycje o numerach `$ARGUMENTS`.

**Litery zamiast numerów** (A, B…) to pozycje szkicu z `/cognifly:naucz-podsumuj` w tej rozmowie, których nie ma jeszcze w CDC: osoba chce je wysłać i przyjąć.
- Wyślij tylko te pozycje szkicu, w ich ostatniej uzgodnionej postaci: jedno polecenie `nauka zaproponuj --zrodlo auto_memory` z listą JSON na stdin, dokładnie jak w kroku 5 `/cognifly:naucz-podsumuj`. Nie wywołuj teraz `nauka przyjmij`.
- Pokaż przejście z liter na numery CDC (np. „A → propozycja 6”) z tekstem z odpowiedzi (już zamaskowanym) i podaj dokładną komendę do wpisania: `/cognifly:naucz-przyjmij <numery>`. Przyjęcie wymaga numeru z CDC, który osoba widziała (bramka zgody), więc to drugi, osobny krok.
- Gdy w tej rozmowie nie ma szkicu z tymi literami, niczego nie wywołuj i powiedz to jednym zdaniem.
- Gdy obok liter są numery, wyślij tylko litery jak wyżej i poproś osobę, żeby wpisała `/cognifly:naucz-przyjmij` jeszcze raz z samymi numerami (starymi i nowymi).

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
4. **Notatki pamięci sprząta samo CLI**, tylko po decyzji potwierdzonej przez CDC: przy wyniku `OK` pole `pamiec` mówi, którą notatkę usunęło (`plik`, `usunieto`, `linia` w `MEMORY.md`); powiedz to osobie jednym zdaniem. Przy `pamiec.zostaje` notatka zostaje, bo z tej samej notatki czekają jeszcze propozycje o tych numerach; zniknie po decyzji o ostatniej z nich. Przy `pamiec.blad` powiedz, że decyzja jest zapisana w CDC, a notatki nie udało się usunąć. Sam nie usuwaj ani nie zmieniaj plików w katalogu pamięci, także gdy wcześniej w rozmowie była o tym mowa.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
