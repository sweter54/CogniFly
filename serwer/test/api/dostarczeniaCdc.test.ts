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

const github = vi.hoisted(() => ({ prs: new Map<string, unknown>() }));
vi.mock('../../src/dostarczenia/github.js', async (orig) => ({
  ...(await orig<typeof import('../../src/dostarczenia/github.js')>()),
  readToken: async () => 'tok',
  githubFetchers: () => ({
    fetchPr: async (r: { repo: string; number: number }) => github.prs.get(`${r.repo}#${r.number}`) ?? null,
    fetchStacked: async () => null,
  }),
}));

const { handler } = await import('../../src/api/index.js');
const { zapiszOsobe, zapiszTozsamosc } = await import('../../src/dane/konfiguracja.js');
const { watchesOf } = await import('../../src/dane/dostarczenia.js');
const { utworzZadanie, wez } = await import('../../src/dane/kolejka.js');
const { zapiszZdarzenie } = await import('../../src/dane/historia.js');
const { idZdarzenia } = await import('@cognifly/wspolne');
type Zdarzenie = import('@cognifly/wspolne').Zdarzenie;

const tabela = ustawTabeleTestowa('cognifly-test-api-dostarczenia-cdc');
beforeAll(async () => {
  await tabela.utworz();
  for (const f of ['f-cdc', 'f-przerwa', 'f-stare']) {
    for (const [osoba, sub] of [['michal', 'sub-michal'], ['ania', 'sub-ania']] as const) {
      await zapiszTozsamosc(sub, f, osoba);
      await zapiszOsobe(f, osoba, { email: `${osoba}@x.pl`, rola: 'czlonek', sub });
    }
  }
});
afterAll(() => tabela.usun());

const SHA = 'b'.repeat(40);
const ID = 'zad_' + 'c'.repeat(12);
const prOk = { number: 5, state: 'OPEN', merged: false, headRefOid: SHA, baseRefName: 'main', headRefName: 'f', mergeable: 'MERGEABLE',
  reviewDecision: null, body: '', author: { login: 'x' }, reviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } };

/** CDC fake: tasks by id; `down` makes every call fail like a timeout. */
const cdc = { tasks: new Map<string, Record<string, unknown>>(), down: false, urls: [] as string[], auth: [] as string[] };
const crTask = (over: Record<string, unknown> = {}) => ({
  id: ID, org: 'f-cdc', title: 'CR', description: 'https://github.com/o/r/pull/5', state: 'w_trakcie', version: 2,
  candidates: ['sub-michal'], ownerSub: 'sub-michal', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...over,
});

beforeEach(() => {
  cdc.tasks.clear(); cdc.down = false; cdc.urls = []; cdc.auth = []; github.prs.clear(); github.prs.set('o/r#5', prOk);
  process.env.CDC_URL = 'https://cdc.example.test';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    cdc.urls.push(url); cdc.auth.push((init.headers as Record<string, string>).Authorization!);
    if (cdc.down) throw new Error('timeout');
    const t = cdc.tasks.get(decodeURIComponent(url.split('/').pop()!));
    return t ? new Response(JSON.stringify(t), { status: 200 }) : new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.CDC_URL; });

async function start(firma: string, o: { sub?: string; id?: string; repo?: string; pr?: number } = {}) {
  const r = await handler({
    routeKey: 'POST /dostarczenia', headers: { 'x-cognifly-firma': firma, authorization: 'Bearer jwt-x' },
    queryStringParameters: {}, pathParameters: {},
    body: JSON.stringify({ repo: o.repo ?? 'o/r', pr: o.pr ?? 5, zadanieId: o.id ?? ID, sha: SHA }),
    requestContext: { authorizer: { jwt: { claims: claimsFor(o.sub ?? 'sub-michal') } } },
  });
  return { status: r.statusCode, body: JSON.parse(r.body) as Record<string, any> };
}

