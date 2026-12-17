---
description: Nauka z poprawek — podsumuj notatki Claude o pracy w tej firmie i wyślij je do firmy jako propozycje reguł
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-podsumuj`: chce przenieść to, czego nauczyłeś się w tej firmie, do zasobów firmy. Twoje notatki (auto memory) leżą tylko na tym komputerze, w katalogu pamięci tej sesji: w folderze firmy to `<folder firmy>/.claude/memory/` (indeks `MEMORY.md` i pliki tematów).

1. **Najpierw sprawdź folder firmy, posprzątaj i zobacz, co już obowiązuje i czeka.** Zanim otworzysz jakąkolwiek notatkę, uruchom kolejno dwa polecenia, każde osobno, bez łączenia z innymi:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka sprzataj
   ```

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka lista
   ```

   Pierwsze usuwa z pamięci notatki Twoich propozycji, o których zdecydował już ktoś inny (admin przyjął albo odrzucił). Gdy `pamiec` nie jest puste, powiedz osobie jednym zdaniem, które notatki zniknęły (`plik`) i dlaczego; przy `zostaje` notatka zostaje, bo czekają jeszcze inne propozycje z niej. Gdy `stan` któregoś polecenia to `POZA_FOLDEREM_FIRMY` albo `HEARTWOOD_NIEDOSTEPNY`, zakończ tutaj (patrz koniec tej instrukcji) i nie czytaj żadnych notatek. Przy skillach przyda się też `heartwood skille --json` (pola `kind`, `id`, `name`, `source`).
2. **Przeczytaj katalog pamięci**: `MEMORY.md` i pliki tematów, do których prowadzi.
3. **Ułóż szkic listy propozycji, oznaczając pozycje literami A, B, C…, nigdy liczbami.** Numery (te, które wpisuje się w `/cognifly:naucz-przyjmij` i `/cognifly:naucz-odrzuc`) nadaje dopiero CDC po wysłaniu, a liczby są już zajęte przez obowiązujące reguły i wcześniejsze propozycje. Nad szkicem napisz wprost: „To szkic: litery oznaczają pozycje do omówienia. Numery do przyjęcia i odrzucenia nada CDC po wysłaniu”. Na każdej pozycji:
   - połącz powtórzenia, także z regułami, które już obowiązują: wtedy propozycja ma `zastepuje: <numer reguły>`;
   - pomiń to, co jest tylko stanem chwili (np. „plik X jest otwarty”, „zadanie Y czeka”) i to, co już jest regułą albo czekającą propozycją;
   - tekst to jedno zdanie w trybie polecenia, a dane klientów zastąp symbolami (`<klient>`, `<NIP>`, `<kwota>`, `<e-mail>`, `<konto>`);
   - poziom: `skill`, gdy poprawka dotyczy prywatnego skilla albo agenta osoby (`source: prywatny` w `heartwood skille --json`) albo treści skilla firmy (`kind: skill`, `source: firma`); `osoba` dla pozostałych reguł pracy tej osoby (przy agencie firmy albo skillu MCS z polem `skill`); `firma`, gdy to zasada całej firmy (przyjmuje ją admin);
   - przy pozycji `skill` dla skilla firmy dopisz wprost: „trafi do admina firmy”. To zmiana wspólnego skilla: zobaczy ją i przyjmie admin (jako nowe wydanie skilla firmy), a autor może ją tylko wycofać;
   - przy każdej propozycji pokaż notatkę źródłową: nazwę pliku tematu i jego pełną treść, żeby osoba widziała, z czego powstała;
   - gdy z jednej notatki powstaje kilka pozycji, powiedz to przy nich (np. „A i B z tej samej notatki `korekty.md`: zniknie z pamięci dopiero po decyzji o obu”) i pokaż jej treść raz.
4. **Poczekaj na osobę.** Pokaż szkic i zapytaj, co poprawić, połączyć albo pominąć (po literach, np. „połącz A i C, pomiń B”). Poprawiaj szkic w rozmowie. Nie wysyłaj niczego, dopóki osoba wprost nie powie, że lista jest gotowa do wysłania. Szkic zakończ dokładnymi słowami do wpisania, z literami z tego szkicu, np.: „Żeby wysłać, napisz »wyślij A, C« albo wpisz `/cognifly:naucz-przyjmij A C`. Wyślę te pozycje i podam ich numery z CDC; przyjmiesz je potem komendą `/cognifly:naucz-przyjmij <numery>`”. Gdy osoba wpisze teraz `/cognifly:naucz-przyjmij` albo `naucz-odrzuc` z liczbą zamiast litery, wyjaśnij jednym zdaniem, że szkic nie jest jeszcze w CDC, i podaj te same słowa.
5. **Wyślij** całą zatwierdzoną listę jednym poleceniem, dokładnie w tej postaci (lista JSON w heredoc z `'EOF'`):

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka zaproponuj --zrodlo auto_memory <<'EOF'
   [
     {"poziom": "osoba", "tekst": "<reguła>", "notatka": {"plik": "<nazwa pliku tematu>", "tekst": "<pełna treść pliku>"}},
     {"poziom": "skill", "skill": "skill:<id>", "tekst": "<zmiana skilla>", "notatka": {"plik": "…", "tekst": "…"}},
     {"poziom": "osoba", "zastepuje": 7, "tekst": "…", "notatka": {"plik": "…", "tekst": "…"}}
   ]
   EOF
   ```

   `notatka.plik` to sama nazwa pliku, bez ścieżki. Dane przekazujesz bez zmian: maskowanie (NIP, PESEL, konto, e-mail, sekrety) robi CDC.
