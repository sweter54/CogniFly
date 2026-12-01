/**
 * Smoke test of the CDC cut-over (spec 3.10 step 8), the "klient CDC" column.
 *
 * It automates ONLY what the CDC client can check: S1-S11 through
 * `cdcClient` (`@cognifly/wspolne/cdc`), S12 through the N1 gate in its
 * read-only form (`checkGate`; nothing is written, the flag is not touched),
 * S13 and S14 only the CDC part (private context readable by its owner, a
 * second person gets 404). The app column and the MCP gate column are done
 * by hand by the person running the window (see `docs/przepiecie-na-cdc.md`).
 *
 * DRY RUN BY DEFAULT: without `--wykonaj` it makes NO call (not even to a
 * fake) and prints the plan. With `--wykonaj` it creates a few tasks
 * titled `[dymny <run>] ...` in the company and cancels them at the end.
 *
 * Tokens and addresses come from the environment, never from code:
 *   CDC_URL (or --cdc-url)            public CDC address (`/ja` gives the same)
 *   CDC_INT_URL (or --cdc-int-url)    `/int` address (gate, S12); the `/int` routes are
 *                                     on the same HTTP API, so it defaults to CDC_URL
 *   CDC_TOKEN_A, CDC_SUB_A            person A: token and `sub`
 *   CDC_TOKEN_B, CDC_SUB_B            person B: token and `sub`
 *   CDC_TOKEN_MASZYNA                 machine token (S10; without it S10 is skipped)
 *   COGNIFLY_API_URL (or --api-url)   CogniFly API (S11; without it S11 is skipped)
 *
 *   --firma <id>           company id (required)
 *   --etap <e>             stage; only `test` exists (default `COGNIFLY_ETAP` or `test`)
 *   --s7-zadanie <id>      task left by an earlier run's S7, at least 10
 *                          minutes old: S7 checks its alarm and S9 removes it
 *   --region <r>           SigV4 region of the gate (default eu-central-1)
 *   --wykonaj              really call CDC
 *
 * Run: npx tsx infra/skrypty/test-dymny.ts --firma pilot [--wykonaj]
 */
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { CdcError, CDC_TIMEOUT_MS, cdcClient, refusalOf, type CdcClient } from '@cognifly/wspolne/cdc';
import type { Task, TaskState } from '@cognifly/wspolne/api';
import { checkGate, gateDeps, type GateResult } from './bramka-n1.js';
import { knownStage } from './etap.js';

/** Who a call is made as. */
export type Who = 'A' | 'B' | 'maszyna';

/** Parsed command line and environment. */
export interface SmokeOptions {
  firma: string; etap: string; apply: boolean; cdcUrl: string; cdcIntUrl: string; apiUrl: string; region: string;
  /** Task of an earlier S7 (alarm already due), or ''. */
  s7Task: string;
  tokens: Record<Who, string>;
  subA: string; subB: string;
}

/** What the script needs from the outside (all injectable for tests). */
export interface SmokeDeps {
  /** CDC client of one company acting as the given person or machine. */
  client(who: Who): CdcClient;
  /** The N1 gate of the company (read only). */
  gate(firma: string): Promise<GateResult>;
  /** `GET {CogniFly API}{path}` with person A's token: status and parsed body. */
  legacyCall(path: string): Promise<{ status: number; body: unknown }>;
}

/** Outcome of one scenario: `czeka` needs time, `reczne` has no automated part. */
export type Status = 'ok' | 'blad' | 'pominiety' | 'czeka' | 'reczne';

/** Result line of one scenario. */
export interface SmokeResult { id: string; status: Status; detail: string }

/** A step that does not hold: its message is the scenario's failure text. */
class Failed extends Error {}

/** Context shared by the scenarios of one run. */
interface Ctx {
  o: SmokeOptions; deps: SmokeDeps; run: string;
  /** Tasks to cancel at the end, with the person who can do it. */
  made: Array<{ id: string; who: Who }>;
}

/** One scenario: what the script does and what stays manual. */
interface Scenario {
  id: string;
  title: string;
  /** What this script checks (plan text). */
  auto: string;
  /** What the person running the window checks by hand. */
  manual: string;
  run(c: Ctx): Promise<{ status: Status; detail: string }>;
}

