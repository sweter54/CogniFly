// Decisions about learning ("Uczenie z poprawek"), shared by the CLI
// (`cognifly nauka przyjmij|odrzuc|usun|cofnij`) and the CogniFly app
// (buttons on "Nauka z poprawek"), so both ways have the same effects:
// the same CDC calls, the same release of a private skill (N13) and the
// same results. Callers bring what differs: how a refusal they cannot
// read is told, and how the Heartwood client releases a skill.
import { CdcError, type CdcClient, type CdcMeItem, type WorkRule, type WorkRuleProposal } from './cdc.js';

/** One refusal or outcome: a state code, its data and, for CDC refusals, a Polish text. */
export interface Outcome { stan: string; komunikat?: string; [key: string]: unknown }

/** Polish texts of CDC refusals of the learning routes. */
const TEXTS: Record<string, (d: Record<string, unknown>) => string> = {
  LIMIT: (d) => `Osiągnięto limit firmy (${String(d.rodzaj)}: ${String(d.limit)}).`,
  ROZSTRZYGNIETA: (d) => `Propozycja jest już ${d.status === 'odrzucona' ? 'odrzucona' : 'przyjęta'}.`,
  REGULA_USUNIETA: () => 'Reguła, którą propozycja zastępuje, została w międzyczasie usunięta; propozycja czeka dalej.',
  TYLKO_ADMIN: () => 'To może zrobić tylko admin firmy.',
  TYLKO_OSOBA: () => 'Nauka działa tylko z kontem osoby, nie urządzenia.',
  NIE_Z_HEARTWOOD: () => 'Ten skill firmy nie pochodzi z Heartwood, więc nauka go nie zmienia; zaproponuj regułę osoby przy tym skillu.',
  NIE_ZNALEZIONO: () => 'Nie ma takiej propozycji albo reguły (albo nie jest Twoja).',
  BRAK_PLANU: () => 'Firma nie ma planu w Platformie: nauka jest niedostępna.',
  PLATFORMA_NIEDOSTEPNA: () => 'CDC nie może teraz sprawdzić limitów w Platformie; spróbuj za chwilę.',
  ZLE_POLE: (d) => `CDC odrzuciło pole ${String(d.pole)}.`,
};

/** Text of `NIE_MA_WCZESNIEJSZEJ`. */
export const NO_EARLIER = 'Nie ma wcześniejszej wersji.';

/**
 * Reads a CDC refusal of a learning route.
 *
 * Call: `learningRefusal(e)`.
 * Expects: any thrown value.
 * Output: `{stan, …, komunikat}` for an HTTP answer of CDC (not 401):
 * `LIMIT`, `BRAK_PLANU`, `PLATFORMA_NIEDOSTEPNA`, `ROZSTRZYGNIETA`,
 * `REGULA_USUNIETA`, `TYLKO_ADMIN`, `TYLKO_OSOBA`, `NIE_Z_HEARTWOOD`, `NIE_ZNALEZIONO`,
 * `ZLE_POLE`, else `BLAD` with `kod: HTTP_<status>`; `null` for
 * anything else (network, login, local errors), which the caller tells.
 */
