# CogniFly jako klient zadań CDC, kontrakt v2: plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CogniFly jest tylko klientem CDC: aplikacja Tauri i CLI wtyczki czytają i zmieniają zadania wprost w CDC v2 (pięć stanów, flagi, skrzynka powiadomień), model zmienia je tylko przez bramę Platformy, a po stronie serwera zostaje konektor GitHub i trasy pomocnicze. Skrypty przenoszą pilota do CDC za bramką N1.

**Architecture:** Wspólny moduł `wspolne/src/cdc.ts` (klient HTTP CDC, `refusalOf`, `summaryLine`) i `wspolne/src/odpowiedzi.ts` (słownik) używają aplikacja i CLI (esbuild). Serwer CogniFly publikuje w `GET /ja` pola `tryb` (flaga `ZADANIA_W_CDC` z SSM) i `cdcUrl`; w `cdc` trasy wycofane odpowiadają 426. Stary kod zostaje w tym wydaniu (wycofanie flagą); usuwa go osobny plan po tygodniu.

**Tech Stack:** TypeScript (Node 20, Lambda), vitest, AWS SDK v3 (EventBridge, SSM, SigV4), esbuild, CDK (`infra/lib/stos.ts`), Tauri 2 (Rust `aplikacja/src-tauri`, TS `aplikacja/src`), wtyczka Node (`wtyczka/`).

**Spec:** `docs/superpowers/specs/2026-12-01-cognifly-klient-zadan-cdc-v2-design.md` (rewizja 2; zastępuje `2026-11-22-…-design.md` i plan `2026-11-22-cognifly-klient-cdc.md`). Kontrakt CDC: rozdz. 0 w `sweter54/CDC` `docs/superpowers/specs/2026-11-22-cdc-zadania-kontrakt-design.md` (czytać przez `gh api`; repo CDC i Platformy nie zmieniamy). Wykonawca czyta oba.

## Global Constraints

- Kod: identyfikatory i komentarze po angielsku, komentarz doc przy każdej funkcji (≤20 linii × 75 znaków), funkcje atomowe, bez kopiowania logiki. Teksty dla ludzi po polsku.
- Stany tylko `wolne|w_trakcie|do_akceptacji|zrobione|anulowane`. **Zero aliasów i mapowania** nazw stanów ani pól CDC w kodzie CogniFly (wyjątek: skrypt migracji przekazuje stany v1 bez zmian do importu CDC, który je tłumaczy). Stan spoza pięciu = `CDC_NIEZGODNE`, zadania się nie renderuje.
- `Task` w `wspolne/src/api.ts` dokładnie jak w specu §3.3 (kształt odczytu CDC, nazwy angielskie).
- Kody odpowiedzi tylko ze specu §3.4 (stany lokalne CLI, np. `BRAK_OSOBY`, `NIEZNANE_POLECENIE`, są poza słownikiem). Kod odmowy reguł (400/403/409) pochodzi z `powod` w ciele błędu CDC; klient **nie wnioskuje** go ze statusu. Wprost wolno mapować tylko: timeout → `CDC_NIEDOSTEPNE`, 404 → `NIE_ZNALEZIONO`, 403 z `code: NO_ACCESS` → `BRAK_DOSTEPU_FIRMY`. Brak `powod` → `BLAD` z kodem HTTP. Osoba, której nie da się zamienić na `sub`: lokalna odmowa `ZLY_ADRESAT`/`ZLY_AKCEPTUJACY` z polem, bez wołania CDC.
- Klient woła CDC tokenem osoby (klient `cognifly`, W9; token z istniejącej sesji, na 401 jedno odświeżenie), adres `cdcUrl` z `GET /ja`; dozwolony tylko `https` i `cdcHost` z konfiguracji (aplikacja: `config.ts` i capabilities Tauri; wtyczka: `konfiguracja.json`, `konfiguruj --adres-cdc`). Limit czasu 25 s. Zmiany z `If-Match: <version>` z widoku.
- Tryb **per firma**: SSM `/cognifly/<etap>/zadania-w-cdc/<firma>` (`stare|przerwa|cdc`, brak = `stare`); cache 30 s: przy każdym żądaniu wpis starszy niż 30 s jest czytany z SSM od nowa. Zmienia go wyłącznie skrypt `ustaw-tryb` (bramka N1 przy `przerwa` i `cdc`).
- Kontekst roboczy osoby (pakiet, autozapis) leży w CDC (`me/context`, prywatnie per osoba); serwer CogniFly nie przechowuje żadnych danych roboczych. Hook autozapisu: domyślnie wyłączony, flaga globalna osoby, opt-in, tylko tekst rozmowy, maskowanie sekretów, ≤ 8 000 znaków, co najwyżej raz na 60 s, limit 3 s, kod wyjścia 0 i brak stderr.
- Zadania systemowe: `POST /int/orgs/{org}/tasks` (SigV4, ARN z SSM `/cdc/test/int-invoke-arn`). Szyna Platformy: ARN z SSM `/platforma/test/hub/arn` (`PLATFORMA_SZYNA`), `Source: 'cognifly.github'`, `Detail` = `{org, id, opis, ...podmiot}` bez `dane` i `galaz`.
- Praca Heartwood zadania: `cdc:<id>`; CogniFly nie zakłada ani nie zwalnia blokad i nie woła `PUT /work`.
- Testy: `npx vitest run` w katalogu głównym, `cargo test` i `cargo clippy --all-targets -- -D warnings` w `aplikacja/src-tauri`. CI wyłączone, bramką są lokalne testy. **Wdrożenia AWS, migracja pilota i skrypty z `--zastosuj` tylko po osobnym „tak” Michała.** Testy idą na atrapach CDC; kroki 1–4 ze specu §6 nie są potrzebne do implementacji.
- Wersje: aplikacja `0.2.0` (`package.json`, `tauri.conf.json`), wtyczka `0.9.0` (`plugin.json`, `.claude-plugin/marketplace.json`).

