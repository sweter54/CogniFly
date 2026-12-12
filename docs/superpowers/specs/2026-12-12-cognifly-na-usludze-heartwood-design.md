# CogniFly na usłudze Heartwood (projekt)

Data: 2026-12-12. Decyzja Michała: dwa produkty nie mają tej samej odpowiedzialności. Demonem plików
jest Heartwood (usługa `launchd` `pl.siteholic.heartwood`, jedna na użytkownika). CogniFly tylko się
z nim łączy przez gniazdo i używa jego API.

## 1. Cele

- CogniFly nie uruchamia, nie restartuje i nie zatrzymuje demona Heartwood.
- CogniFly pokazuje jeden z czterech stanów plików i mówi, co zrobić:
  - działa (gniazdo folderu firmy odpowiada),
  - brak usługi: „zainstaluj usługę Heartwood: `heartwood service install`”,
  - Heartwood niezainstalowany,
  - brak folderu firmy: „`heartwood init --org <firma>`”.
- Poznamy po tym, że: w `aplikacja/src-tauri/src/heartwood/` nie ma kodu `spawn`, PID, sierot,
  konfiguracji demona ani `failed`/backoff; `cargo test`, `npx vitest run`, `npx tsc --noEmit` zielone.

## 2. Wymagania (tylko to, co wynika z celów)

1. Klient gniazda (`socket.rs`: lista dozwolonych poleceń, limity, timeouty) zostaje bez zmian.
2. Wykrycie stanu: folder firmy (czy istnieje z `.heartwood/`), czy gniazdo odpowiada, czy binarka
   jest w standardowych miejscach. Nigdy nie dołączamy binarki.
3. Folder firmy to folder z `heartwood init`: `~/Heartwood/<firma>`, albo folder wskazany przez osobę
   w ustawieniach (`filesFolders`, już istnieje). Zmiana firmy = inny folder i inne gniazdo.
4. Brama niewysłanych zmian (`UNSENT_FILES`) przy wylogowaniu, zmianie firmy i zmianie folderu, także z menu
   paska (przeniesiona z zamkniętego PR #27, tylko ta część).
5. Bez migracji wstecz: stary stan firm (`<praca>/Pliki/<firma>`, plik `heartwood.toml`, `heartwood.pid`)
   zostaje na dysku nietknięty i nieużywany.

## 3. Najprostsze rozwiązanie

- Rust: `socket.rs` bez zmian + nowy `service.rs` (czysta funkcja `classify` + wyszukanie binarki w
  `/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin`, `/usr/bin`). Polecenia Tauri: `heartwood_info(company, folder)`
  (zwraca `{state, root, company, custom}`; `folder` to wybór osoby z `filesFolders`, który kontroler zawsze przekazuje;
  pusty `folder` = `~/Heartwood/<firma>`) i `heartwood_call(folder, request)`.
  Usunięte: `supervisor.rs`, `orphan.rs`, `config.rs`, `heartwood_start`, `heartwood_stop`, tryb `heartwood-token`
  (token_command był potrzebny tylko do wygenerowanej konfiguracji demona; usługa loguje się sama kodem z maila).
- TypeScript: `HwState = 'running' | 'no_service' | 'not_installed' | 'no_folder'`. Kontroler przy każdym
  odpytaniu pyta `info`, a przy `running` czyta `status`. Bez `startFiles`/`stopFiles`/`filesKey`.
  Folder firmy liczy Rust (zna `$HOME`), kontroler tylko go przekazuje dalej.

## 4. Jak to wybuchnie

| # | Ryzyko | Skutek |
|---|---|---|
| a | Usługa działa, ale ma starą listę folderów (folder dodany po jej starcie) | gniazda nie ma, a folder istnieje: stan „brak usługi”; tekst podaje obie komendy: `heartwood service install` (brak usługi) i `heartwood service restart` (po zmianie folderów) |
| b | Zalogowanie w Heartwood i w CogniFly to dwie sesje, inna osoba w każdej | demon synchronizuje jako ktoś inny; pokazujemy to, co zwraca `status`, bez zgadywania |
| c | Wylogowanie z CogniFly nie zatrzymuje synchronizacji | oczekiwane (usługa żyje własnym życiem); brama niewysłanych dotyczy zmian, które Heartwood jeszcze nie wysłał |
| d | `heartwood` poza standardowymi miejscami | błędne „niezainstalowany” mimo działającej usługi; gniazdo odpowiada, więc `running` ma pierwszeństwo |
| e | Ścieżka folderu za długa dla gniazda Unix (103 znaki) | gniazdo nie powstanie; widać „brak usługi”, bez osobnego kodu ani logu (świadomie) |
| f | Okno prosi o gniazdo dowolnego folderu | okno nie woła Rust bezpośrednio: folder podaje kontroler (tło) z `info` aktywnej firmy; Rust sprawdza tylko ścieżkę bezwzględną bez `..` (`socket_for`), a `socket.rs` przepuszcza wyłącznie listę poleceń. Bezpieczeństwo opiera się więc na kontrolerze |
| g | Stare pliki konfiguracyjne i sieroty z poprzedniej wersji | nie ruszamy (bez migracji); nowy kod ich nie czyta |
| h | Starsza wersja Heartwood bez `service` | nie wykrywamy wersji; stan „brak usługi” z komendą `heartwood service install` pokaże błąd samego Heartwood. Świadomie bez piątego stanu |

## 5. Naprawa i świadome pominięcia

- a, e, h: komunikaty w stanach, bez dodatkowego kodu. d: kolejność sprawdzeń (gniazdo, potem binarka).
- f: `socket_for` odrzuca ścieżki względne i z `..`; kontroler podaje wyłącznie folder aktywnej firmy.
- Brama niewysłanych: działa tylko gdy stan to `running` i `status` da się odczytać; przy `no_service` albo błędzie statusu nie blokuje (nie ma skąd wiedzieć). Zmiana względem #27: brak (poza komunikatem: zmiany zostają w folderze, nie „w starym”). `running` bez odczytu `status` to banner „nie odpowiada”.
- „Tryb zgodności” = stary tryb `heartwood skille` z konfiguracją CogniFly (`<root>/<org>`); znika, bo usługa go nie przyjmuje.
- Założenie „usługa loguje się sama” pochodzi z `client/README.md` Heartwood (`heartwood login`), nie z testu na żywo.
- b, c, g: **świadomie zostawiamy**. b i c to cecha usługi Heartwood, nie CogniFly; g to decyzja „bez migracji”.
- Instalator (paczka instalująca Heartwood jako zależność) to osobna decyzja, tu go nie ma.

## Konflikty z PR #24 (skille i agenci)

#24 dotyka `heartwood/skills.rs` (nie ma go na `main`), `supervisor.rs::launch`, `socket.rs` (`send`), `controller.ts`
oraz `skills*.ts`. Ten PR: usuwa `supervisor.rs` (w #24 zmieniona funkcja `launch` do wzięcia pod uwagę: skille mają
wołać `heartwood skille` z `--folder <folder firmy>` bez trybu zgodności), nie zmienia `socket.rs` (polecenie `send`
dodaje #24) i nie rusza logiki skilli. Po scaleniu pierwszego z PR-ów drugi wymaga ręcznego rozstrzygnięcia w tych plikach.
