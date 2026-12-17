// Skills and agents of a company: what the Heartwood client lists on
// this computer (`skille --json`), the agents CDC knows, the sources the
// person edits in Heartwood and the Polish texts of CDC's refusals.
// Every input is untrusted: anything odd means "nothing known".
import { CdcError, refusalOf, type CdcAgent, type ReleaseTarget } from '@cognifly/wspolne/cdc';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { AGENT_NAME_PATTERN } from './claude-link.js';
import type { HwBrowse, HwInfo, HwStatus } from './heartwood.js';
import { readJson, writeJson, type KeyValueStore } from './storage.js';
import { clip } from './text.js';

/** State of one item on this computer, as the Heartwood client names it. */
export type SkillState = 'aktualny' | 'do aktualizacji' | 'nowy' | 'do usunięcia' | 'wyłączony u mnie';

const STATES: readonly string[] = ['aktualny', 'do aktualizacji', 'nowy', 'do usunięcia', 'wyłączony u mnie'];
const SOURCES: readonly string[] = ['firma', 'MCS', 'prywatny'];
const ORIGINS: readonly string[] = ['lokalny', 'claude.ai', 'plugin'];

/** Longest text taken from the client (one notice, warning or line). */
const LINE_CHARS = 200;
/** Longest description kept (CDC cuts it to the same length). */
export const DESCRIPTION_CHARS = 1024;
/** Longest release note kept (the release window allows 500). */
const NOTE_CHARS = 500;
/** Most agents named in `requiredBy`. */
const REQUIRED_BY_MAX = 20;
/** CDC id of an item: goes into a URL path (encoded there as well). */
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
/** Reference of a skill in an agent's `skills:` (`x`, `mcs/<key>`, `moj/<handle>`). */
export const SKILL_REF = /^((mcs|moj)\/)?[a-z0-9][a-z0-9-]{0,62}$/;
/** Most lines of the client's update report shown. */
const REPORT_LINES = 12;

/** One item managed by the Heartwood client. */
export interface SkillRow {
  /** Name on disk (`moj-<handle>` for private items). */
  name: string;
  kind: 'skill' | 'agent';
  source: 'firma' | 'MCS' | 'prywatny';
  /** Release on disk, `null` when not installed. */
  installed: number | null;
  /** Release CDC gives this person, `null` when none (removed). */
  released: number | null;
  state: SkillState;
  /** CDC id; `null` from an older client (then there is no "U mnie" switch). */
  id: string | null;
  /** What the item does, from its header; `null` when unknown. */
  description: string | null;
  /** The person turned it off for themselves; `null` from an older client. */
  off: boolean | null;
  /** Agents of the person that still need it although it is off. */
  requiredBy: string[];
  /** Reference for an agent's `skills:` (`x`, `mcs/<key>`, `moj/<handle>`); `null` when unknown. */
  ref: string | null;
  /** Note of the pinned release, when the client passes it on. */
  note: string | null;
  /** Who released the pinned release, when the client passes it on. */
  releasedBy: string | null;
}

/** One item the client only lists (not installed by Heartwood). */
export interface ForeignRow { name: string; kind: string; origin: 'lokalny' | 'claude.ai' | 'plugin' }

/** The parsed `heartwood skille --json` of one company folder. */
export interface SkillsList {
  rows: SkillRow[];
  /** Items inside the company's `.claude/` that Heartwood did not install. */
  foreign: ForeignRow[];
  /** Items of the folder above the company's, and the person's own `~/.claude`. */
  elsewhere: ForeignRow[];
  warnings: string[];
  /** Why the company's items are not available (not a failure). */
  notice: string | null;
  /** A failure of CDC or of the folder. */
  error: string | null;
}

/**
 * Checks that a value is a plain object.
 *
 * Call: `isObject(v)`.
 * Output: true for non-null, non-array objects.
 */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Reads one line of client text.
 *
 * Call: `line(v)`.
 * Output: the text on one line, shortened; `null` for anything else or
 * an empty text (it is data, shown as plain text only).
 */
function line(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const one = v.replace(/\s+/g, ' ').trim();
  return one === '' ? null : clip(one, LINE_CHARS);
}

/**
 * Reads a text written by a person (description, note).
 *
 * Call: `prose(v, 1024)`.
 * Output: the text with control characters turned to spaces, runs of
 * spaces and lines tidied, cut to `max`; `null` for anything else or an
 * empty text. It is data, shown as plain text only.
 */
export function prose(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const text = v
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text === '' ? null : clip(text, max);
}

/**
 * Reads the names of agents that need an item.
 *
 * Call: `agentNames(v)`.
 * Output: the valid names (a handle with an optional `moj-` prefix or a
 * `mcs/`, `moj/` reference), at most 20; `[]` for anything else.
 */
