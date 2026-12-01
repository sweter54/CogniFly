import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { idZdarzenia } from '@cognifly/wspolne';
import { CdcError } from '@cognifly/wspolne/cdc';
import type { GithubPr } from '../../src/dostarczenia/github.js';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';

// One company per mode; SSM replaced by this map.
const flagi = vi.hoisted(() => new Map<string, string>([['f-cdc', 'cdc'], ['f-nosub', 'cdc'], ['f-przerwa', 'przerwa']]));
vi.mock('../../src/cdc/mode.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/mode.js')>()),
  taskMode: async (firma: string) => (flagi.get(firma) ?? 'stare'),
}));

// The system task call replaced by a recorder.
const sys = vi.hoisted(() => ({ calls: [] as { org: string; draft: Record<string, any> }[], fail: null as null | (() => Error) }));
vi.mock('../../src/cdc/system.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/system.js')>()),
  createSystemTask: async (org: string, draft: Record<string, any>) => {
    sys.calls.push({ org, draft });
    if (sys.fail) throw sys.fail();
    return { id: `zad_sys${sys.calls.length}` };
  },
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

const { evaluateCompany, startWatch } = await import('../../src/dostarczenia/obsluz.js');
const { watchesOf } = await import('../../src/dane/dostarczenia.js');
const { skrzynka } = await import('../../src/dane/kolejka.js');
const { zapiszLoginGithub, zapiszOsobe } = await import('../../src/dane/konfiguracja.js');
const { zdarzeniePoId } = await import('../../src/dane/historia.js');

const tabela = ustawTabeleTestowa('cognifly-test-dostarczenia-cdc');
beforeAll(async () => {
  await tabela.utworz();
  for (const f of ['f-cdc', 'f-przerwa', 'f-stare']) {
    await zapiszOsobe(f, 'ania', { email: 'a@x.pl', rola: 'czlonek', sub: 'sub-ania' });
    await zapiszOsobe(f, 'michal', { email: 'm@x.pl', rola: 'admin', sub: 'sub-michal' });
    await zapiszLoginGithub(f, 'ania-gh', 'ania');
  }
  await zapiszOsobe('f-cdc', 'bezsub', { email: 'b@x.pl', rola: 'czlonek' });
  await zapiszOsobe('f-nosub', 'ania', { email: 'a@x.pl', rola: 'czlonek' }); // author known, but no sub
  await zapiszOsobe('f-nosub', 'michal', { email: 'm@x.pl', rola: 'admin', sub: 'sub-michal' });
  await zapiszLoginGithub('f-nosub', 'ania-gh', 'ania');
});
afterAll(() => tabela.usun());
beforeEach(() => { github.prs.clear(); sys.calls.length = 0; sys.fail = null; });

const SHA = 'a'.repeat(40);
const pr = (number: number, over: Partial<GithubPr> = {}): GithubPr => ({
  number, state: 'OPEN', merged: false, headRefOid: SHA, baseRefName: 'main', headRefName: `f${number}`,
  mergeable: 'MERGEABLE', reviewDecision: null, body: '', author: { login: 'ania-gh' },
  reviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] }, ...over,
});
const accept = (firma: string, number: number, o: { reviewer?: string; sha?: string } = {}) =>
  startWatch({ firma, repo: 'o/r', pr: number, reviewTaskId: 'zad_review', reviewer: o.reviewer ?? 'michal', acceptedSha: o.sha ?? SHA });
const watchOf = async (firma: string, number: number) => (await watchesOf(firma)).find((w) => w.pr === number);

