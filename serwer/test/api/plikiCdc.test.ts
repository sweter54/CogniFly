import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';
import { claimsFor } from './claims.js';

// One company per mode; SSM replaced by this map.
const flagi = vi.hoisted(() => new Map<string, string>([['f-cdc', 'cdc'], ['f-przerwa', 'przerwa']]));
vi.mock('../../src/cdc/mode.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/mode.js')>()),
  taskMode: async (firma: string) => (flagi.get(firma) ?? 'stare'),
}));

// Heartwood: a recording fake client instead of the SigV4 one.
const hw = vi.hoisted(() => ({
  client: {
    getWorkFiles: undefined as unknown as ReturnType<typeof import('vitest').vi.fn>,
    putWork: undefined as unknown as ReturnType<typeof import('vitest').vi.fn>,
    putWorkRef: undefined as unknown as ReturnType<typeof import('vitest').vi.fn>,
    deleteWorkRef: undefined as unknown as ReturnType<typeof import('vitest').vi.fn>,
  },
}));
vi.mock('../../src/api/pliki.js', async (orig) => ({
  ...(await orig<typeof import('../../src/api/pliki.js')>()),
  klientHeartwood: () => hw.client,
}));

const { handler } = await import('../../src/api/index.js');
const { pliki } = await vi.importActual<typeof import('../../src/api/pliki.js')>('../../src/api/pliki.js');
const { zapiszTozsamosc } = await import('../../src/dane/konfiguracja.js');
const { utworzZadanie } = await import('../../src/dane/kolejka.js');

const tabela = ustawTabeleTestowa('cognifly-test-api-pliki-cdc');
beforeAll(async () => {
  await tabela.utworz();
  for (const f of ['f-cdc', 'f-przerwa', 'f-stare']) {
    for (const o of ['michal', 'ania', 'bartek']) await zapiszTozsamosc(`sub-${o}`, f, o);
  }
});
afterAll(() => tabela.usun());

const ID = 'zad_' + 'c'.repeat(12);
const lock = (by: string, path: string, space = 'ws:w') => ({
  space, ws: 'w', path, workId: `cdc:${ID}`, folder: false, by, at: '2026-12-01T10:00:00Z', writer: null,
});
const work = (over: Record<string, unknown> = {}) => ({
  writer: null, closed: false, locks: [], hiddenLocks: 0, versions: [], refs: [], hiddenRefs: 0, ...over,
});

const cdc = { mode: 'ok' as 'ok' | 'invisible' | 'forbidden' | 'hang' };
const seen: { url: string; method: string; auth: string }[] = [];

