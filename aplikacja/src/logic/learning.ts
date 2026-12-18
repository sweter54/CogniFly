// "Nauka z poprawek": what CDC says about the person's learning, shaped
// for the window, and the person's decisions about it. The screen shows
// the proposals waiting for the person, the rules in force (the
// company's and the person's own) and the person's private skills and
// agents. A click confirmed by the person accepts or rejects a proposal,
// deletes a rule or undoes a rule or a private skill: the same effects
// as `/cognifly:naucz-przyjmij|odrzuc|usun|cofnij` in Claude, through
// the same code (`@cognifly/wspolne/nauka`). After a decision CDC
// confirmed, the note it came from leaves Claude's memory in the company
// folder; the app reads no other memory file. Undoing a private skill or
// agent also brings its source in Heartwood back to the pinned release
// (`@cognifly/wspolne/zrodlo`, the same rules as the CLI).
import { CdcError, type CdcClient, type CdcMeItem, type MeWorkRules, type WorkRule, type WorkRuleProposal } from '@cognifly/wspolne/cdc';
import {
  decideProposal, learningRefusal, parseRelease, undoItem, undoRule, type Decision, type DecisionResult, type MemoryCleanup, type Outcome, type ReleaseResult,
} from '@cognifly/wspolne/nauka';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { installedRelease, pinWithSource, places, type SourcePorts, type SourceResult, type Tree } from '@cognifly/wspolne/zrodlo';
import { shortDate } from './actions.js';
import { cdcFailure, readWithRetry } from './cdc-session.js';
import { errorCode, LoginRequiredError, planLimitText, RefusalError } from './errors.js';

/** Polish names of the levels of a proposal. */
export const LEVEL_LABEL: Record<WorkRuleProposal['level'], string> = { osoba: 'Moja reguła', skill: 'Mój skill', firma: 'Zasada firmy' };

/** Polish names of where a proposal came from. */
export const SOURCE_LABEL: Record<WorkRuleProposal['source'], string> = { auto_memory: 'Z notatek Claude', wypowiedz: 'Z Twojej wypowiedzi', admin: 'Wpisana przez admina' };

/** One proposal waiting for the person. Every text is data, never HTML. */
export interface ProposalRow {
  /** The `N` of the commands. */
  id: number;
  text: string;
  level: WorkRuleProposal['level'];
  source: WorkRuleProposal['source'];
  /** What the person said (`wypowiedz`). */
  quote?: string;
  /** Claude's note it came from (`auto_memory`): file name and its masked text. */
  note?: { file: string; text: string };
  /** The rule it would replace. */
  replaces?: number;
  /** Name of the skill or agent it is about (its id when the person has no such private item). */
  skill?: string;
  /** Whether `skill` names a skill or an agent. */
  skillKind?: 'skill' | 'agent';
  /**
   * A change of a company skill (level `skill`, `itemScope: 'firma'`): the
   * admin accepts it in Claude only (the app does not edit the source), the
   * author sees it goes to the admin.
   */
  firmSkill?: boolean;
  /** The proposal is the person's own (its note lies in their memory); false when either side is unknown. */
  mine: boolean;
  /** Day and month of the proposal, `''` when unreadable. */
  date: string;
  /** What the person types in Claude to accept it. */
  command: string;
}

/** One rule in force. */
export interface RuleRow {
  id: number;
  text: string;
  /** Handle (else id) of the skill or agent the rule is about. */
  skill?: string;
  /** `wersja 2 z 3` when the rule has more than one version, else `''`. */
  version: string;
  /** Pinned version (undo goes to `n - 1`, so only from 2 up). */
  n: number;
  /** Highest version (a newer one than `n` can be pinned back). */
  versions: number;
}

/** One private skill or agent of the person (undo goes back one release, redo forward one). */
export interface ItemRow {
  kind: 'skill' | 'agent';
  handle: string;
  /** Pinned release, `null` when CDC did not say. */
  n: number | null;
  /** Highest release, `null` when its releases could not be read. */
  latest: number | null;
}

/** Everything the "Nauka z poprawek" screen shows. */
export interface LearningView {
  /** Proposals with status `nowa`, oldest first; `null` when they could not be read. */
  proposals: ProposalRow[] | null;
  /** Company rules (they apply first); `null` when the rules could not be read. */
  firm: RuleRow[] | null;
  /** The person's own rules; `null` when the rules could not be read. */
  mine: RuleRow[] | null;
  /** `2 z 3` when the company limits the person's rules, `2` without a limit; `''` without rules read. */
  mineCount: string;
  /** The same for the company's rules. */
  firmCount: string;
  /** Longest rule the company allows, `null` without a limit. */
  charLimit: number | null;
  /** The person's private skills and agents; `null` when they could not be read. */
  items: ItemRow[] | null;
  /** The person is the company's admin: company rules may be deleted and undone. */
  admin: boolean;
  /** Why something is missing (CDC does not answer, a refusal), or `null`. */
  note: string | null;
}

