import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';
import { claimsFor } from './claims.js';

// One company per mode; SSM replaced by this map.
const flagi = vi.hoisted(() => new Map<string, string>([['f-cdc', 'cdc'], ['f-przerwa', 'przerwa']]));
vi.mock('../../src/cdc/mode.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/mode.js')>()),
  taskMode: async (firma: string) => (flagi.get(firma) ?? 'stare'),
}));

const { handler } = await import('../../src/api/index.js');
const { zapiszTozsamosc } = await import('../../src/dane/konfiguracja.js');
const { utworzZadanie } = await import('../../src/dane/kolejka.js');

const tabela = ustawTabeleTestowa('cognifly-test-trasy-wycofane');
beforeAll(async () => {
  await tabela.utworz();
  for (const f of ['f-cdc', 'f-przerwa', 'f-stare']) await zapiszTozsamosc('sub-michal', f, 'michal');
});
afterAll(() => tabela.usun());

async function wywolaj(routeKey: string, firma: string, id?: string) {
  const r = await handler({
    routeKey, headers: { 'x-cognifly-firma': firma }, queryStringParameters: {},
    pathParameters: id ? { id } : {}, body: JSON.stringify({ stan: 'w_trakcie' }),
    requestContext: { authorizer: { jwt: { claims: claimsFor('sub-michal') } } },
  });
  return { status: r.statusCode, body: JSON.parse(r.body) as Record<string, any> };
}

const READS = ['GET /skrzynka', 'GET /podsumowanie', 'GET /zadania/{id}'];
const WRITES = [
  'POST /zadania/{id}/biore', 'POST /zadania/{id}/stan', 'POST /zadania/{id}/akceptuj', 'POST /zadania/{id}/do-poprawy',
  'POST /zadania/{id}/odrzuc', 'POST /zadania/{id}/usun', 'POST /zadania/{id}/przekaz', 'POST /zadania/{id}/watek',
];
const KEPT = ['GET /osoby', 'GET /zdarzenia', 'GET /zadania/{id}/pliki', 'GET /dostarczenia/ocena'];
const ID = 'zad_' + 'a'.repeat(12);

describe('retired task routes', () => {
  test.each([...READS, ...WRITES])('retired_routes_answer_426_in_cdc_mode: %s', async (route) => {
    const r = await wywolaj(route, 'f-cdc', ID);
    expect(r).toEqual({ status: 426, body: { kod: 'WYMAGA_AKTUALIZACJI', komunikat: komunikat({ kod: 'WYMAGA_AKTUALIZACJI' }) } });
  });

  test.each(KEPT)('routes that stay are not gated by 426 in cdc mode: %s', async (route) => {
    expect((await wywolaj(route, 'f-cdc', ID)).status).not.toBe(426);
  });

  test('retired_routes_work_as_today_in_stare', async () => {
    const z = await utworzZadanie('f-stare', 'evt_' + 'a'.repeat(24), ['michal'], { opis: 'x' });
    expect((await wywolaj('GET /skrzynka', 'f-stare')).status).toBe(200);
    expect((await wywolaj('GET /podsumowanie', 'f-stare')).status).toBe(200);
    expect((await wywolaj('GET /zadania/{id}', 'f-stare', z.id)).status).toBe(200);
    expect((await wywolaj('POST /zadania/{id}/biore', 'f-stare', z.id)).status).toBe(200);
  });

  test('retired_writes_503_przerwa_in_przerwa (reads work as today)', async () => {
    const z = await utworzZadanie('f-przerwa', 'evt_' + 'b'.repeat(24), ['michal'], { opis: 'x' });
    for (const route of WRITES) {
      const r = await wywolaj(route, 'f-przerwa', z.id);
      expect(r, route).toEqual({ status: 503, body: { kod: 'PRZERWA', komunikat: komunikat({ kod: 'PRZERWA' }) } });
    }
    expect((await wywolaj('GET /skrzynka', 'f-przerwa')).status).toBe(200);
    expect((await wywolaj('GET /podsumowanie', 'f-przerwa')).status).toBe(200);
    expect((await wywolaj('GET /zadania/{id}', 'f-przerwa', z.id)).status).toBe(200);
    // the task was not touched by the refused write
    expect((await wywolaj('GET /zadania/{id}', 'f-przerwa', z.id)).body.zadanie).toMatchObject({ stan: 'nowe' });
  });

  test('the mode is per company: the same person gets 426 in one company and data in another', async () => {
    expect((await wywolaj('GET /skrzynka', 'f-cdc')).status).toBe(426);
    expect((await wywolaj('GET /skrzynka', 'f-stare')).status).toBe(200);
  });
});
