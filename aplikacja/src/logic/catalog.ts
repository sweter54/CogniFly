// The Platforma catalog of a company as the skills screen reads it
// (`GET /catalog?product=cdc&org=`, the person's token): items MCS made
// available to the company, now or on request, and where an accepted
// external item came from. Also the skills MCS found in its sources but has
// not accepted yet ("Do zamówienia", `GET /catalog/findings`) and the
// company admin's request to accept one (`POST /catalog/requests`). Pure
// functions apart from the two calls, which get the request function; every
// text stays data.
import { ApiError } from './errors.js';
import { stringField, type JsonResponse } from './http.js';
import { DESCRIPTION_CHARS, prose } from './skills.js';
import { clip } from './text.js';

/** Where an accepted external item came from (Platforma `CatalogOrigin`). */
export interface CatalogOrigin {
  type: 'external';
  /** `owner/name` on github.com. */
  repo: string;
  /** Folder of the skill in the repository (`''` = its root). */
  path: string;
  /** 40-hex SHA the package was copied from. */
  commit: string;
  /** SPDX id of the repository licence, or `null`. */
  licence: string | null;
  /** A `LICENSE*` file in the skill folder, or `null`. */
  licenceFile: string | null;
  /** The package has text scripts. */
  scripts: boolean;
}

/** One catalog item the company may see. */
export interface CatalogEntry {
  key: string;
  kind: 'skill' | 'agent';
  handle: string;
  title: string;
  description: string | null;
  /** Latest published version. */
  version: number;
  /** Installable now, or listed with "ask MCS for it". */
  availableTo: 'yes' | 'on-request';
  /** `null` for MCS's own items. */
  origin: CatalogOrigin | null;
}

/**
 * Path of the company's page in the Platforma panel where an admin asks MCS
 * for an item (`{org}` replaced). The anchor `#katalog-<key>` (key without
 * `-vN`) leads to that item's request form.
 */
export const REQUEST_PAGE_PATH = '/panel/firma/{org}/skille';

/** Anchor of a catalog item on the request page (`{key}` replaced). */
export const REQUEST_ANCHOR = '#katalog-{key}';

/** Most pages of the catalog read at once (50 items each). */
export const CATALOG_MAX_PAGES = 20;

const KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const TITLE_CHARS = 200;

/**
 * Checks a path inside a repository.
 *
 * Call: `repoPath('skills/pdf')`.
 * Output: the path, or `null` when it is not a string, is too long, starts
 * with `/`, has a `\`, a control character, an empty, `.` or `..` part.
 */
export function repoPath(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500 || v.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(v)) return null;
  if (v === '') return '';
  return v.split('/').every((p) => p !== '' && p !== '.' && p !== '..') ? v : null;
}

/**
 * Reads the origin of an item.
 *
 * Call: `parseOrigin(value)`.
 * Expects: the `origin` field of a catalog item.
 * Output: the origin with its texts checked; `null` when anything required
 * is missing or malformed.
 */
export function parseOrigin(v: unknown): CatalogOrigin | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o.type !== 'external' || typeof o.repo !== 'string' || !REPO_RE.test(o.repo) || o.repo.split('/')[1]!.replace(/\./g, '') === '') return null;
  const path = repoPath(o.path ?? '');
  if (path === null || typeof o.commit !== 'string' || !COMMIT_RE.test(o.commit)) return null;
  const licence = typeof o.licence === 'string' ? clip(o.licence.replace(/\s+/g, ' ').trim(), 100) || null : null;
  const licenceFile = o.licenceFile === null || o.licenceFile === undefined ? null : repoPath(o.licenceFile);
  return { type: 'external', repo: o.repo, path, commit: o.commit, licence, licenceFile: licenceFile || null, scripts: o.scripts === true };
}

/**
 * Reads one item of a catalog page.
 *
 * Call: `parseEntry(value)`.
 * Output: the item; `null` for a connector, a malformed key, handle or
 * version, an unknown availability, or an `origin` that is present but
 * malformed (an item of unknown provenance is not shown at all).
 */
export function parseEntry(v: unknown): CatalogEntry | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (r.kind !== 'skill' && r.kind !== 'agent') return null;
  if (typeof r.key !== 'string' || !KEY_RE.test(r.key) || typeof r.handle !== 'string' || !HANDLE_RE.test(r.handle)) return null;
  if (typeof r.version !== 'number' || !Number.isInteger(r.version) || r.version < 1) return null;
  const availableTo = r.availableTo === undefined || r.availableTo === 'yes' ? 'yes' : r.availableTo === 'on-request' ? 'on-request' : null;
  if (availableTo === null) return null;
  const origin = r.origin === undefined || r.origin === null ? null : parseOrigin(r.origin);
  if (r.origin !== undefined && r.origin !== null && origin === null) return null;
  const title = typeof r.title === 'string' ? clip(r.title.replace(/\s+/g, ' ').trim(), TITLE_CHARS) : '';
  return {
    key: r.key, kind: r.kind, handle: r.handle, title: title || r.key,
    description: prose(r.description, DESCRIPTION_CHARS), version: r.version, availableTo, origin,
  };
}

