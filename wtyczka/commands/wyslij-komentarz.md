---
description: Wyślij przygotowaną i omówioną recenzję code review (uruchamia tylko człowiek)
disable-model-invocation: true
argument-hint: "[właściciel/repo numer-PR]"
allowed-tools: Bash(node:*)
---

Człowiek właśnie zatwierdził wysłanie recenzji przygotowanej w tej rozmowie (prowadzone CR ze skilla `github`).

1. Ustal repozytorium i numer PR: z argumentów `$ARGUMENTS`, a gdy ich brak — z CR omawianego w tej rozmowie.
   Jeśli w rozmowie nie było prowadzonego CR, nic nie uruchamiaj i powiedz o tym.
2. Uruchom **dokładnie raz**:

```
node "${CLAUDE_PLUGIN_ROOT}/skills/github/skrypty/cr.mjs" wyslij --repo <właściciel/repo> --pr <numer>
```

3. Odpowiedz po polsku według pola `stan`:
   - `WYSLANO` — recenzja wysłana (`zdarzenie`: APPROVE / REQUEST_CHANGES / COMMENT, liczba komentarzy). `wlasnyPr` —
     GitHub nie pozwala akceptować ani odrzucać własnego PR, poszła jako komentarz. Opisz wynik w polu `cognifly`:
     start nasłuchu dostarczenia (`dostarczenie`, stan `NASLUCH` z oceną: gotowe albo powody czekania; przy akceptacji
     zawsze pierwszy) i **krok zwolnienia zadania** (`nastepnyKrok.zwolnij` z `zadanie`, `osoba`, `sub` autora PR).
     CogniFly niczego nie przekazuje sam: zapytaj człowieka, czy zwolnić zadanie tej osobie, i dopiero po „tak” wywołaj
     narzędzie bramy `zadania_zwolnij` z `to` = `sub` (według skilla `cognifly`, sekcja „Zmiana zadania”; bez narzędzi
     bramy powiedz, że zwolnienie zrobi osoba w aplikacji). `BRAK_OSOBY` — autora PR nie da się jednoznacznie dopasować
     do osoby w firmie: zapytaj człowieka, komu zwolnić. `zadanieOtwarte` — nasłuch się nie uruchomił, zadanie zostaje
     otwarte; `BEZ_ZADANIA` — CR bez zadania, nic do zwolnienia.
   - `NIEOMOWIONE` — wymień numery komentarzy, które trzeba jeszcze omówić; nic nie zostało wysłane.
   - `BRAK_ZGODY` — brak zgody człowieka (hook komendy nie zadziałał albo zgoda wygasła, ważna 5 minut): nic nie wysłano; poproś o ponowne wpisanie komendy, sam nie obchodź.
   - `BRAK_WERDYKTU`, `NOWY_COMMIT` (po przygotowaniu CR pojawił się nowy commit — trzeba odświeżyć kontekst),
     `JUZ_WYSLANO`, `BRAK_KONTEKSTU`, `BLAD_GH` — wyjaśnij krótko, nic nie ponawiaj.