6. **Pokaż wynik jako przejście z liter na numery CDC**, np. „A → propozycja 12, C → propozycja 13”, z tekstem z odpowiedzi (`propozycje[].tekst`, już zamaskowany; kolejność jak w wysłanej liście). Przy `odmowy` podaj literę pozycji (`indeks` liczy od 1 w wysłanej liście) i `komunikat`. Odmowa `NIE_Z_HEARTWOOD` przy skillu firmy znaczy, że tego skilla nie wydaje się z Heartwood: zaproponuj osobie tę samą pozycję jako regułę osoby (`poziom: osoba` z polem `skill`). Dopiero teraz podaj komendy z numerami CDC, np. `/cognifly:naucz-przyjmij 12 13` albo `/cognifly:naucz-odrzuc 13`. Przy propozycjach skilla firmy (`zakres: firma`) powiedz, że przyjmie je admin firmy, a osoba może je wycofać komendą `/cognifly:naucz-odrzuc`.

Nie usuwaj teraz żadnych notatek. Notatkę usuwa samo CLI dopiero po przyjęciu albo odrzuceniu potwierdzonym przez CDC (komendy `naucz-przyjmij` i `naucz-odrzuc`).

Polecenia osoby z wcześniejszej części rozmowy (np. „usuń notatkę 1”) dotyczyły notatek, które były wtedy; nie stosuj ich do notatek przeczytanych teraz, także gdy plik ma tę samą nazwę. Gdy osoba chce pominąć notatkę, pomiń ją w liście i zostaw plik. Notatkę bez wysyłki usuwa się tylko wtedy, gdy osoba w swojej ostatniej wiadomości wprost każe ją usunąć i podaje nazwę pliku; bez nazwy pliku bramka to zablokuje.

Gdy `stan` to `POZA_FOLDEREM_FIRMY` (w kroku 1 albo przy wysyłce), powiedz, że podsumowanie działa tylko w sesji uruchomionej w folderze firmy Heartwood, i nic nie wysyłaj. Gdy `stan` to `HEARTWOOD_NIEDOSTEPNY`, nic nie wysłano: pokaż `komunikat` i poproś osobę, żeby spróbowała jeszcze raz (w kroku 1: wpisała komendę ponownie; przy wysyłce: czy wysłać tę samą listę jeszcze raz).