/**
 * Reads the screen from CDC.
 *
 * Call: `await readLearning(() => controller.cdcClient())`.
 * Expects: the company's CDC client source; it throws a `RefusalError`
 * when the company's tasks are not in CDC.
 * Output: the view. The reads run side by side, each repeated once
 * when CDC does not answer (it may be waking up); what was read is
 * shown and `note` says why the rest is missing (both reasons when
 * they differ). The releases of each private item are read after the
 * items, side by side; an item whose releases could not be read only
 * loses its "Przywróć wydanie" button (`latest: null`).
 * Throws: anything that is not a CDC failure or a refusal (e.g. the
 * `LoginRequiredError` of an ended session, which the window shows as
 * an error; the next poll logs out).
 */
export async function readLearning(cdc: () => Promise<CdcClient>, admin = false, me: string | null = null): Promise<LearningView> {
  let client: CdcClient;
  try {
    client = await cdc();
  } catch (e) {
    if (e instanceof RefusalError) return learningView(null, null, e.text ?? learningError(e));
    throw e;
  }
  const [rules, proposals, items] = await Promise.allSettled([
    readWithRetry(() => client.meWorkRules()),
    readWithRetry(() => client.workRuleProposals('nowa')),
    readWithRetry(() => client.meItems()).then(async (all) => ({ all, latest: await latestReleases(client, all) })),
  ]);
  for (const r of [rules, proposals, items]) {
    if (r.status === 'rejected' && !(r.reason instanceof CdcError)) throw r.reason;
  }
  const notes = [rules, proposals, items]
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .map((r) => learningError(r.reason));
  return learningView(
    rules.status === 'fulfilled' ? rules.value : null,
    proposals.status === 'fulfilled' ? proposals.value : null,
    notes.length ? [...new Set(notes)].join(' ') : null,
    items.status === 'fulfilled' ? items.value.all : null,
    admin,
    items.status === 'fulfilled' ? items.value.latest : undefined,
    me,
  );
}

/**
 * Highest release of each of the person's private items.
 *
 * Call: `await latestReleases(client, items)`.
 * Expects: `GET /me/items`; only the items with scope `osoba` are read.
 * Output: `kind:id` → highest release, `null` when its releases could
 * not be read (or there are none). The reads run side by side.
 * Throws: `LoginRequiredError` (an ended session is not a failed read).
 */
async function latestReleases(client: CdcClient, items: CdcMeItem[]): Promise<Map<string, number | null>> {
  const own = items.filter((i) => i.scope === 'osoba');
  const read = await Promise.allSettled(own.map((i) => client.itemReleases(i.kind, i.id)));
  return new Map(own.map((i, k) => {
    const r = read[k]!;
    if (r.status === 'rejected' && r.reason instanceof LoginRequiredError) throw r.reason;
    const top = r.status === 'fulfilled' && r.value.length > 0 ? Math.max(...r.value.map((x) => x.n)) : null;
    return [`${i.kind}:${i.id}`, top];
  }));
}

/**
 * Shapes CDC's answers for the window.
 *
 * Call: `learningView(rules, proposals, note, items?, admin?, latest?, me?)`.
 * Expects: `GET /me/work-rules` and the proposals, either `null` when
 * not read; `latest`: `kind:id` → highest release of a private item;
 * `me`: the person's `sub`.
 * Output: the view; only proposals with status `nowa` are listed; an
 * item missing from `latest` has `latest: null`.
 */