const ok = (detail: string) => ({ status: 'ok' as const, detail });
const skip = (detail: string) => ({ status: 'pominiety' as const, detail });

/**
 * Parses the command line and the environment.
 *
 * Call: `readSmokeOptions(process.argv.slice(2), process.env)`.
 * Expects: `--firma`. Tokens and `sub`s are required only with `--wykonaj`.
 * Output: the options; throws a Polish error for a missing value.
 */
export function readSmokeOptions(argv: string[], env: NodeJS.ProcessEnv): SmokeOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      firma: { type: 'string' }, etap: { type: 'string' }, 'cdc-url': { type: 'string' }, 'cdc-int-url': { type: 'string' }, 'api-url': { type: 'string' },
      's7-zadanie': { type: 'string' }, region: { type: 'string' }, wykonaj: { type: 'boolean', default: false },
    },
  });
  if (!values.firma) throw new Error('Brak wartości --firma.');
  const o: SmokeOptions = {
    firma: values.firma, etap: knownStage(values.etap ?? env.COGNIFLY_ETAP ?? 'test'), apply: values.wykonaj === true,
    cdcUrl: values['cdc-url'] ?? env.CDC_URL ?? '', cdcIntUrl: values['cdc-int-url'] ?? env.CDC_INT_URL ?? values['cdc-url'] ?? env.CDC_URL ?? '',
    apiUrl: values['api-url'] ?? env.COGNIFLY_API_URL ?? '', region: values.region ?? env.AWS_REGION ?? 'eu-central-1',
    s7Task: values['s7-zadanie'] ?? '',
    tokens: { A: env.CDC_TOKEN_A ?? '', B: env.CDC_TOKEN_B ?? '', maszyna: env.CDC_TOKEN_MASZYNA ?? '' },
    subA: env.CDC_SUB_A ?? '', subB: env.CDC_SUB_B ?? '',
  };
  if (o.cdcUrl !== '' && !o.cdcUrl.startsWith('https://')) throw new Error('Adres CDC musi być https (--cdc-url albo CDC_URL).');
  if (o.apply) {
    const missing = [
      ['CDC_URL', o.cdcUrl], ['CDC_TOKEN_A', o.tokens.A], ['CDC_TOKEN_B', o.tokens.B], ['CDC_SUB_A', o.subA], ['CDC_SUB_B', o.subB],
    ].filter(([, v]) => v === '').map(([k]) => k);
    if (missing.length > 0) throw new Error(`--wykonaj wymaga zmiennych środowiska lub opcji: ${missing.join(', ')}.`);
  }
  return o;
}

/**
 * Fails the scenario unless a condition holds.
 *
 * Call: `must(task.state === 'wolne', 'zadanie nie jest wolne')`.
 * Throws: `Failed` with the text.
 */
function must(condition: boolean, text: string): asserts condition {
  if (!condition) throw new Failed(text);
}

/**
 * Checks a task's state.
 *
 * Call: `mustState(task, 'wolne', 'po zwolnieniu')`.
 * Throws: `Failed` naming the actual state.
 */
function mustState(t: Task, state: TaskState, when: string): void {
  must(t.state === state, `${when}: oczekiwano stanu ${state}, jest ${t.state}`);
}

/**
 * Creates a smoke-test task and remembers it for the cleanup.
 *
 * Call: `await fresh(c, 'B', 'S5', [c.o.subA])`.
 * Output: the new task (requester = the caller, idempotent per run and label).
 */
async function fresh(c: Ctx, who: Who, label: string, candidates: string[], keep = false): Promise<Task> {
  const t = await c.deps.client(who).create({
    title: `[dymny ${c.run}] ${label}`, description: 'Zadanie testu dymnego CogniFly; wolno anulować.',
    candidates, externalKey: `dymny-${c.run}-${label}`,
  });
  if (!keep) c.made.push({ id: t.id, who });
  return t;
}

/**
 * Lists a person's unread notifications about one task.
 *
 * Call: `await notificationsAbout(client, id)`.
 * Output: the notification ids about the task (unread page).
 */
