# Widżet CogniFly na pulpit macOS (WidgetKit)

Stan: **źródło widżetu jest gotowe i przechodzi sprawdzenie typów** z SDK macOS (`sh widzet/sprawdz.sh`).
Nie da się go jeszcze zainstalować: brakuje podpisu Apple. Czterech liczb (moje do zrobienia, czeka na
akceptację, alarmy, pliki do wysłania) widżet nie liczy sam, czyta je z pliku, który ma zapisać aplikacja.

## Czego brakuje do uruchomienia

1. **Członkostwo Apple Developer Program** (płatne, ok. 99 USD rocznie, stały koszt; wyłączenie: nieodnowienie).
   Dziś w tym komputerze nie ma żadnej tożsamości do podpisu (`security find-identity -v -p codesigning`: 0).
   Bez tego widżet nie uruchomi się: macOS ładuje tylko podpisane rozszerzenia aplikacji.
2. **Team ID i App Group.** W `CogniFlyWidget.swift` zmienna `appGroupId` ma wartość zastępczą
   `TEAMID.pl.cognifly.aplikacja`; trzeba wstawić prawdziwy Team ID i dodać tę grupę (entitlement
   `com.apple.security.application-groups`) do aplikacji i do widżetu.
3. **Rozszerzenie w pakiecie aplikacji.** Tauri nie buduje rozszerzeń WidgetKit. Potrzebny jest mały projekt
   Xcode z celem „Widget Extension” (ten plik jako źródło) i krok po budowie, który wkłada `.appex` do
   `CogniFly.app/Contents/PlugIns/` i podpisuje całość.
4. **Zapis danych po stronie aplikacji.** Tray już liczy te same liczby (`attention.ts`, `classifyTasks`).
   Trzeba dopisać zapis `snapshot.json` do kontenera grupy po każdym odświeżeniu widoku, w tym formacie:

   ```json
   { "doZrobienia": 2, "naAkceptacje": 1, "alarmy": 1, "doWyslania": 0, "zapisano": "2026-12-17T19:00:00Z" }
   ```

Punkty 2–4 to dzień pracy po wejściu w posiadanie konta i Team ID. Bez punktu 1 reszta jest nie do sprawdzenia
(nie da się go uruchomić ani zobaczyć), więc nie wbudowałem jej w aplikację na zapas.

## Bez kosztu

Ikona w pasku menu z licznikiem i paleta ⌘K w aplikacji już dają to samo; widżet dodaje tylko widok bez
uruchamiania aplikacji.