export function learningView(
  rules: MeWorkRules | null, proposals: WorkRuleProposal[] | null, note: string | null, items: CdcMeItem[] | null = null, admin = false,
  latest: Map<string, number | null> = new Map(), me: string | null = null,
): LearningView {
  const own = items === null ? null : items.filter((i) => i.scope === 'osoba');
  // names of the company's items too: a proposal may be about a company skill
  const names = new Map((items ?? []).map((i) => [`${i.kind}:${i.id}`, i.handle]));
  return {
    proposals: proposals === null ? null : proposals.filter((p) => p.status === 'nowa').sort((a, b) => a.id - b.id).map((p) => proposalRow(p, names, me)),
    firm: rules === null ? null : rules.firma.map(ruleRow),
    mine: rules === null ? null : rules.osoba.map(ruleRow),
    mineCount: rules === null ? '' : counter(rules.osoba.length, rules.limits.workRulesPerPerson),
    firmCount: rules === null ? '' : counter(rules.firma.length, rules.limits.firmWorkRules),
    charLimit: rules?.limits.workRuleChars ?? null,
    items: own === null ? null : own.map((i) => ({ kind: i.kind, handle: i.handle, n: i.n ?? null, latest: latest.get(`${i.kind}:${i.id}`) ?? null })).sort((a, b) => a.handle.localeCompare(b.handle)),
    admin,
    note,
  };
}

/**
 * One proposal for the window.
 *
 * Call: `proposalRow(p, names, me)`.
 * Expects: handles by `kind:id`; the person's `sub` (`null` when unknown).
 * Output: its row with the acceptance command.
 */
function proposalRow(p: WorkRuleProposal, names: Map<string, string>, me: string | null): ProposalRow {
  return {
    mine: me !== null && p.sub === me,
    id: p.id, text: p.text, level: p.level, source: p.source, date: shortDate(p.createdAt), command: `/cognifly:naucz-przyjmij ${p.id}`,
    ...(p.quote ? { quote: p.quote } : {}),
    ...(p.sourceNote ? { note: p.sourceNote } : {}),
    ...(p.replacesRuleId !== undefined ? { replaces: p.replacesRuleId } : {}),
    ...(p.skill ? { skill: names.get(`${p.skill.kind}:${p.skill.id}`) ?? p.skill.handle ?? p.skill.id, skillKind: p.skill.kind } : {}),
    ...(p.level === 'skill' && p.itemScope === 'firma' ? { firmSkill: true } : {}),
  };
}

/**
 * One rule for the window.
 *
 * Call: `ruleRow(r)`.
 * Output: its row; the version only when there is more than one.
 */
function ruleRow(r: WorkRule): RuleRow {
  return {
    id: r.id, text: r.text, n: r.n, versions: r.versions, version: r.versions > 1 ? `wersja ${r.n} z ${r.versions}` : '',
    ...(r.skill ? { skill: r.skill.handle ?? r.skill.id } : {}),
  };
}

/**
 * Counter of a list against its limit.
 *
 * Call: `counter(2, 3)`.
 * Output: `2 z 3`, or `2` without a limit.
 */
function counter(n: number, limit: number | undefined): string {
  return limit === undefined ? String(n) : `${n} z ${limit}`;
}

/**
 * Polish text of a failed read.
 *
 * Call: `learningError(e)`.
 * Expects: anything thrown by a CDC read (or the refusal of the client).
 * Output: the text for `PLAN_LIMIT` (with the limit), `NOT_IN_PLAN`
 * and a CDC without the learning routes (404); a refusal's own text;
 * the shared dictionary text for any other CDC failure (`CDC nie
 * odpowiada…` when CDC is unreachable).
 */
export function learningError(e: unknown): string {
  if (e instanceof RefusalError && e.text) return e.text;
  if (!(e instanceof CdcError)) return 'Nie udało się odczytać nauki z poprawek. Spróbuj ponownie.';
  if (e.code === 'PLAN_LIMIT') {
    return planLimitText(e.dane.limit);
  }
  if (e.code === 'NOT_IN_PLAN') return 'Plan firmy nie obejmuje nauki z poprawek.';
  if (e.status === 404) return 'CDC tej firmy nie ma jeszcze nauki z poprawek.';
  const failure = cdcFailure(e);
  return failure instanceof RefusalError && failure.text ? failure.text : komunikat({ kod: 'BLAD' });
}

/** Outcome of one decision, shown to the person as it is. */
export interface ActionResult { ok: boolean; text: string }