async function notificationsAbout(client: CdcClient, taskId: string): Promise<string[]> {
  return (await client.notifications()).items.filter((n) => n.taskId === taskId).map((n) => n.id);
}

/**
 * Cancels the smoke-test tasks, best effort.
 *
 * Call: `await cleanup(c)`.
 * Output: how many CDC refused to cancel (e.g. already `zrobione`); never throws.
 */
async function cleanup(c: Ctx): Promise<number> {
  let refused = 0;
  for (const { id, who } of c.made) {
    try {
      await c.deps.client(who).state(id, { state: 'anulowane', note: 'sprzątanie testu dymnego' });
    } catch { refused++; }
  }
  return refused;
}

/** S2: two people take at once; the first wins, the second gets `ZAJETE` with the owner. */
async function s2(c: Ctx) {
  const t = await fresh(c, 'A', 'S2', [c.o.subA, c.o.subB]);
  const r = await Promise.allSettled([c.deps.client('A').take(t.id), c.deps.client('B').take(t.id)]);
  const won = r.filter((x) => x.status === 'fulfilled');
  const lost = r.filter((x): x is PromiseRejectedResult => x.status === 'rejected');
  must(won.length === 1 && lost.length === 1, `oczekiwano jednego zwycięzcy, jest ${won.length}`);
  const e = lost[0]!.reason;
  must(e instanceof CdcError, 'przegrany nie dostał odmowy CDC');
  const ref = refusalOf(e);
  must(ref.kod === 'ZAJETE' && ref.wlasciciel !== undefined, `przegrany: oczekiwano ZAJETE z właścicielem, jest ${ref.kod}`);
  return ok(`wygrał jeden, drugi dostał ZAJETE (właściciel: ${ref.wlasciciel})`);
}

/** S3: to acceptance; the acceptor is notified, sends back with a note, the owner sees it; then accepts. */
async function s3(c: Ctx) {
  const [a, b] = [c.deps.client('A'), c.deps.client('B')];
  const t = await fresh(c, 'A', 'S3', [c.o.subA]);
  await a.take(t.id);
  mustState(await a.state(t.id, { state: 'do_akceptacji', acceptor: c.o.subB }), 'do_akceptacji', 'po oddaniu');
  must((await a.task(t.id)).acceptorSub === c.o.subB, 'akceptujący nie jest zapisany na zadaniu');
  must((await notificationsAbout(b, t.id)).length > 0, 'akceptujący nie dostał powiadomienia w skrzynce');
  mustState(await b.state(t.id, { state: 'w_trakcie', note: 'Do poprawy (test dymny)' }), 'w_trakcie', 'po odesłaniu z uwagami');
  must((await a.task(t.id)).review?.note?.includes('Do poprawy') === true, 'właściciel nie widzi uwag akceptującego');
  await a.state(t.id, { state: 'do_akceptacji', acceptor: c.o.subB });
  mustState(await b.state(t.id, { state: 'zrobione' }), 'zrobione', 'po akceptacji');
  return ok('powiadomienie w skrzynce, uwagi widoczne dla właściciela, akceptacja daje zrobione (e-mail i Discord: ręcznie)');
}

/** S4: a person-owner closes the task alone. */
async function s4(c: Ctx) {
  const a = c.deps.client('A');
  const t = await fresh(c, 'A', 'S4', [c.o.subA]);
  await a.take(t.id);
  mustState(await a.state(t.id, { state: 'zrobione' }), 'zrobione', 'po zamknięciu bez akceptacji');
  return ok('zrobione bez akceptacji');
}

/** S5: release with a reason; the task is free and the requester sees "returned". */
async function s5(c: Ctx) {
  const t = await fresh(c, 'B', 'S5', [c.o.subA]);
  await c.deps.client('A').take(t.id);
  mustState(await c.deps.client('A').release(t.id, { note: 'powód testu dymnego' }), 'wolne', 'po zwolnieniu');
  const seen = await c.deps.client('B').task(t.id);
  must(seen.returned?.note?.includes('powód') === true, 'zlecający nie widzi flagi zwrócone z powodem');
  return ok('wolne, zlecający widzi „Zwrócone” z powodem');
}

