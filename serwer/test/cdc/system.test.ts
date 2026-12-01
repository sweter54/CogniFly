import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Task } from '@cognifly/wspolne/api';
import { CdcError } from '@cognifly/wspolne/cdc';
import { HttpBlad } from '../../src/api/kontekst.js';
import { asHttpError, createSystemTask, createTask } from '../../src/cdc/system.js';

const task = (over: Partial<Task> = {}): Task => ({
  id: 'zad_aaaaaaaaaaaa', org: 'pilot', title: 'T', description: '', state: 'wolne', version: 1,
  candidates: [], createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...over,
});
const reply = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

/** Fake fetch recording calls and answering with one response. */
function fake(answer: Response | (() => Promise<Response>)) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return typeof answer === 'function' ? answer() : answer.clone();
  };
  return { fetchFn, calls };
}

const env = { ...process.env };
beforeEach(() => {
  process.env.CDC_URL = 'https://cdc.example.test';
  process.env.CDC_INT_URL = 'https://int.example.test/prod';
  process.env.AWS_REGION = 'eu-central-1';
});
afterEach(() => { process.env = { ...env }; });

const draft = { title: 'Dostarcz', candidates: ['sub-a'], externalKey: 'github:deliver:o/r#4:abc', related: 'github:pr:o/r#4' };

describe('createTask (as the person)', () => {
  test('posts to CDC org tasks with the person token', async () => {
    const { fetchFn, calls } = fake(reply(201, task({ id: 'zad_nowe' })));
    const t = await createTask({ firma: 'pilot', token: 'tok-michal' }, draft, { fetchFn });
    expect(t.id).toBe('zad_nowe');
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/tasks');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok-michal');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(draft);
  });

  test('does not send the token to a CDC_URL that is not https', async () => {
    process.env.CDC_URL = 'http://cdc.example.test';
    const { fetchFn, calls } = fake(reply(201, task()));
    await expect(createTask({ firma: 'pilot', token: 't' }, draft, { fetchFn })).rejects.toBeInstanceOf(CdcError);
    expect(calls).toHaveLength(0);
  });
});

describe('createSystemTask (SigV4 /int)', () => {
  const sign = async () => ({ authorization: 'AWS4-HMAC-SHA256 fake', 'x-amz-date': '20261201T000000Z' });

  test('posts signed to /int/orgs/{org}/tasks and returns the task', async () => {
    const { fetchFn, calls } = fake(reply(201, task({ id: 'zad_sys' })));
    const t = await createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign });
    expect(t.id).toBe('zad_sys');
    expect(calls[0]!.url).toBe('https://int.example.test/prod/int/orgs/pilot/tasks');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('AWS4-HMAC-SHA256 fake');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(draft);
  });

  test('a repeated key answered 200 with the existing task is not an error', async () => {
    const { fetchFn } = fake(reply(200, task({ id: 'zad_old' })));
    expect((await createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign })).id).toBe('zad_old');
  });

  test('a failed answer carries status, code and powod', async () => {
    const { fetchFn } = fake(reply(409, { code: 'CONFLICT', field: 'externalKey' }));
    const e = await createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign }).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 409, code: 'CONFLICT' });
  });

  test('a network failure is CDC_NIEDOSTEPNE', async () => {
    const { fetchFn } = fake(async () => { throw new Error('ECONNRESET'); });
    const e = await createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign }).catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 0, powod: 'CDC_NIEDOSTEPNE' });
  });

  test('a v1 state in the answer is CDC_NIEZGODNE', async () => {
    const { fetchFn } = fake(reply(201, { ...task(), state: 'nowe' }));
    const e = await createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign }).catch((x: unknown) => x);
    expect(e).toMatchObject({ powod: 'CDC_NIEZGODNE' });
  });

  test('without CDC_INT_URL it fails fast with ADRES_CDC, even when CDC_URL is set', async () => {
    delete process.env.CDC_INT_URL;
    const { fetchFn, calls } = fake(reply(201, task()));
    await expect(createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign })).rejects.toMatchObject({ code: 'ADRES_CDC' });
    expect(calls).toHaveLength(0);
  });

  test('an http CDC_INT_URL sends nothing', async () => {
    process.env.CDC_INT_URL = 'http://int.example.test';
    const { fetchFn, calls } = fake(reply(201, task()));
    await expect(createSystemTask('pilot', draft, { fetch: fetchFn as typeof fetch, sign })).rejects.toBeInstanceOf(CdcError);
    expect(calls).toHaveLength(0);
  });
});

describe('asHttpError', () => {
  test('timeout becomes 503 CDC_NIEDOSTEPNE with a Polish text', () => {
    const e = asHttpError(new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' }));
    expect(e).toBeInstanceOf(HttpBlad);
    expect(e).toMatchObject({ status: 503, kod: 'CDC_NIEDOSTEPNE', dodatkowe: { komunikat: expect.stringContaining('CDC') } });
  });

  test('v1 CDC becomes 502 CDC_NIEZGODNE; a rule code keeps its HTTP status; 401 is not passed on', () => {
    expect(asHttpError(new CdcError(0, { powod: 'CDC_NIEZGODNE' }))).toMatchObject({ status: 502, kod: 'CDC_NIEZGODNE' });
    expect(asHttpError(new CdcError(409, { powod: 'NIEAKTUALNE', dane: { wersja: 3 } })))
      .toMatchObject({ status: 409, kod: 'NIEAKTUALNE', dodatkowe: { wersja: 3 } });
    expect(asHttpError(new CdcError(401, {}))).toMatchObject({ status: 502, kod: 'BLAD' });
  });

  test('any other error is returned as is', () => {
    const e = new Error('x');
    expect(asHttpError(e)).toBe(e);
  });
});