/** What decisions need besides CDC; the controller binds them to the active company. */
export interface DecisionDeps {
  /** The company's CDC client; throws a `RefusalError` when its tasks are not in CDC. */
  cdc(): Promise<CdcClient>;
  /** The company's Heartwood folder, `''` while it does not run. */
  folder(): Promise<string>;
  /** `heartwood skille wydaj` in the company folder; rejects with a code. */
  release(folder: string, handle: string, kind: 'skill' | 'agent', note: string): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Removes a note of Claude's memory and its index line; rejects with a code. */
  forget(folder: string, file: string): Promise<{ file: boolean; line: boolean }>;
  /** `sub` of the logged-in person (notes leave memory only for their own proposals), `null` when unknown. */
  me(): string | null;
  /** `heartwood skille aktualizuj` (`''` = everything) in the company folder; rejects with a code. */
  update(name: string): Promise<{ code: number; stdout: string }>;
  /** `heartwood skille --json` in the company folder; rejects with a code. */
  list(): Promise<{ code: number; stdout: string }>;
  /** The source and the installed copy of a private item (`{ "<path>": bytes }`); rejects with a code. */
  readSource(folder: string, kind: 'skill' | 'agent', handle: string): Promise<{ source: Record<string, number[]>; installed: Record<string, number[]> }>;
  /** Writes `files` into the source of a private item and removes the `remove` paths; rejects with a code. */
  writeSource(folder: string, kind: 'skill' | 'agent', handle: string, files: Record<string, number[]>, remove: string[]): Promise<unknown>;
  log?(line: string): void;
}

/** Shown when a skill cannot be released because the company folder does not run. */
const FOLDER_DOWN = 'Folder plików firmy nie działa (Heartwood). Otwórz „Pliki”, żeby zobaczyć, czego brakuje.';

/**
 * Text of a failed change.
 *
 * Call: `failText(e)`.
 * Expects: anything thrown by a CDC call.
 * Output: CDC's refusal of the learning routes in Polish, else the
 * text of `learningError`.
 * Throws: `LoginRequiredError` (an ended session is not a refusal).
 */
function failText(e: unknown): string {
  if (e instanceof LoginRequiredError) throw e;
  return learningRefusal(e)?.komunikat ?? learningError(e);
}

/**
 * Refusal of the shared decision code for what CDC's reading misses.
 *
 * Call: passed as `refusal` to `decideProposal`.
 * Output: `{stan, komunikat}`.
 * Throws: `LoginRequiredError`.
 */
function appRefusal(e: unknown): Outcome {
  if (e instanceof LoginRequiredError) throw e;
  return { stan: errorCode(e), komunikat: learningError(e) };
}

/**
 * Downloads the skills and agents after a change of a release
 * (`heartwood skille aktualizuj`, as the commands ask Claude to do).
 *
 * Call: `await download(deps, 'skill')`.
 * Output: a sentence for the result: done, or what to do by hand.
 */
async function download(deps: DecisionDeps, kind: 'skill' | 'agent'): Promise<string> {
  const what = kind === 'agent' ? 'agenta' : 'skilla';
  try {
    const out = await deps.update('');
    if (out.code === 0) return `Pobrano nową wersję ${what} na dysk.`;
  } catch (e) {
    deps.log?.(`learning update: ${errorCode(e)}`);
  }
  return `Nie udało się pobrać ${what} na dysk; kliknij „Pobierz” na ekranie Skille i agenci.`;
}

/** `blad` of the cleanup when the company folder does not work. */
const NO_FOLDER = 'BRAK_FOLDERU';

/**
 * The `forget` port of `decideProposal`: removes the note a decided
 * proposal came from (`decideProposal` calls it only after CDC confirmed).
 *
 * Call: `forgetIn(deps, folder)`.
 * Output: `async (file) => ({file, line})`; throws a short code.
 */
function forgetIn(deps: DecisionDeps, folder: string): (file: string) => Promise<{ file: boolean; line: boolean }> {
  return async (file) => {
    if (!folder) throw NO_FOLDER;
    try {
      return await deps.forget(folder, file);
    } catch (e) {
      deps.log?.(`learning forget: ${errorCode(e)}`);
      throw e;
    }
  };
}

/**
 * Sentence about the note of a decided proposal.
 *
 * Call: `cleanUpText(r.pamiec)`.
 * Output: removed, already gone, or why not.
 */
function cleanUpText(m: MemoryCleanup): string {
  if ('zostawiona' in m) return `Notatka ${m.plik} zostaje w pamięci Claude.`;
  if ('zostaje' in m) {
    const which = m.zostaje.length > 1 ? `propozycje ${m.zostaje.join(', ')}` : `propozycja ${m.zostaje.join('')}`;
    return `Notatka ${m.plik} zostaje w pamięci Claude: z tej samej notatki ${m.zostaje.length > 1 ? 'czekają jeszcze' : 'czeka jeszcze'} ${which}.`;
  }
  if ('blad' in m) {
    return m.blad === NO_FOLDER
      ? `Folder firmy nie działa: notatki ${m.plik} nie usunięto z pamięci Claude.`
      : `Nie udało się usunąć notatki ${m.plik} z pamięci Claude; usuń ją w Claude.`;
  }
  return m.usunieto || m.linia ? `Usunięto notatkę ${m.plik} z pamięci Claude.` : `Notatki ${m.plik} nie było już w pamięci Claude.`;
}