/** S6: handover with `to`; free with the one candidate, no "returned", the new candidate is notified. */
async function s6(c: Ctx) {
  const t = await fresh(c, 'A', 'S6', [c.o.subA]);
  await c.deps.client('A').take(t.id);
  const after = await c.deps.client('A').release(t.id, { to: c.o.subB });
  mustState(after, 'wolne', 'po przekazaniu');
  must(after.candidates.length === 1 && after.candidates[0] === c.o.subB, 'kandydatem nie jest wyłącznie adresat przekazania');
  must(after.returned === undefined, 'przekazanie ustawiło flagę zwrócone');
  must((await notificationsAbout(c.deps.client('B'), t.id)).length > 0, 'nowy kandydat nie dostał powiadomienia');
  return ok('wolne z jednym kandydatem, bez „Zwrócone”, kandydat powiadomiony');
}

/** S7: a free task raises the alarm after 10 minutes (needs time: two runs). */
async function s7(c: Ctx) {
  if (c.o.s7Task === '') {
    const t = await fresh(c, 'A', 'S7', [c.o.subA, c.o.subB], true);
    return { status: 'czeka' as const, detail: `utworzono ${t.id}; po 10 minutach uruchom ponownie z --s7-zadanie ${t.id}` };
  }
  const t = await c.deps.client('A').task(c.o.s7Task);
  const alarm = t.alarm;
  must(alarm?.kind === 'nikt_nie_wzial', `zadanie ${t.id} nie ma alarmu nikt_nie_wzial (stan ${t.state}, alarm ${alarm?.kind ?? 'brak'})`);
  return ok(`alarm nikt_nie_wzial od ${alarm.at} (dotarcie e-maila lub Discorda: ręcznie)`);
}

/** S8: `czekaNa.until` is set only through the MCP gate; the client has no way to set it. */
function s8() {
  return Promise.resolve({ status: 'reczne' as const, detail: 'ustawienie czekaNa jest tylko w bramie MCP (D4); klient CDC tego nie ustawia' });
}

/** S9: the alarm goes away by a change of the task's state, not by reading the notification. */
async function s9(c: Ctx) {
  if (c.o.s7Task === '') return skip('wymaga zadania z alarmem z S7: uruchom S7 i po 10 minutach dodaj --s7-zadanie');
  const [a, b] = [c.deps.client('A'), c.deps.client('B')];
  const ids = await notificationsAbout(b, c.o.s7Task);
  if (ids.length > 0) await b.markRead(ids);
  must((await a.task(c.o.s7Task)).alarm !== undefined, 'przeczytanie powiadomienia zdjęło alarm (powinna zdjąć dopiero zmiana stanu)');
  const taken = await a.take(c.o.s7Task);
  must(taken.alarm === undefined, 'po wzięciu zadania alarm nie zniknął');
  c.made.push({ id: c.o.s7Task, who: 'A' });
  return ok('przeczytanie nie zdjęło alarmu, wzięcie zadania zdjęło');
}

/** S10: a machine may not release a task (`TYLKO_OSOBA`). */
async function s10(c: Ctx) {
  if (c.o.tokens.maszyna === '') return skip('brak CDC_TOKEN_MASZYNA');
  const t = await fresh(c, 'A', 'S10', [c.o.subA]);
  await c.deps.client('A').take(t.id);
  try {
    await c.deps.client('maszyna').release(t.id, { note: 'maszyna próbuje zwolnić' });
  } catch (e) {
    must(e instanceof CdcError && refusalOf(e).kod === 'TYLKO_OSOBA', `oczekiwano TYLKO_OSOBA, jest ${e instanceof CdcError ? refusalOf(e).kod : String(e)}`);
    return ok('maszyna dostała TYLKO_OSOBA');
  }
  throw new Failed('maszyna zwolniła zadanie');
}

/** S11: an old client on a retired CogniFly route gets 426 `WYMAGA_AKTUALIZACJI` (mode `cdc`). */
async function s11(c: Ctx) {
  if (c.o.apiUrl === '') return skip('brak COGNIFLY_API_URL (--api-url)');
  const { status, body } = await c.deps.legacyCall('/skrzynka');
  const kod = typeof body === 'object' && body !== null ? (body as { kod?: unknown }).kod : undefined;
  must(status === 426, `GET /skrzynka: oczekiwano 426, jest ${status} (firma nie w trybie cdc?)`);
  must(kod === 'WYMAGA_AKTUALIZACJI', `GET /skrzynka: oczekiwano kodu WYMAGA_AKTUALIZACJI, jest ${String(kod)}`);
  return ok('GET /skrzynka -> 426 WYMAGA_AKTUALIZACJI');
}

