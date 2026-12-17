// Client of the Platforma Identity API (Cognito access token): who the person is
// (`GET /me`) and who works in a company (`GET /orgs/{org}/people`). Tasks are not
// here: they live in CDC (`cdc-session.ts`). The CogniFly server (`/ja`, `/osoby`)
// is no longer called.
import { type FileServer, type Mode, type Person } from '@cognifly/wspolne/api';
import { CATALOG_MAX_PAGES, listFindings, parseCatalogPage, requestFinding, type CatalogEntry, type OrgFinding } from './catalog.js';
import { isCompanyId, type AppConfig } from './config.js';
import { ApiError, LoginRequiredError } from './errors.js';
import { requestJson, stringField, type FetchFn, type JsonResponse } from './http.js';
import type { SessionManager } from './session.js';

/** The person in one company (from `GET /me` and the company's people list). */
export interface Membership {
  firma: string;
  /** Display name of the person: the `name` of their people entry, else their e-mail. */
  osoba: string;
  /** `cdc` for an active company, `przerwa` for any other status. */
  tryb: Mode;
  /** Base URL of the company's CDC (`endpoints.cdc`); `''` when none. Checked against the configured host before use. */
  cdcUrl?: string;
  /** File server of the company; the Platforma gives no WebSocket address, so `me()` never sets it. */
  heartwood?: FileServer;
  /** The person's role in the company (`admin`, `member`), when `GET /me` gives one. */
  rola?: string;
  /** Display name of the company, when `GET /me` gives one; the id is shown otherwise. */
  nazwa?: string;
}

/** Who the person is (`GET /me`). */
export interface Me {
  /** The person's id in CDC; `''` when the server sent none. */
  sub: string;
  companies: Membership[];
}

/** Most pages of one people list the client reads (50 people each, an upper bound against a looping cursor). */
const MAX_PEOPLE_PAGES = 20;

/** Talks to Platforma on behalf of the logged-in user. */
export class ApiClient {
  /**
   * Call: `new ApiClient(config, session, fetch)`.
   * Expects: a validated config and the session manager.
   * Output: a client; no request is made yet.
   */
  constructor(
    private readonly config: AppConfig,
    private readonly session: SessionManager,
    private readonly fetchFn: FetchFn,
  ) {}

  /**
   * Who the logged-in person is.
   *
   * Call: `await api.me()` (`GET /me`, then one people list per company).
   * Expects: a session and `identityUrl` set.
   * Output: `sub` (`''` when missing) and the person's companies with
   * their name (people entry, else e-mail), `tryb` (`cdc` when the
   * company is `active`) and `cdcUrl`; malformed entries and company ids
   * the app cannot store are dropped. A failed people list only costs the
   * name (the e-mail is shown).
   * Throws: `ApiError` (`IDENTITY_OFF` without an address, or the
   * response's `kod`/`HTTP_<status>`), session errors.
   */
  async me(): Promise<Me> {
    const r = await this.call('GET', '/me');
    if (r.status !== 200) throw apiError(r);
    const json = r.json as { sub?: unknown; email?: unknown; orgs?: unknown };
    const sub = typeof json.sub === 'string' ? json.sub : '';
    const email = typeof json.email === 'string' ? json.email : '';
    const orgs = Array.isArray(json.orgs) ? json.orgs.filter(isOrg) : [];
    const companies = await Promise.all(orgs.map(async (o): Promise<Membership> => {
      const name = sub ? await this.ownName(o.org, sub) : undefined;
      return {
        firma: o.org, osoba: name ?? (email || o.org), tryb: o.status === 'active' ? 'cdc' : 'przerwa', cdcUrl: o.endpoints?.cdc ?? '',
        ...(typeof o.role === 'string' && /^[a-z_]{1,32}$/.test(o.role) ? { rola: o.role } : {}),
        ...(orgName(o) !== undefined ? { nazwa: orgName(o)! } : {}),
      };
    }));
    return { sub, companies };
  }

