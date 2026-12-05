// Non-secret settings. Entry points (API, Cognito client, region, Identity,
// CDC host) are built into the app and cannot be changed by users. Nothing
// about a company is built in: its id, person and file server come from the
// service (`GET /ja`). Only the user's choices — company and work folder —
// are stored.
import { readJson, writeJson, type KeyValueStore } from './storage.js';

/** Connection settings of the app. */
export interface AppConfig {
  apiUrl: string;
  clientId: string;
  region: string;
  /** The company the person chose (`''` = none yet: the app waits for `GET /ja`). */
  company: string;
  /** Optional absolute folder for Claude Code sessions (`''` = none). */
  workFolder: string;
  /**
   * Folder of the files of a company, chosen by the person (company id →
   * absolute path). A company not listed uses `<work folder>/Pliki/<company>`.
   */
  filesFolders: Record<string, string>;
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

/** Built-in entry points (test account, eu-central-1); no company, no file server. */
export const DEFAULT_CONFIG: Readonly<AppConfig> = Object.freeze({
  apiUrl: 'https://td5k44easl.execute-api.eu-central-1.amazonaws.com',
  clientId: '130crcifqe1l4uggfap3p7kiml',
  region: 'eu-central-1',
  company: '',
  workFolder: '',
  filesFolders: {},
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
/**
 * Tells whether a string is a company id the app can store and use.
 *
 * Call: `isCompanyId(m.firma)`.
 * Output: true for 1-40 lowercase letters, digits and dashes.
 */
export function isCompanyId(id: string): boolean {
  return id !== '' && COMPANY.test(id);
}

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
 * Identity URL empty or likewise (https);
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
    identityUrl: trimmedField(input, 'identityUrl').replace(/\/+$/, ''),
    cdcHost: trimmedField(input, 'cdcHost').toLowerCase(),
    filesFolders: {},
  };
  const folders = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).filesFolders : undefined;
  if (folders !== undefined) {
    const clean = cleanFolders(folders);
    if (clean === null) return { ok: false, field: 'filesFolders' };
    config.filesFolders = clean;
  }
  if (!isSafeHttpsUrl(config.apiUrl)) return { ok: false, field: 'apiUrl' };
  if (!CLIENT_ID.test(config.clientId)) return { ok: false, field: 'clientId' };
  if (!REGION.test(config.region)) return { ok: false, field: 'region' };
  if (!COMPANY.test(config.company)) return { ok: false, field: 'company' };
  if (config.workFolder && !isSafeFolder(config.workFolder)) return { ok: false, field: 'workFolder' };
  if (config.identityUrl && !isSafeHttpsUrl(config.identityUrl)) return { ok: false, field: 'identityUrl' };
  if (config.cdcHost && !CDC_HOST.test(config.cdcHost)) return { ok: false, field: 'cdcHost' };
  return { ok: true, config };
}

/**
 * Checks and cleans a map company id → folder.
 *
 * Call: `cleanFolders(value)`.
 * Expects: anything.
 * Output: the map with trimmed paths without trailing slashes, or `null`
 * when it is not a plain object, a key is not a company id or a value is
 * not a safe absolute folder (`isSafeFolder`).
 */
function cleanFolders(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [id, path] of Object.entries(value)) {
    if (!isCompanyId(id) || typeof path !== 'string') return null;
    const folder = path.trim().replace(/(.)\/+$/, '$1');
    if (!isSafeFolder(folder)) return null;
    out[id] = folder;
  }
  return out;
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
export type UserChoices = Pick<AppConfig, 'company' | 'workFolder' | 'filesFolders'>;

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
    company: trimmedField(saved, 'company'),
    workFolder: trimmedField(saved, 'workFolder'),
    filesFolders: savedFolders(saved),
  };
  const check = validateConfig(merged);
  return check.ok ? check.config : { ...builtIn };
}

/**
 * Reads the stored folders of companies, dropping bad entries one by one.
 *
 * Call: `savedFolders(saved)`.
 * Expects: the stored JSON (anything).
 * Output: the valid entries (see `cleanFolders`); `{}` for anything else.
 */
function savedFolders(saved: unknown): Record<string, string> {
  const folders = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>).filesFolders : undefined;
  if (typeof folders !== 'object' || folders === null || Array.isArray(folders)) return {};
  return Object.fromEntries(Object.entries(folders).flatMap(([id, path]) => {
    const one = cleanFolders({ [id]: path });
    return one ? Object.entries(one) : [];
  }));
}

/**
 * Validates and stores the user's choices.
 *
 * Call: `saveChoices(store, { company, workFolder, filesFolders }, builtIn?)`.
 * Expects: values chosen in the app; the built-in connection.
 * Output: the full config (built-in connection + choices), or the
 * first invalid field; only valid choices are stored.
 */
export function saveChoices(store: KeyValueStore, choices: UserChoices, builtIn: Readonly<AppConfig> = DEFAULT_CONFIG): ConfigCheck {
  const check = validateConfig({ ...builtIn, ...choices });
  if (check.ok) writeJson(store, STORE_KEY, { company: check.config.company, workFolder: check.config.workFolder, filesFolders: check.config.filesFolders });
  return check;
}