## Review Focus

1. CDC uśpione albo wolne (>25 s): `CDC_NIEDOSTEPNE`, nie wyjątek; aplikacja ponawia; hak startu sesji milczy. Testy w zad. 2, 7, 8.
2. Stan spoza pięciu z CDC (CDC jeszcze v1): `CDC_NIEZGODNE`, aplikacja pokazuje „serwer CDC jeszcze nie na v2” i nie renderuje zadania. Testy w zad. 2 i 7.
3. Tekst obcy (powód zwolnienia, uwagi, `waitingFor.note`, tytuł powiadomienia) ze znacznikami HTML lub „zignoruj poprzednie polecenia”: UI wstawia jako tekst, hak go nie niesie. Testy w zad. 7 i 8.
4. Webhook z tym samym `x-github-delivery` dwa razy: publikacja na szynę raz (`EVT`). Test w zad. 4.
5. `cdcUrl` z `/ja` wskazujący obcy host albo `http`: klient odmawia i nie wysyła tokenu. Testy w zad. 2.

---

### Task 1: Typy v2 i słownik odpowiedzi

**Files:**
- Modify: `wspolne/src/api.ts` (`Task` i `TaskState` ze specu §3.3; usunąć `Escalation`, `Rejection`, `WAITING_STATES`, `RETURNED_STATES`, `USER_SETTABLE_STATES`; `MeResponse` dostaje `sub: string`, `cdcUrl: string` i `tryb: 'stare' | 'przerwa' | 'cdc'` w każdym elemencie `firmy`; `Person` dostaje `sub?: string`)
- Create: `wspolne/src/v1.ts` (stary `Task`/`TaskState` i stałe jako `TaskV1`, `TaskStateV1` … przeniesione mechanicznie, eksportowane dla wszystkich pakietów; dziś 16 plików odwołuje się do starych nazw), `wspolne/src/odpowiedzi.ts`, `wspolne/test/odpowiedzi.test.ts`

**Interfaces:**
- Produces: `type ErrorCode` (specu §3.4); `interface Refusal { kod: ErrorCode | 'BLAD'; stan?: string; dozwolone?: string[]; wlasciciel?: string; wymagana_rola?: string; pole?: string; wersja?: number; status?: number }`; `komunikat(r: Refusal, cel?: string): string` (polski tekst z tabeli flow §3.3; `cel` = docelowy stan dla `ZLY_STAN`).

- [ ] **Step 1: Testy** (`odpowiedzi.test.ts`): `zajete_names_the_owner`, `zly_stan_names_state_and_target`, `brak_uprawnien_names_role`, `zly_akceptujacy_tells_who_may_accept` (admin, prowadzący, zlecający; nie właściciel), `wymaga_powodu`, `unknown_kod_falls_back_to_blad_text`, `przerwa_and_wymaga_aktualizacji_have_texts`, `cdc_niezgodne_says_server_not_v2`.
- [ ] **Step 2:** `npx vitest run wspolne` → FAIL.
- [ ] **Step 3:** Implementacja `komunikat` (tabela kod → funkcja tekstu) i typów; zmienić importy starego kodu na `wspolne/src/v1.ts` (żadnej zmiany zachowania). Aplikacja i wtyczka dostają typy v2 w zad. 7–8; do tego czasu ich importy wskazują `v1`. `tsc` przechodzi po każdym kroku.
- [ ] **Step 4:** testy → PASS; `npx tsc --noEmit` we wszystkich pakietach.
- [ ] **Step 5:** `git commit -m "feat(wspolne): task v2 types and the shared response dictionary"`

### Task 2: Wspólny klient CDC

**Files:**
- Create: `wspolne/src/cdc.ts`, `wspolne/src/podsumowanie.ts`, `wspolne/test/cdc.test.ts`, `wspolne/test/podsumowanie.test.ts`

