# CogniFly jako klient zadań CDC, kontrakt v2: plan implementacji

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CogniFly przestaje przechowywać zadania i ich reguły: aplikacja czyta i zmienia zadania przez fasadę nad CDC v2 (pięć stanów, flagi, skrzynka powiadomień), model zmienia je tylko przez bramę Platformy, konektor GitHub publikuje na szynę Platformy, a skrypty przenoszą pilota do CDC za bramką N1.

**Architecture:** Nowy moduł `serwer/src/cdc/` (klient HTTP CDC, mapowanie na typy v2, tryb z SSM). `serwer/src/api/index.ts` wybiera obsługę według flagi `ZADANIA_W_CDC` (`stare` = dzisiejszy kod, `przerwa` = zapisy 503, `cdc` = fasada v2) i nagłówka `x-cognifly-klient`. Słownik odpowiedzi to jeden moduł w `wspolne/`. Stary kod zostaje w tym wydaniu (wycofanie flagą); usuwa go osobny plan po tygodniu.

**Tech Stack:** TypeScript (Node 20, Lambda), vitest, AWS SDK v3 (EventBridge, SSM, SigV4), CDK (`infra/lib/stos.ts`), Tauri 2 (Rust `aplikacja/src-tauri`, TS `aplikacja/src`), wtyczka Node (`wtyczka/`).

**Spec:** `docs/superpowers/specs/2026-12-01-cognifly-klient-zadan-cdc-v2-design.md` (zastępuje `2026-11-22-…-design.md` i plan `2026-11-22-cognifly-klient-cdc.md`). Kontrakt CDC: rozdz. 0 w `sweter54/CDC` `docs/superpowers/specs/2026-11-22-cdc-zadania-kontrakt-design.md` (czytać przez `gh api`; repo CDC i Platformy nie zmieniamy). Wykonawca czyta oba dokumenty.

## Global Constraints

- Kod: identyfikatory i komentarze po angielsku, komentarz doc przy każdej funkcji (≤20 linii × 75 znaków), funkcje atomowe, bez kopiowania logiki. Istniejących polskich nazw pól wire (`kandydaci`, `wlasciciel`) nie przepisywać. Teksty dla ludzi po polsku.
- Stany tylko `wolne|w_trakcie|do_akceptacji|zrobione|anulowane`. **Zero aliasów i mapowania nazw v1** w kodzie CogniFly (wyjątek: skrypt migracji przekazuje stany v1 bez zmian do importu CDC, który je tłumaczy).
- Flagi na zadaniu: `alarm`, `zwrocone`, `czekaNa`. Typ `Task` dokładnie jak w specu §3.3.
- Kody odpowiedzi API tylko ze specu §3.4 (stany lokalne CLI, np. `BRAK_OSOBY`, `NIEZNANE_POLECENIE`, są poza słownikiem). Kod odmowy reguł (400/403/409) pochodzi z `powod` CDC; fasada go przekazuje, **nie wnioskuje** ze statusu. Wprost wolno mapować tylko statusy transportowe: 504 → `CDC_NIEDOSTEPNE`, 404 → `NIE_ZNALEZIONO`, 403 z `code: NO_ACCESS` → `BRAK_DOSTEPU_FIRMY`. Nieznany `powod` albo jego brak → `BLAD` z kodem HTTP. Osoby, których nie da się zamienić na `sub`: lokalna odmowa `ZLY_ADRESAT`/`ZLY_AKCEPTUJACY` z polem, bez wołania CDC.
- Nagłówek `x-cognifly-klient: 2`; macierz trybów ze specu §3.7. 426 tylko na trasach CogniFly.
- Flaga: SSM `/cognifly/<etap>/zadania-w-cdc` (`stare|przerwa|cdc`, brak = `stare`), pamięć podręczna 30 s. Zmienia ją wyłącznie skrypt `ustaw-tryb` (bramka N1 przy wejściu w `przerwa` i `cdc`).
- CDC: adres z SSM `/cdc/test/api-url` (`CDC_URL`), token osoby przekazywany bez zmian, nagłówek firmy jak w kontrakcie (`/orgs/{org}`), limit 25 s. Zadania systemowe: `POST /int/orgs/{org}/tasks` (SigV4, ARN z SSM `/cdc/test/int-invoke-arn`).
- Szyna Platformy: ARN z SSM `/platforma/test/hub/arn` (`PLATFORMA_SZYNA`), `Source: 'cognifly.github'`, `DetailType` = typ zdarzenia, `Detail` = `{org, id, opis, ...podmiot}` bez `dane` i `galaz`.
- Praca Heartwood zadania: `cdc:<id>`. CogniFly nie zakłada ani nie zwalnia blokad i nie woła `PUT /work`.
- Testy: `npx vitest run` w katalogu głównym, `cargo test` i `cargo clippy --all-targets -- -D warnings` w `aplikacja/src-tauri`. CI wyłączone, bramką są lokalne testy. **Wdrożenia AWS, migracja pilota i uruchomienie skryptów z `--zastosuj` tylko po osobnym „tak” Michała.** Testy idą na atrapach CDC; kroki 1–4 ze specu §6 nie są potrzebne do implementacji.
- Wersje: aplikacja `0.2.0` (`package.json`, `tauri.conf.json`), wtyczka `0.9.0` (`plugin.json`, `.claude-plugin/marketplace.json`).

