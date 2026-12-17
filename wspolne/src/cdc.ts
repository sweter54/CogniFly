// Shared client of the CDC v2 REST API, used by the Tauri app and (via
// esbuild) the plugin CLI. Browser-safe: no Node imports, `fetch` injected.
// It sends the person's token only to `https` and the configured host.
import { TASK_STATES, type Task, type TaskState } from './api.js';
import { ERROR_CODES, type ErrorCode, type Refusal } from './odpowiedzi.js';

/** Fetch-compatible function (global fetch or `@tauri-apps/plugin-http`). */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Time limit of one CDC call (its database may need ~15 s to wake up). */
export const CDC_TIMEOUT_MS = 25_000;

/** Longest context text CDC accepts, in code points. */
export const CONTEXT_MAX_CHARS = 20_000;

/** Longest machine name stored with a context, in code points. */
export const MACHINE_MAX_CHARS = 60;

/** Safety stop for paging through `mine` (pages of CDC's default size). */
const MAX_PAGES = 100;

/** Slot of a private work context: handover package or autosave. */
export type ContextSlot = 'package' | 'snapshot';

/**
 * Error of a CDC call. `code` and `powod` come from the response body
 * (`powod` is the rule code, read verbatim); `status` is 0 when there was
 * no HTTP answer. Local failures carry their dictionary code in `powod`.
 */
export class CdcError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly powod?: string;
  readonly dane: Record<string, unknown>;

  /**
   * Call: `new CdcError(409, { code: 'CONFLICT', powod: 'ZAJETE', dane })`.
   * Expects: the HTTP status (0 when none) and the parsed body parts.
   */
  constructor(status: number, init: { code?: string; powod?: string; dane?: Record<string, unknown> } = {}) {
    super(`CDC ${status}${init.powod ? ` ${init.powod}` : init.code ? ` ${init.code}` : ''}`);
    this.name = 'CdcError';
    this.status = status;
    this.code = init.code;
    this.powod = init.powod;
    this.dane = init.dane ?? {};
  }
}

/** One entry of the notification inbox (texts are data, never HTML). */
export interface CdcNotification {
  id: string;
  type: string;
  taskId?: string;
  title: string;
  createdAt: string;
  readAt?: string;
}

/** A stored private context. */
export interface ContextEntry { tekst: string; zapisano: string; maszyna: string }

/** Metadata of a stored context (no text). */
export interface ContextMeta { zadanie: string; slot: ContextSlot; zapisano: string; maszyna: string }

/** A result or history record as CDC returns it (opaque to the client). */
export type CdcRecord = Record<string, unknown>;

/** Fields of a new task (`POST /orgs/{org}/tasks`); `candidates` are `sub`s. */
export interface NewTask {
  title: string;
  description?: string;
  candidates: string[];
  /** Only the caller's own `sub` is accepted on the person route. */
  requester?: string;
  /** Idempotency key: a repeated create returns the existing task. */
  externalKey?: string;
  related?: string;
}