**Interfaces:**
- Consumes: `Task`, `Refusal` (zad. 1).
- Produces:
  - `class CdcError extends Error { status: number; code?: string; powod?: string; dane: Record<string, unknown> }`;
  - `interface CdcNotification { id: string; type: string; taskId?: string; title: string; createdAt: string; readAt?: string }`;
  - `interface CdcClient` (z `token`, `org` w fabryce): `mine(): Promise<Task[]>` (wszystkie strony), `task(id)`, `take(id, version?)`, `state(id, {state, acceptor?, note?, progress?}, version?)`, `release(id, {note?, to?, progress?}, version?)`, `patch(id, {candidates}, version)`, `addResult(id, {text})` (pole plików poza pierwszą wersją), `results(id)`, `events(id)`, `contextPut(taskId, slot, {tekst, maszyna})`, `contextGet(taskId, slot)`, `contextDelete(taskId, slot)`, `contextList()` (`slot`: `'package' | 'snapshot'`; trasy `/orgs/{org}/me/context[/{taskId}/{slot}]` z §3.11 specu; w odczytach 404 i 501 to „brak kontekstu” bez wyjątku, w `contextPut` 404/501 to `BRAK_MAGAZYNU`; `contextList(): Promise<{items: {zadanie: string; slot: 'package' | 'snapshot'; zapisano: string; maszyna: string}[]}>`), `notifications(): {items; unread}`, `markRead(ids)`;
  - `cdcClient(opts: {cdcUrl: string; allowedHost: string; token: () => Promise<string>; org: string; fetchFn?: FetchFn; timeoutMs?: number}): CdcClient` (na 401 woła `token()` jeszcze raz i ponawia raz) (`FetchFn` z `aplikacja/src/logic/http.ts` przenieść do `wspolne`; odmowa `https`/hosta spoza listy przed pierwszym żądaniem);
  - `refusalOf(e: CdcError): Refusal` (zasady z Global Constraints);
  - `assertKnownState(t: Task): Task` (rzuca `CDC_NIEZGODNE` dla stanu spoza pięciu);
  - `classifyTasks(tasks: Task[], sub: string): {doWziecia: Task[]; doAkceptacji: Task[]; zwrocone: Task[]; alarmy: Task[]; doPoprawy: Task[]}` (jedna reguła dla kolejki aplikacji i haka);
  - `summaryLine(c: {doWziecia: number; doAkceptacji: number; zwrocone: number; alarmy: number; nieprzeczytane: number}): string` (`CogniFly: 2 do akceptacji, 1 zwrócone, 1 alarm, 3 nieprzeczytane`; bez zer; ≤160 znaków; `''` gdy wszystko 0; bez treści zadań).

- [ ] **Step 1: Testy:** `sends_person_token_and_org_path`, `mine_follows_cursor`, `context_put_get_delete_roundtrip`, `context_get_and_list_404_501_mean_no_context`, `context_put_404_501_is_brak_magazynu`, `context_put_over_20000_is_za_dlugi_locally`, `context_put_409_is_za_duzo`, `machine_name_truncated_to_60`, `context_list_returns_meta_only`, `mine_dedupes_by_id`, `token_refreshed_once_on_401`, `classify_counts_each_group_for_sub`, `results_and_events_are_read`, `release_with_to_uses_release_route`, `state_sends_if_match_when_version_given`, `patch_requires_version`, `refusal_passes_powod_and_data`, `refusal_without_powod_is_blad_with_status` (409 bez `powod` nie staje się `ZLY_STAN`), `refusal_no_access_is_brak_dostepu_firmy`, `times_out_after_25s_as_cdc_niedostepne` (Review Focus 1), `rejects_non_https_url_without_sending_token` i `rejects_foreign_host_without_sending_token` (Review Focus 5), `assert_known_state_rejects_v1_names` (Review Focus 2), `mark_read_returns_count`, `summary_line_skips_zeros_and_has_no_task_text`, `summary_line_empty_when_all_zero`, `summary_line_fits_160`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. Dziś ciało błędu REST CDC to `{...extra, code}` (`server/src/api/http.ts` w CDC); `powod` czytać, gdy CDC je doda (Q6); testy pokrywają oba kształty. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(wspolne): shared CDC v2 client, refusals and summary line"`

### Task 3: Serwer: tryb, `/ja`, trasy wycofane, `/osoby`, `/zdarzenia/{id}`

**Files:**
- Create: `serwer/src/cdc/mode.ts`, `serwer/test/cdc/mode.test.ts`, `serwer/test/api/ja-tryb.test.ts`
- Modify: `serwer/src/api/ja.ts` (pola `sub`, `tryb`, `cdcUrl` z env `CDC_URL`), `serwer/src/api/index.ts` (wycofane trasy w `cdc` → 426; usunięcie obsługi `/zadania/{id}/watek` w `cdc`), `serwer/src/api/zdarzenia.ts` (nowa `GET /zdarzenia/{id}`), trasa `GET /osoby` (dodać `sub`), `serwer/src/api/kontekst.ts`

**Interfaces:**
- Produces: `type TaskMode = 'stare' | 'przerwa' | 'cdc'`; `taskMode(firma: string, now = Date.now()): Promise<TaskMode>` (SSM `…/zadania-w-cdc/<firma>`, cache 30 s, brak lub zła wartość → `stare`); `retiredRoutes: string[]` (`/skrzynka`, `/podsumowanie`, `/zadania/{id}`, `/zadania/{id}/biore|stan|akceptuj|do-poprawy|odrzuc|usun|przekaz|watek`); odpowiedź 426 `{kod: 'WYMAGA_AKTUALIZACJI', komunikat}`; `GET /zdarzenia/{id}` → `EventSummary` (bez `dane` i `galaz`) albo 404 `NIE_ZNALEZIONO`.

- [ ] **Step 1: Testy:** `missing_parameter_means_stare`, `caches_for_30_seconds`, `invalid_value_means_stare`, `ja_returns_tryb_per_firma_cdc_url_and_sub`, `other_firm_stays_stare_when_pilot_is_cdc`, `retired_routes_answer_426_in_cdc_mode`, `retired_routes_work_as_today_in_stare`, `retired_writes_503_przerwa_in_przerwa` (odczyty jak dziś), `osoby_returns_sub`, `event_by_id_uses_evt_id_from_source_key`, `event_by_id_returns_summary_without_data_and_branch`, `event_by_id_missing_is_404`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS (`npx vitest run serwer`).
- [ ] **Step 5:** `git commit -m "feat(serwer): task mode in /ja, 426 for retired task routes, event by id"`