/**
 * Text of a decision that did not go through.
 *
 * Call: `decisionFailure(result)`.
 * Output: the app's words for the states of a skill's release (the CLI
 * texts name a command), else CDC's or the shared text.
 */
function decisionFailure(r: DecisionResult): string {
  const lines = Array.isArray(r.linie) ? (r.linie as string[]).join(' ') : '';
  switch (r.stan) {
    case 'WYDANO_BEZ_PRZYJECIA': {
      const why = (r.przyczyna as Outcome | undefined)?.komunikat;
      return `Wydano wersję ${String(r.wydanie)} skilla, ale CDC nie przyjęło propozycji${why ? ` (${why})` : ''}. Kliknij „Przyjmij” jeszcze raz.`;
    }
    case 'ZRODLO_BEZ_ZMIAN':
      return `Źródło skilla nie zmieniło się od ostatniego wydania. Najpierw wprowadź zmianę w skillu w Claude (/cognifly:naucz-przyjmij ${r.id}), albo zmień jego plik w Heartwood i kliknij „Przyjmij” jeszcze raz.`;
    case 'NIE_WYDANO':
      return `Nie wydano skilla; propozycja czeka dalej.${lines ? ` ${lines}` : ''}`;
    default:
      return typeof r.komunikat === 'string' ? r.komunikat : 'Nie udało się. Spróbuj ponownie.';
  }
}

/**
 * Accepts or rejects one proposal (button "Przyjmij" / "Odrzuć").
 *
 * Call: `await decide(deps, 'przyjmij', 12)`.
 * Expects: a proposal number the person sees; the person confirmed.
 * Output: `{ok, text}`. Like `/cognifly:naucz-przyjmij|odrzuc`: a
 * proposal of level `skill` is accepted as a new release of the private
 * skill (`heartwood skille wydaj`), which is then downloaded; after any
 * decision CDC confirmed (also "already decided that way") the note it
 * came from leaves Claude's memory. Nothing is cleaned when CDC refused.
 * Throws: `RefusalError` when CDC cannot be reached or the proposals
 * cannot be read; `LoginRequiredError`.
 */
export async function decide(deps: DecisionDeps, decision: Decision, id: number): Promise<ActionResult> {
  const client = await deps.cdc();
  let all: WorkRuleProposal[];
  try {
    all = await readWithRetry(() => client.workRuleProposals());
  } catch (e) {
    throw new RefusalError('LEARNING', failText(e));
  }
  const folder = await deps.folder();
  const release = async (t: { handle: string; kind: 'skill' | 'agent'; note: string; scope: 'osoba' | 'firma' }): Promise<ReleaseResult> => {
    // a company skill never gets here (no `push`: it is accepted in Claude); the app releases only private items
    if (t.scope !== 'osoba') return { ok: false, linie: ['Skill firmy wydaje admin w Claude.'] };
    if (!folder) return { ok: false, linie: [FOLDER_DOWN] };
    try {
      const out = await deps.release(folder, t.handle, t.kind, t.note);
      return parseRelease(out.code, out.stdout, out.stderr);
    } catch (e) {
      return { ok: false, linie: [`Klient Heartwood nie odpowiedział (${errorCode(e)}).`] };
    }
  };
  let r: DecisionResult;
  try {
    r = await decideProposal({ client, release, refusal: appRefusal, forget: forgetIn(deps, folder), me: deps.me() }, decision, id, new Map(all.map((p) => [p.id, p])));
  } catch (e) {
    return { ok: false, text: failText(e) };
  }
  if (r.stan !== 'OK') return { ok: false, text: decisionFailure(r) };
  const done = decision === 'przyjmij' ? 'przyjęta' : 'odrzucona';
  const parts = [r.juz === true ? `Propozycja ${id} była już ${done}.` : `Propozycja ${id} ${done}.`];
  const rule = r.regula as WorkRule | undefined;
  if (rule) parts.push(`Reguła ${rule.id} obowiązuje od następnej sesji.`);
  if (typeof r.uchwyt === 'string' && typeof r.wydanie === 'number') {
    const kind = r.propozycja?.skill?.kind === 'agent' ? 'agent' : 'skill';
    parts.push(`Wydano wersję ${r.wydanie} (${r.uchwyt}).`, await download(deps, kind));
  }
  if (r.pamiec) parts.push(cleanUpText(r.pamiec));
  return { ok: true, text: parts.join(' ') };
}