/** Client of one company's tasks in CDC (each call throws `CdcError`). */
export interface CdcClient {
  /** Creates a task as the person; CDC answers the existing one for a repeated `externalKey`. */
  create(body: NewTask): Promise<Task>;
  /** All tasks of the person (`mine=1`), every page, one entry per id. */
  mine(): Promise<Task[]>;
  /** One task. */
  task(id: string): Promise<Task>;
  /** Takes a free task; `version` adds `If-Match`. */
  take(id: string, version?: number): Promise<Task>;
  /** Changes state (`acceptor`, `note`, `progress` optional). */
  state(id: string, body: { state: TaskState; acceptor?: string; note?: string; progress?: string }, version?: number): Promise<Task>;
  /** Releases or hands over (`to`) a task. */
  release(id: string, body: { note?: string; to?: string; progress?: string }, version?: number): Promise<Task>;
  /** Replaces the candidates; the version is mandatory. */
  patch(id: string, body: { candidates: string[] }, version: number): Promise<Task>;
  /** Adds a work result (text only). */
  addResult(id: string, body: { text: string }): Promise<CdcRecord>;
  /** Work results of the task. */
  results(id: string): Promise<CdcRecord[]>;
  /** History of the task. */
  events(id: string): Promise<CdcRecord[]>;
  /** `sub`s of the people who may accept the task now (`GET /tasks/{id}/acceptors`). */
  acceptors(id: string): Promise<string[]>;
  /** `sub`s of the members of a space (`GET /spaces/{id}/members`). */
  spaceMembers(spaceId: string): Promise<string[]>;
  /** Saves a private context; `ZA_DLUGI` locally, `BRAK_MAGAZYNU` on 404/501. */
  contextPut(taskId: string, slot: ContextSlot, body: { tekst: string; maszyna: string }): Promise<void>;
  /** Reads a private context; `null` when there is none (404/501). */
  contextGet(taskId: string, slot: ContextSlot): Promise<ContextEntry | null>;
  /** Deletes a private context (missing is fine). */
  contextDelete(taskId: string, slot: ContextSlot): Promise<void>;
  /** Metadata of the person's contexts; empty when CDC has none (404/501). */
  contextList(): Promise<{ items: ContextMeta[] }>;
  /** Agents the person sees (company and own, also disabled ones). */
  agents(): Promise<CdcAgent[]>;
  /** Turns an agent on or off; `version` adds `If-Match`. Returns the agent. */
  setAgentStatus(id: string, status: 'aktywny' | 'wylaczony', version: number): Promise<CdcAgent>;
  /** The skills the person sees, in the same shape as agents (rights included); malformed entries are skipped. */
  skills(): Promise<CdcAgent[]>;
  /** The person's role in the company (`GET /orgs/{org}/me`): `admin`, `member`, or `null` when CDC does not say. */
  myRole(): Promise<string | null>;
  /** What the person gets and what they turned off for themselves (`GET /me/items?all=1`); malformed entries are skipped. */
  meItems(): Promise<CdcMeItem[]>;
  /** Turns a company or MCS item off (`off: true`, `PUT`) or back on (`DELETE`) for the person only. */
  setItemOff(kind: 'skill' | 'agent', id: string, off: boolean): Promise<void>;
  /** Installs the latest version of a catalog item for the whole company (admin; `POST /skills|agents/install`). */
  installFromCatalog(kind: 'skill' | 'agent', catalogKey: string): Promise<CdcInstalled>;
  /** Moves a catalog agent of the company to the latest catalog version (admin; `POST /agents/{id}/upgrade`). */
  upgradeAgent(id: string): Promise<CdcInstalled>;
  /**
   * Moves a catalog skill of the company to another catalog version, the latest without `version` (admin; `POST
   * /skills/{id}/upgrade`). CDC keeps the same id when no agent pins the skill, else answers a new row of the version.
   * An older CDC without the route answers 404.
   */
  upgradeSkill(id: string, version?: number): Promise<CdcInstalled>;
  /** Deletes a skill or agent for good (`DELETE /skills|agents/{id}`, 204); a company item needs the admin role. */
  deleteItem(kind: 'skill' | 'agent', id: string): Promise<void>;
  /** Creates a learning proposal; CDC masks `text`, `quote` and `sourceNote.text` and answers the masked one. */
  proposeWorkRule(body: NewWorkRuleProposal): Promise<WorkRuleProposal>;
  /**
   * Writes a company rule as the admin (`POST /work-rule-proposals` with
   * `source: 'admin'`): CDC creates the proposal already accepted and the
   * rule (or its new version) in one transaction and answers the masked text.
   */
  writeFirmRule(body: { text: string; replaces?: number; sessionId?: string }): Promise<{ proposal: WorkRuleProposal; rule?: WorkRule }>;
  /** Accepts a proposal; `releaseN` only for level `skill`. */
  acceptWorkRuleProposal(id: number, releaseN?: number): Promise<{ proposal: WorkRuleProposal; rule?: WorkRule }>;
  /** Rejects a proposal. */
  rejectWorkRuleProposal(id: number): Promise<WorkRuleProposal>;
  /** Marks a rule deleted (204). */
  deleteWorkRule(id: number): Promise<void>;
  /** Pins version `n` of a rule. */
  pinWorkRule(id: number, n: number): Promise<WorkRule>;
  /** Releases of a skill or agent, newest first (`GET /{skills|agents}/{id}/releases`). */
  itemReleases(kind: 'skill' | 'agent', id: string): Promise<ItemRelease[]>;
  /** Pins release `n` of a skill or agent (`POST /{skills|agents}/{id}/pin`). */
  pinItemRelease(kind: 'skill' | 'agent', id: string, n: number): Promise<void>;
  /** What releasing the source would do; changes nothing. */
  previewSource(target: ReleaseTarget): Promise<ReleasePreview>;
  /** Releases exactly the preview's files; returns the number of the new release. */
  releaseSource(target: ReleaseTarget, files: ReleaseFile[], note?: string): Promise<{ n: number }>;
  /** Unread notifications (first page) and the full unread count. */
  notifications(): Promise<{ items: CdcNotification[]; unread: number }>;
  /** Marks notifications read; returns how many CDC marked. */
  markRead(ids: string[]): Promise<number>;
  /** Rules that apply to the person (`GET /me/work-rules`): the company's first, then the person's own, and the known limits. */
  meWorkRules(): Promise<MeWorkRules>;
  /** Learning proposals the person may see (`GET /work-rule-proposals`), optionally of one status; malformed entries are skipped. */
  workRuleProposals(status?: WorkRuleProposalStatus): Promise<WorkRuleProposal[]>;
}

/** Options of `cdcClient`. */
export interface CdcClientOptions {
  /** Base URL of CDC from `GET /ja`; only `https` on `allowedHost` is used. */
  cdcUrl: string;
  /** The one host the token may be sent to (from the app/plugin config). */
  allowedHost: string;
  /** Returns the person's current token; called again after a 401. */
  token: () => Promise<string>;
  org: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
}


/** Where an agent or skill came from (CDC `source`). */
export type ItemSource = 'heartwood' | 'katalog' | 'wlasny';

/** An agent as the person sees it (`GET /orgs/{org}/agents`); other CDC fields are ignored. */
export interface CdcAgent {
  id: string;
  handle: string;
  title: string;
  scope: 'firma' | 'osoba';
  source: ItemSource;
  status: 'aktywny' | 'wylaczony';
  /** Counter for `If-Match` when changing the agent. */
  version: number;
  /** Number of the pinned release, when released from Heartwood. */
  pinnedRelease?: number;
  /** CDC says whether the person may change or delete the item; absent on an older CDC. */
  canEdit?: boolean;
  /** CDC says whether the person may preview and make releases of the item; absent on an older CDC. */
  canRelease?: boolean;
  /** First refusal when a right is missing (`ADMIN_ONLY`, `PERSON_ONLY`, `NOT_FROM_HEARTWOOD`). */
  reason?: string;
  /** Catalog item (`source: 'katalog'`): its key and the version the company has. */
  catalogKey?: string;
  catalogVersion?: number;
}

/** What CDC answers to an install or upgrade from the catalog (other fields ignored). */
export interface CdcInstalled { id: string; handle: string; title: string; catalogVersion?: number }

/**
 * One item of `GET /orgs/{org}/me/items?all=1`: what the person gets, or
 * turned off for themselves (`off`). Texts are written by people: data,
 * shown as plain text only. Download addresses and contents are not kept.
 */
export interface CdcMeItem {
  kind: 'skill' | 'agent';
  id: string;
  handle: string;
  scope: 'firma' | 'osoba';
  source: ItemSource;
  /** Pinned release number. */
  n?: number;
  /** Agent only: its skills as references (`x`, `mcs/<key>`, `moj/<handle>`). */
  skills?: string[];
  description?: string;
  /** Note of the pinned release. */
  note?: string;
  /** Readable name of who released the pinned release (`MCS` for the catalogue). */
  releasedBy?: string;
  /** The person turned it off for themselves. */
  off?: boolean;
  /** Agents of the person that still need this skill although it is off. */
  requiredBy?: string[];
  canEdit?: boolean;
  canRelease?: boolean;
  /** MCS item: its catalog key (the Platforma catalog tells where it came from). */
  catalogKey?: string;
}

