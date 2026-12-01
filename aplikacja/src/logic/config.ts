// Non-secret settings. Connection values (API, Cognito client, region)
// are built into the app (today: the pilot stack; later one build per
// company) and cannot be changed by users. Only the user's choices —
// company and work folder — are stored.
import { readJson, writeJson, type KeyValueStore } from './storage.js';

/** Connection settings of the app. */
export interface AppConfig {
  apiUrl: string;
  clientId: string;
  region: string;
  company: string;
  /** Optional absolute folder for Claude Code sessions (`''` = none). */
  workFolder: string;
  /** Heartwood server (https; `''` = files disabled, D10). */
  heartwoodUrl: string;
  /** Heartwood WebSocket (wss; `''` = files disabled, D10). */
  heartwoodWsUrl: string;
  /** Platforma Identity API for the access check (https; `''` = off). */
  identityUrl: string;
  /**
   * The one host the person's token may be sent to as CDC (`cdcUrl`
   * from `GET /ja` must be `https` on exactly this host). Built in
   * like the other connection values and listed in the Tauri HTTP
   * scope; a new CDC address needs a new app release (spec §3.2).
   * `''` = not known yet: the app makes no CDC call and says so.
   */
  cdcHost: string;
}

/** Built-in connection (pilot: test account, eu-central-1). */
export const DEFAULT_CONFIG: Readonly<AppConfig> = Object.freeze({
  apiUrl: 'https://td5k44easl.execute-api.eu-central-1.amazonaws.com',
  clientId: '130crcifqe1l4uggfap3p7kiml',
  region: 'eu-central-1',
  company: 'pilot',
  workFolder: '',
  // Heartwood test (stack heartwood-test, Heartwood repo); same Platforma pool.
  heartwoodUrl: 'https://eohqtq0t3j.execute-api.eu-central-1.amazonaws.com',
  heartwoodWsUrl: 'wss://s0ulscfugh.execute-api.eu-central-1.amazonaws.com/prod',
  // Platforma Identity API (test stage): the daemon checks access there.
  identityUrl: 'https://wrnzaptvv6.execute-api.eu-central-1.amazonaws.com',
  // CDC test API (SSM `/cdc/test/api-url`, the value the server returns
  // as `cdcUrl`): host only. The Tauri capability scope
  // (`https://*.execute-api.*.amazonaws.com/*`) already covers it.
  cdcHost: 'a2hjmzbju3.execute-api.eu-central-1.amazonaws.com',
});

const STORE_KEY = 'cognifly.config';
const CLIENT_ID = /^[A-Za-z0-9]{1,128}$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;
const COMPANY = /^[a-z0-9-]{0,40}$/;
/** A host name with an optional port (no scheme, path or credentials). */
const CDC_HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/;

/** Result of validation: the cleaned config or the first bad field. */
export type ConfigCheck =
  | { ok: true; config: AppConfig }
  | { ok: false; field: keyof AppConfig };

/**
 * Validates and normalises user-entered settings.
 *
 * Call: `validateConfig(input)` with form values or stored JSON.
 * Expects: anything; strings are trimmed.
 * Output: `{ ok: true, config }` with URLs stripped of trailing
 * slashes, or `{ ok: false, field }` naming the first invalid field.
 * Rules: API URL must be https without credentials/query/fragment;
 * Heartwood and Identity URLs empty or likewise (https, and wss for the socket);
 * CDC host empty or a plain host name (lowercased, optional port);
 * client id alphanumeric; region like `eu-central-1`; company
 * lowercase letters, digits and dashes (may be empty); work folder
 * empty or a safe absolute path (see `isSafeFolder`).
 */