export function learningRefusal(e: unknown): Outcome | null {
  if (!(e instanceof CdcError) || e.status === 0 || e.status === 401) return null;
  const d = e.dane ?? {};
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  let out: Outcome;
  if (e.code === 'PLAN_LIMIT') out = { stan: 'LIMIT', rodzaj: str(d.kind) ?? '', limit: d.limit };
  else if (e.code === 'NOT_IN_PLAN') out = { stan: 'BRAK_PLANU' };
  else if (e.code === 'SOURCE_UNAVAILABLE') out = { stan: 'PLATFORMA_NIEDOSTEPNA' };
  else if (e.status === 409 && d.reason === 'DECIDED') out = { stan: 'ROZSTRZYGNIETA', status: str(d.status) ?? '' };
  else if (e.status === 409 && d.reason === 'RULE_DELETED') out = { stan: 'REGULA_USUNIETA' };
  else if (e.status === 403 && d.reason === 'ADMIN_ONLY') out = { stan: 'TYLKO_ADMIN' };
  else if (e.status === 403 && d.reason === 'PERSON_ONLY') out = { stan: 'TYLKO_OSOBA' };
  else if ((e.status === 400 || e.status === 403) && d.reason === 'NOT_FROM_HEARTWOOD') out = { stan: 'NIE_Z_HEARTWOOD' };
  else if (e.status === 404) out = { stan: 'NIE_ZNALEZIONO' };
  else if (e.status === 400 && str(d.field)) out = { stan: 'ZLE_POLE', pole: d.field };
  else return { stan: 'BLAD', kod: `HTTP_${e.status}`, ...(str(e.code) ? { cdc: e.code } : {}) };
  return { ...out, komunikat: TEXTS[out.stan]!(out) };
}

/** Short view of a proposal (CLI output, the app's result). `notatka.plik` is the memory file to clean up. */
export interface ProposalView {
  id: number; poziom: WorkRuleProposal['level']; tekst: string; stan: WorkRuleProposal['status'];
  skill?: WorkRuleProposal['skill']; zastepuje?: number; notatka?: { file: string; text: string }; wydanie?: number;
  /** `firma`: the proposal is about a company skill (the admin accepts it as its new release). */
  zakres?: 'osoba' | 'firma';
}

/**
 * Short view of a proposal.
 *
 * Call: `proposalView(p)`.
 * Output: the fields the person sees and the note file.
 */
export function proposalView(p: WorkRuleProposal): ProposalView {
  return {
    id: p.id, poziom: p.level, tekst: p.text, stan: p.status,
    ...(p.skill ? { skill: p.skill } : {}),
    ...(p.itemScope ? { zakres: p.itemScope } : {}),
    ...(p.replacesRuleId ? { zastepuje: p.replacesRuleId } : {}),
    ...(p.sourceNote ? { notatka: p.sourceNote } : {}),
    ...(p.releaseN ? { wydanie: p.releaseN } : {}),
  };
}

/** What `heartwood skille wydaj --json` gave: a release (maybe unchanged) or the client's own lines. */
export type ReleaseResult =
  | { ok: true; n: number | null; id: string | null; unchanged: boolean }
  | { ok: false; linie: string[] };

/**
 * Reads the answer of `heartwood skille wydaj --json`.
 *
 * Call: `parseRelease(code, stdout, stderr)`.
 * Expects: the exit code (`null` when it did not run) and the outputs.
 * Output: `{ok: true, n, id, unchanged}` from the last JSON line of a
 * successful run (`n` may be `null` only for `unchanged`), else
 * `{ok: false, linie}` with the client's own lines (at most 20; checks,
 * unsent changes or a refusal: nothing was released).
 */
export function parseRelease(code: number | null, stdout: string, stderr: string): ReleaseResult {
  if (code === 0) {
    let j: Record<string, unknown> | undefined;
    try { j = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>; } catch { j = undefined; }
    const id = typeof j?.id === 'string' ? j.id : null;
    if (j && typeof j.n === 'number' && typeof j.unchanged === 'boolean') return { ok: true, n: j.n, id, unchanged: j.unchanged };
    if (j && j.unchanged === true) return { ok: true, n: null, id, unchanged: true };
  }
  const linie = (stderr || stdout).split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 20);
  return { ok: false, linie: linie.length ? linie : ['heartwood skille wydaj nie odpowiedział.'] };
}