/** One file of a release snapshot, exactly as the preview gives it. */
export interface ReleaseFile { path: string; versionId: string; sha256: string; size?: number; author?: string }

/** A finding of the preview; any one of them blocks the release. */
export interface ReleaseCheck { code: string; message: string; path?: string }

/** A lock with unsent changes under the released path. */
export interface ReleasePending { path: string; by?: string; since?: string }

/** What a release would change. */
export interface ReleaseDiff {
  added: { path: string; author?: string }[];
  changed: { path: string; author?: string }[];
  removed: { path: string }[];
  unchanged: number;
}

/** Answer of the release preview (`POST /orgs/{org}/releases/preview`). */
export interface ReleasePreview {
  exists: boolean;
  /** The pinned release, when the item already exists. */
  pinned?: { n: number; releasedAt?: string; releasedBy?: string };
  files: ReleaseFile[];
  diff: ReleaseDiff;
  pending: ReleasePending[];
  checks: ReleaseCheck[];
  /** Agents that use the skill. */
  agentsUsing: { id: string; handle: string; scope: string }[];
}

/** What is released: a skill or an agent of the company or of the person. */
export interface ReleaseTarget { kind: 'skill' | 'agent'; scope: 'firma' | 'osoba'; handle: string }

/** The skill or agent a rule or a proposal is about (`handle` only on rules). */
export interface WorkRuleSkill { kind: 'skill' | 'agent'; id: string; handle?: string }

/** A rule in force (CDC `WorkRule`): its pinned version's text; other CDC fields are ignored. */
export interface WorkRule {
  /** Number of the rule in the company (`/cognifly:naucz-usun <id>`). */
  id: number;
  scope: 'firma' | 'osoba';
  skill?: WorkRuleSkill;
  /** Pinned version; `text` is its content. */
  n: number;
  /** Highest version number. */
  versions: number;
  text: string;
  updatedAt?: string;
}

/** Limits of the company CDC knows; a missing key means no limit. */
export interface WorkRuleLimits { workRulesPerPerson?: number; firmWorkRules?: number; workRuleChars?: number }

/** `GET /me/work-rules`: the company's rules (they come first) and the person's own. */
export interface MeWorkRules { firma: WorkRule[]; osoba: WorkRule[]; limits: WorkRuleLimits }

/** State of a learning proposal. */
export type WorkRuleProposalStatus = 'nowa' | 'przyjeta' | 'odrzucona';

/** A learning proposal (CDC `WorkRuleProposal`); texts are already masked by CDC and are data, never HTML. */
export interface WorkRuleProposal {
  /** The `N` of `/cognifly:naucz-przyjmij N`. */
  id: number;
  /** Its author (an admin also sees `firma` proposals of others). */
  sub?: string;
  level: 'osoba' | 'skill' | 'firma';
  skill?: WorkRuleSkill;
  replacesRuleId?: number;
  text: string;
  /**
   * `auto_memory`: from Claude's notes (`sourceNote`); `wypowiedz`: from
   * what the person said (`quote`); `admin`: a company rule the admin wrote
   * with `/cognifly:naucz-zasada-firmy` (accepted at once).
   */
  source: 'auto_memory' | 'wypowiedz' | 'admin';
  quote?: string;
  sourceNote?: { file: string; text: string };
  status: WorkRuleProposalStatus;
  releaseN?: number;
  /** Scope of the proposal's skill or agent when it was made: `firma` for a company skill (the admin accepts it). */
  itemScope?: 'osoba' | 'firma';
  /** `sub` of who accepted or rejected it. */
  decidedBy?: string;
  createdAt: string;
}

/** Status and parsed JSON body of a successful call. */
interface Answer { status: number; body: unknown }

/** One request to send. */
interface Call { method: string; path: string; body?: unknown; version?: number }

/**
 * Builds a local error carrying a dictionary code (no HTTP answer).
 *
 * Call: `local('ZA_DLUGI')`.
 * Output: a `CdcError` with status 0 and that code in `powod`.
 */
function local(powod: ErrorCode, code?: string): CdcError {
  return new CdcError(0, { powod, code });
}

