import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';
import { claimsFor } from './claims.js';

// SSM replaced by a map firma -> value (absent = parameter missing).
const flagi = vi.hoisted(() => new Map<string, string>());
vi.mock('../../src/cdc/mode.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/mode.js')>()),
  taskMode: async (firma: string) => {
    if (flagi.get(firma) === 'AWARIA') throw new Error('SSM niedostępne');
    return flagi.get(firma) ?? 'stare';
  },
}));

// File servers replaced by a map firma -> address (absent = none).
const serwery = vi.hoisted(() => new Map<string, { url: string; wsUrl: string }>());
vi.mock('../../src/heartwood/adres.js', () => ({ fileServer: async (firma: string) => serwery.get(firma) }));

const { handler } = await import('../../src/api/index.js');
const { zapiszTozsamosc } = await import('../../src/dane/konfiguracja.js');

const tabela = ustawTabeleTestowa('cognifly-test-ja-tryb');
beforeAll(async () => {
  await tabela.utworz();
  await zapiszTozsamosc('sub-michal', 'pilot', 'michal');
  await zapiszTozsamosc('sub-michal', 'druga', 'michal-d');
});
afterAll(() => tabela.usun());
beforeEach(() => {
  flagi.clear();
  serwery.clear();
  delete process.env.CDC_URL;
});

async function ja(sub = 'sub-michal') {
  const r = await handler({
    routeKey: 'GET /ja', headers: {}, queryStringParameters: {}, pathParameters: {}, body: null,
    requestContext: { authorizer: { jwt: { claims: claimsFor(sub) } } },
  });
  return { status: r.statusCode, body: JSON.parse(r.body) as Record<string, any> };
}

describe('GET /ja', () => {
  test('ja_returns_tryb_per_firma_cdc_url_and_sub', async () => {
    process.env.CDC_URL = 'https://cdc.example.test';
    flagi.set('pilot', 'cdc');
    flagi.set('druga', 'przerwa');
    expect(await ja()).toEqual({
      status: 200,
      body: {
        sub: 'sub-michal', cdcUrl: 'https://cdc.example.test',
        firmy: [{ firma: 'druga', osoba: 'michal-d', tryb: 'przerwa' }, { firma: 'pilot', osoba: 'michal', tryb: 'cdc' }],
      },
    });
  });

  test('other_firm_stays_stare_when_pilot_is_cdc', async () => {
    flagi.set('pilot', 'cdc');
    const r = await ja();
    expect(r.body.firmy.map((f: any) => [f.firma, f.tryb])).toEqual([['druga', 'stare'], ['pilot', 'cdc']]);
  });

  test('ja_returns_200_with_tryb_stare_when_ssm_fails_for_a_firm', async () => {
    process.env.CDC_URL = 'https://cdc.example.test';
    flagi.set('pilot', 'cdc');
    flagi.set('druga', 'AWARIA'); // the fake SSM rejects for this company only
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await ja();
    expect(r).toEqual({
      status: 200,
      body: {
        sub: 'sub-michal', cdcUrl: 'https://cdc.example.test',
        firmy: [{ firma: 'druga', osoba: 'michal-d', tryb: 'stare' }, { firma: 'pilot', osoba: 'michal', tryb: 'cdc' }],
      },
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).toContain('druga');
    log.mockRestore();
  });

  test('cdcUrl is an empty string when CDC_URL is not set; firma and osoba stay as before', async () => {
    const r = await ja();
    expect(r.body.cdcUrl).toBe('');
    expect(r.body.firmy[1]).toMatchObject({ firma: 'pilot', osoba: 'michal' });
  });

  test('each_firma_carries_its_own_file_server_and_one_without_has_none', async () => {
    serwery.set('pilot', { url: 'https://p.test', wsUrl: 'wss://p.test/prod' });
    const r = await ja();
    expect(r.body.firmy).toEqual([
      { firma: 'druga', osoba: 'michal-d', tryb: 'stare' },
      { firma: 'pilot', osoba: 'michal', tryb: 'stare', heartwood: { url: 'https://p.test', wsUrl: 'wss://p.test/prod' } },
    ]);
  });
});