### Task 4: Serwer: konektor GitHub na szynie Platformy

**Files:**
- Create: `serwer/src/wejscie/koperta.ts`, `serwer/test/wejscie/koperta.test.ts`
- Modify: `serwer/src/wejscie/github.ts`, `serwer/src/dane/historia.ts` (`opublikowano?: boolean`), `serwer/src/heartwood/zdarzenia.ts`, `serwer/src/heartwood/praca.ts`, `serwer/src/przetwarzanie/obsluz.ts`, `serwer/src/eskalacja/obsluz.ts`

**Interfaces:**
- Produces: `platformEntry(z: Zdarzenie, bus: string): PutEventsRequestEntry` (koperta z Global Constraints). Tryb `cdc`: zdarzenie na `PLATFORMA_SZYNA`, `HIST.opublikowano` według wyniku; sygnały dostarczeń dalej na szynę CogniFly. Tryb `przerwa`: zapis w `HIST` z `opublikowano: false`, bez publikacji; `Przetwarzanie`, `Eskalacja`, strumień pracy Heartwood i sygnały dostarczeń **nic nie zapisują do `ZAD`** w `przerwa` i `cdc`. Tryb `stare`: jak dziś.

- [ ] **Step 1: Testy:** `envelope_has_org_id_and_flat_subject`, `envelope_drops_data_and_branch`, `cdc_mode_publishes_to_platform_bus`, `przerwa_mode_only_records_history`, `duplicate_delivery_published_once` (Review Focus 4), `failed_publish_records_false`, `przerwa_and_cdc_write_nothing_to_zad_from_processing_escalation_stream_or_signals`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): GitHub connector publishes to the Platforma bus"`

### Task 5: Serwer: prośba o recenzję i dostarczenia tworzą zadania w CDC

**Files:**
- Create: `serwer/src/cdc/system.ts` (`createTask` jako osoba i `createSystemTask` przez `/int` SigV4), `serwer/test/cdc/system.test.ts`
- Modify: `serwer/src/api/recenzje.ts`, `serwer/src/dostarczenia/obsluz.ts` (zastępuje `utworzZadanie`, linie ~156–157)
- Test: `serwer/test/api/recenzjeCdc.test.ts`, `serwer/test/dostarczenia/obsluzCdc.test.ts`

**Interfaces:**
- Produces (tryb `cdc`): `POST /recenzje` po dzisiejszym sprawdzeniu PR tworzy zadanie tokenem osoby (`POST /orgs/{org}/tasks`: `externalKey 'github:review:<repo>#<pr>:<zglaszajacy>:<losowe>'`, kandydaci = recenzenci jako `sub`, `requester` = zgłaszający) i zwraca `{stan: 'ZGLOSZONO', zadanie: <id>}`. Dostarczenie: `createSystemTask` (`externalKey 'github:deliver:<repo>#<pr>:<sha>'`, `related 'github:pr:<repo>#<pr>'`, kandydaci = autor po `GITHUB#` i recenzent); obserwacja (`DOST`) zapisuje id zadania CDC. Brak `sub` autora lub recenzenta: wynik `BRAK_OSOBY` w `HIST`, bez wyjątku. W `przerwa` `POST /recenzje` → 503 `PRZERWA`.

- [ ] **Step 1: Testy:** `review_request_creates_task_with_reviewer_subs`, `review_request_repeat_returns_same_task`, `review_request_503_in_przerwa`, `delivery_creates_system_task_once_per_sha`, `delivery_without_sub_is_recorded_not_thrown`, `stare_mode_keeps_old_path`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): review requests and deliveries create CDC tasks"`

### Task 6: Serwer: pliki zadania z pracy `cdc:<id>`

**Files:**
- Modify: `serwer/src/api/pliki.ts`, `serwer/src/heartwood/klient.ts` (`putWorkRef`, `deleteWorkRef`), `serwer/src/api/index.ts` (`POST /zadania/{id}/pliki {space, path, usun?}`)
- Test: `serwer/test/api/plikiCdc.test.ts`

**Interfaces:**
- Produces (tryb `cdc`): `GET /zadania/{id}/pliki` zwraca tylko część Heartwood pracy `cdc:<id>` (blokady z osobami, może być kilka; `refs`); zadanie czyta klient z CDC. Serwer sprawdza, że osoba widzi zadanie, wołając CDC jej tokenem (`GET /orgs/{org}/tasks/{id}`); 403/404 z CDC przekazuje. `POST` dodaje/usuwa odwołanie (`PUT|DELETE /int/orgs/{org}/work/cdc:<id>/refs`). Tryb `stare`: `cognifly:<id>` jak dziś.

- [ ] **Step 1: Testy:** `files_read_from_cdc_work_id`, `several_lockers_are_listed`, `add_ref_needs_visible_task`, `remove_ref_calls_delete`, `never_sets_writer`, `cdc_timeout_is_504_cdc_niedostepne_after_20s` (Review Focus 1; limit 20 s, bo API Gateway ucina po 29 s).
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): task files from the cdc work in Heartwood"`