function agentNames(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && (AGENT_NAME_PATTERN.test(x) || SKILL_REF.test(x))).slice(0, REQUIRED_BY_MAX);
}

/**
 * Reads the items the client does not manage.
 *
 * Call: `foreignRows(v)`.
 * Output: the valid entries; bad ones are dropped.
 */
function foreignRows(v: unknown): ForeignRow[] {
  if (!Array.isArray(v)) return [];
  const out: ForeignRow[] = [];
  for (const f of v) {
    if (!isObject(f) || typeof f.name !== 'string' || typeof f.kind !== 'string' || !ORIGINS.includes(f.origin as string)) continue;
    out.push({ name: clip(f.name, LINE_CHARS), kind: clip(f.kind, 20), origin: f.origin as ForeignRow['origin'] });
  }
  return out;
}

/**
 * Reads one managed item.
 *
 * Call: `skillRow(v)`.
 * Output: the row, or `null` for an entry with an unknown kind, source,
 * state or an unsafe name.
 */
function skillRow(v: unknown): SkillRow | null {
  if (!isObject(v) || typeof v.name !== 'string' || !AGENT_NAME_PATTERN.test(v.name)) return null;
  if (v.kind !== 'skill' && v.kind !== 'agent') return null;
  if (!SOURCES.includes(v.source as string) || !STATES.includes(v.state as string)) return null;
  const n = (x: unknown): number | null => (typeof x === 'number' && Number.isInteger(x) ? x : null);
  return {
    name: v.name, kind: v.kind, source: v.source as SkillRow['source'],
    installed: n(v.installed), released: n(v.released), state: v.state as SkillState,
    id: typeof v.id === 'string' && ITEM_ID.test(v.id) ? v.id : null,
    description: prose(v.description, DESCRIPTION_CHARS),
    off: typeof v.off === 'boolean' ? v.off : null,
    requiredBy: agentNames(v.requiredBy),
    ref: typeof v.ref === 'string' && SKILL_REF.test(v.ref) ? v.ref : null,
    note: prose(v.note, NOTE_CHARS),
    releasedBy: line(v.releasedBy),
  };
}

/**
 * Reads the output of `heartwood skille --json` for one company.
 *
 * Call: `parseSkillsList(stdout)`.
 * Expects: the client's single JSON line (`firms` has exactly the one
 * company the command ran for).
 * Output: the list; `null` when the text is not JSON, `firms` does not
 * have exactly one entry or the entry has no `items`.
 */
export function parseSkillsList(stdout: string): SkillsList | null {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isObject(json) || !Array.isArray(json.firms) || json.firms.length !== 1) return null;
  const firm = json.firms[0] as unknown;
  if (!isObject(firm)) return null;
  const error = line(firm.error);
  if (!Array.isArray(firm.items)) {
    return error === null ? null : { rows: [], foreign: [], elsewhere: [], warnings: [], notice: null, error };
  }
  const above = isObject(firm.above) ? foreignRows(firm.above.items) : [];
  return {
    rows: firm.items.map(skillRow).filter((r): r is SkillRow => r !== null),
    foreign: foreignRows(firm.foreign),
    elsewhere: [...above, ...foreignRows(json.personal)],
    warnings: (Array.isArray(firm.warnings) ? firm.warnings : []).map(line).filter((w): w is string => w !== null),
    notice: line(firm.notice),
    error,
  };
}

/**
 * Tells whether a row is turned off for the person and nothing keeps it.
 *
 * Call: `isOff(row)`.
 * Output: true when `off` and no agent of the person needs it.
 */
export function isOff(r: Pick<SkillRow, 'off' | 'requiredBy'>): boolean {
  return r.off === true && r.requiredBy.length === 0;
}

/**
 * Tells whether "Pobierz" has anything to do for a row.
 *
 * Call: `needsPull(row)`.
 * Output: for an item turned off, true while it is still on disk (it is
 * to be removed); else true when the row is `nowy`, `do aktualizacji`
 * or `do usunięcia`.
 */
export function needsPull(r: SkillRow): boolean {
  if (isOff(r) || r.state === 'wyłączony u mnie') return r.installed !== null;
  return r.state !== 'aktualny';
}

/**
 * Tells whether anything on the list can be downloaded.
 *
 * Call: `hasUpdates(list.rows)`.
 * Output: true when some row `needsPull`.
 */
export function hasUpdates(rows: readonly SkillRow[]): boolean {
  return rows.some(needsPull);
}

/**
 * Lines of the client's `skille aktualizuj` report.
 *
 * Call: `reportLines(stdout)`.
 * Output: up to 12 non-empty lines, each on one line and shortened.
 */
export function reportLines(stdout: string): string[] {
  return stdout.split('\n').map(line).filter((l): l is string => l !== null).slice(0, REPORT_LINES);
}

