import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/logic/config.js';

/** One entry of a Tauri permission list: a name or a scoped permission. */
type Permission = string | { identifier: string; allow?: { url: string }[] };

/**
 * Reads the permissions of the background window's capability file.
 *
 * Call: `backgroundPermissions()`.
 * Expects: `src-tauri/capabilities/background.json` next to `src`.
 * Output: its `permissions` list.
 */
function backgroundPermissions(): Permission[] {
  const file = new URL('../src-tauri/capabilities/background.json', import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { permissions: Permission[] }).permissions;
}

/**
 * The URL patterns the HTTP plugin lets the background window call.
 *
 * Call: `httpScope()`.
 * Expects: an `http:default` entry with an `allow` list.
 * Output: the allowed URL patterns.
 */
function httpScope(): string[] {
  const entry = backgroundPermissions().find((p) => typeof p !== 'string' && p.identifier === 'http:default');
  if (!entry || typeof entry === 'string') throw new Error('http:default with a scope is missing');
  return (entry.allow ?? []).map((a) => a.url);
}

/**
 * Tells whether a Tauri URL pattern allows a URL.
 *
 * Call: `allows('https://*.execute-api.*.amazonaws.com/*', url)`.
 * Expects: a pattern where `*` stands for text without `/`, except a
 * final `/*` which stands for any path.
 * Output: `true` when the whole URL matches.
 */
function allows(pattern: string, url: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const source = escaped.replace(/\/\*$/, '/\u0000').replace(/\*/g, '[^/]*').replace('\u0000', '.*');
  return new RegExp(`^${source}$`).test(url);
}

/**
 * Whether some scope entry allows a host's root URL.
 *
 * Call: `scopeAllowsHost('abc.execute-api.eu-central-1.amazonaws.com')`.
 * Expects: a bare host (optionally with port).
 * Output: `true` when an `https://<host>/` request would be allowed.
 */
function scopeAllowsHost(host: string): boolean {
  return httpScope().some((pattern) => allows(pattern, `https://${host}/`));
}

describe('capabilities', () => {
  it('capabilities_allow_cdc_host: the built-in CDC host is inside the HTTP scope', () => {
    const { cdcHost } = DEFAULT_CONFIG;
    // `''` = CDC host not published yet: the app makes no CDC call, so
    // there is nothing to allow. A real host must be allowed here, or
    // the release has a CDC client that the Tauri HTTP plugin refuses.
    if (cdcHost === '') return;
    expect(scopeAllowsHost(cdcHost)).toBe(true);
  });

  it('the scope matcher accepts the Identity host and refuses a foreign host', () => {
    for (const url of [DEFAULT_CONFIG.identityUrl]) {
      expect(scopeAllowsHost(new URL(url).host), url).toBe(true);
    }
    expect(scopeAllowsHost('evil.example.com')).toBe(false);
    expect(scopeAllowsHost('evil.com/.execute-api.eu-central-1.amazonaws.com')).toBe(false);
    expect(scopeAllowsHost('x.execute-api.eu-central-1.amazonaws.com.evil.com')).toBe(false);
  });

  it('every scope entry is https', () => {
    for (const pattern of httpScope()) expect(pattern.startsWith('https://'), pattern).toBe(true);
  });

  it('the opener opens claude://, GitHub and the Platforma panel of a company only', () => {
    const entry = backgroundPermissions().find((p) => typeof p !== 'string' && p.identifier === 'opener:allow-open-url');
    const urls = entry && typeof entry !== 'string' ? (entry.allow ?? []).map((a) => a.url) : [];
    expect(urls).toEqual(['claude://*', 'https://github.com/*', 'https://*.execute-api.*.amazonaws.com/panel/firma/*']);
    const panel = `${DEFAULT_CONFIG.identityUrl}/panel/firma/pilot/skille#katalog-ext-xlsx`;
    expect(urls.some((u) => allows(u, panel))).toBe(true);
  });

  it('only the background window may release a skill and clean Claude\'s memory', () => {
    const names = backgroundPermissions().filter((p): p is string => typeof p === 'string');
    expect(names).toEqual(expect.arrayContaining(['allow-heartwood-release', 'allow-claude-memory-forget']));
    const main = readFileSync(new URL('../src-tauri/capabilities/main.json', import.meta.url), 'utf8');
    expect(main).not.toMatch(/heartwood-release|claude-memory-forget/);
  });

  it('the background window may call the three native commands of task 7b', () => {
    const names = backgroundPermissions().filter((p): p is string => typeof p === 'string');
    for (const name of ['allow-read-threads', 'allow-read-autosave-status', 'allow-set-badge']) {
      expect(names).toContain(name);
    }
  });
});