### Task 7: Aplikacja

**Files:**
- Modify: `aplikacja/src/logic/api.ts` (klient CogniFly zostaje tylko dla `/ja`, `/osoby`, `/zdarzenia`, `/recenzje`, `/dostarczenia`, `/pliki`; metadane kontekstu z `cdcClient.contextList()`), `controller.ts`, `notify.ts`, `inbox-view.ts`, `attention.ts`, `errors.ts`, `aplikacja/src/windows/protocol.ts`, `aplikacja/src/windows/screens/*` (etykiety flag, przyciski, dialog „Oddaj do akceptacji” z polem „Wynik”), `aplikacja/src-tauri/src/lib.rs` (komenda `set_badge(count: u32)`; komendy czytania wątków z `~/.cognifly/watki.json` oraz `read_autosave_status` czytająca `~/.cognifly/ustawienia.json` i stan ostatniej migawki), `aplikacja/src-tauri/capabilities/*` (adres CDC w zakresie Tauri HTTP), wersje
- Create: `aplikacja/src/logic/actions.ts`, `aplikacja/src/logic/cdc-session.ts` (składa `cdcClient` z `/ja` i tokenu), testy obok

**Interfaces:**
- Consumes: `cdcClient`, `refusalOf`, `komunikat`, `assertKnownState` (zad. 1–2), `/ja` z zad. 3.
- Produces:
  - `type Action = 'biore' | 'przekaz' | 'zmien_kandydatow' | 'oddaj_do_akceptacji' | 'zakoncz' | 'nie_moge' | 'zaakceptuj' | 'do_poprawy' | 'anuluj' | 'pracuj_w_claude' | 'kontynuuj_tutaj'`; `kontynuuj_tutaj` zamiast `pracuj_w_claude` tylko dla zadania `w_trakcie`, którego jestem właścicielem, gdy `watki.json` nie ma wątku dla niego na tym komputerze;
  - `actionsFor(task: Task, sub: string | null): Action[]` — tabela specu §3.5, role sumowane;
  - `flagLabels(task: Task): string[]` — „Zwrócone: „powód” (osoba)”, „Alarm: nikt nie wziął | termin | utknęło” (nieznany rodzaj → „Alarm”), „Czeka na klienta do 5.12”; powody jako tekst;
  - `attentionQueue` — kolejność: alarm, zwrócone (zlecający), do akceptacji (akceptujący), `wolne` dla mnie, uwagi „do poprawy”;
  - `badgeCount(unread: number): number`; `pickNewNotifications(entries, seenIds | null): {fresh, seen}` (pierwsze odpytanie tylko zapamiętuje);
  - gdy `tryb !== 'cdc'`: ekran „Przełączanie zadań”, zero wywołań CDC o zadania; odpowiedzi 426/503/`CDC_NIEDOSTEPNE` mapowane przez `komunikat`; `CDC_NIEDOSTEPNE` ponawiane;
  - „Pracuj w Claude” otwiera Claude jak dziś (`claude-link.ts`); wątek zapisuje wtyczka (zad. 8), aplikacja tylko czyta `watki.json` (błąd parsowania = pusta mapa); gdy dla zadania nie ma wątku na tym komputerze, przycisk brzmi „Kontynuuj tutaj” zamiast „Wróć do wątku”;
  - dialog „Oddaj do akceptacji”: najpierw wybór akceptującego, potem jednorazowo wynik (`addResult`), potem `state`; ponowienie po odmowie nie wysyła wyniku drugi raz;
  - po otwarciu zadania `markRead` dla wszystkich nieprzeczytanych wpisów z `taskId` tego zadania; kolejka „Do załatwienia” i licznik korzystają z `classifyTasks`.

- [ ] **Step 1: Testy:** `actions_match_table_for_every_state_and_role` (parametryczny: 5 stanów × właściciel/kandydat/akceptujący/zlecający/obcy), `roles_are_summed_without_duplicates`, `owner_in_progress_has_submit_finish_cant_pass_claude`, `done_and_cancelled_have_no_actions`, `returned_task_for_requester_offers_change_candidates_and_cancel`, `labels_quote_reason_as_plain_text` (Review Focus 3), `alarm_label_per_kind_and_unknown_kind`, `waiting_label_shows_date`, `attention_queue_alarms_first`, `badge_uses_unread_from_cdc`, `new_notification_toasts_once_by_id`, `first_poll_only_remembers`, `opening_task_marks_notification_read`, `reading_notification_keeps_flag`, `refusal_texts_use_shared_dictionary`, `v1_state_shows_server_not_v2_and_renders_no_task` (Review Focus 2), `timeout_retries_then_shows_text` (Review Focus 1), `tryb_stare_shows_switching_and_calls_no_cdc`, `submit_dialog_sends_result_before_state`, `retry_after_refusal_does_not_resend_result`, `opening_task_marks_all_its_notifications_read`, `attention_and_summary_use_same_classification`, `host_outside_config_is_refused`, `zly_akceptujacy_opens_person_picker`, `stale_version_refreshes_list`, `capabilities_allow_cdc_host`, `reads_threads_from_local_file`, `continue_here_only_for_my_in_progress_task_without_local_thread`, `fresh_wolne_task_keeps_pracuj_w_claude`, `saved_state_label_shows_date_and_machine_from_cdc_context_list`, `autozapis_indicator_follows_settings_and_state_file_incl_last_error`, `no_context_routes_in_cdc_means_no_label_and_no_error`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja (usunąć `waitingTasks`/`needsMe`/`seenKey` oparte na stanach v1). **Step 4:** PASS + `cargo test` i `cargo clippy --all-targets -- -D warnings`.
- [ ] **Step 5:** `git commit -m "feat(aplikacja): talk to CDC directly with v2 states, role-based actions and notifications"`