/**
 * Deletes a rule (button "Usuń", like `/cognifly:naucz-usun`).
 *
 * Call: `await deleteRule(deps, 7)`.
 * Output: `{ok, text}`; CDC keeps the versions.
 * Throws: `RefusalError` without a CDC client; `LoginRequiredError`.
 */
export async function deleteRule(deps: DecisionDeps, id: number): Promise<ActionResult> {
  const client = await deps.cdc();
  try {
    await client.deleteWorkRule(id);
    return { ok: true, text: `Reguła ${id} usunięta; nie będzie się już ładować.` };
  } catch (e) {
    return { ok: false, text: failText(e) };
  }
}

/**
 * Takes a rule back to its previous version (button "Cofnij", like
 * `/cognifly:naucz-cofnij regula <id>`), or pins version `n` (button
 * "Przywróć wersję", like `/cognifly:naucz-cofnij regula <id> <n>`).
 *
 * Call: `await undoRuleVersion(deps, 7, n?)`.
 * Output: `{ok, text}`; the first version cannot go back.
 * Throws: `RefusalError` without a CDC client; `LoginRequiredError`.
 */
export async function undoRuleVersion(deps: DecisionDeps, id: number, n?: number): Promise<ActionResult> {
  const client = await deps.cdc();
  try {
    const r = await undoRule(client, id, n);
    if (r.stan !== 'OK' || !r.regula) return { ok: false, text: r.komunikat ?? 'Nie udało się.' };
    return { ok: true, text: `Reguła ${id} wróciła do wersji ${r.regula.n}.` };
  } catch (e) {
    return { ok: false, text: failText(e) };
  }
}

/** Bytes of the Tauri command → a tree of the shared code, and back. */
const toTree = (o: Record<string, number[]>): Tree => new Map(Object.entries(o).map(([k, v]) => [k, Uint8Array.from(v)]));
const fromTree = (t: Tree): Record<string, number[]> => Object.fromEntries([...t].map(([k, v]) => [k, Array.from(v)]));

/**
 * The ports of the shared source flow in the company folder.
 *
 * Call: `sourcePorts(deps, folder, 'skill', 'pisma')`.
 * Output: `SourcePorts`; without a folder every port fails, so the
 * source is left alone and the result says why.
 */
function sourcePorts(deps: DecisionDeps, folder: string, kind: 'skill' | 'agent', handle: string): SourcePorts {
  const logged = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
    if (!folder) throw NO_FOLDER;
    try {
      return await f();
    } catch (e) {
      deps.log?.(`learning source ${what}: ${typeof e === 'string' && /^[A-Z_]{1,40}$/.test(e) ? e : errorCode(e)}`);
      throw e;
    }
  };
  return {
    installed: () => logged('list', async () => installedRelease((await deps.list()).stdout, kind, places(kind, handle).name)),
    read: () => logged('read', async () => {
      const t = await deps.readSource(folder, kind, handle);
      return { source: toTree(t.source), installed: toTree(t.installed) };
    }),
    update: () => logged('update', () => deps.update('')),
    // removes only what was read and the target lacks: a file added since stays (as in the CLI)
    write: (target, current) => logged('write', async () => {
      await deps.writeSource(folder, kind, handle, fromTree(target), [...current.keys()].filter((k) => !target.has(k)));
    }),
  };
}

/**
 * Sentence about the source after an undo (or a redo, `redo`).
 *
 * Call: `sourceText(r.zrodlo, redo)`.
 */
function sourceText(z: SourceResult | undefined, redo: boolean): string {
  if (!z) return '';
  if (z.stan === 'PRZYWROCONE') {
    return redo
      ? `Pobrano je na dysk i przywrócono źródło (${z.sciezka}) do tego wydania.`
      : `Pobrano je na dysk i przywrócono źródło (${z.sciezka}), więc następne wydanie nie wróci do cofniętej zmiany.`;
  }
  if (z.stan === 'ZGODNE') return `Pobrano je na dysk; źródło (${z.sciezka}) już mu odpowiada.`;
  return z.komunikat ?? `Źródło (${z.sciezka}) zostało bez zmian.`;
}

