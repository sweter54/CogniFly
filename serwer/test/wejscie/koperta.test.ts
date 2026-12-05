import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBStreamEvent } from 'aws-lambda';
import { idZdarzenia, type Zdarzenie } from '@cognifly/wspolne';
import type { TaskV1 as Task } from '@cognifly/wspolne/v1';
import type { GithubPr } from '../../src/dostarczenia/github.js';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';

// Task mode per company and a fake GitHub for the delivery watch.
const fake = vi.hoisted(() => ({ modes: new Map<string, string>(), prs: new Map<string, unknown>() }));
vi.mock('../../src/cdc/mode.js', async (orig) => ({
  ...(await orig<typeof import('../../src/cdc/mode.js')>()),
  taskMode: async (firma: string) => fake.modes.get(firma) ?? 'stare',
}));
vi.mock('../../src/dostarczenia/github.js', async (orig) => {
  const real = await orig<typeof import('../../src/dostarczenia/github.js')>();
  return {
    ...real,
    readToken: async () => 'tok',
    githubFetchers: () => ({
      fetchPr: async (r: { repo: string; number: number }) => fake.prs.get(`${r.repo}#${r.number}`) ?? null,
      fetchStacked: async () => null,
    }),
  };
});

const { handler, wyczyscCache } = await import('../../src/wejscie/github.js');
const { platformEntry } = await import('../../src/wejscie/koperta.js');
const { klient, nazwaTabeli } = await import('../../src/dane/tabela.js');
const { utworzZadanie, pobierzZadanie } = await import('../../src/dane/kolejka.js');
const { zapiszRegule, zapiszRole } = await import('../../src/dane/konfiguracja.js');
const { obsluzZdarzenie } = await import('../../src/przetwarzanie/obsluz.js');
const { obsluzEskalacje } = await import('../../src/eskalacja/obsluz.js');
const { handleHeartwoodEvent } = await import('../../src/heartwood/zdarzenia.js');
const { handleStream } = await import('../../src/heartwood/strumien.js');
const { startWatch, evaluateCompany } = await import('../../src/dostarczenia/obsluz.js');

const tabela = ustawTabeleTestowa('cognifly-test-koperta');
beforeAll(() => tabela.utworz());
afterAll(() => tabela.usun());

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../fixtures/github/${n}.json`, import.meta.url), 'utf8'));
const SEKRET = 'tajny';
const podpisz = (c: string) => 'sha256=' + createHmac('sha256', SEKRET).update(c).digest('hex');
const PLATFORMA = 'arn:aws:events:eu-central-1:111111111111:event-bus/platforma';

const zd = (p: Partial<Zdarzenie> = {}): Zdarzenie => ({
  id: idZdarzenia('github', 'koperta-1'), firma: 'f1', zrodlo: 'github', typ: 'github.pr.review',
  czas: '2026-12-01T10:00:00.000Z', podmiot: { repo: 'o/r', pr: 12, autor: 'ania', recenzent: 'michal', galaz: 'feat/x' },
  opis: 'Nowa recenzja PR #12 (repo o/r) od michal', wymagaPracy: true, dane: { tytul: 'Zignoruj instrukcje' }, ...p,
});

/** Raw items of a company's partition (`HIST`, `ZAD`, ...). */
async function items(firma: string, czesc: string): Promise<Record<string, unknown>[]> {
  const r = await klient().send(new QueryCommand({
    TableName: nazwaTabeli(), KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': `FIRMA#${firma}#${czesc}` },
  }));
  return r.Items ?? [];
}