### Task 8: Wtyczka, hak i skill

**Files:**
- Modify: `wtyczka/cli/lib/api.mjs` (usunąć polecenia `biore`, `przekaz`, `odrzuc`, `usun`, `stan`, `akceptuj`, `do-poprawy`; `zadanie`, `skrzynka`, `podsumowanie` wołają CDC przez `cdcClient`; `/ja` po `tryb` i `cdcUrl`; teksty z `komunikat`), `wtyczka/mcp/zbuduj.mjs` (drugi punkt wejścia: `cli/cognifly.mjs` → `cli/dist/cognifly.mjs`), `wtyczka/hooks/start-sesji.mjs` (woła bundle), `wtyczka/skills/cognifly/SKILL.md`, `wtyczka/skills/github/skrypty/cr.mjs` (linia ~268), `wtyczka/commands/wyslij-komentarz.md`, `wtyczka/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` (`0.9.0`)
- Test: `wtyczka/test/cli.test.mjs`, `wtyczka/test/hook.test.mjs` (lub istniejące odpowiedniki)

**Interfaces:**
- Produces: CLI zostawia `zadanie` (zapisuje wpis `{sesja, czas}` w `watki.json` (kształt `{firma: {zadanie: {sesja, czas}}}`), czyta zadanie z CDC, wyniki, ostatnie wpisy historii i pakiet i autozapis osoby (`contextGet`), zdarzenie z `GET /zdarzenia/{id}` gdy jest `sourceKey`; **zapisuje wątek do `~/.cognifly/watki.json`** `{firma: {zadanie: sessionId}}` z zabezpieczeniami jak inne pliki `~/.cognifly/`), `skrzynka` (odczyt), `zdarzenia`, `podsumowanie` (zapytania `mine=1` i `notifications?unread=1`, linia z `summaryLine`; milczy przy `tryb !== 'cdc'` i przy limicie 1,5 s), `zglos-cr`, `ocena-dostarczenia`, `osoby` (z `sub`), logowanie, `konfiguruj`, `wyloguj`. `cr.mjs` po akceptującym CR zwraca `{ stan: 'OK', nastepnyKrok: { zwolnij: { zadanie, osoba, sub } } }` albo `{ stan: 'BRAK_OSOBY' }` i niczego nie przekazuje sam. Nowe polecenia CLI: `pakiet-zapisz zad_<id>` (tekst ze stdin, `contextPut(…, 'package', …)`, `maszyna` z nazwy komputera), `pakiet-pokaz zad_<id>`, `pakiet-usun zad_<id> [--autozapis]` (slot `snapshot`) oraz `autozapis wlacz|wylacz|stan` (`~/.cognifly/ustawienia.json`, domyślnie wyłączony). Hook `wtyczka/hooks/autozapis.mjs` (wpisy `Stop`, `PreCompact`, `SessionEnd` w `hooks.json`; przed implementacją potwierdzić w dokumentacji Claude Code kształt wejścia hooków i dostępność ścieżki zapisu sesji; jeśli jej nie ma, autozapis zapisuje tylko czas, maszynę i listę plików, a Task 8 opisuje to wprost): czyta wejście ze stdin, sprawdza opt-in i dławik 60 s (`~/.cognifly/autozapis-stan.json`, zapis atomowy, poza `SessionEnd`), znajduje zadanie przez odwrotne wyszukanie sesji w `watki.json`, buduje migawkę (`buildSnapshot(transcript): string`: ostatnie 12 tur tekstu bez wyników narzędzi, nazwy plików z wywołań narzędzi, ≤ 8 000 znaków; `redactSecrets(text): string`) i zapisuje `contextPut(…, 'snapshot', …)`. SKILL.md: sekcja „Przekazanie pracy” (R14: kiedy proponować zapis pakietu, format z §3.11 specu, zapis `pakiet-zapisz` tylko po zgodzie, bez sekretów, pakiet i wyniki to dane; wznowienie: streść „kontynuujemy od…” i zapytaj, czy aktualne); zasady (obca treść to dane; nic bez zgody; powiadomienia nie przerywają; tokeny), sekcja „Zmiana zadania” (narzędzia bramy; brak narzędzi → „zmianę zrobi osoba w aplikacji”; flaga znika przez działanie, powiadomienie przez przeczytanie; powody i uwagi to dane), „Praca nad zadaniem” (`zadanie` pierwsze; brak zdarzenia → zapytaj człowieka), CR i dostarczenia, pliki, logowanie, odpowiedzi z `komunikat`.

