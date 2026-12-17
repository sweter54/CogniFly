import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/logic/api.js';
import { DEFAULT_CONFIG } from '../src/logic/config.js';
import { ApiError, LoginRequiredError } from '../src/logic/errors.js';
import { SessionManager } from '../src/logic/session.js';
import { header, memoryVault, scriptedFetch, type Scripted } from './helpers.js';

const NOW = 5_000_000;
const ID = 'zad_0123456789ab';

function setup(script: Scripted[]) {
  const vault = memoryVault(JSON.stringify({ accessToken: 'A1', refreshToken: 'R1', expiresAt: NOW + 3_600_000, email: 'a@b.pl', clientId: DEFAULT_CONFIG.clientId }));
  const refresher = vi.fn(async () => ({ accessToken: 'A2', refreshToken: 'R1', expiresAt: NOW + 3_600_000 }));
  const f = scriptedFetch(script);
  const api = new ApiClient({ ...DEFAULT_CONFIG, company: 'pilot' }, new SessionManager(vault, refresher, DEFAULT_CONFIG.clientId, () => NOW), f.fetch);
  return { api, calls: f.calls, refresher, vault };
}

const ID_URL = DEFAULT_CONFIG.identityUrl;
const org = (o: string, extra: Record<string, unknown> = {}) => ({ org: o, name: o, status: 'active', role: 'member', licences: {}, instances: [], endpoints: { cdc: 'https://cdc.example.test' }, ...extra });
const ME = { sub: 'sub-me', email: 'm@x.pl', orgs: [org('pilot')] };
const PEOPLE = { items: [{ sub: 'sub-me', name: 'michal', email: 'm@x.pl', status: 'active' }, { sub: 'sub-a', email: 'a@x.pl', status: 'active' }, { sub: 'sub-r', name: 'x', email: 'r@x.pl', status: 'removed' }, { zle: 1 }] };

