import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { idZdarzenia } from '@cognifly/wspolne';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';
import { claimsFor } from './claims.js';

// One company per mode; SSM replaced by this map.
const flagi = vi.hoisted(() => new Map<string, string>([['f-cdc', 'cdc'], ['f-przerwa', 'przerwa']]));
vi.mock('../../src/cdc/mode.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/mode.js')>()),
  taskMode: async (firma: string) => (flagi.get(firma) ?? 'stare'),
}));

// GitHub: every PR is open, author sweter54; reads are counted.
const github = vi.hoisted(() => ({ reads: 0 }));
vi.mock('../../src/dostarczenia/github.js', async (orig) => ({
  ...(await orig<typeof import('../../src/dostarczenia/github.js')>()),
  readToken: async () => 'tok',
  githubFetchers: () => ({
    fetchPr: async (r: { number: number }) => {
      github.reads++;
      return { number: r.number, state: 'OPEN', merged: false, headRefOid: 'h', baseRefName: 'main', headRefName: 'f',
        mergeable: 'MERGEABLE', reviewDecision: null, body: '', author: { login: 'sweter54' }, reviews: { nodes: [] },
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] } };
    },
    fetchStacked: async () => null,
  }),
}));

// The random part of the request key can be pinned to test repeats.
const rnd = vi.hoisted(() => ({ fixed: false }));
vi.mock('node:crypto', async (orig) => {
  const real = await orig<typeof import('node:crypto')>();
  return { ...real, randomBytes: (n: number) => (rnd.fixed ? Buffer.alloc(n, 7) : real.randomBytes(n)) };
});

const { handler } = await import('../../src/api/index.js');
const { zapiszOsobe, zapiszTozsamosc } = await import('../../src/dane/konfiguracja.js');
const { skrzynka } = await import('../../src/dane/kolejka.js');
const { zdarzeniePoId } = await import('../../src/dane/historia.js');

const tabela = ustawTabeleTestowa('cognifly-test-api-recenzje-cdc');
beforeAll(async () => {
  await tabela.utworz();
  for (const f of ['f-cdc', 'f-przerwa', 'f-stare']) {
    await zapiszTozsamosc('sub-michal', f, 'michal');
    await zapiszOsobe(f, 'michal', { email: 'm@x.pl', rola: 'admin', sub: 'sub-michal' });
    await zapiszOsobe(f, 'ania', { email: 'a@x.pl', rola: 'czlonek', sub: 'sub-ania' });
    await zapiszOsobe(f, 'bezsub', { email: 'b@x.pl', rola: 'czlonek' });
  }
});
afterAll(() => tabela.usun());

interface Sent { url: string; method: string; auth: string; body: Record<string, any> }
const sent: Sent[] = [];
/** CDC fake: idempotent per externalKey (201 first, 200 for a repeat). */
const cdc = { tasks: new Map<string, string>(), mode: 'ok' as 'ok' | 'down' | 'v1' };