/**
 * Reads one page of `GET /catalog`.
 *
 * Call: `parseCatalogPage(json)`.
 * Output: the readable items and the cursor of the next page (`null` at
 * the end); `null` when the answer has no `items` list.
 */
export function parseCatalogPage(json: unknown): { items: CatalogEntry[]; cursor: string | null } | null {
  if (typeof json !== 'object' || json === null || !Array.isArray((json as { items?: unknown }).items)) return null;
  const { items, cursor } = json as { items: unknown[]; cursor?: unknown };
  return {
    items: items.map(parseEntry).filter((e): e is CatalogEntry => e !== null),
    cursor: typeof cursor === 'string' && cursor !== '' ? cursor : null,
  };
}

/**
 * Finds the catalog item of a key CDC gives.
 *
 * Call: `entryOf(catalog, 'ext-pdf')`.
 * Expects: a catalog key, possibly with `-v<n>` added (a handle that was
 * taken when installed).
 * Output: the item with that key, else the one with the key without the
 * trailing `-v<n>`; `undefined` when none.
 */
export function entryOf(catalog: readonly CatalogEntry[], key: string | null | undefined): CatalogEntry | undefined {
  if (!key) return undefined;
  return catalog.find((e) => e.key === key) ?? catalog.find((e) => e.key === key.replace(/-v\d+$/, ''));
}

/**
 * Link to the copied folder on GitHub.
 *
 * Call: `originLink(origin)`.
 * Output: `https://github.com/<repo>/tree/<commit>/<path>` (path parts
 * encoded; no path part for the repository root).
 */
export function originLink(o: Pick<CatalogOrigin, 'repo' | 'commit' | 'path'>): string {
  const path = o.path === '' ? '' : `/${o.path.split('/').map(encodeURIComponent).join('/')}`;
  return `https://github.com/${o.repo}/tree/${o.commit}${path}`;
}

/**
 * Tells whether a link may be opened as the origin of an item.
 *
 * Call: `isOriginLink(url)` before handing it to the system.
 * Output: true only for `https://github.com/<owner>/<repo>/tree/<40-hex>[/path]`
 * without credentials, query or fragment.
 */
export function isOriginLink(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 1000) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.host !== 'github.com' || u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return false;
  const m = /^\/([^/]+\/[^/]+)\/tree\/([0-9a-f]{40})(\/.*)?$/.exec(u.pathname);
  return m !== null && REPO_RE.test(m[1]!) && u.href === url;
}

/**
 * Address of an item's request form in the company's Platforma panel.
 *
 * Call: `requestPageUrl(config.identityUrl, 'pilot', 'ext-xlsx')`.
 * Expects: the Platforma base address (the panel is served there), a
 * company id and a catalog key (a `-vN` ending is dropped).
 * Output: `REQUEST_PAGE_PATH` for that company with `REQUEST_ANCHOR`.
 */
export function requestPageUrl(base: string, org: string, key: string): string {
  const anchor = REQUEST_ANCHOR.replace('{key}', encodeURIComponent(key.replace(/-v\d+$/, '')));
  return base.replace(/\/+$/, '') + REQUEST_PAGE_PATH.replace('{org}', encodeURIComponent(org)) + anchor;
}

/**
 * Path of the licence file in the repository.
 *
 * Call: `licencePath(origin)`.
 * Expects: an origin; Platforma gives `licenceFile` relative to the
 * item's folder (`path`).
 * Output: e.g. `document-skills/pdf/LICENSE.txt`; `null` without a file.
 */
export function licencePath(o: CatalogOrigin): string | null {
  if (!o.licenceFile) return null;
  return o.path === '' ? o.licenceFile : `${o.path}/${o.licenceFile}`;
}

/**
 * Short form of a commit for the screen.
 *
 * Call: `shortCommit(sha)`.
 * Output: its first 12 characters.
 */
export function shortCommit(sha: string): string {
  return sha.slice(0, 12);
}

/** A skill MCS found in one of its sources and has not accepted yet (Platforma `OrgFinding`), as checked here. */
export interface OrgFinding {
  /** Id of the MCS source (Platforma). */
  source: string;
  /** `owner/name` on github.com. */
  repo: string;
  /** Folder of the skill in the repository (`''` = its root). */
  path: string;
  name: string;
  description: string | null;
  /** SPDX id of the licence, `null` when none. */
  licence: string | null;
  /** Number of files of the skill folder. */
  files: number;
  /** Number of scripts among them. */
  scripts: number;
  /** Link to the folder on GitHub; `null` when it is not a GitHub tree link of a commit (it is never opened then). */
  url: string | null;
  /** When the company asked MCS to accept it (ISO), `null` when it did not. */
  requestedAt: string | null;
}

/** Id of an MCS source as the app takes it (Platforma: 16 hex). */
export const FINDING_SOURCE_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Longest name of a finding kept. */
const FINDING_NAME_CHARS = 200;
/** Most findings kept from one answer. */
export const FINDINGS_MAX = 1000;