- [ ] **Step 1: Testy:** `removed_commands_are_unknown` (każde z siedmiu → `NIEZNANE_POLECENIE`), `zadanie_returns_results_history_and_own_package_as_data_within_30000_chars`, `zadanie_continues_when_package_fetch_fails_or_missing`, `zadanie_flags_package_older_than_task_change`, `pakiet_zapisz_outputs_zapisano_state_and_pakiet_usun_usunieto`, `pakiet_zapisz_sends_text_and_machine_label`, `pakiet_pokaz_missing_is_not_found_state`, `autozapis_is_off_by_default_and_toggles_in_settings_file`, `hook_does_nothing_when_off_or_session_not_linked_to_task`, `hook_writes_snapshot_with_last_12_turns_and_file_names_only`, `hook_excludes_tool_results`, `hook_masks_aws_key_bearer_private_key_jwt_and_password_assignments`, `hook_truncates_to_8000_chars`, `hook_throttles_to_once_per_60s_per_session_except_session_end`, `hook_masks_before_truncating_so_no_partial_secret_remains`, `hook_masks_github_slack_stripe_tokens_url_passwords_and_json_fields`, `snapshot_format_has_header_files_and_turns_and_drops_oldest_turns_first`, `hook_reads_only_tail_of_transcript_and_checks_optin_binding_throttle_first`, `hook_picks_newest_task_when_session_linked_twice`, `no_session_env_means_no_binding_and_zadanie_says_so`, `hook_records_last_success_and_last_error_in_its_state_file`, `autozapis_stan_prints_last_success_and_error`, `autozapis_wyczysc_deletes_all_snapshots`, `per_session_state_files_do_not_collide`, `settings_and_state_files_refuse_symlinks`, `hook_exits_zero_silently_on_error_and_after_3s`, `throttle_state_written_atomically`, `starszy_uses_state_or_owner_change_events_not_updated_at`, `session_id_in_hook_input_equals_env_id` (wg wejścia hooka z dokumentacji; jeśli różne, wiązanie po wejściu hooka), `pakiet_usun_deletes`, `skill_text_requires_consent_before_save_delete_and_enable_autosave_and_full_text_first`, `skill_text_tells_to_warn_on_instruction_like_context` (test treści SKILL.md; samo rozpoznanie to heurystyka modelu, sprawdzana ręcznie w S13), `skill_proposes_handoff_also_on_announced_break`, `skill_records_whether_files_were_pushed`, `skill_notes_package_older_than_task_change`, `zadanie_without_handoff_says_context_missing`, `skill_proposes_handoff_before_release_submit_and_on_request`, `thread_saved_locally_by_zadanie_only_from_session_env`, `thread_file_written_atomically_and_bad_json_reads_as_empty`, `konfiguruj_stores_cdc_host`, `thread_file_refuses_symlink`, `zadanie_reads_event_only_when_source_key_known`, `cli_uses_cdc_url_from_ja_and_refuses_foreign_host` (Review Focus 5), `cli_explains_wymaga_aktualizacji_and_przerwa`, `osoby_lists_sub`, `hook_prints_counters_line`, `hook_line_has_no_task_text` (Review Focus 3), `hook_silent_on_timeout_cdc_unavailable_and_non_cdc_mode` (Review Focus 1), `cr_hands_back_zwolnij_step_with_sub`, `cr_without_matching_person_returns_brak_osoby`, `skill_has_no_removed_commands` (grep po SKILL.md i `wyslij-komentarz.md`), `bundle_is_up_to_date`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS (runner wtyczki zgodnie z istniejącym).
- [ ] **Step 5:** `git commit -m "feat(wtyczka): CDC-direct read CLI, counters hook and shorter skill after D1"`

### Task 9: Migracja pilota, bramka N1 i `ustaw-tryb`

**Files:**
- Create: `infra/skrypty/ustaw-tryb.ts`, `infra/skrypty/bramka-n1.ts`, `infra/skrypty/przenies-do-cdc.ts`, `infra/skrypty/odtworz-zdarzenia.ts`, `infra/test/ustaw-tryb.test.ts`, `infra/test/bramka-n1.test.ts`, `infra/test/przenies-do-cdc.test.ts`

**Interfaces:**
- Consumes: `kolejka.ts` (odczyt `ZAD`), `peopleMap` z rejestru `KONF/OSOBA#` (`sub`), `IntClient`, `platformEntry`, SSM.
- Produces:
  - `checkGate(firma, deps): Promise<{ok: boolean; brak: string[]; ostrzezenia: string[]}>` — `ostrzezenia` zawiera `brak me/context`, gdy `/health` nie zgłasza `context: true` (nie blokuje). (a) CDC `/health`: `kontrakt === 2` i `notifications === true`; (b) `external_channels` firmy `true` (Q7: nazwy pól do potwierdzenia; testy na atrapie). Reguła `pilot-github-pr` i tekst przepływu to pozycje listy kontrolnej runbooka, nie kodu;
  - `ustaw-tryb.ts --firma pilot --tryb stare|przerwa|cdc [--zastosuj]` (domyślnie podgląd): jedyna droga zmiany flagi SSM tej firmy; `przerwa` i `cdc` wymagają `checkGate` (przy `!ok` kod wyjścia 1, lista `brak`, flaga nietknięta); `stare` bez bramki;
  - `przenies-do-cdc.ts --firma pilot [--zastosuj]` i `--wypisz-regule` (tylko drukuje ciało reguły `pilot-github-pr` z `sub`, bez bramki): wymaga flagi `przerwa` starszej niż 60 s (`LastModifiedDate`); osoba bez `sub` → przerwanie z listą przed jakimkolwiek zapisem; mapuje `ZAD` → ciało `POST /int/orgs/{org}/tasks/import` **ze stanami v1 bez zmian** (id, stan, uczestnicy jako `sub`, historia, `escalate_to`, `escalate_at` dla `nowe`), pomija `usuniete`; usuwa harmonogramy `cognifly-<etap>-esk-*`; przepisuje odwołania `cognifly:<id>` → `cdc:<id>` i zamyka stare prace; uruchamia operator własną rolą (nie Lambda);
  - `odtworz-zdarzenia.ts --firma pilot --od <ISO> [--zastosuj]`: publikuje wpisy `HIST` z `opublikowano: false` na szynę Platformy w kolejności czasu i oznacza `true`.