/**
 * Checks that a value is a plain object.
 *
 * Call: `isObject(json)`.
 * Output: true for non-null, non-array objects.
 */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Counts Unicode code points (the unit of CDC's text limits).
 *
 * Call: `codePoints('a😀')` gives 2.
 * Expects: any string.
 */
function codePoints(text: string): number {
  return text.length <= CONTEXT_MAX_CHARS ? text.length : Array.from(text).length;
}

/**
 * Validates the CDC base URL against the allowed host.
 *
 * Call: `resolveBase('https://cdc.example/', 'cdc.example')`.
 * Expects: any strings.
 * Output: the base without a trailing slash, or `undefined` when the
 * URL is unparsable, not `https`, carries credentials or is another host.
 */
function resolveBase(cdcUrl: string, allowedHost: string): string | undefined {
  let url: URL;
  try { url = new URL(cdcUrl); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined;
  if (url.host !== allowedHost.trim().toLowerCase()) return undefined;
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/**
 * Parses a response text as JSON.
 *
 * Call: `parseJson('{"a":1}')`.
 * Output: `{ ok: true, value }`; empty text gives `value: undefined`,
 * text that is not JSON gives `ok: false`.
 */
function parseJson(text: string): { ok: boolean; value?: unknown } {
  if (text === '') return { ok: true };
  try { return { ok: true, value: JSON.parse(text) as unknown }; } catch { return { ok: false }; }
}

/**
 * Turns a failed response into a `CdcError`.
 *
 * Call: `failure(409, '{"code":"CONFLICT","powod":"ZAJETE"}')`.
 * Expects: a non-2xx status and its raw body text.
 * Output: error with `code`, `powod` (strings only) and the other fields
 * in `dane`; an unreadable body gives an error with just the status.
 */
function failure(status: number, text: string): CdcError {
  const parsed = parseJson(text).value;
  if (!isObject(parsed)) return new CdcError(status);
  const { code, powod, ...dane } = parsed;
  return new CdcError(status, {
    code: typeof code === 'string' ? code : undefined,
    powod: typeof powod === 'string' ? powod : undefined,
    dane,
  });
}

/**
 * Sends one HTTP request with a time limit and reads its text.
 *
 * Call: `exchange(fetchFn, url, init, 25000)`.
 * Expects: a validated URL and a built `init` (without `signal`).
 * Output: status and body text.
 * Throws: `CdcError` with `CDC_NIEDOSTEPNE` on network failure or timeout.
 */
async function exchange(fetchFn: FetchFn, url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { ...init, signal: controller.signal });
    return { status: response.status, text: await response.text() };
  } catch {
    throw local('CDC_NIEDOSTEPNE');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds the request headers.
 *
 * Call: `headersOf(token, call)`.
 * Output: `Authorization`, `Accept`, `Content-Type` (with a body) and
 * `If-Match: "<version>"` (with a version).
 */
function headersOf(token: string, call: Call): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  if (call.body !== undefined) headers['Content-Type'] = 'application/json';
  if (call.version !== undefined) headers['If-Match'] = `"${call.version}"`;
  return headers;
}

/**
 * Checks a task read from CDC.
 *
 * Call: `assertKnownState(task)`.
 * Expects: a task as CDC returned it.
 * Output: the same task.
 * Throws: `CdcError` with `CDC_NIEZGODNE` when the state is not one of
 * the five (CDC still speaks v1); the task must then not be shown.
 */
export function assertKnownState(t: Task): Task {
  if (!isObject(t) || !(TASK_STATES as readonly unknown[]).includes((t as { state?: unknown }).state)) {
    throw local('CDC_NIEZGODNE');
  }
  return t;
}

/**
 * Picks the array of `items` from a list answer.
 *
 * Call: `itemsOf(body)`.
 * Throws: `CdcError` `CDC_NIEZGODNE` when the body has no `items` array.
 */
function itemsOf(body: unknown): unknown[] {
  if (isObject(body) && Array.isArray(body.items)) return body.items;
  throw local('CDC_NIEZGODNE');
}

/**
 * Reads a list of people as `sub`s.
 *
 * Call: `subsOf(body)`.
 * Expects: a plain array or `{ items }` whose entries are `sub` strings or
 * objects with a string `sub` (space members); anything else is skipped.
 * Output: the distinct non-empty `sub`s.
 * Throws: `CdcError` `CDC_NIEZGODNE` when the body is no list.
 */
function subsOf(body: unknown): string[] {
  const list = Array.isArray(body) ? body : isObject(body) && Array.isArray(body.items) ? body.items : null;
  if (list === null) throw local('CDC_NIEZGODNE');
  const subs = list.map((x) => (typeof x === 'string' ? x : isObject(x) && typeof x.sub === 'string' ? x.sub : '')).filter((x) => x !== '');
  return [...new Set(subs)];
}

/**
 * Picks the array of a plain-list answer (results, history).
 *
 * Call: `listOf(body)`.
 * Throws: `CdcError` `CDC_NIEZGODNE` when the body is not an array.
 */
function listOf(body: unknown): CdcRecord[] {
  if (Array.isArray(body) && body.every(isObject)) return body;
  throw local('CDC_NIEZGODNE');
}

/**
 * Runs a call and maps "no such route or entry" to a fallback.
 *
 * Call: `orMissing(() => request(...), null)`.
 * Output: the call's result, or `fallback` on HTTP 404 and 501.
 */
async function orMissing<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof CdcError && (e.status === 404 || e.status === 501)) return fallback;
    throw e;
  }
}

/**
 * Creates the client of one company's tasks in CDC.
 *
 * Call: `cdcClient({ cdcUrl, allowedHost, token, org })`.
 * Expects: `cdcUrl` from `GET /ja`, `allowedHost` from local config.
 * Output: a `CdcClient`. Every call first checks `https` and the host
 * (a refusal sends nothing, not even the token), sends the person's
 * token, times out after 25 s as `CDC_NIEDOSTEPNE` and, on 401, asks
 * `token()` once more and repeats the call once.
 * Throws (from calls): `CdcError`; use `refusalOf` for the text.
 */