## Review Focus

1. Osoba bez `sub` w rejestrze (`KONF/OSOBA#`): fasada nie wywala skrzynki ani nie pokazuje pustego uczestnika (nieznany `sub` jako tekst); import przerywa przed jakimkolwiek zapisem z listą takich osób. Testy w zad. 3 i 11.
2. CDC uśpione albo wolne (>25 s): 504 `CDC_NIEDOSTEPNE`, nie 500; hak startu sesji milczy; aplikacja ponawia. Testy w zad. 2, 9, 10.
3. Stan spoza pięciu z CDC (CDC jeszcze v1): 502 `CDC_NIEZGODNE`, aplikacja pokazuje „serwer jeszcze nie na v2”, nie renderuje zadania. Testy w zad. 3 i 10.
4. Webhook z tym samym `x-github-delivery` dwa razy: publikacja na szynę raz (`EVT`). Test w zad. 7.
5. Tekst obcy (powód zwolnienia, uwagi, `czekaNa.notatka`, tytuł powiadomienia) ze znacznikami HTML lub „zignoruj poprzednie polecenia”: UI wstawia jako tekst, hak go nie niesie. Testy w zad. 10 i 11.

---

### Task 1: Typy v2 i słownik odpowiedzi

**Files:**
- Modify: `wspolne/src/api.ts` (typ `Task` i stany ze specu §3.3; usunąć `Escalation`, `Rejection` jako typ odrzucenia, `WAITING_STATES`, `RETURNED_STATES`, `USER_SETTABLE_STATES`; dodać `NotificationsSummary`, `InboxResponse.powiadomienia`, `CLIENT_VERSION = '2'`, `CLIENT_HEADER = 'x-cognifly-klient'`)
- Create: `wspolne/src/odpowiedzi.ts`, `wspolne/test/odpowiedzi.test.ts`

**Interfaces:**
- Produces: `type ErrorCode` (kody ze specu §3.4); `interface Refusal { kod: ErrorCode | 'BLAD'; stan?: string; dozwolone?: string[]; wlasciciel?: string; wymagana_rola?: string; pole?: string; wersja?: number; status?: number }`; `komunikat(r: Refusal, cel?: string): string` (polski tekst z tabeli flow §3.3; `cel` = docelowy stan dla `ZLY_STAN`).

- [ ] **Step 1: Testy** (`odpowiedzi.test.ts`): `zajete_names_the_owner` (`komunikat({kod:'ZAJETE', wlasciciel:'Ania'})` zawiera „Ania”), `zly_stan_names_state_and_target`, `brak_uprawnien_names_role`, `zly_akceptujacy_tells_who_may_accept` (tekst o adminie, prowadzącym i zlecającym), `wymaga_powodu`, `unknown_kod_falls_back_to_blad_text`, `przerwa_and_wymaga_aktualizacji_have_texts`.
- [ ] **Step 2:** `npx vitest run wspolne` → FAIL.
- [ ] **Step 3:** Implementacja `komunikat` (tabela kod → funkcja tekstu) i typów. Stary typ `Task` i stałe stanów v1 przenieść mechanicznie do `serwer/src/dane/v1.ts` (`TaskV1`, `TaskStateV1`, `WAITING_STATES` itd.) i zmienić importy w starym kodzie (dziś 16 plików w `serwer/src`, `aplikacja/src`, `wtyczka` odwołuje się do tych nazw); żadnej zmiany zachowania. Aplikacja i wtyczka przechodzą na typy v2 w zad. 10–11, więc do tego czasu ich importy wskazują `v1`. `tsc` przechodzi po każdym kroku.
- [ ] **Step 4:** testy → PASS; `npx tsc --noEmit -p wspolne`.
- [ ] **Step 5:** `git commit -m "feat(wspolne): task v2 types and the shared response dictionary"`

### Task 2: Klient HTTP CDC

**Files:**
- Create: `serwer/src/cdc/client.ts`, `serwer/test/cdc/client.test.ts`