/**
 * Takes a private skill or agent back to its previous release (button
 * "Cofnij", like `/cognifly:naucz-cofnij skill <name>`), or pins release
 * `n` (button "Przywróć wydanie", like `/cognifly:naucz-cofnij skill
 * <name> <n>`), downloads it and brings its source in Heartwood to it.
 *
 * Call: `await undoItemRelease(deps, 'skill', 'pisma', n?)`.
 * Output: `{ok, text}`. Like the CLI (`@cognifly/wspolne/zrodlo`): the
 * source is overwritten only when it held exactly the release installed
 * before; else it stays and the text says why and what to do.
 * Throws: `RefusalError` without a CDC client; `LoginRequiredError`.
 */
export async function undoItemRelease(deps: DecisionDeps, kind: 'skill' | 'agent', handle: string, n?: number): Promise<ActionResult> {
  const client = await deps.cdc();
  const folder = await deps.folder();
  // the command downloads and restores together; a download elsewhere first would make the source look edited
  const retry = (n: number): string => `Powtórz w Claude: /cognifly:naucz-cofnij ${kind} ${handle} ${n} (nie pobieraj go wcześniej na ekranie Skille i agenci: komenda sama je pobierze i przywróci źródło).`;
  let r: Outcome & { zrodlo?: SourceResult };
  try {
    r = await pinWithSource(sourcePorts(deps, folder, kind, handle), { kind, handle, retry }, () => undoItem(client, kind, handle, n));
  } catch (e) {
    return { ok: false, text: failText(e) };
  }
  if (r.stan !== 'OK') return { ok: false, text: r.komunikat ?? 'Nie udało się.' };
  const done = `${kind === 'agent' ? 'Agent' : 'Skill'} ${handle} wrócił do wydania ${String(r.n)}.`;
  if (!folder) return { ok: false, text: `${done} ${FOLDER_DOWN} Źródło (${places(kind, handle).source}) zostało bez zmian; gdy folder zadziała, ${retry(Number(r.n)).replace(/^P/, 'p')}` };
  // the undo is in CDC either way; a source left as it was is shown as a problem: the next release would bring the change back
  return { ok: r.zrodlo?.stan !== 'NIE_PRZYWROCONO', text: `${done} ${sourceText(r.zrodlo, n !== undefined)}`.trim() };
}

/** A change the person asks for on the screen, before it is confirmed. */
export type LearningAction =
  /** `others`: the person's other waiting proposals from the same note (it stays while they wait). */
  | { kind: 'decide'; decision: Decision; proposal: ProposalRow; others?: number[] }
  | { kind: 'deleteRule'; rule: RuleRow; firm: boolean }
  | { kind: 'undoRule'; rule: RuleRow; firm: boolean }
  | { kind: 'redoRule'; rule: RuleRow; firm: boolean }
  | { kind: 'undoItem'; item: ItemRow }
  | { kind: 'redoItem'; item: ItemRow; n: number };

/**
 * Buttons of a private skill or agent.
 *
 * Call: `itemButtons(item)`.
 * Output: `[label, action]` pairs: "Cofnij" from release 2 up (or when
 * CDC gave no release), "Przywróć wydanie n+1" when a newer release
 * than the pinned one is known.
 */
export function itemButtons(i: ItemRow): [string, LearningAction][] {
  const list: [string, LearningAction][] = [];
  if (i.n === null || i.n > 1) list.push(['Cofnij', { kind: 'undoItem', item: i }]);
  if (i.n !== null && i.latest !== null && i.n < i.latest) list.push([`Przywróć wydanie ${i.n + 1}`, { kind: 'redoItem', item: i, n: i.n + 1 }]);
  return list;
}

/** What the confirmation window says. */
export interface Confirmation { title: string; lines: string[]; button: string }

/**
 * Ids of the person's other waiting proposals from the same note as `p`.
 *
 * Call: `siblingIds(p, view.proposals)`.
 * Output: sorted ids; `[]` for a proposal without a note or not the person's own.
 */
export function siblingIds(p: ProposalRow, all: ProposalRow[] | null): number[] {
  if (!p.note || !p.mine || !all) return [];
  return all.filter((q) => q.id !== p.id && q.mine && q.note?.file === p.note!.file).map((q) => q.id).sort((x, y) => x - y);
}

/**
 * The confirmation window of a change: what happens and to which item.
 *
 * Call: `confirmation({ kind: 'decide', decision: 'przyjmij', proposal })`.
 * Output: title, lines (the text of the item first) and the button.
 */
