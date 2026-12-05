# CogniFly: zwarta karta zadania z drzewem plików

Data: 2026-12-05. Decyzja Michała: tabki Opis / Akcje / Pliki „nie sprawdzają
się”; ma być zwarciej, plik jako drzewo (wariant A: bez tabek, jedna karta).

## 1. Cele

- Po wybraniu zadania widać na jednym ekranie, bez przełączania: tytuł i
  stan, akcje, krótki opis i pliki zadania.
- Pliki zadania to jedno drzewo (przestrzeń → foldery → pliki), jedna linia na
  plik, bez kart i bez powtarzania tego samego pliku w dwóch listach.
- Poznamy, że się udało: karta z 3 plikami i opisem mieści się bez
  przewijania w oknie 720 px; plik zablokowany i zmieniony występuje raz;
  wszystkie dotychczasowe czynności na plikach (Zablokuj, Zwolnij, Zwolnij
  wszystkie, Pobierz, lista wersji) nadal są dostępne.

## 2. Wymagania

1. Karta: nagłówek (stan, tytuł), flagi, rząd akcji, opis, pliki, krótkie
   informacje (zapisany stan, meta) — w tej kolejności, bez tabek.
2. Opis zwinięty do 3 linii z przełącznikiem „Pokaż więcej / Pokaż mniej”;
   przełącznik widoczny tylko, gdy opis jest dłuższy.
3. Rząd akcji w jednym zawijanym rzędzie (ikony i podpisy jak dziś).
4. Pliki: nagłówek „Pliki” z licznikami („2 zablokowane · 3 zmienione”) i
   przyciskami Zablokuj pliki… / Zwolnij wszystkie (tylko dla piszącego).
5. Drzewo: przestrzeń → foldery → plik. Wiersz pliku: znacznik stanu (🔒
   zablokowany, ✎ zmieniony, oba), nazwa, kto i kiedy, liczba wersji jako
   link rozwijający listę wersji, akcje po prawej (Pobierz, Zwolnij).
   Blokada folderu: wiersz folderu ze znacznikiem 🔒 „cały folder”.
6. Plik zablokowany i zmieniony to jeden wiersz (łączymy po `space`+`path`).
7. Foldery zwijane i rozwijane; stan zwinięcia pamiętany między odświeżeniami
   (co 15 s) i między przerysowaniami listy zadań.
8. Brak pliku w obu listach: komunikat „Brak plików w tym zadaniu.”; serwer
   plików niedostępny: komunikat jak dziś.
9. Usuwamy kod i testy tabek.

## 3. Najprostsze rozwiązanie

Czysta funkcja buduje drzewo z modelu zadania (`taskFilesTree`), moduł
`task-files.ts` rysuje je rekurencyjnie, a `inbox.ts` traci logikę tabek.
Sekcja plików ładuje dane, gdy karta jest pokazana (dziś: gdy pokazana jest
zakładka).

## 4. Jak to wybuchnie i co z tym robimy

1. **Setki plików.** Wersje są pobierane do 20 stron po 100. Gdy drzewo ma
   więcej niż 12 plików, foldery startują zwinięte (poza pierwszym
   poziomem). Zmiany ręczne użytkownika mają pierwszeństwo.
2. **Ścieżka z daemona jest daną, nie kodem.** Wszystko przez `textContent`
   (jak dziś); nazwa pliku może zawierać `<`, `/`, bardzo długie słowa
   (zawijamy, nie ucinamy).
3. **Odświeżenie w trakcie klikania.** Stan zwinięcia i otwartych wersji w
   zbiorach poza DOM, kluczem jest `[zadanie, przestrzeń, ścieżka]`.
4. **Plik w dwóch stanach lub folder i plik w nim zablokowane osobno.**
   Wiersz folderu pokazuje swoją blokadę, plik w środku swoje; łączymy tylko
   identyczne `space`+`path`.
5. **Blokada folderu bez plików pod spodem.** Folder istnieje jako węzeł
   z własnym wierszem i akcją Zwolnij.
6. **Prywatna przestrzeń `user:`.** Nazwa „Prywatne” jak dziś.
7. **Klawiatura i czytniki.** Zwijanie przyciskiem (`aria-expanded`), cały
   drzewiasty wiersz dostępny z Tab; bez własnej obsługi strzałek
   (świadomie pominięte, jak wszędzie w aplikacji poza tabkami, które
   znikają).
8. **Zadanie zamknięte.** Notatka „Zadanie zamknięte — blokady zwolnione.”
   zostaje; akcje zapisu niewidoczne (jak dziś).
9. **Wąskie okno.** Wiersz zawija akcje pod nazwę poniżej 560 px (reguła z
   poprzedniej zmiany).
10. **Utrata funkcji przy usunięciu tabek.** Skróty klawiszowe tabek (strzałki)
    znikają razem z nimi; nic innego ich nie używa.

## 4a. Doprecyzowania (po odczycie zwrotnym)

- **Wariant A** = to, co opisano w §2: jedna karta bez tabek.
- **Rząd akcji** to akcje zadania (Biorę, Oddaj…); przyciski plików (Zablokuj,
  Zwolnij wszystkie) są w sekcji „Pliki”, a Pobierz i Zwolnij przy pliku.
- **Ładowanie:** pliki zadania są czytane raz po pokazaniu karty i co 15 s,
  dopóki karta jest pokazana (dziś: dopóki pokazana była zakładka).
- **Próg „opis dłuższy”:** więcej niż 3 znaki nowej linii lub więcej niż 240
  znaków. Szerokość okna go nie zmienia (prosta reguła zamiast pomiaru).
- **Próg 12 plików:** przestrzenie są zawsze rozwinięte; foldery pod nimi
  startują zwinięte, gdy plików w drzewie jest więcej niż 12.
- **Pamięć zwinięcia:** tylko do zamknięcia aplikacji (zbiory w pamięci).
- **„Jedna linia”:** w szerokim oknie jeden wiersz, gdy się mieści; długa nazwa
  zawija się, nie jest ucinana; poniżej 560 px akcje schodzą pod nazwę
  (reguła wierszy plików z 2026-12-05, `.file-row`).
- **Wymaganie 8** = model nie ma ani blokad, ani zmian (dane z daemona to dwie
  listy, `locks` i `versions`; drzewo je scala).
- **Zwolnienie blokady** nie zmienia stanu „zmieniony” (historia zostaje).
- **Wiersz folderu z blokadą:** 🔒 „cały folder” i Zwolnij; bez Pobierz i licznika.
- **Limit 20 stron po 100 wersji** bez zmian (istniejące zachowanie daemona).
- **Okno 720 px** = domyślna wysokość okna aplikacji, opis zwinięty.

## 5. Poza zakresem

Drzewo na ekranie „Pliki” z menu (osobna decyzja), przeciąganie, filtrowanie,
zmiana protokołu z daemonem.