/** S12: the N1 gate answers (read only; the refusal logic is covered by the `ustaw-tryb` tests). */
async function s12(c: Ctx) {
  const g = await c.deps.gate(c.o.firma);
  must(g.ok, `bramka N1 niespełniona: ${g.brak.join('; ')}`);
  return ok(`bramka N1 spełniona${g.ostrzezenia.length > 0 ? ` (ostrzeżenia: ${g.ostrzezenia.join('; ')})` : ''}`);
}

/**
 * Stores a private context, reads it back as its owner and as another person.
 *
 * Call: `await contextRoundTrip(c, 'S13', 'package', 'tekst')`.
 * Output: a skip when CDC has no `me/context` routes (404/501), else ok;
 * the stored text is data and must come back unchanged to A only.
 */
async function contextRoundTrip(c: Ctx, label: string, slot: 'package' | 'snapshot', text: string) {
  const [a, b] = [c.deps.client('A'), c.deps.client('B')];
  const t = await fresh(c, 'A', label, [c.o.subA, c.o.subB]);
  try {
    await a.contextPut(t.id, slot, { tekst: text, maszyna: 'test-dymny' });
  } catch (e) {
    if (e instanceof CdcError && e.powod === 'BRAK_MAGAZYNU') return skip('odroczone: CDC nie ma tras me/context (404/501)');
    throw e;
  }
  try {
    const own = await a.contextGet(t.id, slot);
    must(own !== null && own.tekst === text, 'właściciel nie odczytał zapisanego tekstu');
    must((await a.contextList()).items.some((m) => m.zadanie === t.id && m.slot === slot), 'lista metadanych właściciela nie zawiera wpisu');
    must((await b.contextGet(t.id, slot)) === null, 'inna osoba odczytała cudzy kontekst (powinno być 404)');
    must(!(await b.contextList()).items.some((m) => m.zadanie === t.id), 'lista innej osoby zawiera cudzy wpis');
  } finally {
    await a.contextDelete(t.id, slot).catch(() => undefined);
  }
  return { id: t.id };
}

/** S13: results, history and the handover package readable by the owner; another person gets 404. */
async function s13(c: Ctx) {
  const a = c.deps.client('A');
  const done = await contextRoundTrip(c, 'S13', 'package', 'Pakiet testu dymnego: cel, co zrobione, następny krok.');
  if ('status' in done) return done;
  await a.addResult(done.id, { text: 'wynik testu dymnego' });
  must((await a.results(done.id)).length > 0, 'wyniki zadania nie są czytelne');
  must((await a.events(done.id)).length > 0, 'historia zadania jest pusta');
  return ok('wyniki, historia i pakiet czytelne dla właściciela, inna osoba dostaje 404 (sesja Claude na maszynie B: ręcznie)');
}

/** S14: an autosave snapshot (already masked text) is stored and read back as data, for its owner only. */
async function s14(c: Ctx) {
  const done = await contextRoundTrip(
    c, 'S14', 'snapshot', 'Autozapis 2026-12-01T10:00:00Z test-dymny\nPliki\nsrc/a.ts\nOstatnie tury\nUżytkownik: token=[ukryte]\nClaude: ok',
  );
  if ('status' in done) return done;
  return ok('autozapis odczytany jako dane, bez zmian, tylko przez właściciela (hook, maskowanie i wskaźnik: ręcznie)');
}