describe('POST /dostarczenia in mode cdc', () => {
  test('the owner of a CDC review task starts the watch with that task id', async () => {
    cdc.tasks.set(ID, crTask());
    expect(await start('f-cdc')).toMatchObject({ status: 200, body: { ocena: { ready: true, reasons: [] } } });
    expect(cdc.urls).toEqual([`https://cdc.example.test/orgs/f-cdc/tasks/${ID}`]);
    expect(cdc.auth).toEqual(['Bearer jwt-x']);
    expect((await watchesOf('f-cdc')).find((w) => w.pr === 5)).toMatchObject({ reviewTaskId: ID, reviewer: 'michal', acceptedSha: SHA });
  });

  test('not the owner gets the same refusal as the old path (403 BRAK_DOSTEPU), no watch', async () => {
    cdc.tasks.set(ID, crTask({ ownerSub: 'sub-ania' }));
    expect(await start('f-cdc')).toMatchObject({ status: 403, body: { kod: 'BRAK_DOSTEPU' } });
    cdc.tasks.set(ID, crTask({ ownerSub: undefined }));
    expect(await start('f-cdc')).toMatchObject({ status: 403, body: { kod: 'BRAK_DOSTEPU' } });
  });

  test('a task missing in CDC is 404 NIE_ZNALEZIONO', async () => {
    expect(await start('f-cdc')).toMatchObject({ status: 404, body: { kod: 'NIE_ZNALEZIONO' } });
  });

  test('CDC asleep is 503 CDC_NIEDOSTEPNE', async () => {
    cdc.down = true;
    expect(await start('f-cdc')).toMatchObject({ status: 503, body: { kod: 'CDC_NIEDOSTEPNE' } });
  });

  test.each([
    'Prośba o recenzję PR #5',
    'https://github.com/o/r/pull/5/files',
    'https://github.com/o/r/pull/05',
    'zobacz https://github.com/o/r/pull/5',
    'https://evil.example/o/r/pull/5',
    '',
  ])('an unparsable description is 400 ZLE_ZADANIE (%j)', async (description) => {
    cdc.tasks.set(ID, crTask({ description }));
    expect(await start('f-cdc')).toMatchObject({ status: 400, body: { kod: 'ZLE_ZADANIE' } });
  });

  test('a task of another PR is 403 INNY_PR', async () => {
    cdc.tasks.set(ID, crTask({ description: 'https://github.com/o/r/pull/7' }));
    expect(await start('f-cdc')).toMatchObject({ status: 403, body: { kod: 'INNY_PR' } });
  });
});

/** Writes the old HIST + ZAD rows of an imported CR task (it keeps its `zad_` id). */
async function importedCr(id: string, podmiot: Zdarzenie['podmiot']) {
  const zdarzenie: Zdarzenie = {
    id: idZdarzenia('github', `import-${id}`), firma: 'f-cdc', zrodlo: 'github', typ: 'github.pr.prosba_o_review',
    czas: new Date(Date.now() - 5_000).toISOString(), podmiot, opis: 'CR', wymagaPracy: true,
  };
  await zapiszZdarzenie(zdarzenie);
  await utworzZadanie('f-cdc', zdarzenie.id, ['michal'], { opis: 'CR', id });
}

describe('POST /dostarczenia in mode cdc for imported tasks (old rows kept)', () => {
  const IMPORTED = 'zad_' + 'd'.repeat(12);
  const description = 'Prośba o recenzję PR #5 (repo o/r) od ania';

  test('an imported-style description with old ZAD/HIST rows starts the watch', async () => {
    await importedCr(IMPORTED, { repo: 'o/r', pr: 5 });
    cdc.tasks.set(IMPORTED, crTask({ id: IMPORTED, description }));
    expect(await start('f-cdc', { id: IMPORTED })).toMatchObject({ status: 200, body: { ocena: { ready: true } } });
    expect((await watchesOf('f-cdc')).find((w) => w.reviewTaskId === IMPORTED)).toMatchObject({ pr: 5, reviewer: 'michal' });
  });

  test('a crafted description cannot name another repo/PR than the old event', async () => {
    const id = 'zad_' + 'e'.repeat(12);
    await importedCr(id, { repo: 'o/r', pr: 5 });
    cdc.tasks.set(id, crTask({ id, description: 'https://github.com/evil/x/pull/9 zobacz' }));
    github.prs.set('evil/x#9', { ...prOk, number: 9 });
    expect(await start('f-cdc', { id, repo: 'evil/x', pr: 9 })).toMatchObject({ status: 403, body: { kod: 'INNY_PR' } });
  });

  test('the old rows do not overrule CDC ownership', async () => {
    const id = 'zad_' + 'f'.repeat(12);
    await importedCr(id, { repo: 'o/r', pr: 5 });
    cdc.tasks.set(id, crTask({ id, description, ownerSub: 'sub-ania' }));
    expect(await start('f-cdc', { id })).toMatchObject({ status: 403, body: { kod: 'BRAK_DOSTEPU' } });
  });

  test('no old rows and an odd description is 400 ZLE_ZADANIE', async () => {
    const id = 'zad_' + '1'.repeat(12);
    cdc.tasks.set(id, crTask({ id, description }));
    expect(await start('f-cdc', { id })).toMatchObject({ status: 400, body: { kod: 'ZLE_ZADANIE' } });
  });
});

describe('POST /dostarczenia in other modes', () => {
  test('przerwa is 503 PRZERWA and CDC is not called', async () => {
    expect(await start('f-przerwa')).toEqual({ status: 503, body: { kod: 'PRZERWA', komunikat: komunikat({ kod: 'PRZERWA' }) } });
    expect(cdc.urls).toEqual([]);
  });

  test('stare reads the old table and does not call CDC', async () => {
    const z = await utworzZadanie('f-stare', 'evt_' + '9'.repeat(24), ['michal'], { opis: 'CR' });
    await wez('f-stare', z.id, 'michal');
    expect(await start('f-stare', { id: z.id })).toMatchObject({ status: 403, body: { kod: 'INNY_PR' } }); // old event check, as before
    expect(await start('f-stare', { id: z.id, sub: 'sub-ania' })).toMatchObject({ status: 403, body: { kod: 'BRAK_DOSTEPU' } });
    expect(cdc.urls).toEqual([]);
  });
});