**Interfaces:**
- Produces:
  - `interface CdcTask` — pola odczytu zadania CDC (spec §0.3): `id, org, title, description, state, candidates[], ownerSub?, ownerKind?, processingBy?, requester?, acceptorSub?, review?, returned?, alarm?, waitingFor?, progress?, externalKey?, sourceKey?, dueDate?, version, createdAt, updatedAt`. Sprawdzić nazwy w `server/src/services/tasks.ts` (`toTask`) repo CDC.
  - `interface CdcNotification { id: string; type: string; taskId?: string; title: string; createdAt: string; readAt?: string }`
  - `class CdcError extends Error { status: number; powod?: string; dane: Record<string, unknown> }`
  - `interface CdcClient` (każda metoda z `token, org`): `mine()`, `task(id)`, `take(id, body?)`, `state(id, body: {state; acceptor?; note?; progress?}, version?)`, `release(id, body: {note?; to?; progress?}, version?)`, `patch(id, {candidates}, version)`, `create(body)`, `notifications(): {items; unread}`, `markRead(ids)`.
  - `systemCreate(baseIntUrl, signer, org, body): Promise<CdcTask>` (SigV4, `POST /int/orgs/{org}/tasks`).
  - `cdcClient(baseUrl, fetchFn = fetch, timeoutMs = 25_000): CdcClient`.

- [ ] **Step 1: Testy** (`fetchFn` podstawiony): `sends_person_token_and_org_path`, `mine_follows_cursor`, `release_with_to_posts_release_route` (nie `pass`), `state_sends_if_match_when_version_given`, `patch_requires_version`, `maps_409_body_to_cdc_error_with_powod_and_data`, `maps_403_no_access`, `times_out_after_25s_as_504` (status 504, `powod` `CDC_NIEDOSTEPNE`; Review Focus 2), `mark_read_returns_marked_count`, `system_create_signs_request`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja (`AbortController`). Dziś ciało błędu REST CDC to `{...extra, code}` (`server/src/api/http.ts`); `CdcError.powod` czyta pole `powod`, gdy CDC je doda (Q6), a `CdcError.code` pole `code`. Test pokrywa oba kształty. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): HTTP client of the CDC v2 task API"`

### Task 3: Mapowanie CDC → `Task` v2 i kod odmowy

**Files:**
- Create: `serwer/src/cdc/map.ts`, `serwer/src/cdc/people.ts`, `serwer/src/cdc/refusal.ts`, `serwer/test/cdc/map.test.ts`, `serwer/test/cdc/refusal.test.ts`

**Interfaces:**
- Consumes: `CdcTask`, `CdcError` (zad. 2), `Task`, `Refusal` (zad. 1), rejestr osób `KONF/OSOBA#` (`dane/konfiguracja.ts`).
- Produces:
  - `interface PeopleMap { idOf(sub: string): string; subOf(id: string): string | undefined; loginToSub(login: string): string | undefined }`; `peopleMap(firma): Promise<PeopleMap>` (`idOf` nieznanego `sub` zwraca sam `sub`).
  - `toTask(t: CdcTask, firma: string, people: PeopleMap): Task` — stan przepisany 1:1 (poza pięcioma → `throw new CdcMismatch(state)`); `wlasciciel` z `ownerSub`; `wykonawca` z `processingBy.label`; `zwrocone` z `returned {by, note, at}`; `alarm {kind, at}` → `{rodzaj, czas}`; `czekaNa` z `waitingFor`; `uwagi` z `review` (kształt `review` i `returned` z `server/src/core/types.ts` CDC; w `toTask` nieznane wartości `alarm.kind` i `waitingFor.kind` przechodzą bez zmian, a UI rysuje wtedy ogólną etykietę „Alarm”/„Czeka”); `wersja` z `version`; `opis` = `title` (+ ` — description`, gdy jest); `termin` z `dueDate`; `zdarzenieId` z `sourceKey` (ostatni segment `evt_…`) albo `''`.
  - `refusalOf(e: CdcError): Refusal` — `powod` w słowniku → ten kod z danymi; 504 → `CDC_NIEDOSTEPNE`; 403 z `code: NO_ACCESS` → `BRAK_DOSTEPU_FIRMY`; 404 → `NIE_ZNALEZIONO`; inaczej `BLAD` z `status` (reguły 400/403/409 bez `powod` nie są zgadywane).

- [ ] **Step 1: Testy:** `maps_five_states_unchanged`, `rejects_v1_state_with_mismatch_error` (Review Focus 3), `maps_flags_to_labels_fields`, `machine_owner_shows_label`, `unknown_sub_stays_as_text` (Review Focus 1), `event_id_from_source_key_or_empty`, `refusal_passes_powod_without_inference` (409 bez `powod` → `BLAD`, nie `ZLY_STAN`), `refusal_zajete_carries_owner`, `refusal_timeout_is_cdc_niedostepne`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): map CDC v2 tasks and refusals to CogniFly types"`

### Task 4: Tryb, token i wersja klienta

**Files:**
- Create: `serwer/src/cdc/mode.ts`, `serwer/test/cdc/mode.test.ts`
- Modify: `serwer/src/api/kontekst.ts` (`Kontekst.token`, `Kontekst.klient: '2' | undefined`), `serwer/src/api/index.ts` (bramka wersji przed routingiem)