beforeEach(() => {
  seen.length = 0; cdc.mode = 'ok';
  hw.client.getWorkFiles = vi.fn(async () => work());
  hw.client.putWork = vi.fn(async () => undefined);
  hw.client.putWorkRef = vi.fn(async () => undefined);
  hw.client.deleteWorkRef = vi.fn(async () => undefined);
  process.env.CDC_URL = 'https://cdc.example.test';
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    seen.push({ url, method: String(init.method), auth: (init.headers as Record<string, string>).Authorization! });
    if (cdc.mode === 'hang') {
      return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    if (cdc.mode === 'invisible') return Promise.resolve(new Response('{"code":"NOT_FOUND"}', { status: 404 }));
    if (cdc.mode === 'forbidden') return Promise.resolve(new Response('{"code":"NO_ACCESS"}', { status: 403 }));
    const task = { id: ID, org: 'f-cdc', title: 'T', description: '', state: 'w_trakcie', version: 3,
      candidates: ['sub-ania'], createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' };
    return Promise.resolve(new Response(JSON.stringify(task), { status: 200 }));
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.CDC_URL; });

async function wywolaj(routeKey: string, firma: string, body?: unknown, osoba = 'ania') {
  const r = await handler({
    routeKey, headers: { 'x-cognifly-firma': firma, authorization: `Bearer jwt-${osoba}` },
    queryStringParameters: {}, pathParameters: { id: ID }, body: body === undefined ? null : JSON.stringify(body),
    requestContext: { authorizer: { jwt: { claims: claimsFor(`sub-${osoba}`) } } },
  });
  return { status: r.statusCode, body: JSON.parse(r.body) as Record<string, any> };
}
const get = (firma: string, osoba?: string) => wywolaj('GET /zadania/{id}/pliki', firma, undefined, osoba);
const post = (firma: string, body: unknown, osoba?: string) => wywolaj('POST /zadania/{id}/pliki', firma, body, osoba);

describe('GET /zadania/{id}/pliki in mode cdc', () => {
  test('files_read_from_cdc_work_id', async () => {
    hw.client.getWorkFiles = vi.fn(async () => work({
      writer: 'sub-bartek', closed: true, // CogniFly does not use these two in mode cdc
      locks: [lock('sub-ania', 'a.docx')],
      versions: [{ space: 'ws:w', path: 'a.docx', seq: 4, author: 'sub-bartek', at: '2026-12-01T11:00:00Z', kind: 'put' }],
      refs: [{ space: 'ws:w', path: 'b.xlsx', by: 'system:int', at: '2026-12-01T12:00:00Z', seq: 2, deleted: false }],
    }));
    const r = await get('f-cdc');
    expect(seen).toEqual([{ url: `https://cdc.example.test/orgs/f-cdc/tasks/${ID}`, method: 'GET', auth: 'Bearer jwt-ania' }]);
    expect(hw.client.getWorkFiles).toHaveBeenCalledWith('f-cdc', `cdc:${ID}`);
    expect(r).toEqual({ status: 200, body: {
      zadanie: ID, pisze: null, zamkniete: false,
      blokady: [{ przestrzen: 'ws:w', sciezka: 'a.docx', folder: false, kto: 'ania', kiedy: '2026-12-01T10:00:00Z' }],
      zmiany: [{ przestrzen: 'ws:w', sciezka: 'a.docx', seq: 4, rodzaj: 'put', autor: 'bartek', kiedy: '2026-12-01T11:00:00Z' }],
      odwolania: [{ przestrzen: 'ws:w', sciezka: 'b.xlsx', seq: 2, usuniete: false, kiedy: '2026-12-01T12:00:00Z' }],
    } });
  });

  test('several_lockers_are_listed', async () => {
    hw.client.getWorkFiles = vi.fn(async () => work({
      locks: [lock('sub-ania', 'a.docx'), lock('sub-bartek', 'b.docx'), lock('sub-nieznany', 'c.docx'),
        lock('sub-bartek', 'sekret', 'user:sub-bartek')],
    }));
    const r = await get('f-cdc');
    expect(r.body.blokady.map((b: any) => [b.sciezka, b.kto])).toEqual([['a.docx', 'ania'], ['b.docx', 'bartek'], ['c.docx', null]]);
    expect(JSON.stringify(r.body)).not.toContain('sekret');
  });

  test.each([['invisible', 404, 'NIE_ZNALEZIONO'], ['forbidden', 403, 'BRAK_DOSTEPU_FIRMY']] as const)(
    'cdc refusal (%s) is passed through and Heartwood is not asked', async (mode, status, kod) => {
      cdc.mode = mode;
      const r = await get('f-cdc');
      expect(r.status).toBe(status);
      expect(r.body.kod).toBe(kod);
      expect(hw.client.getWorkFiles).not.toHaveBeenCalled();
    });

  test('cdc_timeout_is_504_cdc_niedostepne_after_20s', async () => {
    // The plan names it 504; the shared `asHttpError` maps CDC_NIEDOSTEPNE to 503.
    // Called without the handler: its DynamoDB lookups need real timers.
    vi.useFakeTimers();
    cdc.mode = 'hang';
    let r: unknown;
    const pending = pliki({ sub: 'sub-ania', firma: 'f-cdc', osoba: 'ania', token: 'jwt-ania' }, ID, hw.client as never)
      .catch((e: unknown) => { r = e; });
    await vi.advanceTimersByTimeAsync(19_900);
    expect(r).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(r).toMatchObject({ status: 503, kod: 'CDC_NIEDOSTEPNE', dodatkowe: { komunikat: komunikat({ kod: 'CDC_NIEDOSTEPNE' }) } });
    expect(hw.client.getWorkFiles).not.toHaveBeenCalled();
  });
});

describe('POST /zadania/{id}/pliki in mode cdc', () => {
  test('add_ref_needs_visible_task', async () => {
    cdc.mode = 'invisible';
    const refused = await post('f-cdc', { space: 'ws:w', path: 'a.docx' });
    expect(refused.status).toBe(404);
    expect(hw.client.putWorkRef).not.toHaveBeenCalled();

    cdc.mode = 'ok';
    const ok = await post('f-cdc', { space: 'ws:w', path: 'a.docx' });
    expect(ok).toEqual({ status: 200, body: { zadanie: ID, space: 'ws:w', path: 'a.docx', usunieto: false } });
    expect(hw.client.putWorkRef).toHaveBeenCalledWith('f-cdc', `cdc:${ID}`, { space: 'ws:w', path: 'a.docx' });
    expect(seen.at(-1)).toMatchObject({ method: 'GET', auth: 'Bearer jwt-ania' });
  });

  test('remove_ref_calls_delete', async () => {
    const r = await post('f-cdc', { space: 'user:sub-ania', path: 'notatki.txt', usun: true });
    expect(r.status).toBe(200);
    expect(r.body.usunieto).toBe(true);
    expect(hw.client.deleteWorkRef).toHaveBeenCalledWith('f-cdc', `cdc:${ID}`, { space: 'user:sub-ania', path: 'notatki.txt' });
    expect(hw.client.putWorkRef).not.toHaveBeenCalled();
  });

  test.each([
    [{ space: 'user:sub-bartek', path: 'a' }], [{ space: 'ws:w' }], [{ path: 'a' }], [{ space: 'ws:w', path: '' }],
    [{ space: 'ws:w', path: 'a', usun: 'tak' }], [{ space: 'inne', path: 'a' }],
  ])('bad body %j -> 400 ZLE_DANE, nothing sent', async (body) => {
    const r = await post('f-cdc', body);
    expect(r).toMatchObject({ status: 400, body: { kod: 'ZLE_DANE' } });
    expect(hw.client.putWorkRef).not.toHaveBeenCalled();
    expect(hw.client.deleteWorkRef).not.toHaveBeenCalled();
  });

  test('a Heartwood 404 (no such work or file) is 404 NIE_ZNALEZIONO', async () => {
    const { IntError } = await import('../../src/heartwood/klient.js');
    hw.client.putWorkRef = vi.fn(async () => { throw new IntError(404, 'NOT_FOUND'); });
    expect(await post('f-cdc', { space: 'ws:w', path: 'a' })).toMatchObject({ status: 404, body: { kod: 'NIE_ZNALEZIONO' } });
  });

  test('never_sets_writer', async () => {
    await get('f-cdc');
    await post('f-cdc', { space: 'ws:w', path: 'a' });
    await post('f-cdc', { space: 'ws:w', path: 'a', usun: true });
    expect(hw.client.putWork).not.toHaveBeenCalled();
  });
});

describe('other modes', () => {
  test('przerwa: POST is 503 PRZERWA, nothing is called', async () => {
    const r = await post('f-przerwa', { space: 'ws:w', path: 'a' });
    expect(r).toEqual({ status: 503, body: { kod: 'PRZERWA', komunikat: komunikat({ kod: 'PRZERWA' }) } });
    expect(hw.client.putWorkRef).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  test('stare: GET reads the old work id and does not call CDC', async () => {
    const z = await utworzZadanie('f-stare', 'evt_000000000000000000000009', ['ania'], { opis: 'X' });
    const r = await handler({
      routeKey: 'GET /zadania/{id}/pliki', headers: { 'x-cognifly-firma': 'f-stare' }, pathParameters: { id: z.id },
      requestContext: { authorizer: { jwt: { claims: claimsFor('sub-ania') } } },
    });
    expect(r.statusCode).toBe(200);
    expect(hw.client.getWorkFiles).toHaveBeenCalledWith('f-stare', `cognifly:${z.id}`);
    expect(JSON.parse(r.body)).not.toHaveProperty('odwolania');
    expect(seen).toEqual([]);
  });
});