export function cdcClient(opts: CdcClientOptions): CdcClient {
  const base = resolveBase(opts.cdcUrl, opts.allowedHost);
  const fetchFn: FetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? CDC_TIMEOUT_MS;
  const orgPath = `/orgs/${encodeURIComponent(opts.org)}`;
  const taskPath = (id: string): string => `${orgPath}/tasks/${encodeURIComponent(id)}`;
  const ctxPath = (id: string, slot: ContextSlot): string => `${orgPath}/me/context/${encodeURIComponent(id)}/${slot}`;
  const wrpPath = (id: number): string => `${orgPath}/work-rule-proposals/${encodeURIComponent(String(id))}`;
  const rulePath = (id: number): string => `${orgPath}/work-rules/${encodeURIComponent(String(id))}`;
  const itemPath = (kind: 'skill' | 'agent', id: string): string => `${orgPath}/${kind === 'agent' ? 'agents' : 'skills'}/${encodeURIComponent(id)}`;

  /** One attempt with the given token. */
  async function attempt(token: string, call: Call): Promise<{ status: number; text: string }> {
    const init: RequestInit = {
      method: call.method,
      headers: headersOf(token, call),
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      redirect: 'manual',
    };
    return exchange(fetchFn, `${base}${call.path}`, init, timeoutMs);
  }

  /** Sends a call; one token refresh on 401; throws on non-2xx. */
  async function send(call: Call): Promise<Answer> {
    if (base === undefined) throw new CdcError(0, { code: 'ADRES_CDC' });
    let out = await attempt(await opts.token(), call);
    if (out.status === 401) out = await attempt(await opts.token(), call);
    if (out.status < 200 || out.status > 299) throw failure(out.status, out.text);
    const parsed = parseJson(out.text);
    if (!parsed.ok) throw local('CDC_NIEZGODNE');
    return { status: out.status, body: parsed.value };
  }

  /** A call returning a task. */
  const taskCall = async (call: Call): Promise<Task> => assertKnownState((await send(call)).body as Task);

  /** Sends a call; a failure with a listed status gets that dictionary code. */
  async function retag(call: Call, tags: Record<number, ErrorCode>): Promise<Answer> {
    try {
      return await send(call);
    } catch (e) {
      if (!(e instanceof CdcError) || tags[e.status] === undefined) throw e;
      throw new CdcError(e.status, { code: e.code, powod: tags[e.status], dane: e.dane });
    }
  }

  return {
    async mine() {
      const byId = new Map<string, Task>();
      let cursor: string | undefined;
      const seen = new Set<string>();
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`;
        const { body } = await send({ method: 'GET', path: `${orgPath}/tasks?mine=1${query}` });
        for (const item of itemsOf(body)) {
          const t = assertKnownState(item as Task);
          const prev = byId.get(t.id);
          if (prev === undefined || t.version >= prev.version) byId.set(t.id, t);
        }
        const next = isObject(body) && typeof body.next === 'string' ? body.next : undefined;
        if (next === undefined || seen.has(next)) break;
        seen.add(next);
        cursor = next;
      }
      return [...byId.values()];
    },
    create: (body) => taskCall({ method: 'POST', path: `${orgPath}/tasks`, body }),
    task: (id) => taskCall({ method: 'GET', path: taskPath(id) }),
    take: (id, version) => taskCall({ method: 'POST', path: `${taskPath(id)}/take`, version }),
    state: (id, body, version) => taskCall({ method: 'POST', path: `${taskPath(id)}/state`, body, version }),
    release: (id, body, version) => taskCall({ method: 'POST', path: `${taskPath(id)}/release`, body, version }),
    async patch(id, body, version) {
      if (typeof version !== 'number') throw new TypeError('patch requires the task version (If-Match)');
      return taskCall({ method: 'PATCH', path: taskPath(id), body, version });
    },
    async addResult(id, body) {
      const { body: out } = await send({ method: 'POST', path: `${taskPath(id)}/results`, body });
      if (!isObject(out)) throw local('CDC_NIEZGODNE');
      return out;
    },
    async results(id) {
      return listOf((await send({ method: 'GET', path: `${taskPath(id)}/results` })).body);
    },
    async acceptors(id) {
      const { body } = await send({ method: 'GET', path: `${taskPath(id)}/acceptors` });
      return subsOf(body);
    },
    async spaceMembers(spaceId) {
      const { body } = await send({ method: 'GET', path: `${orgPath}/spaces/${encodeURIComponent(spaceId)}/members` });
      return subsOf(body);
    },
    async events(id) {
      return listOf((await send({ method: 'GET', path: `${taskPath(id)}/events` })).body);
    },
    async contextPut(taskId, slot, body) {
      if (codePoints(body.tekst) > CONTEXT_MAX_CHARS) throw local('ZA_DLUGI');
      const maszyna = Array.from(body.maszyna).slice(0, MACHINE_MAX_CHARS).join('');
      await retag(
        { method: 'PUT', path: ctxPath(taskId, slot), body: { tekst: body.tekst, maszyna } },
        { 404: 'BRAK_MAGAZYNU', 501: 'BRAK_MAGAZYNU', 409: 'ZA_DUZO' },
      );
    },
    contextGet: (taskId, slot) =>
      orMissing(async () => {
        const { body } = await send({ method: 'GET', path: ctxPath(taskId, slot) });
        if (!isObject(body) || typeof body.tekst !== 'string') throw local('CDC_NIEZGODNE');
        return { tekst: body.tekst, zapisano: String(body.zapisano ?? ''), maszyna: String(body.maszyna ?? '') };
      }, null),
    contextDelete: (taskId, slot) =>
      orMissing(async () => { await send({ method: 'DELETE', path: ctxPath(taskId, slot) }); }, undefined),
    contextList: () =>
      orMissing(async () => {
        const { body } = await send({ method: 'GET', path: `${orgPath}/me/context` });
        const items = itemsOf(body).filter(isObject).map((m) => ({
          zadanie: String(m.zadanie), slot: m.slot as ContextSlot, zapisano: String(m.zapisano), maszyna: String(m.maszyna),
        }));
        return { items };
      }, { items: [] }),
    async agents() {
      const { body } = await send({ method: 'GET', path: `${orgPath}/agents` });
      const list = Array.isArray(body) ? body : itemsOf(body);
      return list.filter(isObject).map(toAgent);
    },
    async skills() {
      const { body } = await send({ method: 'GET', path: `${orgPath}/skills` });
      const list = Array.isArray(body) ? body : itemsOf(body);
      const out: CdcAgent[] = [];
      for (const v of list) {
        if (!isObject(v)) continue;
        try {
          out.push(toAgent(v));
        } catch {
          // an item of a shape this client does not know is not offered for release
        }
      }
      return out;
    },
    async myRole() {
      const { body } = await send({ method: 'GET', path: `${orgPath}/me` });
      return isObject(body) && typeof body.role === 'string' ? body.role : null;
    },
    async meItems() {
      const { body } = await send({ method: 'GET', path: `${orgPath}/me/items?all=1` });
      const out: CdcMeItem[] = [];
      for (const v of Array.isArray(body) ? body : itemsOf(body)) {
        const item = isObject(v) ? toMeItem(v) : null;
        if (item) out.push(item);
      }
      return out;
    },
    async setItemOff(kind, id, off) {
      await send({ method: off ? 'PUT' : 'DELETE', path: `${orgPath}/me/items/${kind}/${encodeURIComponent(id)}/off` });
    },
    async installFromCatalog(kind, catalogKey) {
      const { body } = await send({ method: 'POST', path: `${orgPath}/${kind === 'agent' ? 'agents' : 'skills'}/install`, body: { catalogKey } });
      return toInstalled(body);
    },
    async deleteItem(kind, id) {
      await send({ method: 'DELETE', path: itemPath(kind, id) });
    },
    async upgradeAgent(id) {
      const { body } = await send({ method: 'POST', path: `${orgPath}/agents/${encodeURIComponent(id)}/upgrade`, body: {} });
      return toInstalled(body);
    },
    async upgradeSkill(id, version) {
      const { body } = await send({
        method: 'POST', path: `${orgPath}/skills/${encodeURIComponent(id)}/upgrade`, body: version === undefined ? {} : { version },
      });
      return toInstalled(body);
    },
    async setAgentStatus(id, status, version) {
      const { body } = await send({ method: 'PATCH', path: `${orgPath}/agents/${encodeURIComponent(id)}`, body: { status }, version });
      if (!isObject(body)) throw local('CDC_NIEZGODNE');
      return toAgent(body);
    },
    async proposeWorkRule(input) {
      return proposalOf((await send({ method: 'POST', path: `${orgPath}/work-rule-proposals`, body: input })).body);
    },
    async writeFirmRule(input) {
      const body: NewWorkRuleProposal = {
        level: 'firma', source: 'admin', text: input.text,
        ...(input.replaces !== undefined ? { replaces: input.replaces } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      };
      const answer = (await send({ method: 'POST', path: `${orgPath}/work-rule-proposals`, body })).body;
      // the accepted proposal alone, or with its rule like an accept
      if (!isObject(answer) || !isObject(answer.proposal)) return { proposal: proposalOf(answer) };
      const rule = isObject(answer.rule) ? toWorkRule(answer.rule) : null;
      return { proposal: proposalOf(answer.proposal), ...(rule ? { rule } : {}) };
    },
    async acceptWorkRuleProposal(id, releaseN) {
      const { body } = await send({ method: 'POST', path: `${wrpPath(id)}/accept`, body: releaseN === undefined ? {} : { releaseN } });
      if (!isObject(body)) throw local('CDC_NIEZGODNE');
      const rule = isObject(body.rule) ? toWorkRule(body.rule) : null;
      return { proposal: proposalOf(body.proposal), ...(rule ? { rule } : {}) };
    },
    async rejectWorkRuleProposal(id) {
      return proposalOf((await send({ method: 'POST', path: `${wrpPath(id)}/reject`, body: {} })).body);
    },
    async deleteWorkRule(id) {
      await send({ method: 'DELETE', path: rulePath(id) });
    },
    async pinWorkRule(id, n) {
      const { body } = await send({ method: 'POST', path: `${rulePath(id)}/pin`, body: { n } });
      const rule = isObject(body) ? toWorkRule(body) : null;
      if (!rule) throw local('CDC_NIEZGODNE');
      return rule;
    },
    async itemReleases(kind, id) {
      const { body } = await send({ method: 'GET', path: `${itemPath(kind, id)}/releases` });
      if (!Array.isArray(body)) throw local('CDC_NIEZGODNE');
      return body.filter((r): r is Record<string, unknown> => isObject(r) && typeof r.n === 'number').map((r) => ({
        n: r.n as number, pinned: r.pinned === true, ...(typeof r.note === 'string' ? { note: r.note } : {}),
      }));
    },
    async pinItemRelease(kind, id, n) {
      await send({ method: 'POST', path: `${itemPath(kind, id)}/pin`, body: { n } });
    },
    async previewSource(target) {
      const { body } = await send({ method: 'POST', path: `${orgPath}/releases/preview`, body: target });
      return toPreview(body);
    },
    async releaseSource(target, files, note) {
      const { body } = await send({ method: 'POST', path: `${orgPath}/releases`, body: { ...target, files, ...(note ? { note } : {}) } });
      const n = isObject(body) && isObject(body.release) ? body.release.n : undefined;
      if (typeof n !== 'number') throw local('CDC_NIEZGODNE');
      return { n };
    },
    async notifications() {
      const { body } = await send({ method: 'GET', path: `${orgPath}/notifications?unread=1` });
      const items = itemsOf(body) as CdcNotification[];
      const unread = isObject(body) && typeof body.unread === 'number' ? body.unread : items.length;
      return { items, unread };
    },
    async markRead(ids) {
      const { body } = await send({ method: 'POST', path: `${orgPath}/notifications/read`, body: { ids } });
      return isObject(body) && typeof body.marked === 'number' ? body.marked : 0;
    },
    async meWorkRules() {
      const { body } = await send({ method: 'GET', path: `${orgPath}/me/work-rules` });
      if (!isObject(body) || !Array.isArray(body.firma) || !Array.isArray(body.osoba)) throw local('CDC_NIEZGODNE');
      const rules = (list: unknown[], scope: WorkRule['scope']): WorkRule[] =>
        list.map((v) => (isObject(v) ? toWorkRule(v) : null)).filter((r): r is WorkRule => r !== null && r.scope === scope);
      return { firma: rules(body.firma, 'firma'), osoba: rules(body.osoba, 'osoba'), limits: toLimits(body.limits) };
    },
    async workRuleProposals(status) {
      const { body } = await send({ method: 'GET', path: `${orgPath}/work-rule-proposals${status ? `?status=${status}` : ''}` });
      const list = Array.isArray(body) ? body : itemsOf(body);
      return list.map((v) => (isObject(v) ? toProposal(v) : null)).filter((p): p is WorkRuleProposal => p !== null);
    },
  };
}

/**
 * Reads an agent from CDC's answer.
 *
 * Call: `toAgent(record)`.
 * Expects: one element of the agents list.
 * Output: the agent with the fields the app uses.
 * Throws: `CdcError` `CDC_NIEZGODNE` for a missing id, handle, scope,
 * status or version.
 */
function toAgent(v: Record<string, unknown>): CdcAgent {
  const { id, handle, title, scope, source, status, version, pinnedRelease, canEdit, canRelease, reason, catalogKey, catalogVersion } = v;
  if (typeof id !== 'string' || typeof handle !== 'string' || typeof version !== 'number') throw local('CDC_NIEZGODNE');
  if (scope !== 'firma' && scope !== 'osoba') throw local('CDC_NIEZGODNE');
  if (status !== 'aktywny' && status !== 'wylaczony') throw local('CDC_NIEZGODNE');
  return {
    id, handle, scope, status, version,
    title: typeof title === 'string' ? title : handle,
    source: source === 'katalog' || source === 'heartwood' ? source : 'wlasny',
    ...(typeof pinnedRelease === 'number' ? { pinnedRelease } : {}),
    ...(typeof canEdit === 'boolean' ? { canEdit } : {}),
    ...(typeof canRelease === 'boolean' ? { canRelease } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
    ...(typeof catalogKey === 'string' ? { catalogKey } : {}),
    ...(typeof catalogVersion === 'number' && Number.isInteger(catalogVersion) ? { catalogVersion } : {}),
  };
}

/**
 * Reads CDC's answer to an install or upgrade from the catalog.
 *
 * Call: `toInstalled(body)`.
 * Expects: the item as CDC returns it (skill or agent).
 * Output: its id, handle, title (the handle when missing) and catalog version.
 * Throws: `CdcError` `CDC_NIEZGODNE` without an id or handle.
 */
function toInstalled(v: unknown): CdcInstalled {
  if (!isObject(v) || typeof v.id !== 'string' || typeof v.handle !== 'string') throw local('CDC_NIEZGODNE');
  return {
    id: v.id, handle: v.handle, title: typeof v.title === 'string' ? v.title : v.handle,
    ...(typeof v.catalogVersion === 'number' && Number.isInteger(v.catalogVersion) ? { catalogVersion: v.catalogVersion } : {}),
  };
}

/**
 * Reads a list of strings.
 *
 * Call: `strings(v)`.
 * Output: the strings of an array, or `undefined` when `v` is not an
 * array of strings.
 */
function strings(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : undefined;
}

/** Positive whole number, else `undefined`. */
function count(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined;
}

/**
 * Reads the skill of a rule or proposal.
 *
 * Call: `toRuleSkill(v)`.
 * Output: kind, id and (when a string) handle; `undefined` otherwise.
 */
function toRuleSkill(v: unknown): WorkRuleSkill | undefined {
  if (!isObject(v) || (v.kind !== 'skill' && v.kind !== 'agent') || typeof v.id !== 'string') return undefined;
  return { kind: v.kind, id: v.id, ...(typeof v.handle === 'string' ? { handle: v.handle } : {}) };
}

/**
 * Reads one rule of `/me/work-rules`.
 *
 * Call: `toWorkRule(record)`.
 * Output: the rule; `null` without a positive id, a known scope, a text
 * or the version numbers.
 */
function toWorkRule(v: Record<string, unknown>): WorkRule | null {
  const id = count(v.id);
  const n = count(v.n);
  const versions = count(v.versions);
  if (id === undefined || n === undefined || versions === undefined) return null;
  if ((v.scope !== 'firma' && v.scope !== 'osoba') || typeof v.text !== 'string') return null;
  const skill = toRuleSkill(v.skill);
  return {
    id, scope: v.scope, n, versions, text: v.text,
    ...(skill ? { skill } : {}),
    ...(typeof v.updatedAt === 'string' ? { updatedAt: v.updatedAt } : {}),
  };
}

/**
 * Reads the limits of `/me/work-rules`.
 *
 * Call: `toLimits(body.limits)`.
 * Output: only the three known keys with a whole, non-negative value.
 */
function toLimits(v: unknown): WorkRuleLimits {
  const out: WorkRuleLimits = {};
  if (!isObject(v)) return out;
  for (const key of ['workRulesPerPerson', 'firmWorkRules', 'workRuleChars'] as const) {
    const x = v[key];
    if (typeof x === 'number' && Number.isInteger(x) && x >= 0) out[key] = x;
  }
  return out;
}

/**
 * Reads one proposal of `/work-rule-proposals`.
 *
 * Call: `toProposal(record)`.
 * Output: the proposal; `null` without a positive id, a known level,
 * source and status, a text or a creation time. A source note counts
 * only with both a file name and a text.
 */
function toProposal(v: Record<string, unknown>): WorkRuleProposal | null {
  const id = count(v.id);
  const { level, source, status, text, createdAt, quote, sourceNote } = v;
  if (id === undefined || typeof text !== 'string' || typeof createdAt !== 'string') return null;
  if (level !== 'osoba' && level !== 'skill' && level !== 'firma') return null;
  if (source !== 'auto_memory' && source !== 'wypowiedz' && source !== 'admin') return null;
  if (status !== 'nowa' && status !== 'przyjeta' && status !== 'odrzucona') return null;
  const skill = toRuleSkill(v.skill);
  const replacesRuleId = count(v.replacesRuleId);
  const releaseN = count(v.releaseN);
  const note = isObject(sourceNote) && typeof sourceNote.file === 'string' && typeof sourceNote.text === 'string'
    ? { file: sourceNote.file, text: sourceNote.text } : undefined;
  return {
    id, level, text, source, status, createdAt,
    ...(typeof v.sub === 'string' && v.sub !== '' ? { sub: v.sub } : {}),
    ...(skill ? { skill } : {}),
    ...(replacesRuleId !== undefined ? { replacesRuleId } : {}),
    ...(typeof quote === 'string' && quote !== '' ? { quote } : {}),
    ...(note ? { sourceNote: note } : {}),
    ...(releaseN !== undefined ? { releaseN } : {}),
    ...(v.itemScope === 'osoba' || v.itemScope === 'firma' ? { itemScope: v.itemScope } : {}),
    ...(typeof v.decidedBy === 'string' && v.decidedBy !== '' ? { decidedBy: v.decidedBy } : {}),
  };
}

/**
 * Reads one item of `/me/items`.
 *
 * Call: `toMeItem(record)`.
 * Expects: one element of the list.
 * Output: the item with the fields the app uses (optional ones only
 * when of the right type); `null` without a kind, id, handle or scope.
 */
function toMeItem(v: Record<string, unknown>): CdcMeItem | null {
  const { kind, id, handle, scope, source, n, description, note, releasedBy, off, canEdit, canRelease, catalogKey } = v;
  if ((kind !== 'skill' && kind !== 'agent') || typeof id !== 'string' || typeof handle !== 'string') return null;
  if (scope !== 'firma' && scope !== 'osoba') return null;
  const skills = strings(v.skills);
  const requiredBy = strings(v.requiredBy);
  return {
    kind, id, handle, scope,
    source: source === 'katalog' || source === 'heartwood' ? source : 'wlasny',
    ...(typeof n === 'number' && Number.isInteger(n) ? { n } : {}),
    ...(skills ? { skills } : {}),
    ...(typeof description === 'string' ? { description } : {}),
    ...(typeof note === 'string' ? { note } : {}),
    ...(typeof releasedBy === 'string' ? { releasedBy } : {}),
    ...(typeof off === 'boolean' ? { off } : {}),
    ...(requiredBy ? { requiredBy } : {}),
    ...(typeof canEdit === 'boolean' ? { canEdit } : {}),
    ...(typeof canRelease === 'boolean' ? { canRelease } : {}),
    ...(typeof catalogKey === 'string' ? { catalogKey } : {}),
  };
}

/**
 * Reads the release preview from CDC's answer.
 *
 * Call: `toPreview(body)`.
 * Expects: the body of `POST releases/preview`.
 * Output: the preview; lists missing in the answer are empty.
 * Throws: `CdcError` `CDC_NIEZGODNE` when the body is not an object or a
 * file lacks `path`, `versionId` or `sha256`.
 */
function toPreview(body: unknown): ReleasePreview {
  if (!isObject(body)) throw local('CDC_NIEZGODNE');
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);
  const files = list(body.files).map((f): ReleaseFile => {
    if (typeof f.path !== 'string' || typeof f.versionId !== 'string' || typeof f.sha256 !== 'string') throw local('CDC_NIEZGODNE');
    return {
      path: f.path, versionId: f.versionId, sha256: f.sha256,
      ...(typeof f.size === 'number' ? { size: f.size } : {}),
      ...(typeof f.author === 'string' ? { author: f.author } : {}),
    };
  });
  const diff = isObject(body.diff) ? body.diff : {};
  const paths = (v: unknown): { path: string; author?: string }[] =>
    list(v).filter((x) => typeof x.path === 'string').map((x) => ({ path: String(x.path), ...(typeof x.author === 'string' ? { author: x.author } : {}) }));
  const pinned = isObject(body.pinned) && typeof body.pinned.n === 'number'
    ? { n: body.pinned.n, ...(typeof body.pinned.releasedAt === 'string' ? { releasedAt: body.pinned.releasedAt } : {}), ...(typeof body.pinned.releasedBy === 'string' ? { releasedBy: body.pinned.releasedBy } : {}) }
    : undefined;
  return {
    exists: body.exists === true,
    ...(pinned ? { pinned } : {}),
    files,
    diff: { added: paths(diff.added), changed: paths(diff.changed), removed: paths(diff.removed).map((x) => ({ path: x.path })), unchanged: typeof diff.unchanged === 'number' ? diff.unchanged : 0 },
    pending: list(body.pending).filter((x) => typeof x.path === 'string').map((x) => ({
      path: String(x.path), ...(typeof x.by === 'string' ? { by: x.by } : {}), ...(typeof x.since === 'string' ? { since: x.since } : {}),
    })),
    checks: list(body.checks).filter((x) => typeof x.code === 'string').map((x) => ({
      code: String(x.code), message: typeof x.message === 'string' ? x.message : '', ...(typeof x.path === 'string' ? { path: x.path } : {}),
    })),
    agentsUsing: list(body.agentsUsing).filter((x) => typeof x.id === 'string' && typeof x.handle === 'string').map((x) => ({
      id: String(x.id), handle: String(x.handle), scope: String(x.scope ?? ''),
    })),
  };
}

/**
 * Picks a string field.
 *
 * Call: `str(dane, 'stan')`.
 * Output: the value when it is a string, else `undefined`.
 */
function str(dane: Record<string, unknown>, key: string): string | undefined {
  const v = dane[key];
  return typeof v === 'string' ? v : undefined;
}

/**
 * Picks the data fields of a refusal that CDC attached.
 *
 * Call: `refusalData(error.dane)`.
 * Output: only the known fields with the right type (`stan`,
 * `dozwolone`, `wlasciciel`, `wymagana_rola`, `pole`, `wersja`).
 */
function refusalData(dane: Record<string, unknown>): Omit<Refusal, 'kod'> {
  const out: Omit<Refusal, 'kod'> = {};
  for (const key of ['stan', 'wlasciciel', 'wymagana_rola', 'pole'] as const) {
    const v = str(dane, key);
    if (v !== undefined) out[key] = v;
  }
  const allowed = dane.dozwolone;
  if (Array.isArray(allowed) && allowed.every((x) => typeof x === 'string')) out.dozwolone = allowed as string[];
  if (typeof dane.wersja === 'number' && Number.isInteger(dane.wersja)) out.wersja = dane.wersja;
  return out;
}

/**
 * Turns a CDC error into a refusal of the shared dictionary.
 *
 * Call: `refusalOf(error)`.
 * Expects: a `CdcError`.
 * Output: when `powod` is a dictionary code, that code with its data
 * fields; else 403 `NO_ACCESS` gives `BRAK_DOSTEPU_FIRMY` and 404 gives
 * `NIE_ZNALEZIONO`; otherwise `BLAD` with the HTTP status. A rule code is
 * never guessed from the status.
 */
export function refusalOf(e: CdcError): Refusal {
  const known = (ERROR_CODES as readonly string[]).find((c) => c === e.powod) as ErrorCode | undefined;
  if (known !== undefined) return { kod: known, ...refusalData(e.dane) };
  if (e.status === 403 && e.code === 'NO_ACCESS') return { kod: 'BRAK_DOSTEPU_FIRMY' };
  if (e.status === 404) return { kod: 'NIE_ZNALEZIONO' };
  return e.status > 0 ? { kod: 'BLAD', status: e.status } : { kod: 'BLAD' };
}

/** Body of `POST /work-rule-proposals` (CDC#50 `NewWorkRuleProposal`). */
export interface NewWorkRuleProposal {
  level: WorkRuleProposal['level']; text: string; source: WorkRuleProposal['source'];
  quote?: string; sourceNote?: { file: string; text: string }; sessionId?: string;
  skill?: { kind: 'skill' | 'agent'; id: string }; replaces?: number;
}

/** One release of a skill or agent as CDC lists it. */
export interface ItemRelease { n: number; note?: string; pinned: boolean }

/**
 * Reads a proposal from CDC's answer to a change.
 *
 * Call: `proposalOf(body)`.
 * Throws: `CdcError` `CDC_NIEZGODNE` when it is not one.
 */
function proposalOf(v: unknown): WorkRuleProposal {
  const p = isObject(v) ? toProposal(v) : null;
  if (!p) throw local('CDC_NIEZGODNE');
  return p;
}