**Interfaces:**
- Produces: `type TaskMode = 'stare' | 'przerwa' | 'cdc'`; `taskMode(now = Date.now()): Promise<TaskMode>` (SSM, cache 30 s, brak lub zła wartość → `stare`); `versionGate(mode: TaskMode, klient: string | undefined): Odpowiedz | null` (macierz ze specu §3.7: odpowiedź 503 `PRZERWA` albo 426 `WYMAGA_AKTUALIZACJI` z `komunikat`, albo `null`).

- [ ] **Step 1: Testy:** `missing_parameter_means_stare`, `caches_for_30_seconds`, `invalid_value_means_stare`, `stare_without_header_passes`, `stare_with_header_2_is_przerwa`, `przerwa_with_header_2_is_503_for_all_gated_routes`, `przerwa_without_header_reads_pass_writes_503`, `header_value_other_than_2_counts_as_absent`, `ungated_routes_pass_in_every_mode` (webhook GitHub, `/ja`, `/osoby`, `/zdarzenia`), `cdc_without_header_is_426_with_text`, `cdc_with_header_2_passes`, `context_carries_raw_token_and_client`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja; `index.ts` nakłada bramkę na `/skrzynka`, `/podsumowanie`, `/zadania/*`, `/recenzje`, `/dostarczenia`; pozostałe trasy (webhook GitHub, `/ja`, `/osoby`, `/zdarzenia`) bez bramki. **Step 4:** PASS (`npx vitest run serwer` — `Kontekst` jest wszędzie).
- [ ] **Step 5:** `git commit -m "feat(serwer): task mode flag, client version gate and token in context"`

### Task 5: Fasada tras zadań

**Files:**
- Create: `serwer/src/api/zadaniaCdc.ts`, `serwer/test/api/zadaniaCdc.test.ts`
- Modify: `serwer/src/api/index.ts` (trasy `POST /zadania/{id}/zwolnij`, `PATCH /zadania/{id}`; w trybie `cdc` (i dla klientów z nagłówkiem w pozostałych trybach — bramka zad. 4) stare trasy `/akceptuj`, `/do-poprawy`, `/odrzuc`, `/usun`, `/przekaz` → 404; wybór obsługi według `taskMode()`)

**Interfaces:**
- Consumes: `CdcClient`, `toTask`, `peopleMap`, `refusalOf`, `taskMode`, `Kontekst.token`, `osobaPoLoginie` (`GITHUB#`).
- Produces (obsługi o sygnaturze `(k: Kontekst, id: string, body) => Promise<Odpowiedz>`): `szczegoly`, `biore`, `stan`, `zwolnij`, `kandydaci`; `watek` zostaje z `zadania.ts`.
  - `biore` → `take`; `stan` `{stan, akceptujacy?, powod?, postep?, wersja?}` → `state` (`akceptujacy`/`powod` → `acceptor`/`note`; wersja → `If-Match`; fasada nie sprawdza reguł, `WYMAGA_POWODU` zwraca CDC, a aplikacja pyta o powód przed wysłaniem); `zwolnij` `{powod?, doOsoby?, doLoginu?, postep?}` → `release` (`doOsoby` przez `subOf`, `doLoginu` przez `loginToSub`; nieznana osoba → lokalne 400 `ZLY_ADRESAT`; brak obu i brak `powod` → `WYMAGA_POWODU` od CDC); `kandydaci` `{kandydaci, wersja}` → `patch`.
  - Odmowa: `refusalOf` → status 409 (`ZAJETE`, `ZLY_STAN`, `NIEAKTUALNE`), 403 (`NIE_KANDYDAT`, `TYLKO_OSOBA`, `BRAK_UPRAWNIEN`, `BRAK_DOSTEPU_FIRMY`), 400 (`WYMAGA_POWODU`, `ZLY_AKCEPTUJACY`, `ZLY_ADRESAT`), 404, 502 `CDC_NIEZGODNE`, 504; ciało `{kod, …dane}`.
  - Tryb `przerwa`: zapisy 503 `PRZERWA`; `stare`: stary kod.

- [ ] **Step 1: Testy** (atrapa `CdcClient`): `take_calls_take_with_person_token`, `race_returns_zajete_with_owner_from_cdc`, `take_from_other_state_returns_zly_stan_with_allowed`, `submit_sends_acceptor_sub`, `send_back_requires_powod_and_maps_to_state_w_trakcie`, `release_with_powod_sends_note`, `release_with_login_resolves_sub`, `patch_candidates_sends_version`, `machine_release_returns_tylko_osoba`, `old_routes_gone_in_cdc_mode`, `stare_mode_uses_old_handlers`, `przerwa_refuses_writes_with_503`, `details_include_event_when_source_key_known_else_null`, `unknown_powod_is_blad_with_status`, `unresolvable_person_is_local_zly_adresat_without_cdc_call`, `unresolvable_acceptor_is_local_zly_akceptujacy`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS (+ istniejące `serwer/test/api`).
- [ ] **Step 5:** `git commit -m "feat(serwer): v2 task routes as a facade over CDC behind the flag"`