/** What a decision needs besides CDC. */
export interface DecideDeps {
  client: CdcClient;
  /**
   * Releases a skill or agent from the company's Heartwood files with this
   * note: a private one (`scope: 'osoba'`) or a company skill (`firma`,
   * `heartwood skille wydaj --firma`).
   */
  release(target: { handle: string; kind: 'skill' | 'agent'; note: string; scope: 'osoba' | 'firma' }): Promise<ReleaseResult>;
  /** Tells a failure `learningRefusal` cannot read (network, login, …). */
  refusal(e: unknown): Outcome;
  /**
   * Removes a note of Claude's memory in the company folder
   * (`.claude/memory/<file>` and its `MEMORY.md` line); called only after
   * CDC confirmed a decision. Throws a short code (e.g. `WRITE_FAILED`).
   */
  forget(file: string): Promise<{ file: boolean; line: boolean }>;
  /**
   * `sub` of the person deciding. A note leaves this computer's memory
   * only when they are the proposal's author (it is their note); `null`
   * or missing keeps every note.
   */
  me?: string | null;
  /**
   * Sends the locally edited source of a company skill
   * (`heartwood wyslij claude/<handle>/SKILL.md --release`: sends and
   * releases the lock). Only Claude edits the source, so only the CLI
   * gives it; without it a company skill is accepted in Claude (`W_CLAUDE`).
   */
  push?(handle: string): Promise<{ ok: boolean; linie: string[] }>;
  /** `heartwood skille aktualizuj` after a company skill's new release; its outcome is only reported. */
  update?(): Promise<boolean>;
}

/** What removing the note of a decided proposal did. */
export type MemoryCleanup =
  | { plik: string; usunieto: boolean; linia: boolean }
  | { plik: string; blad: string }
  /** Kept on request (`keepNote`): the summary flow still has draft items from this note. */
  | { plik: string; zostawiona: true }
  /** Kept: other proposals of the same author from this note still wait (`nowa`). */
  | { plik: string; zostaje: number[] };

/** A decision about one proposal. */
export type Decision = 'przyjmij' | 'odrzuc';

/** Result of a decision about one proposal: `OK` (with the proposal and what happened to its note) or a refusal. */
export type DecisionResult = Outcome & { id: number; propozycja?: ProposalView; pamiec?: MemoryCleanup };

/**
 * Any refusal: CDC's own reading, else the caller's.
 *
 * Call: `refuse(deps, e)`.
 */
function refuse(deps: Pick<DecideDeps, 'refusal'>, e: unknown): Outcome {
  return learningRefusal(e) ?? deps.refusal(e);
}

/**
 * Before a company skill's release (design g2, corrections 3 and 6):
 * nothing reaches the company's shared space before CDC says the caller
 * may accept. Claude has already locked `claude/<handle>/SKILL.md` and
 * edited it on this computer only.
 *
 * Call: `await beforeFirmRelease(deps, p, item)`.
 * Output: `null` to go on to the release, else the result to stop with:
 * `W_CLAUDE` (no `push`: the app), `TYLKO_ADMIN` (the change stays local,
 * under the lock: how to undo it), `NIE_WYSLANO` (sending failed), a
 * company agent or an item not from Heartwood. On a repeat after a failed
 * accept (the newest release's note is this proposal's text) nothing is
 * sent again: the release is taken over as in N13.
 * Throws: CDC failures.
 */