export function validateConfig(input: unknown): ConfigCheck {
  const config: AppConfig = {
    apiUrl: trimmedField(input, 'apiUrl').replace(/\/+$/, ''),
    clientId: trimmedField(input, 'clientId'),
    region: trimmedField(input, 'region'),
    company: trimmedField(input, 'company'),
    workFolder: trimmedField(input, 'workFolder').replace(/(.)\/+$/, '$1'),
    heartwoodUrl: trimmedField(input, 'heartwoodUrl').replace(/\/+$/, ''),
    heartwoodWsUrl: trimmedField(input, 'heartwoodWsUrl').replace(/\/+$/, ''),
    identityUrl: trimmedField(input, 'identityUrl').replace(/\/+$/, ''),
    cdcHost: trimmedField(input, 'cdcHost').toLowerCase(),
  };
  if (!isSafeHttpsUrl(config.apiUrl)) return { ok: false, field: 'apiUrl' };
  if (!CLIENT_ID.test(config.clientId)) return { ok: false, field: 'clientId' };
  if (!REGION.test(config.region)) return { ok: false, field: 'region' };
  if (!COMPANY.test(config.company)) return { ok: false, field: 'company' };
  if (config.workFolder && !isSafeFolder(config.workFolder)) return { ok: false, field: 'workFolder' };
  if (config.heartwoodUrl && !isSafeHttpsUrl(config.heartwoodUrl)) return { ok: false, field: 'heartwoodUrl' };
  if (config.heartwoodWsUrl && !isSafeUrl(config.heartwoodWsUrl, 'wss:')) return { ok: false, field: 'heartwoodWsUrl' };
  if (config.identityUrl && !isSafeHttpsUrl(config.identityUrl)) return { ok: false, field: 'identityUrl' };
  if (config.cdcHost && !CDC_HOST.test(config.cdcHost)) return { ok: false, field: 'cdcHost' };
  return { ok: true, config };
}

/**
 * Reads a trimmed string field.
 *
 * Call: `trimmedField(input, 'region')`.
 * Expects: anything as `input`.
 * Output: the trimmed string, or `''` when missing or not a string.
 */
function trimmedField(input: unknown, name: keyof AppConfig): string {
  if (typeof input !== 'object' || input === null) return '';
  const v = (input as Record<string, unknown>)[name];
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Checks that a string is a plain https base URL.
 *
 * Call: `isSafeHttpsUrl(url)`.
 * Expects: any string.
 * Output: `true` only for parsable `https:` URLs without user info,
 * query string or fragment.
 */
export function isSafeHttpsUrl(url: string): boolean {
  return isSafeUrl(url, 'https:');
}

/**
 * Checks that a string is a plain base URL of one scheme.
 *
 * Call: `isSafeUrl(url, 'wss:')`.
 * Expects: any string; a protocol like `https:` or `wss:`.
 * Output: `true` only for parsable URLs of that protocol without
 * user info, query string or fragment.
 */
function isSafeUrl(url: string, protocol: string): boolean {
  if (!url.startsWith(`${protocol}//`) || /\s/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === protocol && !!u.host && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

/**
 * Checks a work folder path.
 *
 * Call: `isSafeFolder(path)`.
 * Expects: a trimmed string.
 * Output: `true` for an absolute path (`/…`) of at most 1024
 * characters without `..` segments or control characters.
 */
export function isSafeFolder(path: string): boolean {
  if (!path.startsWith('/') || path.length > 1024) return false;
  if (/[\p{Cc}]/u.test(path)) return false;
  return !path.split('/').includes('..');
}

/** The user's own choices (the only stored part of the config). */
export type UserChoices = Pick<AppConfig, 'company' | 'workFolder'>;

/**
 * Loads the config: built-in connection + stored user choices.
 *
 * Call: `loadConfig(store)`; tests pass another built-in connection.
 * Expects: any store; invalid stored choices are ignored. Stored
 * connection values from older versions are ignored too.
 * Output: a valid config.
 */
export function loadConfig(store: KeyValueStore, builtIn: Readonly<AppConfig> = DEFAULT_CONFIG): AppConfig {
  const saved = readJson(store, STORE_KEY);
  const merged = {
    ...builtIn,
    company: trimmedField(saved, 'company') || builtIn.company,
    workFolder: trimmedField(saved, 'workFolder'),
  };
  const check = validateConfig(merged);
  return check.ok ? check.config : { ...builtIn };
}

/**
 * Validates and stores the user's choices.
 *
 * Call: `saveChoices(store, { company, workFolder }, builtIn?)`.
 * Expects: values chosen in the app; the built-in connection.
 * Output: the full config (built-in connection + choices), or the
 * first invalid field; only valid choices are stored.
 */
export function saveChoices(store: KeyValueStore, choices: UserChoices, builtIn: Readonly<AppConfig> = DEFAULT_CONFIG): ConfigCheck {
  const check = validateConfig({ ...builtIn, ...choices });
  if (check.ok) writeJson(store, STORE_KEY, { company: check.config.company, workFolder: check.config.workFolder });
  return check;
}