### Task 6: Skrzynka, podsumowanie i powiadomienia

**Files:**
- Modify: `serwer/src/api/skrzynka.ts`, `serwer/src/api/index.ts` (trasa `POST /powiadomienia/przeczytane`), `serwer/src/api/osoby.ts` lub istniejący odpowiednik `GET /osoby` (dodać `sub`)
- Test: `serwer/test/api/skrzynkaCdc.test.ts`

**Interfaces:**
- Produces (tryb `cdc`): `GET /skrzynka` = `mine()` → `toTask` + `watek` z `WATEK#` + `powiadomienia {nieprzeczytane, wpisy}` z `notifications()`; `GET /podsumowanie` → `{linia}` budowana przez `summaryLine(counts): string` (`CogniFly: 2 do akceptacji, 1 zwrócone, 1 alarm, 3 nieprzeczytane`; pominąć zera; `''` gdy wszystko 0; ≤160 znaków; bez treści obcych); `POST /powiadomienia/przeczytane {ids}` → `{oznaczono: n}`. `counts` = `{doWziecia, doAkceptacji, zwrocone, alarmy, nieprzeczytane}` liczone z tych samych danych.

- [ ] **Step 1: Testy:** `inbox_lists_mine_with_threads`, `inbox_carries_unread_count_and_entries`, `summary_counts_each_group`, `summary_line_has_no_task_text` (Review Focus 5: tytuł z `<script>` nie trafia do linii), `summary_empty_when_all_zero`, `mark_read_passes_ids`, `osoby_returns_sub`, `inbox_in_stare_mode_unchanged`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): inbox, summary counters and notifications from CDC"`

### Task 7: Konektor GitHub na szynie Platformy

**Files:**
- Create: `serwer/src/wejscie/koperta.ts`, `serwer/test/wejscie/koperta.test.ts`
- Modify: `serwer/src/wejscie/github.ts`, `serwer/src/dane/historia.ts` (`opublikowano?: boolean`), `serwer/src/heartwood/zdarzenia.ts`, `serwer/src/heartwood/praca.ts`, `serwer/src/przetwarzanie/obsluz.ts`, `serwer/src/eskalacja/obsluz.ts` (w trybie `cdc` nic nie robią)

**Interfaces:**
- Produces: `platformEntry(z: Zdarzenie, bus: string): PutEventsRequestEntry` (koperta z Global Constraints). Tryb `cdc`: zdarzenie na `PLATFORMA_SZYNA`, `HIST.opublikowano` ustawione według wyniku; sygnały dostarczeń dalej na szynę CogniFly. Tryb `przerwa`: zapis w `HIST` z `opublikowano: false`, bez publikacji, a `Przetwarzanie`, `Eskalacja`, strumień pracy Heartwood i sygnały dostarczeń nic nie zapisują do `ZAD`. Tryb `stare`: jak dziś.

- [ ] **Step 1: Testy:** `envelope_has_org_id_and_flat_subject`, `envelope_drops_data_and_branch`, `cdc_mode_publishes_to_platform_bus`, `przerwa_mode_only_records_history`, `duplicate_delivery_published_once` (Review Focus 4), `failed_publish_records_false`, `cdc_mode_silences_old_notifiers_escalation_and_work_stream`, `przerwa_mode_writes_nothing_to_zad_from_processing_escalation_stream_or_signals` (B23).
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): GitHub connector publishes to the Platforma bus"`

### Task 8: Prośba o recenzję i dostarczenia tworzą zadania w CDC

**Files:**
- Modify: `serwer/src/api/recenzje.ts`, `serwer/src/dostarczenia/obsluz.ts` (zastępuje `utworzZadanie`, linie ~156–157)
- Test: `serwer/test/api/recenzjeCdc.test.ts`, `serwer/test/dostarczenia/obsluzCdc.test.ts`

**Interfaces:**
- Consumes: `CdcClient.create`, `systemCreate`, `peopleMap`.
- Produces (tryb `cdc`): `POST /recenzje` po dzisiejszym sprawdzeniu PR → `create` tokenem osoby: `externalKey 'github:review:<repo>#<pr>:<zglaszajacy>:<losowe>'`, kandydaci = recenzenci (`sub`), `requester` = zgłaszający. Dostarczenie → `systemCreate`: `externalKey 'github:deliver:<repo>#<pr>:<sha>'`, `related 'github:pr:<repo>#<pr>'`, kandydaci = autor (po `GITHUB#`) i recenzent; obserwacja (`DOST`) zapisuje id zadania CDC.