describe('ApiClient', () => {
  it('sends the access token to the Identity API only', async () => {
    const { api, calls } = setup([{ status: 200, body: ME }, { status: 200, body: PEOPLE }]);
    await api.me();
    expect(calls[0]!.url).toBe(`${ID_URL}/me`);
    expect(calls[1]!.url).toBe(`${ID_URL}/orgs/pilot/people`);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer A1');
    expect(header(calls[0]!, 'X-Cognifly-Firma')).toBeUndefined();
  });

  it('is off without an Identity address', async () => {
    const f = scriptedFetch([]);
    const vault = memoryVault(JSON.stringify({ accessToken: 'A1', refreshToken: 'R1', expiresAt: NOW + 3_600_000, email: 'a@b.pl', clientId: DEFAULT_CONFIG.clientId }));
    const api = new ApiClient({ ...DEFAULT_CONFIG, identityUrl: '' }, new SessionManager(vault, vi.fn(), DEFAULT_CONFIG.clientId, () => NOW), f.fetch);
    await expect(api.me()).rejects.toEqual(new ApiError(0, 'IDENTITY_OFF'));
    expect(f.calls).toEqual([]);
  });

  it('refreshes once after 401 and retries with the new token', async () => {
    const { api, calls, refresher } = setup([{ status: 401 }, { status: 200, body: ME }, { status: 200, body: PEOPLE }]);
    expect((await api.me()).sub).toBe('sub-me');
    expect(refresher).toHaveBeenCalledTimes(1);
    expect(header(calls[1]!, 'Authorization')).toBe('Bearer A2');
  });

  it('asks for login when the refreshed token is rejected too (session kept)', async () => {
    const { api, vault } = setup([{ status: 401 }, { status: 401 }]);
    await expect(api.me()).rejects.toBeInstanceOf(LoginRequiredError);
    expect(vault.value()).not.toBeNull();
  });

  it('maps error bodies to ApiError codes', async () => {
    const { api } = setup([{ status: 403, body: { kod: 'BRAK_DOSTEPU' } }, { status: 500, raw: 'x' }]);
    await expect(api.me()).rejects.toEqual(new ApiError(403, 'BRAK_DOSTEPU'));
    await expect(api.me()).rejects.toEqual(new ApiError(500, 'HTTP_500'));
  });

  it('me: sub, name from the people list (else e-mail), mode from the status and cdcUrl', async () => {
    const { api } = setup([
      { status: 200, body: { ...ME, orgs: [org('pilot'), org('acme', { status: 'suspended', endpoints: {}, role: 'admin' })] } },
      { status: 200, body: PEOPLE },
      { status: 500, raw: 'x' },
    ]);
    expect(await api.me()).toEqual({
      sub: 'sub-me',
      companies: [
        { firma: 'pilot', osoba: 'michal', tryb: 'cdc', cdcUrl: 'https://cdc.example.test', rola: 'member', nazwa: 'pilot' },
        { firma: 'acme', osoba: 'm@x.pl', tryb: 'przerwa', cdcUrl: '', rola: 'admin', nazwa: 'acme' },
      ],
    });
  });

  it('me: reads the display name of a company when it is there, cleaned and capped', async () => {
    const { api } = setup([
      { status: 200, body: { ...ME, orgs: [org('pilot', { name: ' Pilot\u200b  Księgowość ' }), org('acme', { name: undefined, nazwa: 'Acme' }), org('big', { name: 'x'.repeat(61) }), org('plain', { name: 5 })] } },
      { status: 500, raw: 'x' }, { status: 500, raw: 'x' }, { status: 500, raw: 'x' }, { status: 500, raw: 'x' },
    ]);
    expect((await api.me()).companies.map((c) => c.nazwa)).toEqual(['Pilot Księgowość', 'Acme', undefined, undefined]);
  });

  it('me: drops malformed companies and ids the app could never store', async () => {
    const { api } = setup([
      { status: 200, body: { ...ME, orgs: [org('ok-1'), org('Acme_1'), org('a.b'), org('../x'), { org: 'b' }, 'zle'] } },
      { status: 200, body: PEOPLE },
    ]);
    expect((await api.me()).companies.map((m) => m.firma)).toEqual(['ok-1']);
    expect(await setup([{ status: 200, body: {} }]).api.me()).toEqual({ sub: '', companies: [] });
  });

  it('me: reads the role of the person and ignores a strange one', async () => {
    const { api } = setup([
      { status: 200, body: { ...ME, orgs: [org('pilot', { role: 'admin' }), org('acme', { role: 7 }), org('beta', { role: '<b>' })] } },
      { status: 200, body: PEOPLE }, { status: 200, body: PEOPLE }, { status: 200, body: PEOPLE },
    ]);
    expect((await api.me()).companies.map((m) => [m.firma, m.rola])).toEqual([['pilot', 'admin'], ['acme', undefined], ['beta', undefined]]);
  });

  it('catalog: asks for the CDC catalog of the company, every page, with the person token', async () => {
    const item = { key: 'ext-pdf', kind: 'skill', handle: 'pdf', title: 'PDF', description: '', version: 1, availableTo: 'on-request' };
    const { api, calls } = setup([
      { status: 200, body: { items: [item, { key: 'k', kind: 'connector' }], cursor: 'c 1' } },
      { status: 200, body: { items: [{ ...item, key: 'vat', handle: 'vat', availableTo: 'yes' }] } },
    ]);
    expect((await api.catalog('pilot')).map((e) => [e.key, e.availableTo])).toEqual([['ext-pdf', 'on-request'], ['vat', 'yes']]);
    expect(calls.map((c) => c.url)).toEqual([`${ID_URL}/catalog?product=cdc&org=pilot`, `${ID_URL}/catalog?product=cdc&org=pilot&cursor=c%201`]);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer A1');
  });

  it('catalog: a refusal or an answer without a list is an ApiError', async () => {
    const { api } = setup([{ status: 403, body: { code: 'FORBIDDEN', reason: 'NO_LICENCE' } }, { status: 200, body: { nope: 1 } }]);
    await expect(api.catalog('pilot')).rejects.toEqual(new ApiError(403, 'HTTP_403'));
    await expect(api.catalog('pilot')).rejects.toEqual(new ApiError(200, 'CATALOG_INVALID'));
  });

  it('findings: GET /catalog/findings with the person token, as the catalog', async () => {
    const SHA = 'ab'.repeat(20);
    const f = { source: '0123456789abcdef', repo: 'anthropics/skills', path: 'skills/xlsx', name: 'xlsx', description: 'Arkusze.', files: 3, scripts: 1, url: `https://github.com/anthropics/skills/tree/${SHA}/skills/xlsx` };
    const { api, calls } = setup([{ status: 200, body: { findings: [f] } }, { status: 404, body: { code: 'NOT_FOUND' } }, { status: 200, body: { items: [] } }]);
    expect((await api.findings('pilot')).map((x) => [x.source, x.path, x.url])).toEqual([[f.source, f.path, f.url]]);
    expect(calls[0]!.url).toBe(`${ID_URL}/catalog/findings?product=cdc&org=pilot`);
    expect(calls[0]!.init.method).toBe('GET');
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer A1');
    await expect(api.findings('pilot')).rejects.toEqual(new ApiError(404, 'NOT_FOUND'));
    await expect(api.findings('pilot')).rejects.toEqual(new ApiError(200, 'FINDINGS_INVALID'));
  });

  it('requestFinding: POST /catalog/requests with the finding, 201 is success, a refusal keeps its code', async () => {
    const { api, calls } = setup([
      { status: 201, body: { id: 'req_1', type: 'finding' } },
      { status: 409, body: { code: 'REQUEST_PENDING' } },
      { status: 401, body: {} }, { status: 201, body: {} },
    ]);
    await api.requestFinding('pilot', '0123456789abcdef', 'skills/xlsx');
    expect(calls[0]!.url).toBe(`${ID_URL}/catalog/requests?org=pilot`);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.body).toEqual({ type: 'finding', source: '0123456789abcdef', path: 'skills/xlsx' });
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer A1');
    await expect(api.requestFinding('pilot', '0123456789abcdef', 'skills/xlsx')).rejects.toEqual(new ApiError(409, 'REQUEST_PENDING'));
    await api.requestFinding('pilot', '0123456789abcdef', '');
    expect(calls.slice(-2).map((c) => [header(c, 'Authorization'), c.body])).toEqual([
      ['Bearer A1', { type: 'finding', source: '0123456789abcdef', path: '' }], ['Bearer A2', { type: 'finding', source: '0123456789abcdef', path: '' }],
    ]);
  });

  it('people: reads every page, keeps active people with a sub, named by name or e-mail', async () => {
    const { api, calls } = setup([
      { status: 200, body: { items: PEOPLE.items, cursor: 'c1' } },
      { status: 200, body: { items: [{ sub: 'sub-b', name: 'bea', status: 'active' }] } },
    ]);
    expect(await api.people()).toEqual([{ osoba: 'michal', sub: 'sub-me' }, { osoba: 'a@x.pl', sub: 'sub-a' }, { osoba: 'bea', sub: 'sub-b' }]);
    expect(calls[1]!.url).toBe(`${ID_URL}/orgs/pilot/people?cursor=c1`);
  });

  it('has no task routes any more (tasks come from CDC)', () => {
    const { api } = setup([]);
    for (const old of ['inbox', 'take', 'setState', 'accept', 'sendBack', 'reject', 'remove', 'handOver']) {
      expect((api as unknown as Record<string, unknown>)[old]).toBeUndefined();
    }
  });
});
