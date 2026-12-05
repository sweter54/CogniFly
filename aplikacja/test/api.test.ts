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

const JA = { sub: 'sub-me', cdcUrl: 'https://cdc.example.test', firmy: [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }] };

describe('ApiClient', () => {
  it('sends auth and company headers', async () => {
    const { api, calls } = setup([{ status: 200, body: JA }]);
    await api.me();
    expect(calls[0]!.url).toBe(`${DEFAULT_CONFIG.apiUrl}/ja`);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer A1');
    expect(header(calls[0]!, 'X-Cognifly-Firma')).toBe('pilot');
  });

  it('refreshes once after 401 and retries with the new token', async () => {
    const { api, calls, refresher } = setup([{ status: 401 }, { status: 200, body: JA }]);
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

  it('me: sub, cdcUrl and memberships with their mode, dropping malformed ones', async () => {
    const { api } = setup([
      { status: 200, body: { ...JA, firmy: [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'm', tryb: 'cos' }, { firma: 'b', osoba: 'x' }, { firma: '', osoba: 'x' }, 'zle'] } },
      { status: 200, body: { firmy: [] } },
    ]);
    expect(await api.me()).toEqual({
      sub: 'sub-me', cdcUrl: 'https://cdc.example.test',
      companies: [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'm', tryb: 'stare' }, { firma: 'b', osoba: 'x', tryb: 'stare' }],
    });
    expect(await api.me()).toEqual({ sub: '', cdcUrl: '', companies: [] });
  });

  it('me: drops a company whose id the app could never store (no crash later)', async () => {
    const { api } = setup([{ status: 200, body: { ...JA, firmy: [
      { firma: 'ok-1', osoba: 'x', tryb: 'cdc' }, { firma: 'Acme_1', osoba: 'x', tryb: 'cdc' }, { firma: 'a.b', osoba: 'x', tryb: 'cdc' }, { firma: '../x', osoba: 'x', tryb: 'cdc' },
    ] } }]);
    expect((await api.me()).companies.map((m) => m.firma)).toEqual(['ok-1']);
  });

  it('me: keeps the file server of a company, only as a pair of strings', async () => {
    const hw = { url: 'https://a.test', wsUrl: 'wss://b.test/prod' };
    const { api } = setup([{ status: 200, body: { ...JA, firmy: [
      { firma: 'a', osoba: 'x', tryb: 'cdc', heartwood: { ...hw, extra: 1 } },
      { firma: 'b', osoba: 'x', tryb: 'cdc', heartwood: { url: 'https://a.test' } },
      { firma: 'c', osoba: 'x', tryb: 'cdc', heartwood: 'https://a.test' },
      { firma: 'd', osoba: 'x', tryb: 'cdc' },
    ] } }]);
    expect((await api.me()).companies).toEqual([
      { firma: 'a', osoba: 'x', tryb: 'cdc', heartwood: hw },
      { firma: 'b', osoba: 'x', tryb: 'cdc' },
      { firma: 'c', osoba: 'x', tryb: 'cdc' },
      { firma: 'd', osoba: 'x', tryb: 'cdc' },
    ]);
  });

  it('people: GET /osoby with sub', async () => {
    const { api } = setup([
      { status: 200, body: { osoby: [{ osoba: 'ania', github: 'ania-gh', sub: 'sub-ania' }, { osoba: 'michal' }, { zle: 1 }, { osoba: 'x', sub: 5 }] } },
    ]);
    expect(await api.people()).toEqual([{ osoba: 'ania', github: 'ania-gh', sub: 'sub-ania' }, { osoba: 'michal' }]);
  });

  it('has no task routes any more (tasks come from CDC)', () => {
    const { api } = setup([]);
    for (const old of ['inbox', 'take', 'setState', 'accept', 'sendBack', 'reject', 'remove', 'handOver']) {
      expect((api as unknown as Record<string, unknown>)[old]).toBeUndefined();
    }
  });
});