async function beforeFirmRelease(deps: DecideDeps, p: WorkRuleProposal, item: CdcMeItem): Promise<DecisionResult | null> {
  const local = `claude/${item.handle}/SKILL.md`;
  if (item.kind !== 'skill') return { id: p.id, stan: 'AGENT_FIRMY', komunikat: 'Nauka nie zmienia agentów firmy; zaproponuj regułę osoby przy tym agencie.' };
  if (item.source !== 'heartwood') return { id: p.id, stan: 'NIE_Z_HEARTWOOD', komunikat: TEXTS.NIE_Z_HEARTWOOD!({}) };
  if (!deps.push) {
    return { id: p.id, stan: 'W_CLAUDE', komunikat: `Skill firmy przyjmuje admin w Claude: Claude zmienia jego źródło (${local}) pod blokadą, potem /cognifly:naucz-przyjmij ${p.id}.` };
  }
  const role = await deps.client.myRole();
  if (role !== 'admin' || item.canRelease === false) {
    return {
      id: p.id, stan: 'TYLKO_ADMIN', lokalnie: local,
      komunikat: `Skill firmy zmienia tylko admin firmy; nic nie wysłano ani nie wydano. Zmiana w ${local} jest tylko na tym komputerze, pod Twoją blokadą: cofnij ją i zwolnij blokadę poleceniem heartwood zwolnij --odrzuc ${local}.`,
    };
  }
  const releases = await deps.client.itemReleases(item.kind, item.id);
  const newest = releases.reduce<(typeof releases)[number] | undefined>((a, r) => (!a || r.n > a.n ? r : a), undefined);
  if (newest?.note !== undefined && newest.note.trim() === p.text.trim()) return null;
  const sent = await deps.push(item.handle);
  if (!sent.ok) {
    return {
      id: p.id, stan: 'NIE_WYSLANO', linie: sent.linie,
      komunikat: `Nie wysłano zmiany skilla firmy (${local}); nic nie wydano, propozycja czeka dalej. Zmiana jest tylko na tym komputerze, pod Twoją blokadą.`,
    };
  }
  return null;
}

/**
 * Accepts one proposal of level `skill`: release first, then accept
 * with the release number (N13). A private skill or agent is released
 * from `Prywatne/`; a company skill (`itemScope: 'firma'`, the admin)
 * after `beforeFirmRelease`, with `--firma`, and is then downloaded
 * (`update`).
 *
 * Call: `await acceptSkill(deps, p)`.
 * Expects: a `nowa` proposal with `skill`.
 * Output: one result. A failed accept after a new release is
 * `WYDANO_BEZ_PRZYJECIA` (repeat the same decision); on the repeat
 * `unchanged` is taken only when the note of that release is this
 * proposal's text, else `ZRODLO_BEZ_ZMIAN`.
 */
async function acceptSkill(deps: DecideDeps, p: WorkRuleProposal & { skill: NonNullable<WorkRuleProposal['skill']> }): Promise<DecisionResult> {
  const { client } = deps;
  const items = await client.meItems();
  const match = (scope: 'osoba' | 'firma'): CdcMeItem | undefined => items.find((x) => x.kind === p.skill.kind && x.id === p.skill.id && x.scope === scope);
  // a CDC without `itemScope` (before g2): the person's own item first
  const item = p.itemScope === 'firma' ? match('firma') : match('osoba') ?? (p.itemScope ? undefined : match('firma'));
  if (!item) {
    return { id: p.id, stan: 'BRAK_SKILLA', komunikat: p.itemScope === 'firma' ? 'Nie ma skilla firmy tej propozycji w CDC.' : 'Nie ma Twojego prywatnego skilla tej propozycji w CDC.' };
  }
  const firm = item.scope === 'firma';
  if (firm) {
    const stop = await beforeFirmRelease(deps, p, item);
    if (stop) return stop;
  }
  const accepted = async (r: { n: number | null }): Promise<DecisionResult> => ({
    id: p.id, stan: 'OK', propozycja: proposalView(p), wydanie: r.n, uchwyt: item.handle,
    ...(firm ? { zakres: 'firma', aktualizacja: deps.update ? await deps.update().catch(() => false) : false } : {}),
  });
  const r = await deps.release({ handle: item.handle, kind: item.kind, note: p.text, scope: item.scope });
  if (!r.ok) return { id: p.id, stan: 'NIE_WYDANO', linie: r.linie, komunikat: 'Nie wydano skilla; propozycja czeka dalej.' };
  if (r.id && r.id !== p.skill.id) return { id: p.id, stan: 'BLAD', kod: 'INNY_SKILL' };
  if (r.unchanged) {
    const rel = typeof r.n === 'number' ? (await client.itemReleases(item.kind, item.id)).find((x) => x.n === r.n) : undefined;
    if (rel?.note?.trim() !== p.text.trim()) {
      return { id: p.id, stan: 'ZRODLO_BEZ_ZMIAN', komunikat: 'Źródło nie zmieniło się; popraw skill i powtórz.' };
    }
  }
  try {
    const { proposal } = await client.acceptWorkRuleProposal(p.id, r.n ?? undefined);
    return { ...(await accepted(r)), propozycja: proposalView(proposal) };
  } catch (e) {
    const why = refuse(deps, e);
    if (why.stan === 'ROZSTRZYGNIETA' && why.status === 'przyjeta') return accepted(r);
    return {
      id: p.id, stan: 'WYDANO_BEZ_PRZYJECIA', wydanie: r.n, przyczyna: why,
      komunikat: `Wydano wersję ${String(r.n)}, przyjęcie w CDC nie powiodło się, powtórz /cognifly:naucz-przyjmij ${p.id}.`,
    };
  }
}