/**
 * Name of an agent on disk.
 *
 * Call: `diskName(agent)`.
 * Output: `moj-<handle>` for a private agent, the handle without a
 * `-v<n>` ending for a catalogue one, else the handle (the same rule
 * the Heartwood client uses when it installs).
 */
export function diskName(agent: Pick<CdcAgent, 'handle' | 'scope' | 'source'>): string {
  if (agent.scope === 'osoba') return `moj-${agent.handle}`;
  if (agent.source === 'katalog') return agent.handle.replace(/-v\d+$/, '');
  return agent.handle;
}

/** One entry of the agent choice at a task. */
export interface AgentChoice {
  /** Name on disk, put into the link. */
  name: string;
  /** The agent has to be downloaded before the session opens. */
  download: boolean;
}

/**
 * Agents the person may pick for a task.
 *
 * Call: `agentChoices(list.rows)`.
 * Expects: the managed items of the company folder.
 * Output: installed agents that are `aktualny` or `do aktualizacji`
 * (ready) and `nowy` ones (to download first); agents marked
 * `do usunięcia` and agents the person turned off are left out; sorted
 * by name.
 */
export function agentChoices(rows: readonly SkillRow[]): AgentChoice[] {
  const out: AgentChoice[] = [];
  for (const r of rows) {
    if (r.kind !== 'agent' || isOff(r)) continue;
    if (r.state === 'nowy') out.push({ name: r.name, download: true });
    else if (r.state !== 'do usunięcia' && r.installed !== null) out.push({ name: r.name, download: false });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** One line of the agent selector at a task. */
export interface AgentOption { value: string; label: string; download: boolean }

/**
 * Lines of the agent selector.
 *
 * Call: `agentOptions(choices)`.
 * Expects: the choices of `agentChoices`.
 * Output: "Bez agenta" first (empty value), then each agent; one still
 * to download says so in its label.
 */
export function agentOptions(choices: readonly AgentChoice[]): AgentOption[] {
  return [
    { value: '', label: 'Bez agenta', download: false },
    ...choices.map((c) => ({ value: c.name, label: c.download ? `${c.name} (do pobrania)` : c.name, download: c.download })),
  ];
}

/**
 * Tells whether the company's folder can be the folder of a session.
 *
 * Call: `companyFolderReady(info)`.
 * Expects: the state the Heartwood service reported for the company.
 * Output: true when the service answers for the folder and the folder is
 * known. That folder is the company's: the client puts its files, and
 * `.claude/` beside `.heartwood/`, there.
 */
export function companyFolderReady(info: Pick<HwInfo, 'state' | 'root'>): boolean {
  return info.root !== '' && info.state === 'running';
}

const AGENT_KEY = 'cognifly.skills.agent';

/**
 * The agent last chosen for a company.
 *
 * Call: `readDefaultAgent(store, 'pilot')`.
 * Output: the name on disk, or `null` for none or a stored name that
 * is not valid.
 */
export function readDefaultAgent(store: KeyValueStore, company: string): string | null {
  const all = readJson(store, AGENT_KEY);
  if (!isObject(all) || !Object.hasOwn(all, company)) return null;
  const name = all[company];
  return typeof name === 'string' && AGENT_NAME_PATTERN.test(name) ? name : null;
}

/**
 * Remembers the agent chosen for a company.
 *
 * Call: `writeDefaultAgent(store, 'pilot', 'ksiegowa')`; `null` clears.
 * Expects: a name on disk or `null`.
 * Output: none; other companies' choices are kept.
 */
export function writeDefaultAgent(store: KeyValueStore, company: string, name: string | null): void {
  const all = readJson(store, AGENT_KEY);
  const next: Record<string, string> = {};
  if (isObject(all)) for (const [k, v] of Object.entries(all)) if (typeof v === 'string' && k !== company) next[k] = v;
  if (name !== null && AGENT_NAME_PATTERN.test(name)) next[company] = name;
  writeJson(store, AGENT_KEY, next);
}

/** Handle of a skill or an agent file: lower case, digits, dashes. */
const HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A place where the person edits a skill or an agent in Heartwood. */
export interface SourceRow extends ReleaseTarget {
  /** Space in Heartwood (`ws:claude` or `user:<sub>`). */
  space: string;
  /** Folder or file of the source inside the space. */
  path: string;
}

/**
 * Where the sources of a person lie.
 *
 * Call: `sourceLocations(sub)`.
 * Expects: the person's `sub` (`''` when unknown).
 * Output: the folder levels to read from the daemon: the company's
 * skills (root of `ws:claude`) and agents (`_agenci`), and the
 * person's private skills and agents; private ones only with a `sub`.
 */
export function sourceLocations(sub: string): { space: string; folder: string; kind: 'skill' | 'agent'; scope: 'firma' | 'osoba' }[] {
  const mine = sub === '' ? [] : [
    { space: `user:${sub}`, folder: 'skille', kind: 'skill' as const, scope: 'osoba' as const },
    { space: `user:${sub}`, folder: 'agenci', kind: 'agent' as const, scope: 'osoba' as const },
  ];
  return [
    { space: 'ws:claude', folder: '', kind: 'skill', scope: 'firma' },
    { space: 'ws:claude', folder: '_agenci', kind: 'agent', scope: 'firma' },
    ...mine,
  ];
}

/**
 * Sources found on one folder level.
 *
 * Call: `sourcesOfLevel(level, 'skill', 'firma')`.
 * Expects: a parsed level of `files`.
 * Output: one source per folder (skills) or `.md` file (agents) whose
 * name is a valid handle; `_agenci` is not a skill.
 */
export function sourcesOfLevel(level: HwBrowse, kind: 'skill' | 'agent', scope: 'firma' | 'osoba'): SourceRow[] {
  const out: SourceRow[] = [];
  for (const e of level.entries) {
    const last = e.path.split('/').filter(Boolean).pop() ?? '';
    const handle = kind === 'agent' ? (last.endsWith('.md') ? last.slice(0, -3) : '') : last;
    if (!HANDLE.test(handle) || e.folder !== (kind === 'skill')) continue;
    out.push({ kind, scope, handle, space: level.space, path: kind === 'skill' ? `${e.path.replace(/\/+$/, '')}/` : e.path });
  }
  return out.sort((a, b) => a.handle.localeCompare(b.handle));
}

/**
 * Tells whether a source has changes not yet sent to Heartwood.
 *
 * Call: `hasUnsent(status, source)`.
 * Expects: the daemon status (or `null`) and a source.
 * Output: true when a pending change of that space lies at or below
 * the source's path.
 */
export function hasUnsent(status: HwStatus | null, source: Pick<SourceRow, 'space' | 'path'>): boolean {
  return unsentPaths(status, source).length > 0;
}

/**
 * Paths of a source with changes not yet sent.
 *
 * Call: `unsentPaths(status, source)`.
 * Output: the paths of the outbox rows of that space at or below the
 * source; `[]` without a status.
 */
export function unsentPaths(status: HwStatus | null, source: Pick<SourceRow, 'space' | 'path'>): string[] {
  if (!status) return [];
  const folder = source.path.endsWith('/');
  return status.pending
    .filter((p) => p.space === source.space && (folder ? p.path.startsWith(source.path) : p.path === source.path))
    .map((p) => p.path);
}

/**
 * Polish text of a failure of a CDC call about skills and agents.
 *
 * Call: `skillsError(e)` in a `catch`.
 * Expects: anything thrown by the CDC client.
 * Output: the text for `ADMIN_ONLY`, `PLAN_LIMIT` (with the limit),
 * `NOT_IN_PLAN`, `SOURCE_UNAVAILABLE`, `VERSION_CONFLICT`,
 * `RELEASE_CHECKS` (with CDC's messages) and `CONFLICT`; any other CDC
 * failure gets the shared dictionary text; a non-CDC failure a plain one.
 */
export function skillsError(e: unknown): string {
  if (!(e instanceof CdcError)) return 'Nie udało się. Spróbuj ponownie.';
  const dane = e.dane;
  if (e.status === 403 && dane.reason === 'ADMIN_ONLY') return 'Pozycje firmy zmienia admin firmy.';
  switch (e.code) {
    case 'PLAN_LIMIT': {
      const limit = typeof dane.limit === 'number' ? ` (${dane.limit})` : '';
      return `Plan firmy nie pozwala na więcej aktywnych pozycji tego rodzaju${limit}. Wyłącz inną i spróbuj ponownie.`;
    }
    case 'NOT_IN_PLAN':
      return 'Firma nie ma planu, który to obejmuje.';
    case 'SOURCE_UNAVAILABLE':
      return dane.source === 'platforma'
        ? 'CDC nie może sprawdzić planu w Platformie. Spróbuj później.'
        : 'CDC nie może odczytać plików z Heartwood. Spróbuj później.';
    case 'VERSION_CONFLICT':
      return 'Pozycja zmieniła się w międzyczasie. Odświeżyłem listę.';
    case 'RELEASE_CHECKS': {
      const checks = Array.isArray(dane.checks) ? dane.checks : [];
      const texts = checks.map((c) => (isObject(c) ? line(c.message) : null)).filter((t): t is string => t !== null);
      return `Wydanie odrzucone: ${texts.length ? texts.join('; ') : 'sprawdź podgląd jeszcze raz'}.`;
    }
    case 'CONFLICT':
      return 'Ta nazwa jest już zajęta w firmie albo zmiana jest nieaktualna. Zrób podgląd jeszcze raz.';
    default:
      return komunikat(refusalOf(e));
  }
}