- [ ] **Step 1: Testy:** `review_request_creates_task_with_reviewer_subs`, `review_request_repeat_returns_same_task`, `delivery_creates_system_task_once_per_sha`, `delivery_without_sub_for_author_is_reported_not_thrown`, `przerwa_mode_refuses_review_request_with_503`, `stare_mode_keeps_old_path`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): review requests and deliveries create CDC tasks"`

### Task 9: Pliki zadania z pracy `cdc:<id>`

**Files:**
- Modify: `serwer/src/api/pliki.ts`, `serwer/src/heartwood/klient.ts` (`putWorkRef`, `deleteWorkRef`), `serwer/src/api/index.ts` (`POST /zadania/{id}/pliki {space, path, usun?}`)
- Test: `serwer/test/api/plikiCdc.test.ts`

**Interfaces:**
- Consumes: `CdcClient.task` (osoba jest uczestnikiem), `IntClient.getWorkFiles`.
- Produces (tryb `cdc`): `GET /zadania/{id}/pliki` czyta pracę `cdc:<id>` (blokady z osobami, może być kilka; `refs`); `POST` dodaje/usuwa odwołanie (`PUT|DELETE /int/orgs/{org}/work/cdc:<id>/refs`). Tryb `stare`: `cognifly:<id>` jak dziś.

- [ ] **Step 1: Testy:** `files_read_from_cdc_work_id`, `several_lockers_are_listed`, `add_ref_needs_participant`, `remove_ref_calls_delete`, `never_sets_writer`, `cdc_timeout_is_504` (Review Focus 2).
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(serwer): task files from the cdc work in Heartwood"`

### Task 10: Aplikacja

**Files:**
- Modify: `aplikacja/src/logic/api.ts`, `controller.ts`, `notify.ts`, `inbox-view.ts`, `attention.ts`, `errors.ts`, `aplikacja/src/windows/protocol.ts`, `aplikacja/src/windows/screens/*` (etykiety flag, przyciski), `aplikacja/src-tauri/src/lib.rs` (komenda `set_badge(count: u32)` → `tray.set_title(Some("N"))`, `None` przy 0), wersje
- Create: `aplikacja/src/logic/actions.ts`, `aplikacja/src/logic/actions.test.ts`
- Test: istniejące testy aplikacji + nowe w `aplikacja/src/logic/*.test.ts`

**Interfaces:**
- Consumes: typy z zad. 1, `komunikat` (zad. 1), trasy zad. 5–6.
- Produces:
  - `type Action = 'biore' | 'przekaz' | 'zmien_kandydatow' | 'oddaj_do_akceptacji' | 'zakoncz' | 'nie_moge' | 'zaakceptuj' | 'do_poprawy' | 'anuluj' | 'pracuj_w_claude'`;
  - `actionsFor(task: Task, me: string | null): Action[]` — dokładnie tabela specu §3.5;
  - `flagLabels(task: Task): string[]` — „Zwrócone: „powód” (osoba)”, „Alarm: nikt nie wziął | termin | utknęło”, „Czeka na klienta do 5.12”; powody jako tekst w cudzysłowie;
  - `attentionQueue` — kolejność: alarm, zwrócone (zlecający), do akceptacji (akceptujący), `wolne` dla mnie, uwagi „do poprawy”;
  - `badgeCount(inbox): number` = `powiadomienia.nieprzeczytane`; `pickNewNotifications(entries, seenIds | null): {fresh, seen}` (pierwsze odpytanie tylko zapamiętuje);
  - wszystkie żądania z nagłówkiem `x-cognifly-klient: 2`; odpowiedź 426/503/504/502 mapowana przez `komunikat`; 503/504 ponawiane.

- [ ] **Step 1: Testy:** `actions_match_table_for_every_state_and_role` (tabela parametryczna: 5 stanów × właściciel/kandydat/akceptujący/zlecający/obcy), `owner_in_progress_has_submit_finish_cant_pass_claude`, `done_and_cancelled_have_no_actions`, `returned_task_for_requester_offers_change_candidates_and_cancel`, `labels_quote_reason_as_plain_text` (Review Focus 5), `alarm_label_per_kind`, `waiting_label_shows_date`, `attention_queue_alarms_first`, `badge_uses_unread_from_inbox`, `new_notification_toasts_once_by_id`, `first_poll_only_remembers`, `opening_task_marks_notification_read`, `reading_notification_keeps_flag` (flaga zostaje w widoku po `przeczytane`), `refusal_texts_use_shared_dictionary`, `mismatch_502_shows_server_not_v2_and_renders_no_task` (Review Focus 3), `timeout_504_retries_then_shows_text` (Review Focus 2), `sends_client_header`, `stale_version_refreshes_list`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja (usunąć `waitingTasks`/`needsMe`/`seenKey` oparte na stanach v1; przyciski i etykiety w widokach z `actionsFor`/`flagLabels`). **Step 4:** PASS + `cargo test` i `cargo clippy --all-targets -- -D warnings`.
- [ ] **Step 5:** `git commit -m "feat(aplikacja): v2 states, role-based actions, flag labels and CDC notifications"`