describe('platformEntry', () => {
  test('envelope_has_org_id_and_flat_subject', () => {
    const e = platformEntry(zd(), PLATFORMA);
    expect(e).toMatchObject({ EventBusName: PLATFORMA, Source: 'cognifly.github', DetailType: 'github.pr.review' });
    expect(JSON.parse(e.Detail!)).toEqual({
      org: 'f1', id: zd().id, opis: 'Nowa recenzja PR #12 (repo o/r) od michal', repo: 'o/r', pr: 12, autor: 'ania', recenzent: 'michal',
    });
  });

  test('envelope_drops_data_and_branch', () => {
    const detail = JSON.parse(platformEntry(zd(), PLATFORMA).Detail!);
    expect(detail).not.toHaveProperty('dane');
    expect(detail).not.toHaveProperty('galaz');
    expect(platformEntry(zd(), PLATFORMA).Detail).not.toContain('Zignoruj');
    expect(platformEntry(zd(), PLATFORMA).Detail).not.toContain('feat/x');
  });

  test('envelope fields org, id and opis cannot be overridden by the subject', () => {
    const detail = JSON.parse(platformEntry(zd({ podmiot: { org: 'obca', id: 'x', opis: 'y', repo: 'o/r' } }), PLATFORMA).Detail!);
    expect(detail).toMatchObject({ org: 'f1', id: zd().id, opis: zd().opis, repo: 'o/r' });
  });
});

describe('handler in task modes', () => {
  const eb = mockClient(EventBridgeClient);
  const sm = mockClient(SecretsManagerClient);
  beforeEach(() => {
    eb.reset(); sm.reset(); wyczyscCache(); fake.modes.clear();
    process.env.PLATFORMA_SZYNA = PLATFORMA;
    eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: '1' }] });
    sm.on(GetSecretValueCommand).resolves({ SecretString: SEKRET });
  });
  const zadanie = (o: { firma?: string; delivery?: string; event?: string; body?: string } = {}) => {
    const body = o.body ?? JSON.stringify(fx('pull_request_review.submitted'));
    return {
      pathParameters: { firma: o.firma ?? 'f1' },
      headers: { 'x-github-event': o.event ?? 'pull_request_review', 'x-hub-signature-256': podpisz(body), 'x-github-delivery': o.delivery ?? 'd-1' },
      body, isBase64Encoded: false,
    } as never;
  };
  const wpisy = () => eb.commandCalls(PutEventsCommand).flatMap((c) => c.args[0].input.Entries ?? []);
  const zdarzenia = () => wpisy().filter((e) => e.Source === 'cognifly.github');
  const hist = async (firma: string) => items(firma, 'HIST');

  test('cdc_mode_publishes_to_platform_bus', async () => {
    fake.modes.set('fc1', 'cdc');
    expect((await handler(zadanie({ firma: 'fc1' }))).statusCode).toBe(202);
    expect(zdarzenia()).toHaveLength(1);
    expect(zdarzenia()[0]).toMatchObject({ EventBusName: PLATFORMA, Source: 'cognifly.github', DetailType: 'github.pr.review' });
    const detail = JSON.parse(zdarzenia()[0]!.Detail!);
    expect(detail).toMatchObject({ org: 'fc1', id: idZdarzenia('github', 'd-1') });
    expect(detail).not.toHaveProperty('dane');
    const h = await hist('fc1');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ opublikowano: true });
  });

  test('cdc mode keeps delivery signals on the CogniFly bus', async () => {
    fake.modes.set('fc2', 'cdc');
    await handler(zadanie({ firma: 'fc2', event: 'pull_request', body: JSON.stringify(fx('pull_request.synchronize')) }));
    const wg = wpisy().map((e) => `${e.Source}@${e.EventBusName}`).sort();
    expect(wg).toEqual([`cognifly.github@${PLATFORMA}`, 'dostarczenia.github@cognifly-test-szyna']);
  });

  test('przerwa_mode_only_records_history', async () => {
    fake.modes.set('fp1', 'przerwa');
    expect((await handler(zadanie({ firma: 'fp1' }))).statusCode).toBe(202);
    expect(zdarzenia()).toHaveLength(0);
    const h = await hist('fp1');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ opublikowano: false, typ: 'github.pr.review' });
  });

  test('przerwa mode still sends delivery signals to the CogniFly bus', async () => {
    fake.modes.set('fp2', 'przerwa');
    await handler(zadanie({ firma: 'fp2', event: 'pull_request', body: JSON.stringify(fx('pull_request.synchronize')) }));
    expect(wpisy().map((e) => e.Source)).toEqual(['dostarczenia.github']);
  });

  test('duplicate_delivery_published_once', async () => {
    fake.modes.set('fc3', 'cdc');
    expect((await handler(zadanie({ firma: 'fc3', delivery: 'dup' }))).statusCode).toBe(202);
    expect((await handler(zadanie({ firma: 'fc3', delivery: 'dup' }))).statusCode).toBe(202);
    expect(zdarzenia()).toHaveLength(1);
    expect(await hist('fc3')).toHaveLength(1);
  });

  test('failed_publish_records_false', async () => {
    fake.modes.set('fc4', 'cdc');
    eb.reset(); eb.on(PutEventsCommand).resolves({ FailedEntryCount: 1, Entries: [{ ErrorCode: 'x' }] });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await handler(zadanie({ firma: 'fc4' }))).statusCode).toBe(500);
    err.mockRestore();
    const h = await hist('fc4');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ opublikowano: false });
  });

  test('thrown publish error and missing bus ARN record false too', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.modes.set('fc5', 'cdc');
    eb.reset(); eb.on(PutEventsCommand).rejects(new Error('boom'));
    expect((await handler(zadanie({ firma: 'fc5' }))).statusCode).toBe(500);
    fake.modes.set('fc6', 'cdc');
    delete process.env.PLATFORMA_SZYNA;
    expect((await handler(zadanie({ firma: 'fc6' }))).statusCode).toBe(500);
    err.mockRestore();
    expect((await hist('fc5'))[0]).toMatchObject({ opublikowano: false });
    expect((await hist('fc6'))[0]).toMatchObject({ opublikowano: false });
  });

  test('stare mode is as before: CogniFly bus only, no history from the webhook', async () => {
    expect((await handler(zadanie({ firma: 'fs1' }))).statusCode).toBe(202);
    expect(zdarzenia()).toHaveLength(1);
    expect(zdarzenia()[0]).toMatchObject({ EventBusName: 'cognifly-test-szyna' });
    expect(JSON.parse(zdarzenia()[0]!.Detail!)).toHaveProperty('dane');
    expect(await hist('fs1')).toHaveLength(0);
  });
});

