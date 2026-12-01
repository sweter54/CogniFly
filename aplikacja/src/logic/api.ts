// Client of the CogniFly HTTP API (Cognito JWT + X-Cognifly-Firma).
// Tasks are not here: they live in CDC (`cdc-session.ts`). This client
// serves `/ja`, `/osoby` and `/recenzje`.
import { isRepo, TASK_ID_PATTERN, type MeResponse, type Mode, type Person } from '@cognifly/wspolne/api';
import type { AppConfig } from './config.js';
import { ApiError, LoginRequiredError } from './errors.js';
import { requestJson, stringField, type FetchFn, type JsonResponse } from './http.js';
import type { SessionManager } from './session.js';

/** The person's id and task mode in one company (from `GET /ja`). */
export type Membership = MeResponse['firmy'][number];

/** Who the person is (`GET /ja`). */
export interface Me {
  /** The person's id in CDC; `''` when the server sent none. */
  sub: string;
  /** Base URL of CDC; checked against the configured host before use. */
  cdcUrl: string;
  companies: Membership[];
}

/** Modes a company can be in. */
const MODES: readonly Mode[] = ['stare', 'przerwa', 'cdc'];

/** Talks to the API on behalf of the logged-in user. */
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
   * Call: `await api.me()` (`GET /ja`).
   * Expects: a session; no company needs to be chosen yet.
   * Output: `sub`, `cdcUrl` (`''` when missing) and the companies
   * with the person's id and task mode in each (malformed entries
   * dropped; a missing or unknown mode counts as `stare`).
   * Throws: `ApiError` (403 `BRAK_DOSTEPU` for unknown people),
   * session errors.
   */
  async me(): Promise<Me> {
    const r = await this.call('GET', '/ja');
    if (r.status !== 200) throw apiError(r);
    const list = (r.json as { firmy?: unknown }).firmy;
    return {
      sub: stringField(r.json, 'sub') ?? '',
      cdcUrl: stringField(r.json, 'cdcUrl') ?? '',
      companies: Array.isArray(list) ? list.filter(isMembership).map(withMode) : [],
    };
  }

  /**
   * People of the company (reviewer picker).
   *
   * Call: `await api.people()` (`GET /osoby`).
   * Expects: a session.
   * Output: well-formed people (`osoba`, optional `github`, `sub`).
   * Throws: `ApiError`, session errors.
   */
  async people(): Promise<Person[]> {
    const r = await this.call('GET', '/osoby');
    if (r.status !== 200) throw apiError(r);
    const list = (r.json as { osoby?: unknown }).osoby;
    return Array.isArray(list) ? list.filter(isPerson) : [];
  }

  /**
   * Asks colleagues to review a PR.
   *
   * Call: `await api.requestReview(repo, pr, reviewers)` (`POST /recenzje`).
   * Expects: `owner/name`, a positive PR number, 1+ person ids.
   * Output: the id of the created "Prośba o recenzję" task (the
   * server creates it in CDC and answers `{ zadanie: <id> }`).
   * Throws: `ApiError(400, 'ZLE_REPO' | 'ZLY_PR' | 'ZLI_RECENZENCI')`
   * locally; server codes (`BRAK_PR`, `PR_ZAMKNIETY`, …) otherwise.
   */
  async requestReview(repo: string, pr: number, reviewers: string[]): Promise<string> {
    if (!isRepo(repo)) throw new ApiError(400, 'ZLE_REPO');
    if (!Number.isInteger(pr) || pr < 1) throw new ApiError(400, 'ZLY_PR');
    if (!reviewers.length) throw new ApiError(400, 'ZLI_RECENZENCI');
    const r = await this.call('POST', '/recenzje', { repo, pr, recenzenci: reviewers });
    if (r.status !== 200) throw apiError(r);
    return createdTaskId(r);
  }

  /**
   * Sends an authorised request, retrying once after a 401.
   *
   * Call: `await this.call(method, path, body?)`.
   * Expects: a path starting with `/`.
   * Output: the response of the (possibly retried) request.
   * Throws: `LoginRequiredError` when a refreshed token is still
   * rejected; errors of `SessionManager` and `requestJson`.
   */
  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<JsonResponse> {
    const first = await this.send(method, path, await this.session.accessToken(), body);
    if (first.status !== 401) return first;
    const retry = await this.send(method, path, await this.session.forceRefresh(), body);
    if (retry.status === 401) throw new LoginRequiredError();
    return retry;
  }

  /**
   * Sends one request with auth and company headers.
   *
   * Call: `await this.send(method, path, token, body?)`.
   * Expects: a valid access token.
   * Output: the raw JSON response.
   */
  private send(method: 'GET' | 'POST', path: string, token: string, body?: unknown): Promise<JsonResponse> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (this.config.company) headers['X-Cognifly-Firma'] = this.config.company;
    return requestJson(this.fetchFn, this.config.apiUrl + path, { method, headers, body });
  }
}

/**
 * Reads the id of the task a review request created.
 *
 * Call: `createdTaskId(response)`.
 * Expects: a 200 answer of `POST /recenzje`.
 * Output: `zadanie` when it is a task id.
 * Throws: `ApiError(status, 'BAD_RESPONSE')` otherwise.
 */
function createdTaskId(r: JsonResponse): string {
  const id = stringField(r.json, 'zadanie');
  if (id === undefined || !TASK_ID_PATTERN.test(id)) throw new ApiError(r.status, 'BAD_RESPONSE');
  return id;
}

/**
 * Builds an `ApiError` from an error response.
 *
 * Call: `apiError(response)`.
 * Expects: a non-success response.
 * Output: error with the body's `kod` or `HTTP_<status>`.
 */
function apiError(r: JsonResponse): ApiError {
  return new ApiError(r.status, stringField(r.json, 'kod') ?? `HTTP_${r.status}`);
}

/**
 * Checks one `GET /ja` entry.
 *
 * Call: `isMembership(x)`.
 * Expects: anything from the network.
 * Output: `true` when `firma` and `osoba` are non-empty strings.
 */
function isMembership(x: unknown): x is Membership {
  if (typeof x !== 'object' || x === null) return false;
  const m = x as Record<string, unknown>;
  return typeof m.firma === 'string' && m.firma !== '' && typeof m.osoba === 'string' && m.osoba !== '';
}

/**
 * Keeps the known task mode of a `GET /ja` entry.
 *
 * Call: `withMode(entry)`.
 * Expects: an entry checked by `isMembership`.
 * Output: `{ firma, osoba, tryb }`; a missing or unknown mode is
 * `stare` (the app then makes no CDC call for tasks).
 */
function withMode(m: Membership): Membership {
  const tryb = (MODES as readonly unknown[]).includes(m.tryb) ? m.tryb : 'stare';
  return { firma: m.firma, osoba: m.osoba, tryb };
}

/**
 * Checks one `GET /osoby` entry.
 *
 * Call: `isPerson(x)`.
 * Expects: anything from the network.
 * Output: true when `osoba` is a non-empty string and `github` and
 * `sub`, if present, are strings.
 */
function isPerson(x: unknown): x is Person {
  if (typeof x !== 'object' || x === null) return false;
  const p = x as Record<string, unknown>;
  const optional = (v: unknown) => v === undefined || typeof v === 'string';
  return typeof p.osoba === 'string' && p.osoba !== '' && optional(p.github) && optional(p.sub);
}