/**
 * A short code of a failed `forget` (Tauri rejects with a string).
 *
 * Call: `codeOf(e)`.
 */
function codeOf(e: unknown): string {
  const c = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
  return /^[A-Z_]{1,40}$/.test(c) ? c : 'NIE_USUNIETO';
}

/**
 * Accepts or rejects one proposal, then removes the memory note it came
 * from. Besides `cleanUpDecidedByOthers`, the only place a note leaves
 * Claude's memory after a decision (CLI and app): only for `OK` (CDC
 * confirmed, also `juz: true`), only when the person deciding is the
 * proposal's author (`deps.me`: the note lies in their memory, not in an
 * admin's), only that proposal's note, and only once no other proposal of
 * the same author from that note waits (one note can give several proposals).
 *
 * Call: `await decideProposal(deps, 'przyjmij', id, byId, {keepNote?})`.
 * `keepNote`: the step-by-step summary still has draft items (not yet in
 * CDC) from the same note; the note stays (`{plik, zostawiona: true}`)
 * and goes with the decision about the last of them.
 * Expects: the proposals the person sees by id (`workRuleProposals()`
 * without a status); an `OK` updates the status of `id` in `byId`, so
 * the next decision of the same call sees it decided.
 * Output: one result; `OK` carries the proposal and, when it has a
 * note, `pamiec`: `{plik, usunieto, linia}`, `{plik, zostaje: [ids]}`
 * (kept for the proposals that still wait) or `{plik, blad}` (the
 * decision stays done in CDC).
 * Throws: what neither `learningRefusal` nor a result covers (the
 * caller tells it with its own refusal).
 */
export async function decideProposal(
  deps: DecideDeps, sub: Decision, id: number, byId: Map<number, WorkRuleProposal>, opts: { keepNote?: boolean } = {},
): Promise<DecisionResult> {
  const r = await decideOnly(deps, sub, id, byId);
  const p = byId.get(id);
  if (r.stan === 'OK' && p) byId.set(id, { ...p, status: sub === 'przyjmij' ? 'przyjeta' : 'odrzucona' });
  const file = r.stan === 'OK' ? r.propozycja?.notatka?.file : undefined;
  // the author's note only: an admin deciding about someone's proposal has no such note (a file of the same name is another one)
  if (file === undefined || !deps.me || p?.sub !== deps.me) return r;
  if (opts.keepNote) return { ...r, pamiec: { plik: file, zostawiona: true } };
  // same author only; when the other author is unknown the note stays (keeping it is the safe side)
  const zostaje = [...byId.values()]
    .filter((q) => q.id !== id && q.status === 'nowa' && q.sourceNote?.file === file && (!q.sub || q.sub === p.sub))
    .map((q) => q.id).sort((a, b) => a - b);
  if (zostaje.length) return { ...r, pamiec: { plik: file, zostaje } };
  return { ...r, pamiec: await forgetOne(deps, file) };
}