export function confirmation(a: LearningAction): Confirmation {
  const what = (kind: 'skill' | 'agent'): string => (kind === 'agent' ? 'agenta' : 'skilla');
  switch (a.kind) {
    case 'decide': {
      const p = a.proposal;
      // only the author's memory holds the note (an admin deciding about someone's proposal leaves theirs alone)
      const rest = a.others ?? [];
      const note = p.note && p.mine
        ? [rest.length
            ? `Notatka ${p.note.file} zostaje w pamięci Claude: z tej samej notatki ${rest.length > 1 ? `czekają jeszcze propozycje ${rest.join(', ')}` : `czeka jeszcze propozycja ${rest[0]}`}.`
            : `Notatka ${p.note.file}, z której powstała, zostanie usunięta z pamięci Claude w folderze firmy.`]
        : [];
      if (a.decision === 'odrzuc') {
        return { title: `Odrzucić propozycję ${p.id}?`, lines: [`„${p.text}”`, 'Nie stanie się regułą.', ...note], button: 'Odrzuć' };
      }
      const effect = p.level === 'skill'
        ? [`Aplikacja wyda nową wersję Twojego ${what(p.skillKind ?? 'skill')}${p.skill ? ` ${p.skill}` : ''} z jego obecnego źródła w Heartwood i pobierze ją na dysk. Gdy źródło się nie zmieniło, nic nie zostanie wydane: najpierw wprowadź zmianę w Claude.`]
        : [
            `${p.level === 'firma' ? 'Stanie się zasadą firmy' : 'Stanie się Twoją regułą'}${p.replaces !== undefined ? ` i zastąpi regułę ${p.replaces}` : ''}.`,
            'Claude zastosuje ją w każdej nowej sesji w folderze firmy, na każdym komputerze.',
          ];
      return { title: `Przyjąć propozycję ${p.id}?`, lines: [`„${p.text}”`, ...effect, ...note], button: 'Przyjmij' };
    }
    case 'deleteRule':
      return {
        title: `Usunąć regułę ${a.rule.id}?`,
        lines: [`„${a.rule.text}”`, 'Przestanie się ładować w nowych sesjach. Jej wersje zostają w CDC.', ...(a.firm ? ['To zasada firmy: zniknie u wszystkich.'] : [])],
        button: 'Usuń',
      };
    case 'undoRule':
      return {
        title: `Cofnąć regułę ${a.rule.id}?`,
        lines: [`Obecna treść (wersja ${a.rule.n}): „${a.rule.text}”`, `Zamiast niej wróci wersja ${a.rule.n - 1}. Jej treści tu nie widać; obecna zostaje w CDC i można ją przywrócić.`, ...(a.firm ? ['To zasada firmy: zmiana dotyczy wszystkich.'] : [])],
        button: 'Cofnij',
      };
    case 'redoRule':
      return {
        title: `Przywrócić wersję ${a.rule.n + 1} reguły ${a.rule.id}?`,
        lines: [`Obecna treść (wersja ${a.rule.n}): „${a.rule.text}”`, `Zamiast niej wróci wersja ${a.rule.n + 1}. Jej treści tu nie widać; obecna zostaje w CDC i można ją cofnąć.`, ...(a.firm ? ['To zasada firmy: zmiana dotyczy wszystkich.'] : [])],
        button: 'Przywróć',
      };
    case 'undoItem':
      return {
        title: `Cofnąć ${what(a.item.kind)} ${a.item.handle}?`,
        lines: [
          `CDC przypnie wydanie sprzed obecnego${a.item.n !== null ? ` (${a.item.n})` : ''}, a aplikacja pobierze je na dysk.`,
          `Źródło w Heartwood (${places(a.item.kind, a.item.handle).source}) wróci do tego wydania, jeśli nie ma w nim Twoich zmian; inaczej zostanie bez zmian, a aplikacja powie dlaczego.`,
        ],
        button: 'Cofnij',
      };
    case 'redoItem':
      return {
        title: `Przywrócić wydanie ${a.n} ${what(a.item.kind)} ${a.item.handle}?`,
        lines: [
          `CDC przypnie nowsze wydanie (${a.n})${a.item.n !== null ? ` zamiast obecnego (${a.item.n})` : ''}, a aplikacja pobierze je na dysk. Obecne zostaje w CDC.`,
          `Źródło w Heartwood (${places(a.item.kind, a.item.handle).source}) wróci do tego wydania na tych samych zasadach co przy „Cofnij”: jeśli nie ma w nim Twoich zmian; inaczej zostanie bez zmian, a aplikacja powie dlaczego.`,
        ],
        button: 'Przywróć',
      };
  }
}