/** All scenarios in order, with the split between script and hand (the runbook table). */
export const SCENARIOS: readonly Scenario[] = [
  { id: 'S1', title: 'zadanie wolne dla kandydata', auto: 'B widzi wolne zadanie w mine()', manual: 'aplikacja: lista i licznik przy „C”; brama: co_czeka', run: async (c) => {
    const t = await fresh(c, 'A', 'S1', [c.o.subB]);
    const mine = await c.deps.client('B').mine();
    const seen = mine.find((x) => x.id === t.id);
    must(seen !== undefined, 'kandydat nie widzi zadania w mine()');
    mustState(seen, 'wolne', 'zadanie kandydata');
    return ok('kandydat widzi wolne zadanie');
  } },
  { id: 'S2', title: 'dwie osoby biorą naraz', auto: 'jeden zwycięzca, drugi ZAJETE z właścicielem', manual: 'aplikacja: komunikat; brama: zadania_wez', run: s2 },
  { id: 'S3', title: 'do_akceptacji', auto: 'powiadomienie w skrzynce, uwagi, akceptacja', manual: 'e-mail lub Discord faktycznie doszły; aplikacja: uwagi; brama: zadania_stan', run: s3 },
  { id: 'S4', title: 'właściciel-osoba zamyka sam', auto: 'zrobione bez akceptacji', manual: 'aplikacja: przycisk Zamknij', run: s4 },
  { id: 'S5', title: 'zwolnienie z powodem', auto: 'wolne, zlecający widzi flagę zwrócone z powodem', manual: 'aplikacja: „Zwrócone”; brama: zadania_zwolnij', run: s5 },
  { id: 'S6', title: 'przekazanie z to', auto: 'wolne z jednym kandydatem, bez zwróconego, powiadomienie', manual: 'aplikacja: nowy kandydat widzi zadanie', run: s6 },
  { id: 'S7', title: 'wolne przez 10 minut', auto: 'tworzy zadanie; po 10 minutach (--s7-zadanie) sprawdza alarm', manual: 'e-mail lub Discord z alarmem doszły do adresatów; flaga w aplikacji', run: s7 },
  { id: 'S8', title: 'czekaNa.until', auto: 'brak (klient nie ustawia czekaNa)', manual: 'brama: ustaw czekaNa z datą; przypomnienie w tym dniu', run: s8 },
  { id: 'S9', title: 'zdjęcie alarmu', auto: 'przeczytanie nie zdejmuje, wzięcie zdejmuje (wymaga --s7-zadanie)', manual: 'aplikacja: flaga znika po wzięciu', run: s9 },
  { id: 'S10', title: 'maszyna próbuje zwolnić', auto: 'TYLKO_OSOBA (wymaga CDC_TOKEN_MASZYNA)', manual: 'brama: zadania_zwolnij z agenta', run: s10 },
  { id: 'S11', title: 'stara aplikacja po przełączeniu', auto: 'GET /skrzynka -> 426 WYMAGA_AKTUALIZACJI (wymaga --api-url)', manual: 'stara aplikacja i stara wtyczka: komunikat', run: s11 },
  { id: 'S12', title: 'bramka N1', auto: 'checkGate tylko do odczytu', manual: 'ustaw-tryb odmawia przy braku skrzynki (testy jednostkowe; na żywo opcjonalnie)', run: s12 },
  { id: 'S13', title: 'kontynuacja na innej maszynie', auto: 'wyniki, historia, pakiet czytelne dla właściciela, inna osoba 404; pomijane bez me/context', manual: 'maszyna B: sesja Claude streszcza stan; warianty bez pakietu, z wstrzykniętą instrukcją, starszy pakiet', run: s13 },
  { id: 'S14', title: 'autozapis', auto: 'migawka zapisana i odczytana jako dane, inna osoba 404; pomijane bez me/context', manual: 'hook na Claude Desktop: pola wejścia, limit 5 s, maskowanie, wskaźnik w aplikacji', run: s14 },
];

/**
 * Prints the plan of the smoke test (no call is made).
 *
 * Call: `printPlan(options, log)`.
 * Output: one block per scenario with the automated and the manual part.
 */
function printPlan(o: SmokeOptions, log: (s: string) => void): void {
  log(`Test dymny firmy "${o.firma}": PODGLĄD (żadne wywołanie nie jest wykonywane; dodaj --wykonaj).`);
  for (const s of SCENARIOS) {
    log(`${s.id} ${s.title}`);
    log(`   skrypt:  ${s.auto}`);
    log(`   ręcznie: ${s.manual}`);
  }
  const brak = [['CDC_URL', o.cdcUrl], ['CDC_TOKEN_A', o.tokens.A], ['CDC_TOKEN_B', o.tokens.B], ['CDC_SUB_A', o.subA], ['CDC_SUB_B', o.subB]]
    .filter(([, v]) => v === '').map(([k]) => k);
  if (brak.length > 0) log(`Do --wykonaj brakuje: ${brak.join(', ')}.`);
}