  /**
   * The CDC catalog the company may see (panel "Dostępne").
   *
   * Call: `await api.catalog('pilot')` (`GET /catalog?product=cdc&org=`,
   * every page).
   * Expects: a session and a company id; the person needs a CDC licence
   * in that company.
   * Output: the skills and agents, installable (`yes`) or on request,
   * with their origin; malformed items are skipped.
   * Throws: `ApiError` (403 without access, `CATALOG_INVALID` for an
   * answer without a list), session errors.
   */
  async catalog(org: string): Promise<CatalogEntry[]> {
    const out: CatalogEntry[] = [];
    let cursor = '';
    for (let page = 0; page < CATALOG_MAX_PAGES; page++) {
      const q = `?product=cdc&org=${encodeURIComponent(org)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const r = await this.call('GET', `/catalog${q}`);
      if (r.status !== 200) throw apiError(r);
      const parsed = parseCatalogPage(r.json);
      if (!parsed) throw new ApiError(r.status, 'CATALOG_INVALID');
      out.push(...parsed.items);
      if (parsed.cursor === null) break;
      cursor = parsed.cursor;
    }
    return out;
  }

  /**
   * Skills MCS found and has not accepted yet ("Do zamówienia").
   *
   * Call: `await api.findings('pilot')`; see `listFindings`.
   * Throws: as `listFindings`.
   */
  findings(org: string): Promise<OrgFinding[]> {
    return listFindings((method, path, body) => this.call(method, path, body), org);
  }

  /**
   * Asks MCS to accept a finding for the company.
   *
   * Call: `await api.requestFinding('pilot', source, path)`; see `requestFinding`.
   * Throws: as `requestFinding`.
   */
  requestFinding(org: string, source: string, path: string): Promise<void> {
    return requestFinding((method, p, body) => this.call(method, p, body), org, source, path);
  }

  /**
   * People of the current company (candidate picker).
   *
   * Call: `await api.people()` (`GET /orgs/{company}/people`).
   * Expects: a session and a chosen company.
   * Output: active people with `sub`, named by `name` or else e-mail.
   * Throws: `ApiError`, session errors.
   */
  async people(): Promise<Person[]> {
    return (await this.peopleOf(this.config.company)).map(({ osoba, sub }) => ({ osoba, sub }));
  }

  /**
   * The person's own display name in a company.
   *
   * Call: `await this.ownName(org, sub)` in `me`.
   * Expects: a company id and the person's `sub`.
   * Output: the `name` of their people entry, or `undefined` when there is
   * none or the list could not be read (the caller falls back to e-mail).
   */
  private async ownName(org: string, sub: string): Promise<string | undefined> {
    try {
      return (await this.peopleOf(org)).find((p) => p.sub === sub && p.named)?.osoba;
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      return undefined;
    }
  }

  /**
   * Reads all pages of a company's people.
   *
   * Call: `await this.peopleOf(org)`.
   * Expects: a company id.
   * Output: active people (`status: 'active'`) with a `sub`; `osoba` is the
   * `name`, else the e-mail; `named` tells which of the two it is.
   * Throws: `ApiError` on a non-200 page.
   */
  private async peopleOf(org: string): Promise<(Person & { named: boolean })[]> {
    const out: (Person & { named: boolean })[] = [];
    let cursor = '';
    for (let page = 0; page < MAX_PEOPLE_PAGES; page++) {
      const q = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const r = await this.call('GET', `/orgs/${encodeURIComponent(org)}/people${q}`);
      if (r.status !== 200) throw apiError(r);
      const j = r.json as { items?: unknown; cursor?: unknown };
      for (const x of Array.isArray(j.items) ? j.items : []) {
        const p = toPerson(x);
        if (p) out.push(p);
      }
      if (typeof j.cursor !== 'string' || j.cursor === '') break;
      cursor = j.cursor;
    }
    return out;
  }

  /**
   * Sends an authorised request, retrying once after a 401.
   *
   * Call: `await this.call(method, path)`, `await this.call('POST', path, body)`.
   * Expects: a path starting with `/`; a JSON body for a POST.
   * Output: the response of the (possibly retried) request.
   * Throws: `ApiError('IDENTITY_OFF')` without `identityUrl`;
   * `LoginRequiredError` when a refreshed token is still rejected; errors
   * of `SessionManager` and `requestJson`.
   */
  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<JsonResponse> {
    if (!this.config.identityUrl) throw new ApiError(0, 'IDENTITY_OFF');
    const first = await this.send(method, path, await this.session.accessToken(), body);
    if (first.status !== 401) return first;
    const retry = await this.send(method, path, await this.session.forceRefresh(), body);
    if (retry.status === 401) throw new LoginRequiredError();
    return retry;
  }

  /**
   * Sends one request with the access token.
   *
   * Call: `await this.send(method, path, token, body)`.
   * Expects: a valid access token; `body` only for a POST.
   * Output: the raw JSON response.
   */
  private send(method: 'GET' | 'POST', path: string, token: string, body?: unknown): Promise<JsonResponse> {
    return requestJson(this.fetchFn, this.config.identityUrl + path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body }) });
  }
}

/**
 * Builds an `ApiError` from an error response.
 *
 * Call: `apiError(response)`.
 * Expects: a non-success response.
 * Output: error with the body's `kod` (or `error`) or `HTTP_<status>`.
 */
function apiError(r: JsonResponse): ApiError {
  return new ApiError(r.status, stringField(r.json, 'kod') ?? stringField(r.json, 'error') ?? `HTTP_${r.status}`);
}

/** One company of `GET /me` as far as the app reads it. */
interface OrgEntry { org: string; status: string; role?: unknown; name?: unknown; nazwa?: unknown; endpoints?: { cdc?: string } }

/**
 * Reads the display name of a company from its `GET /me` entry.
 *
 * Call: `orgName(entry)`.
 * Expects: a checked entry; the name may be in `name` or `nazwa`.
 * Output: the name without invisible or control characters, 1 to 60 characters; `undefined` otherwise.
 */
export function orgName(o: { name?: unknown; nazwa?: unknown }): string | undefined {
  const raw = typeof o.name === 'string' ? o.name : typeof o.nazwa === 'string' ? o.nazwa : '';
  const clean = raw.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean.length >= 1 && clean.length <= 60 ? clean : undefined;
}

/**
 * Checks one `GET /me` company entry.
 *
 * Call: `isOrg(x)`.
 * Expects: anything from the network.
 * Output: true when `org` is an id the app can store (`isCompanyId`) and
 * `status` is a string; a non-string `endpoints.cdc` is ignored later.
 */
function isOrg(x: unknown): x is OrgEntry {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  if (typeof o.org !== 'string' || !isCompanyId(o.org) || typeof o.status !== 'string') return false;
  const e = o.endpoints as Record<string, unknown> | undefined;
  if (typeof e === 'object' && e !== null && typeof e.cdc !== 'string') delete e.cdc;
  return true;
}

/**
 * Reads one people-list entry.
 *
 * Call: `toPerson(x)`.
 * Expects: anything from the network.
 * Output: the active person with a `sub`: `osoba` is the non-empty `name`,
 * else the e-mail (`named: false`); `null` for removed or malformed entries.
 */
function toPerson(x: unknown): (Person & { named: boolean }) | null {
  if (typeof x !== 'object' || x === null) return null;
  const p = x as Record<string, unknown>;
  if (p.status !== 'active' || typeof p.sub !== 'string' || p.sub === '') return null;
  const name = typeof p.name === 'string' ? p.name.trim() : '';
  const email = typeof p.email === 'string' ? p.email : '';
  const osoba = name || email;
  return osoba ? { osoba, sub: p.sub, named: name !== '' } : null;
}