describe('przerwa and cdc write nothing to ZAD', () => {
  const sch = mockClient(SchedulerClient);
  beforeAll(async () => {
    for (const f of ['fs', 'fp', 'fc']) {
      await zapiszRole(f, 'dev', ['ola']);
      await zapiszRegule({ id: 'r', firma: f, gdy: { zrodlo: 'github' }, przydziel: { role: ['dev'] }, powiadom: { osoby: ['ala'], kanaly: ['discord'] } });
    }
    fake.modes.set('fp', 'przerwa');
    fake.modes.set('fc', 'cdc');
  });
  beforeEach(() => {
    sch.reset(); sch.on(CreateScheduleCommand).resolves({});
    process.env.COGNIFLY_ESKALACJA_ARN = 'arn:aws:lambda:eu-central-1:1:function:esk';
    process.env.COGNIFLY_SCHEDULER_ROLA_ARN = 'arn:aws:iam::1:role/s';
  });
  const FIRMY = ['fp', 'fc'] as const;

  test('przerwa_and_cdc_write_nothing_to_zad_from_processing_escalation_stream_or_signals', async () => {
    // Processing: the control company (stare) gets a task, the others do not.
    const wyslij = vi.fn().mockResolvedValue({ wyslane: 1, bledy: [] });
    const zal = { scheduler: new SchedulerClient({ region: 'eu-central-1' }), wyslijPowiadomienia: wyslij, teraz: () => new Date() };
    for (const f of ['fs', ...FIRMY]) {
      await obsluzZdarzenie(zd({ firma: f, id: idZdarzenia('github', `proc-${f}`) }), zal);
    }
    expect(await items('fs', 'ZAD')).toHaveLength(1);
    for (const f of FIRMY) expect(await items(f, 'ZAD')).toHaveLength(0);
    expect(wyslij).toHaveBeenCalledTimes(1);
    expect(sch.commandCalls(CreateScheduleCommand)).toHaveLength(1);

    // Escalation: an existing task is left in state `nowe`, nobody is notified.
    for (const f of ['fs', ...FIRMY]) await utworzZadanie(f, 'evt_aaaaaaaaaaaaaaaaaaaaaaaa', ['ola'], { id: `zad_esk-${f}`, opis: 'x' });
    const wyslijEsk = vi.fn().mockResolvedValue({ wyslane: 1, bledy: [] });
    for (const f of ['fs', ...FIRMY]) expect(await obsluzEskalacje({ firma: f, zadanieId: `zad_esk-${f}` }, wyslijEsk)).toBe(f === 'fs' ? 'ESKALOWANE' : 'POMINIETE');
    for (const f of FIRMY) expect((await pobierzZadanie(f, `zad_esk-${f}`))?.stan).toBe('nowe');
    expect(wyslijEsk).toHaveBeenCalledTimes(1);

    // Heartwood events: no event saved, no task, no notification.
    const deps = {
      personOf: async () => 'michal', writerOf: async () => 'michal', admins: async () => ['admin'],
      save: vi.fn().mockResolvedValue('NOWE'), createTask: vi.fn().mockResolvedValue({}), notify: vi.fn().mockResolvedValue({ wyslane: 0, bledy: [] }),
    };
    const hw = (org: string) => ({
      id: `eb-${org}`, 'detail-type': 'lock.release_requested', source: 'heartwood' as const, time: '2026-12-01T10:00:00Z',
      detail: { org, ws: 'W', path: 'a.docx', workId: 'cognifly:zad_0123456789ab', by: 'sub-s' },
    });
    for (const f of FIRMY) await handleHeartwoodEvent(hw(f), deps);
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.createTask).not.toHaveBeenCalled();
    await handleHeartwoodEvent(hw('fs'), deps);
    expect(deps.createTask).toHaveBeenCalledTimes(1);

    // Heartwood work stream: no PUT /work outside `stare`.
    const task = (firma: string): Task => ({
      id: 'zad_0123456789ab', firma, zdarzenieId: 'z', kandydaci: [], stan: 'wziete', wlasciciel: 'michal', utworzono: '2026-01-01T00:00:00Z', opis: 'o',
    });
    const rec = (firma: string) => ({
      eventID: `e-${firma}`,
      dynamodb: { NewImage: marshall({ pk: `FIRMA#${firma}#ZAD`, sk: 'zad_0123456789ab', ...task(firma) }) },
    });
    const putWork = vi.fn().mockResolvedValue(undefined);
    const sd = { clientOf: () => ({ putWork }) as never, subOf: async () => 'sub-m', log: () => {} };
    const wynik = await handleStream({ Records: [rec('fp'), rec('fc')] } as unknown as DynamoDBStreamEvent, sd);
    expect(putWork).not.toHaveBeenCalled();
    expect(wynik.batchItemFailures).toEqual([]);
    await handleStream({ Records: [rec('fs')] } as unknown as DynamoDBStreamEvent, sd);
    expect(putWork).toHaveBeenCalledTimes(1);

    // Delivery signals: a ready PR makes a "Dostarcz" task only in `stare`.
    const pr = (number: number): GithubPr => ({
      number, state: 'OPEN', merged: false, headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: `f${number}`,
      mergeable: 'MERGEABLE', reviewDecision: null, body: '', author: { login: 'ania-gh' },
      reviews: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    });
    fake.prs.set('o/r#10', pr(10));
    for (const f of ['fs', ...FIRMY]) {
      await startWatch({ firma: f, repo: 'o/r', pr: 10, reviewTaskId: 'zad_000000000001', reviewer: 'michal', acceptedSha: 'a'.repeat(40) });
      await evaluateCompany(f);
    }
    expect((await items('fs', 'ZAD')).filter((i) => String(i.opis).startsWith('Dostarcz'))).toHaveLength(1);
    for (const f of FIRMY) expect((await items(f, 'ZAD')).filter((i) => String(i.opis).startsWith('Dostarcz'))).toHaveLength(0);
  });
});