describe('delivery in mode cdc', () => {
  test('delivery_creates_system_task_once_per_sha', async () => {
    github.prs.set('o/r#10', pr(10));
    expect(await accept('f-cdc', 10)).toMatchObject({ ready: true });
    await evaluateCompany('f-cdc');
    await evaluateCompany('f-cdc', 'o/r');
    expect(sys.calls).toHaveLength(1);
    expect(sys.calls[0]).toMatchObject({ org: 'f-cdc' });
    expect(sys.calls[0]!.draft).toMatchObject({
      title: 'Dostarcz PR #10 (repo o/r) — CI zielone, zależności scalone',
      candidates: ['sub-ania', 'sub-michal'],
      externalKey: `github:deliver:o/r#10:${SHA}`,
      related: 'github:pr:o/r#10',
    });
    expect(await watchOf('f-cdc', 10)).toMatchObject({ status: 'ready', deliveryTaskId: 'zad_sys1' });
    expect(await skrzynka('f-cdc', 'ania')).toEqual([]); // nothing in the old task table
    // a new acceptance (another sha) is a new delivery with its own key
    github.prs.set('o/r#10', pr(10, { headRefOid: 'b'.repeat(40) }));
    await accept('f-cdc', 10, { sha: 'b'.repeat(40) });
    expect(sys.calls.map((c) => c.draft.externalKey)).toEqual([`github:deliver:o/r#10:${SHA}`, `github:deliver:o/r#10:${'b'.repeat(40)}`]);
  });

  test('delivery_without_sub_is_recorded_not_thrown (author)', async () => {
    github.prs.set('o/r#11', pr(11));
    await expect(accept('f-nosub', 11)).resolves.toMatchObject({ ready: true });
    expect(sys.calls).toHaveLength(0);
    expect(await watchOf('f-nosub', 11)).toMatchObject({ status: 'waiting', reasons: ['BRAK_OSOBY'] });
    const event = await zdarzeniePoId('f-nosub', idZdarzenia('github', `brak_osoby:o/r#11:${SHA}`));
    expect(event).toMatchObject({ typ: 'github.pr.brak_osoby', podmiot: { repo: 'o/r', pr: 11, brak: 'autor' }, wymagaPracy: false });
    expect(event?.opis).toContain('BRAK_OSOBY');
    await evaluateCompany('f-nosub'); // the sweep retries and does not duplicate the record
    expect(sys.calls).toHaveLength(0);
  });

  test('delivery_without_sub_is_recorded_not_thrown (reviewer)', async () => {
    github.prs.set('o/r#12', pr(12));
    await expect(accept('f-cdc', 12, { reviewer: 'bezsub' })).resolves.toMatchObject({ ready: true });
    expect(sys.calls).toHaveLength(0);
    const event = await zdarzeniePoId('f-cdc', idZdarzenia('github', `brak_osoby:o/r#12:${SHA}`));
    expect(event).toMatchObject({ podmiot: { brak: 'recenzent' } });
  });

  test('CDC unavailable does not fail the acceptance; the watch waits and the sweep retries', async () => {
    github.prs.set('o/r#13', pr(13));
    sys.fail = () => new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' });
    await expect(accept('f-cdc', 13)).resolves.toMatchObject({ ready: true });
    expect(await watchOf('f-cdc', 13)).toMatchObject({ status: 'waiting', reasons: ['CDC_NIEDOSTEPNE'] });
    sys.fail = null;
    await evaluateCompany('f-cdc');
    expect(await watchOf('f-cdc', 13)).toMatchObject({ status: 'ready', deliveryTaskId: expect.stringMatching(/^zad_sys/) });
  });

  test('przerwa stays a no-op', async () => {
    github.prs.set('o/r#14', pr(14));
    await accept('f-przerwa', 14);
    expect(sys.calls).toHaveLength(0);
    expect(await skrzynka('f-przerwa', 'ania')).toEqual([]);
    expect(await watchOf('f-przerwa', 14)).toMatchObject({ status: 'waiting' });
  });

  test('stare_mode_keeps_old_path', async () => {
    github.prs.set('o/r#15', pr(15));
    await accept('f-stare', 15);
    expect(sys.calls).toHaveLength(0);
    expect((await skrzynka('f-stare', 'ania')).filter((z) => z.opis.startsWith('Dostarcz PR #15'))).toHaveLength(1);
    expect(await watchOf('f-stare', 15)).toMatchObject({ status: 'ready', deliveryTaskId: expect.stringMatching(/^zad_/) });
  });
});