/**
 * Removes one note, telling a failure as a short code.
 *
 * Call: `await forgetOne(deps, 'korekty.md')`.
 */
async function forgetOne(deps: Pick<DecideDeps, 'forget'>, file: string): Promise<MemoryCleanup> {
  try {
    const out = await deps.forget(file);
    return { plik: file, usunieto: out.file, linia: out.line };
  } catch (e) {
    return { plik: file, blad: codeOf(e) };
  }
}

/**
 * Removes the notes of the person's own proposals that someone else (the
 * admin) accepted or rejected (design g2, correction 6): such a decision
 * cannot clean the author's memory, so the author's next
 * `/cognifly:naucz-podsumuj` does it first, and the note does not come
 * back as a proposal.
 *
 * Call: `await cleanUpDecidedByOthers({forget}, proposals, me)`.
 * Expects: every proposal the person sees (`workRuleProposals()` without
 * a status) and their `sub`.
 * Output: one `MemoryCleanup` per note file that was there, in file
 * order (one already gone is left out); a note another own proposal
 * still waits on stays (`zostaje`). Nothing without
 * `me`, and nothing for proposals without both `sub` and `decidedBy`.
 */
export async function cleanUpDecidedByOthers(deps: Pick<DecideDeps, 'forget'>, proposals: WorkRuleProposal[], me: string | null | undefined): Promise<MemoryCleanup[]> {
  if (!me) return [];
  const own = proposals.filter((p) => p.sub === me);
  const files = [...new Set(own
    .filter((p) => p.status !== 'nowa' && p.decidedBy !== undefined && p.decidedBy !== me && p.sourceNote)
    .map((p) => p.sourceNote!.file))].sort();
  const out: MemoryCleanup[] = [];
  for (const file of files) {
    const zostaje = own.filter((q) => q.status === 'nowa' && q.sourceNote?.file === file).map((q) => q.id).sort((a, b) => a - b);
    const r = zostaje.length ? { plik: file, zostaje } : await forgetOne(deps, file);
    // a note removed at an earlier summary is not reported again
    if (!('usunieto' in r) || r.usunieto || r.linia) out.push(r);
  }
  return out;
}

/**
 * The decision itself, without the note.
 *
 * Call: `await decideOnly(deps, 'przyjmij', id, byId)`.
 */
async function decideOnly(deps: DecideDeps, sub: Decision, id: number, byId: Map<number, WorkRuleProposal>): Promise<DecisionResult> {
  const { client } = deps;
  const p = byId.get(id);
  if (!p) return { id, ...refuse(deps, new CdcError(404)) };
  const want = sub === 'przyjmij' ? 'przyjeta' : 'odrzucona';
  if (p.status === want) return { id, stan: 'OK', propozycja: proposalView(p), juz: true };
  if (p.status !== 'nowa') return { id, ...refuse(deps, new CdcError(409, { dane: { reason: 'DECIDED', status: p.status } })) };
  if (sub === 'przyjmij' && p.level === 'skill' && p.skill) return acceptSkill(deps, { ...p, skill: p.skill });
  try {
    if (sub === 'odrzuc') return { id, stan: 'OK', propozycja: proposalView(await client.rejectWorkRuleProposal(id)) };
    const { proposal, rule } = await client.acceptWorkRuleProposal(id);
    return { id, stan: 'OK', propozycja: proposalView(proposal), ...(rule ? { regula: rule } : {}) };
  } catch (e) {
    const why = refuse(deps, e);
    if (why.stan === 'ROZSTRZYGNIETA' && why.status === want) return { id, stan: 'OK', propozycja: proposalView(p), juz: true };
    return { id, ...why };
  }
}