beforeEach(() => {
  sent.length = 0; cdc.tasks.clear(); cdc.mode = 'ok'; rnd.fixed = false; github.reads = 0;
  process.env.CDC_URL = 'https://cdc.example.test';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Record<string, any>;
    sent.push({ url, method: String(init.method), auth: (init.headers as Record<string, string>).Authorization!, body });
    if (cdc.mode === 'down') throw new Error('timeout');
    const known = cdc.tasks.get(body.externalKey);
    const id = known ?? `zad_cdc${cdc.tasks.size + 1}`;
    cdc.tasks.set(body.externalKey, id);
    const task = { id, org: 'x', title: body.title, description: '', state: cdc.mode === 'v1' ? 'nowe' : 'wolne', version: 1,
      candidates: body.candidates, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' };
    return new Response(JSON.stringify(task), { status: known ? 200 : 201 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.CDC_URL; });

async function zglos(firma: string, b: unknown) {
  const r = await handler({
    routeKey: 'POST /recenzje', headers: { 'x-cognifly-firma': firma, authorization: 'Bearer jwt-michal' },
    queryStringParameters: {}, pathParameters: {}, body: JSON.stringify(b),
    requestContext: { authorizer: { jwt: { claims: claimsFor('sub-michal') } } },
  });
  return { status: r.statusCode, body: JSON.parse(r.body) as Record<string, any> };
}

describe('POST /recenzje in mode cdc', () => {
  test('review_request_creates_task_with_reviewer_subs', async () => {
    const r = await zglos('f-cdc', { repo: 'o/r', pr: 4, recenzenci: ['ania'] });
    expect(r).toEqual({ status: 200, body: { stan: 'ZGLOSZONO', zadanie: 'zad_cdc1' } });
    expect(github.reads).toBe(1); // the PR is checked as before
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: 'https://cdc.example.test/orgs/f-cdc/tasks', method: 'POST', auth: 'Bearer jwt-michal' });
    expect(sent[0]!.body).toMatchObject({
      candidates: ['sub-ania'], requester: 'sub-michal', title: 'Prośba o recenzję PR #4 (repo o/r) od michal',
    });
    expect(sent[0]!.body.externalKey).toMatch(/^github:review:o\/r#4:michal:[0-9a-f]{16}$/);
    expect(await skrzynka('f-cdc', 'ania')).toEqual([]); // nothing in the old task table
  });

  // An unpinned retry (e.g. after a timeout) creates a new task: known and deliberate, a PR can need several review rounds.
  test('pinned_key_repeat_makes_cdc_return_the_same_task', async () => {
    rnd.fixed = true;
    const a = await zglos('f-cdc', { repo: 'o/r', pr: 4, recenzenci: ['ania'] });
    const b = await zglos('f-cdc', { repo: 'o/r', pr: 4, recenzenci: ['ania'] });
    expect(a.body.zadanie).toBe(b.body.zadanie);
    expect(sent[0]!.body.externalKey).toBe(sent[1]!.body.externalKey);
    expect(cdc.tasks.size).toBe(1);
    const id = idZdarzenia('github', `zgloszenie:o/r#4:michal:${'07'.repeat(8)}`);
    expect(await zdarzeniePoId('f-cdc', id)).toMatchObject({ typ: 'github.pr.prosba_o_review', podmiot: { repo: 'o/r', pr: 4, zglaszajacy: 'michal' } });
  });

  test('a reviewer without sub is refused locally, CDC is not called', async () => {
    const r = await zglos('f-cdc', { repo: 'o/r', pr: 4, recenzenci: ['ania', 'bezsub'] });
    expect(r).toMatchObject({ status: 400, body: { kod: 'ZLY_ADRESAT', pole: 'recenzenci' } });
    expect(r.body.komunikat).toMatch(/recenz/i);
    expect(r.body.komunikat).not.toMatch(/Przekaza/);
    expect(sent).toHaveLength(0);
  });

  test('CDC asleep is 503 CDC_NIEDOSTEPNE, not an exception', async () => {
    cdc.mode = 'down';
    const r = await zglos('f-cdc', { repo: 'o/r', pr: 4, recenzenci: ['ania'] });
    expect(r).toEqual({ status: 503, body: { kod: 'CDC_NIEDOSTEPNE', komunikat: komunikat({ kod: 'CDC_NIEDOSTEPNE' }) } });
  });

  test('CDC still on v1 is 502 CDC_NIEZGODNE', async () => {
    cdc.mode = 'v1';
    expect(await zglos('f-cdc', { repo: 'o/r', pr: 4, recenzenci: ['ania'] })).toMatchObject({ status: 502, body: { kod: 'CDC_NIEZGODNE' } });
  });
});

describe('POST /recenzje in other modes', () => {
  test('review_request_503_in_przerwa', async () => {
    const r = await zglos('f-przerwa', { repo: 'o/r', pr: 4, recenzenci: ['ania'] });
    expect(r).toEqual({ status: 503, body: { kod: 'PRZERWA', komunikat: komunikat({ kod: 'PRZERWA' }) } });
    expect(sent).toHaveLength(0);
    expect(github.reads).toBe(0);
    expect(await skrzynka('f-przerwa', 'ania')).toEqual([]);
  });

  test('stare_mode_keeps_old_path', async () => {
    const r = await zglos('f-stare', { repo: 'o/r', pr: 4, recenzenci: ['ania'] });
    expect(r.status).toBe(200);
    expect(r.body.stan).toBeUndefined();
    expect(r.body.zadanie).toMatchObject({ kandydaci: ['ania'], stan: 'nowe', opis: 'Prośba o recenzję PR #4 (repo o/r) od michal' });
    expect(sent).toHaveLength(0);
    expect((await skrzynka('f-stare', 'ania')).map((z) => z.id)).toContain(r.body.zadanie.id);
  });
});