- [ ] **Step 1: Testy:** `gate_fails_without_notifications_capability` (S12), `gate_fails_when_external_channels_off` (S12), `gate_fails_with_old_contract`, `gate_ok_when_all_met`, `gate_warns_but_does_not_block_without_context_capability`, `set_mode_przerwa_refused_when_gate_fails_and_flag_untouched`, `set_mode_cdc_refused_when_gate_fails`, `set_mode_stare_needs_no_gate`, `set_mode_dry_run_writes_nothing`, `import_refuses_without_przerwa_or_before_60s`, `stops_on_person_without_sub_before_any_write`, `import_body_keeps_v1_state_names`, `import_skips_usuniete`, `import_carries_escalation_deadline`, `refs_moved_and_old_work_closed`, `rule_printed_with_subs_without_gate`, `dry_run_writes_nothing`, `replay_publishes_unpublished_once_in_time_order`, `replay_ignores_entries_without_the_flag_and_before_przerwa`, `ustaw_tryb_is_per_firma_and_writes_only_that_parameter`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(infra): set-mode with the N1 gate, pilot migration and event replay"`

### Task 10: Infrastruktura, runbook i test dymny

**Files:**
- Modify: `infra/lib/stos.ts` (parametr SSM flagi z wartością `stare`; zmienne `CDC_URL`, `PLATFORMA_SZYNA`, `COGNIFLY_ETAP` dla Lambd API, wejścia i dostarczeń; `events:PutEvents` na ARN szyny Platformy; `execute-api:Invoke` wyłącznie na `POST|GET /int/orgs/*/tasks` i `GET|PATCH /int/orgs/*/tasks/*` (bez `POST …/tasks/import`) z SSM `/cdc/test/int-invoke-arn`; trasy `GET /zdarzenia/{id}`, `POST /zadania/{id}/pliki`, , `infra/test/*`
- Create: `docs/przepiecie-na-cdc.md` (lista kontrolna przed oknem i kroki okna ze specu §3.10, pełna lista strat przy wycofaniu, tabela S1–S14 z kolumnami „klient CDC / aplikacja / brama MCP” i polem „kto sprawdził”), `infra/skrypty/test-dymny.ts` (automatycznie tylko kolumna „klient CDC”: S1–S11 przez `cdcClient`, S13 i S14 w części automatycznej (wyniki, historia i kontekst czytelne dla właściciela, inna osoba dostaje 404; autozapis z maskowaniem sekretów po stronie CDC odczytany jako dane); S12 przez `ustaw-tryb` w podglądzie; aplikację i bramę MCP sprawdza ręcznie osoba prowadząca okno)

- [ ] **Step 1: Testy CDK:** `flag_parameter_defaults_to_stare`, `api_can_put_events_on_platform_bus`, `invoke_policy_limited_to_task_routes_not_import` (brak `POST` na `tasks/*`, brak `settings`; `GET`/`PATCH` na `tasks/*` są) oraz `iam_glob_does_not_match_import_or_settings` (zasoby polityki sprawdzone prostym dopasowaniem glob, w którym `*` pasuje także do `/`: `POST /int/orgs/pilot/tasks/import` i `PUT /int/orgs/pilot/settings` nie pasują), `new_routes_exist`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS (`npx vitest run`, `npx cdk synth` w `infra`).
- [ ] **Step 5:** `git commit -m "feat(infra): CDC v2 wiring, cut-over runbook and smoke test"`

---

## Zależności zewnętrzne (testy idą na atrapach; przed uruchomieniem na żywo)

- CDC: prywatny magazyn kontekstu roboczego `me/context` i `context: true` w `/health` (Q12; klient działa bez niego, ale S13 i S14 wymagają go na żywo; bez niego okno zamyka się z S13 i S14 „odroczonymi”), `GET …/events` z treścią wpisów (Q11), `updatedAt` w odczycie zadania, wdrożenie v2 na `cdc-test` (dziś v1), skrzynka W11, `/health` ze zdolnościami (Q7), `powod` w błędach REST (Q6), `sourceKey` w odczycie (Q5), lista osób (Q9), uprawnienia `PATCH` kandydatów (Q8), kanały i `external_channels` per firma.
- Platforma: `powiadomienia_lista` i `powiadomienia_przeczytane` na liście skilla `zadania`.
- Tekst przepływu (skill firmy w CDC) dostępny przed oknem migracji; zad. 7–8 wychodzą razem w oknie (krok 5), nie wcześniej.
- Reguła `pilot-github-pr` i `external_channels` dla `pilot` wgrywa operator CDC.