/**
 * Pins the release before the pinned one of a private skill or agent (or
 * of a company skill from Heartwood, `scope: 'firma'`: the admin; CDC
 * refuses others), or release `n` when given (also a newer one: the way
 * back after an undo).
 *
 * Call: `await undoItem(client, 'skill', 'sprawdz-fakture', n?, scope?)`.
 * Expects: a handle without `moj-`.
 * Output: `{stan: 'OK', uchwyt, n, poprzednio}`, `NIE_ZNALEZIONO`,
 * `NIE_Z_HEARTWOOD`, `NIE_MA_WCZESNIEJSZEJ` or `NIE_MA_WYDANIA`.
 * Throws: CDC failures.
 */
export async function undoItem(client: CdcClient, kind: 'skill' | 'agent', handle: string, n?: number, scope: 'osoba' | 'firma' = 'osoba'): Promise<Outcome> {
  const item = (await client.meItems()).find((x) => x.kind === kind && x.handle === handle && x.scope === scope);
  if (!item) {
    const what = kind === 'agent' ? 'agenta' : 'skilla';
    return { stan: 'NIE_ZNALEZIONO', komunikat: scope === 'firma' ? `Nie ma ${what} firmy „${handle}”.` : `Nie ma Twojego prywatnego ${what} „${handle}”.` };
  }
  if (scope === 'firma' && item.source !== 'heartwood') return { stan: 'NIE_Z_HEARTWOOD', komunikat: TEXTS.NIE_Z_HEARTWOOD!({}) };
  const releases = await client.itemReleases(kind, item.id);
  const pinned = releases.find((r) => r.pinned)?.n ?? item.n ?? 0;
  if (n !== undefined) {
    if (!releases.some((r) => r.n === n)) {
      return { stan: 'NIE_MA_WYDANIA', komunikat: `Nie ma wydania ${n} (są: ${releases.map((r) => r.n).sort((a, b) => a - b).join(', ')}).` };
    }
    await client.pinItemRelease(kind, item.id, n);
    return { stan: 'OK', uchwyt: handle, n, poprzednio: pinned };
  }
  const older = releases.filter((r) => r.n < pinned).sort((a, b) => b.n - a.n)[0];
  if (!older) return { stan: 'NIE_MA_WCZESNIEJSZEJ', komunikat: NO_EARLIER };
  await client.pinItemRelease(kind, item.id, older.n);
  return { stan: 'OK', uchwyt: handle, n: older.n, poprzednio: pinned };
}

/**
 * Pins the version before the pinned one of a rule, or version `n` when
 * given (also a newer one: the way back after an undo).
 *
 * Call: `await undoRule(client, 7, n?)`.
 * Output: `{stan: 'OK', regula, poprzednio}`, `NIE_ZNALEZIONO`,
 * `NIE_MA_WCZESNIEJSZEJ` or `NIE_MA_WERSJI`.
 * Throws: CDC failures.
 */
export async function undoRule(client: CdcClient, id: number, n?: number): Promise<Outcome & { regula?: WorkRule }> {
  const me = await client.meWorkRules();
  const rule = [...me.firma, ...me.osoba].find((r) => r.id === id);
  if (!rule) return { stan: 'NIE_ZNALEZIONO', komunikat: TEXTS.NIE_ZNALEZIONO!({}) };
  if (n !== undefined) {
    if (!Number.isInteger(n) || n < 1 || n > rule.versions) {
      return { stan: 'NIE_MA_WERSJI', komunikat: `Reguła ${id} nie ma wersji ${n} (są: 1–${rule.versions}).` };
    }
    return { stan: 'OK', regula: await client.pinWorkRule(id, n), poprzednio: rule.n };
  }
  if (rule.n <= 1) return { stan: 'NIE_MA_WCZESNIEJSZEJ', komunikat: NO_EARLIER };
  return { stan: 'OK', regula: await client.pinWorkRule(id, rule.n - 1), poprzednio: rule.n };
}
