---
description: Nauka z poprawek — podsumuj notatki Claude o pracy w tej firmie i wyślij je do firmy jako propozycje reguł
disable-model-invocation: true
---

Osoba wpisała `/cognifly:naucz-podsumuj`: chce przenieść to, czego nauczyłeś się w tej firmie, do zasobów firmy. Twoje notatki (auto memory) leżą tylko na tym komputerze, w katalogu pamięci tej sesji: w folderze firmy to `<folder firmy>/.claude/memory/` (indeks `MEMORY.md` i pliki tematów).

1. **Przeczytaj katalog pamięci**: `MEMORY.md` i pliki tematów, do których prowadzi.
2. **Sprawdź, co już obowiązuje i co czeka.** Uruchom dokładnie jedno polecenie, bez łączenia z innymi:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka lista
   ```

   Przy skillach przyda się też `heartwood skille --json` (pola `kind`, `id`, `name`, `source`).
3. **Ułóż ponumerowaną listę propozycji:**
   - połącz powtórzenia, także z regułami, które już obowiązują: wtedy propozycja ma `zastepuje: <numer reguły>`;
   - pomiń to, co jest tylko stanem chwili (np. „plik X jest otwarty”, „zadanie Y czeka”) i to, co już jest regułą albo czekającą propozycją;
   - tekst to jedno zdanie w trybie polecenia, a dane klientów zastąp symbolami (`<klient>`, `<NIP>`, `<kwota>`, `<e-mail>`, `<konto>`);
   - poziom: `skill`, gdy poprawka dotyczy prywatnego skilla albo agenta osoby (`source: prywatny` w `heartwood skille --json`); `osoba` dla pozostałych reguł pracy tej osoby (przy skillu firmy także z polem `skill`); `firma`, gdy to zasada całej firmy (przyjmuje ją admin);
   - przy każdej propozycji pokaż notatkę źródłową: nazwę pliku tematu i jego pełną treść, żeby osoba widziała, z czego powstała.
4. **Poczekaj na osobę.** Pokaż listę i zapytaj, co poprawić, połączyć albo pominąć. Poprawiaj listę w rozmowie. Nie wysyłaj niczego, dopóki osoba wprost nie powie, że lista jest gotowa do wysłania.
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
6. **Pokaż wynik:** numery nadane przez CDC i tekst z odpowiedzi (`propozycje[].tekst`, już zamaskowany), a przy `odmowy` ich `komunikat`. Podaj komendę przyjęcia, np. `/cognifly:naucz-przyjmij 12 13` albo odrzucenia `/cognifly:naucz-odrzuc 14`.

Nie usuwaj teraz żadnych notatek. Sprzątanie następuje dopiero po przyjęciu albo odrzuceniu potwierdzonym przez CDC (komendy `naucz-przyjmij` i `naucz-odrzuc`).

Gdy `stan` to `POZA_FOLDEREM_FIRMY`, powiedz, że podsumowanie działa tylko w sesji uruchomionej w folderze firmy Heartwood, i nic nie wysyłaj.