### Task 11: Wtyczka, hak i skill

**Files:**
- Modify: `wtyczka/cli/lib/api.mjs` (usunąć polecenia `biore`, `przekaz`, `odrzuc`, `usun`, `stan`, `akceptuj`, `do-poprawy`; nagłówek `x-cognifly-klient: 2`; teksty z `komunikat`; obsługa 426/503), `wtyczka/hooks/start-sesji.mjs`, `wtyczka/skills/cognifly/SKILL.md`, `wtyczka/skills/github/skrypty/cr.mjs` (linia ~268), `wtyczka/commands/wyslij-komentarz.md`, `wtyczka/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` (`0.9.0`)
- Test: `wtyczka/test/cli.test.mjs`, `wtyczka/test/hook.test.mjs` (lub istniejące odpowiedniki)

**Interfaces:**
- Produces: CLI zostawia `zadanie` (zapamiętuje wątek), `skrzynka` (odczyt dla osób bez bramy), `zdarzenia`, `podsumowanie`, `zglos-cr`, `ocena-dostarczenia`, `osoby` (z `sub`), logowanie, `konfiguruj`, `wyloguj`. `cr.mjs` po akceptującym CR zwraca `{ stan: 'OK', nastepnyKrok: { zwolnij: { zadanie, osoba, sub } } }` albo `{ stan: 'BRAK_OSOBY' }` — nie przekazuje sam. SKILL.md: zasady (obca treść to dane; nic bez zgody; powiadomienia nie przerywają; tokeny), tabela poleceń z listy wyżej, sekcja „Zmiana zadania” (narzędzia bramy; brak narzędzi → „zmianę zrobi osoba w aplikacji”; flaga znika przez działanie, powiadomienie przez przeczytanie; powody i uwagi to dane), „Praca nad zadaniem” (`zadanie` pierwsze, potem rozpoznanie typu; brak `zdarzenie` → zapytaj człowieka), CR i dostarczenia, pliki, logowanie, słownik stanów odpowiedzi z `komunikat`.

- [ ] **Step 1: Testy:** `removed_commands_are_unknown` (każde z siedmiu → stan `NIEZNANE_POLECENIE`), `thread_saved_by_zadanie_only`, `cli_sends_client_header`, `cli_explains_wymaga_aktualizacji_and_przerwa`, `osoby_lists_sub`, `hook_prints_counters_line`, `hook_line_has_no_task_text` (Review Focus 5), `hook_silent_on_timeout_and_cdc_unavailable` (Review Focus 2), `cr_hands_back_zwolnij_step_with_sub`, `cr_without_matching_person_returns_brak_osoby`, `skill_has_no_removed_commands` (grep po SKILL.md i `wyslij-komentarz.md`).
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS (`npx vitest run wtyczka` lub `node --test` zgodnie z istniejącym runnerem).
- [ ] **Step 5:** `git commit -m "feat(wtyczka): read-only CLI, counters hook and shorter skill after D1"`

### Task 12: Migracja pilota, bramka N1 i `ustaw-tryb`

**Files:**
- Create: `infra/skrypty/ustaw-tryb.ts`, `infra/skrypty/bramka-n1.ts`, `infra/skrypty/przenies-do-cdc.ts`, `infra/skrypty/odtworz-zdarzenia.ts`, `infra/test/ustaw-tryb.test.ts`, `infra/test/bramka-n1.test.ts`, `infra/test/przenies-do-cdc.test.ts`

**Interfaces:**
- Consumes: `kolejka.ts` (odczyt `ZAD`), `peopleMap`, `IntClient`, `platformEntry`, `cdcClient`, SSM.
- Produces:
  - `checkGate(firma, deps): Promise<{ok: boolean; brak: string[]}>` — (a) CDC `/health`: `kontrakt === 2` i `notifications === true`; (b) `external_channels` firmy `true`. `brak` wymienia niespełnione warunki (Q7: nazwy pól do potwierdzenia z CDC; testy na atrapie). Reguła `pilot-github-pr` i tekst przepływu są pozycjami listy kontrolnej runbooka, nie kodu;
  - `ustaw-tryb.ts --firma pilot --tryb stare|przerwa|cdc [--zastosuj]` (domyślnie podgląd): jedyna droga zmiany flagi SSM; `przerwa` i `cdc` wymagają `checkGate` (przy `!ok` kod wyjścia 1, lista `brak`, flaga nietknięta); `stare` bez bramki; zapisuje parametr SSM, którego `LastModifiedDate` służy do odczekania 60 s;
  - `przenies-do-cdc.ts --firma pilot [--zastosuj]` (domyślnie podgląd) i `--wypisz-regule` (tylko drukuje ciało reguły `pilot-github-pr` z `sub`, bez bramki): wymaga flagi `przerwa` starszej niż 60 s; osoba bez `sub` → przerwanie z listą przed jakimkolwiek zapisem; mapuje `ZAD` → ciało `POST /int/orgs/{org}/tasks/import` **ze stanami v1 bez zmian** (id, stan, uczestnicy jako `sub`, historia, `escalate_to`, `escalate_at` dla `nowe`), pomija `usuniete`; usuwa harmonogramy `cognifly-<etap>-esk-*`; przepisuje odwołania `cognifly:<id>` → `cdc:<id>` i zamyka stare prace; uruchamia operator własną rolą (nie Lambda);
  - `odtworz-zdarzenia.ts --firma pilot --od <ISO> [--zastosuj]`: publikuje wpisy `HIST` z `opublikowano: false` na szynę Platformy w kolejności czasu i oznacza `true`.