/**
 * Reads a count of the answer.
 *
 * Call: `count(v)`.
 * Output: a whole number from 0 up, else `null`.
 */
function count(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

/**
 * Reads one finding of `GET /catalog/findings`.
 *
 * Call: `parseFinding(value)`.
 * Output: the finding with its texts checked; `null` when the source id,
 * the repository, the folder, the name or a count is missing or malformed.
 * A link that is not a GitHub tree link of a commit of this repository is
 * dropped (`url: null`), and so is a `requestedAt` that is not a date.
 */
export function parseFinding(v: unknown): OrgFinding | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.source !== 'string' || !FINDING_SOURCE_RE.test(r.source)) return null;
  if (typeof r.repo !== 'string' || !REPO_RE.test(r.repo) || r.repo.split('/')[1]!.replace(/\./g, '') === '') return null;
  const path = repoPath(r.path ?? '');
  const files = count(r.files);
  const scripts = count(r.scripts);
  if (path === null || files === null || scripts === null) return null;
  const name = typeof r.name === 'string' ? clip(r.name.replace(/\s+/g, ' ').trim(), FINDING_NAME_CHARS) : '';
  if (name === '') return null;
  const licence = typeof r.licence === 'string' ? clip(r.licence.replace(/\s+/g, ' ').trim(), 100) || null : null;
  const url = isOriginLink(r.url) && r.url.startsWith(`https://github.com/${r.repo}/tree/`) ? r.url : null;
  const requestedAt = typeof r.requestedAt === 'string' && r.requestedAt.length <= 40 && !Number.isNaN(Date.parse(r.requestedAt)) ? r.requestedAt : null;
  return { source: r.source, repo: r.repo, path, name, description: prose(r.description, DESCRIPTION_CHARS), licence, files, scripts, url, requestedAt };
}

/**
 * Reads the answer of `GET /catalog/findings`.
 *
 * Call: `parseFindings(json)`.
 * Output: the readable findings (at most `FINDINGS_MAX`, one per source
 * and folder); `null` when the answer has no `findings` list.
 */
export function parseFindings(json: unknown): OrgFinding[] | null {
  if (typeof json !== 'object' || json === null || !Array.isArray((json as { findings?: unknown }).findings)) return null;
  const seen = new Set<string>();
  const out: OrgFinding[] = [];
  for (const f of (json as { findings: unknown[] }).findings.map(parseFinding)) {
    if (f === null || seen.has(`${f.source}\n${f.path}`) || out.length >= FINDINGS_MAX) continue;
    seen.add(`${f.source}\n${f.path}`);
    out.push(f);
  }
  return out;
}

/** One authorised request to the Platforma API (`ApiClient`): method, path from `/`, JSON body. */
export type PlatformaCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<JsonResponse>;

/**
 * Builds an `ApiError` from a refusal of the Platforma catalog routes.
 *
 * Call: `catalogError(response)`.
 * Expects: a non-success response; the Platforma answers `{ code, ...fields }`.
 * Output: error with the body's `code` (else `kod`), or `HTTP_<status>`.
 */
function catalogError(r: JsonResponse): ApiError {
  return new ApiError(r.status, stringField(r.json, 'code') ?? stringField(r.json, 'kod') ?? `HTTP_${r.status}`);
}

/**
 * The skills MCS found and has not accepted yet, for the company ("Do zamówienia").
 *
 * Call: `await listFindings(call, 'pilot')` (`GET /catalog/findings?product=cdc&org=`,
 * the person's token, as `GET /catalog`).
 * Expects: the request function of the Platforma client and a company id.
 * Output: the findings; malformed ones are skipped.
 * Throws: `ApiError` for any answer other than 200 (an older Platforma
 * answers 400, 403 or 404: the caller hides the section) and
 * `FINDINGS_INVALID` for an answer without a list; session errors.
 */
export async function listFindings(call: PlatformaCall, org: string): Promise<OrgFinding[]> {
  const r = await call('GET', `/catalog/findings?product=cdc&org=${encodeURIComponent(org)}`);
  if (r.status !== 200) throw catalogError(r);
  const out = parseFindings(r.json);
  if (!out) throw new ApiError(r.status, 'FINDINGS_INVALID');
  return out;
}

/**
 * Asks MCS to accept a finding for the company (admin of the company only).
 *
 * Call: `await requestFinding(call, 'pilot', source, 'skills/xlsx')`
 * (`POST /catalog/requests?org=` with `{ type: 'finding', source, path }`).
 * Expects: the request function, a company id and a finding the screen listed.
 * Output: none on 201.
 * Throws: `ApiError` with the Platforma's `code` for any other answer
 * (403 not an admin, 404 gone from the source, 409 `REQUEST_PENDING`,
 * `ALREADY_AVAILABLE`, `TOO_MANY_REQUESTS`); session errors.
 */
export async function requestFinding(call: PlatformaCall, org: string, source: string, path: string): Promise<void> {
  const r = await call('POST', `/catalog/requests?org=${encodeURIComponent(org)}`, { type: 'finding', source, path });
  if (r.status !== 201) throw catalogError(r);
}
