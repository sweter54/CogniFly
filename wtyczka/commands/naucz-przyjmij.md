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

1. **Propozycje poziomu `skill`** (sprawdź je w liście, którą już widziałeś w tej sesji): przyjęcie to nowe wydanie skilla.
   - **Prywatny skill albo agent osoby** (bez `zakres: firma`): najpierw zmień jego źródło w Heartwood tak, żeby zawierało tekst propozycji: skill w `Prywatne/skille/<nazwa bez moj->/SKILL.md`, agent w `Prywatne/agenci/<nazwa bez moj->.md` (folder firmy). Potem uruchom `heartwood czekaj`, żeby zmiana trafiła na serwer.
   - **Skill firmy** (`zakres: firma`; przyjmuje go tylko admin): źródło leży we wspólnej przestrzeni `claude/<nazwa>/SKILL.md` (folder firmy), więc nic nie wysyłaj sam.
     1. Zablokuj plik: `heartwood zablokuj claude/<nazwa>/SKILL.md`. Gdy blokadę trzyma ktoś inny, przerwij: powiedz, kto ją trzyma (z odpowiedzi Heartwood), że propozycja czeka dalej, i niczego nie przyjmuj. Gdy komenda miała też inne numery, poproś osobę, żeby wpisała ją jeszcze raz bez tego numeru (bramka przepuszcza tylko dokładnie wpisane numery).
     2. Zmień plik lokalnie tak, żeby zawierał tekst propozycji. **Nie wysyłaj go** (`heartwood wyslij`, `heartwood czekaj`): wyśle go samo CLI, dopiero gdy CDC potwierdzi, że osoba może przyjąć.
     3. Pokaż osobie różnicę względem ostatniego wydania (zainstalowana kopia `.claude/skills/<nazwa>/SKILL.md`). Wydanie obejmie cały obecny stan źródła, także cudze zmiany, jeśli są.
2. **Przyjmij** wszystkie numery jednym poleceniem, dokładnie w tej postaci (te same numery, bez łączenia z innymi poleceniami). Bramka zgody przepuszcza tylko jedno takie wywołanie na jedną wpisaną komendę:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka przyjmij $ARGUMENTS
   ```

3. **Pokaż wynik każdego numeru** (`wyniki[]`):
   - `OK`: przyjęta; przy regule jej numer i tekst, przy skillu numer wydania (`wydanie`). Po przyjęciu prywatnego skilla pokaż osobie, co zmieniłeś w źródle, i uruchom `heartwood skille aktualizuj`. Przy skillu firmy (`zakres: firma`) CLI samo wysłało źródło, zwolniło blokadę, wydało wersję firmy i pobrało ją (`aktualizacja: true`); przy `aktualizacja: false` uruchom `heartwood skille aktualizuj`.
   - `WYDANO_BEZ_PRZYJECIA`: pokaż `komunikat` dosłownie (wydanie jest zrobione, przyjęcie trzeba powtórzyć tą samą komendą).
   - `TYLKO_ADMIN` przy skillu firmy: pokaż `komunikat` dosłownie. Nic nie wysłano; zmiana została tylko na tym komputerze, pod blokadą. Zapytaj osobę, czy ją cofnąć i zwolnić blokadę poleceniem z komunikatu; wykonaj je tylko na jej wyraźne „tak”.
   - `NIE_WYSLANO`: pokaż `komunikat` i `linie`; zmiana jest dalej lokalnie, pod blokadą, a przyjęcie można powtórzyć tą samą komendą.
   - `NIE_WYDANO`, `ZRODLO_BEZ_ZMIAN` i inne: pokaż `komunikat` i `linie`; propozycja czeka dalej.
4. **Notatki pamięci sprząta samo CLI**, tylko po decyzji potwierdzonej przez CDC i tylko przy własnych propozycjach osoby (przy cudzej, np. gdy admin przyjmuje propozycję kogoś innego, notatka leży u autora i zniknie przy jego następnym `/cognifly:naucz-podsumuj`): przy wyniku `OK` pole `pamiec` mówi, którą notatkę usunęło (`plik`, `usunieto`, `linia` w `MEMORY.md`); powiedz to osobie jednym zdaniem. Przy `pamiec.zostaje` notatka zostaje, bo z tej samej notatki czekają jeszcze propozycje o tych numerach; zniknie po decyzji o ostatniej z nich. W trwającym przebiegu `/cognifly:naucz-podsumuj`, gdy z notatki tej propozycji zostały jeszcze pozycje szkicu bez karty, dodaj do wywołania `--zostaw-notatke` (bramka je przepuszcza: flaga tylko zostawia notatkę); wynik ma wtedy `pamiec.zostawiona`. Przy `pamiec.blad` powiedz, że decyzja jest zapisana w CDC, a notatki nie udało się usunąć. Sam nie usuwaj ani nie zmieniaj plików w katalogu pamięci, także gdy wcześniej w rozmowie była o tym mowa.

Gdy `stan` całego polecenia to `HEARTWOOD_NIEDOSTEPNY`, `BLAD_SIECI` albo `CDC_NIEDOSTEPNE`, nic nie zmieniono: pokaż `komunikat` i poproś osobę, żeby wpisała komendę jeszcze raz (jedna wpisana komenda pozwala na jedno wywołanie).

Gdy bramka zgody zablokuje wywołanie, przekaż osobie jej powód i nie próbuj obejść bramki.