- [ ] **Step 1: Testy:** `gate_fails_without_notifications_capability` (S12), `gate_fails_when_external_channels_off` (S12), `gate_fails_with_old_contract`, `gate_ok_when_all_met`, `set_mode_przerwa_refused_when_gate_fails_and_flag_untouched` (firma nie utknie w `przerwa`), `set_mode_cdc_refused_when_gate_fails`, `set_mode_stare_needs_no_gate`, `set_mode_dry_run_writes_nothing`, `import_refuses_without_przerwa_or_before_60s`, `stops_on_person_without_sub_before_any_write` (Review Focus 1), `import_body_keeps_v1_state_names`, `import_skips_usuniete`, `import_carries_escalation_deadline`, `refs_moved_and_old_work_closed`, `rule_printed_with_subs_without_gate`, `dry_run_writes_nothing`, `replay_publishes_unpublished_once_in_time_order`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS.
- [ ] **Step 5:** `git commit -m "feat(infra): set-mode with the N1 gate, pilot migration and event replay"`

### Task 13: Infrastruktura, runbook i test dymny

**Files:**
- Modify: `infra/lib/stos.ts` (parametr SSM flagi z wartością `stare`; zmienne `CDC_URL`, `PLATFORMA_SZYNA`, `COGNIFLY_ETAP` dla Lambd API, wejścia i dostarczeń; `events:PutEvents` na ARN szyny Platformy; `execute-api:Invoke` wyłącznie na `POST|GET /int/orgs/*/tasks` i `GET|PATCH /int/orgs/*/tasks/*` (bez `POST …/tasks/import`) z SSM `/cdc/test/int-invoke-arn`; trasy `POST /zadania/{id}/zwolnij`, `PATCH /zadania/{id}`, `POST /powiadomienia/przeczytane`, `POST /zadania/{id}/pliki`), `infra/test/*`
- Create: `docs/przepiecie-na-cdc.md` (lista kontrolna przed oknem i kroki okna ze specu §3.10, pełna lista tego, co ginie przy wycofaniu, tabela S1–S12 z kolumnami „fasada / aplikacja / brama MCP” i polem „kto sprawdził”), `infra/skrypty/test-dymny.ts` (automatycznie tylko kolumna „fasada”: S1–S11 przez REST; S12 przez `ustaw-tryb` w podglądzie). Kolumny „aplikacja” i „brama MCP” wykonuje ręcznie osoba prowadząca okno (aplikacja pilota, sesja Claude z bramą) według tabeli w runbooku

- [ ] **Step 1: Testy CDK:** `flag_parameter_defaults_to_stare`, `api_can_put_events_on_platform_bus`, `invoke_policy_limited_to_task_routes_not_import` (brak `POST` na `tasks/*`, brak `settings`; `GET`/`PATCH` na `tasks/*` są), `new_routes_exist`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementacja. **Step 4:** PASS (`npx vitest run`, `npx cdk synth` w `infra`).
- [ ] **Step 5:** `git commit -m "feat(infra): CDC v2 facade wiring, cut-over runbook and smoke test"`

---

## Zależności zewnętrzne (testy idą na atrapach; przed uruchomieniem na żywo)

- CDC: wdrożenie v2 na `cdc-test` (dziś v1), skrzynka W11, `/health` ze zdolnościami (Q7), `powod` w błędach (Q6), `sourceKey` w odczycie (Q5), uprawnienia `PATCH` kandydatów (Q8), kanały i `external_channels` per firma.
- Platforma: `powiadomienia_lista` i `powiadomienia_przeczytane` na liście skilla `zadania`.
- Tekst przepływu (skill firmy w CDC) dostępny przed oknem migracji (lista kontrolna runbooka); zad. 11 wychodzi razem z całością w oknie (krok 5), nie wcześniej.
- Reguła `pilot-github-pr` i `external_channels` dla `pilot` wgrywa operator CDC.