/**
 * Runs the scenarios of the CDC client column.
 *
 * Call: `await smoke(options, deps, log)`; `run` is a label for the tasks.
 * Expects: parsed options; fakes in tests, real deps in `main`.
 * Output: the exit code: 0 = every scenario ok, skipped, waiting or manual,
 * 1 = at least one failed. Without `apply` nothing is called (`deps` stay
 * untouched). A failed scenario does not stop the others; the tasks made
 * are cancelled at the end.
 */
export async function smoke(
  o: SmokeOptions, deps: SmokeDeps, log: (s: string) => void = console.log, run: string = Date.now().toString(36),
): Promise<number> {
  if (!o.apply) {
    printPlan(o, log);
    return 0;
  }
  log(`Test dymny firmy "${o.firma}" (etap ${o.etap}, przebieg ${run}): WYKONANIE na CDC ${o.cdcUrl}`);
  const c: Ctx = { o, deps, run, made: [] };
  const results: SmokeResult[] = [];
  for (const s of SCENARIOS) {
    let r: { status: Status; detail: string };
    try {
      r = await s.run(c);
    } catch (e) {
      const text = e instanceof Failed ? e.message : e instanceof CdcError ? `${e.message} (${refusalOf(e).kod})` : String(e instanceof Error ? e.message : e);
      r = { status: 'blad', detail: text };
    }
    results.push({ id: s.id, ...r });
    log(`${s.id} ${r.status.toUpperCase()}: ${r.detail}`);
  }
  const refused = await cleanup(c);
  if (refused > 0) log(`Sprzątanie: CDC nie pozwoliło anulować ${refused} zadań (np. już zrobione); anuluj je ręcznie, tytuł "[dymny ${run}]".`);
  const bad = results.filter((r) => r.status === 'blad').length;
  log(`Podsumowanie: ${results.filter((r) => r.status === 'ok').length} ok, ${bad} błędów, ${results.filter((r) => r.status === 'pominiety').length} pominiętych, ${results.filter((r) => r.status === 'czeka').length} czeka, ${results.filter((r) => r.status === 'reczne').length} tylko ręcznie.`);
  log('Aplikację i bramę MCP sprawdza ręcznie osoba prowadząca okno: wpisz wynik w tabeli docs/przepiecie-na-cdc.md ("kto sprawdził").');
  return bad > 0 ? 1 : 0;
}

/**
 * Builds the real dependencies.
 *
 * Call: `realSmokeDeps(options)`.
 * Expects: `https` addresses; operator AWS credentials only for the gate (S12).
 * Output: CDC clients per person (host taken from `CDC_URL`), the read-only
 * gate and a plain GET of the CogniFly API. Nothing is called on creation.
 */
function realSmokeDeps(o: SmokeOptions): SmokeDeps {
  const host = (() => { try { return new URL(o.cdcUrl).host; } catch { return ''; } })();
  return {
    client: (who) => cdcClient({ cdcUrl: o.cdcUrl, allowedHost: host, org: o.firma, token: async () => o.tokens[who] }),
    gate: (firma) => checkGate(firma, gateDeps({ cdcUrl: o.cdcUrl, cdcIntUrl: o.cdcIntUrl, region: o.region })),
    legacyCall: async (path) => {
      if (!o.apiUrl.startsWith('https://')) throw new Error('adres API CogniFly musi być https');
      const res = await fetch(`${o.apiUrl.replace(/\/+$/, '')}${path}`, {
        headers: { Authorization: `Bearer ${o.tokens.A}`, Accept: 'application/json' }, signal: AbortSignal.timeout(CDC_TIMEOUT_MS),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  (async () => {
    const o = readSmokeOptions(process.argv.slice(2), process.env);
    process.exitCode = await smoke(o, realSmokeDeps(o));
  })().catch((e) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exit(1);
  });
}
