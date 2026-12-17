// "Nauka z poprawek": what CDC says about the person's learning, shaped
// for the window. Read only: the app shows the proposals waiting for the
// person and the rules in force (the company's and the person's own),
// and nothing else. It never reads Claude's memory files and never
// changes anything; accepting, rejecting, deleting and undoing are the
// person's commands in Claude (`/cognifly:naucz…`).
import { CdcError, type CdcClient, type MeWorkRules, type WorkRule, type WorkRuleProposal } from '@cognifly/wspolne/cdc';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { shortDate } from './actions.js';
import { cdcFailure, readWithRetry } from './cdc-session.js';
import { RefusalError } from './errors.js';

/** Polish names of the levels of a proposal. */
export const LEVEL_LABEL: Record<WorkRuleProposal['level'], string> = { osoba: 'Moja reguła', skill: 'Mój skill', firma: 'Zasada firmy' };

/** Polish names of where a proposal came from. */
export const SOURCE_LABEL: Record<WorkRuleProposal['source'], string> = { auto_memory: 'Z notatek Claude', wypowiedz: 'Z Twojej wypowiedzi' };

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
  /** Id of the skill or agent it is about (CDC gives no name here). */
  skill?: string;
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
  /** Why something is missing (CDC does not answer, a refusal), or `null`. */
  note: string | null;
}

/**
 * Reads the screen from CDC.
 *
 * Call: `await readLearning(() => controller.cdcClient())`.
 * Expects: the company's CDC client source; it throws a `RefusalError`
 * when the company's tasks are not in CDC.
 * Output: the view. The two reads run side by side, each repeated once
 * when CDC does not answer (it may be waking up); what was read is
 * shown and `note` says why the rest is missing (both reasons when
 * they differ).
 * Throws: anything that is not a CDC failure or a refusal (e.g. the
 * `LoginRequiredError` of an ended session, which the window shows as
 * an error; the next poll logs out).
 */
export async function readLearning(cdc: () => Promise<CdcClient>): Promise<LearningView> {
  let client: CdcClient;
  try {
    client = await cdc();
  } catch (e) {
    if (e instanceof RefusalError) return learningView(null, null, e.text ?? learningError(e));
    throw e;
  }
  const [rules, proposals] = await Promise.allSettled([
    readWithRetry(() => client.meWorkRules()),
    readWithRetry(() => client.workRuleProposals('nowa')),
  ]);
  for (const r of [rules, proposals]) {
    if (r.status === 'rejected' && !(r.reason instanceof CdcError)) throw r.reason;
  }
  const notes = [rules, proposals]
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .map((r) => learningError(r.reason));
  return learningView(
    rules.status === 'fulfilled' ? rules.value : null,
    proposals.status === 'fulfilled' ? proposals.value : null,
    notes.length ? [...new Set(notes)].join(' ') : null,
  );
}

/**
 * Shapes CDC's answers for the window.
 *
 * Call: `learningView(rules, proposals, note)`.
 * Expects: `GET /me/work-rules` and the proposals, either `null` when
 * not read.
 * Output: the view; only proposals with status `nowa` are listed.
 */
export function learningView(rules: MeWorkRules | null, proposals: WorkRuleProposal[] | null, note: string | null): LearningView {
  return {
    proposals: proposals === null ? null : proposals.filter((p) => p.status === 'nowa').sort((a, b) => a.id - b.id).map(proposalRow),
    firm: rules === null ? null : rules.firma.map(ruleRow),
    mine: rules === null ? null : rules.osoba.map(ruleRow),
    mineCount: rules === null ? '' : counter(rules.osoba.length, rules.limits.workRulesPerPerson),
    firmCount: rules === null ? '' : counter(rules.firma.length, rules.limits.firmWorkRules),
    charLimit: rules?.limits.workRuleChars ?? null,
    note,
  };
}

/**
 * One proposal for the window.
 *
 * Call: `proposalRow(p)`.
 * Output: its row with the acceptance command.
 */
function proposalRow(p: WorkRuleProposal): ProposalRow {
  return {
    id: p.id, text: p.text, level: p.level, source: p.source, date: shortDate(p.createdAt), command: `/cognifly:naucz-przyjmij ${p.id}`,
    ...(p.quote ? { quote: p.quote } : {}),
    ...(p.sourceNote ? { note: p.sourceNote } : {}),
    ...(p.replacesRuleId !== undefined ? { replaces: p.replacesRuleId } : {}),
    ...(p.skill ? { skill: p.skill.handle ?? p.skill.id } : {}),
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
    id: r.id, text: r.text, version: r.versions > 1 ? `wersja ${r.n} z ${r.versions}` : '',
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
    const limit = typeof e.dane.limit === 'number' ? ` (${e.dane.limit})` : '';
    return `CDC odmówił: przekroczony limit planu firmy${limit}. Limity ustawia MCS w Platformie.`;
  }
  if (e.code === 'NOT_IN_PLAN') return 'Plan firmy nie obejmuje nauki z poprawek.';
  if (e.status === 404) return 'CDC tej firmy nie ma jeszcze nauki z poprawek.';
  const failure = cdcFailure(e);
  return failure instanceof RefusalError && failure.text ? failure.text : komunikat({ kod: 'BLAD' });
}
