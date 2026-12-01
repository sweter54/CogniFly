import { CdcError } from '@cognifly/wspolne/cdc';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/logic/api.js';
import { CDC_LOGIN_REFUSED, cdcFailure, readWithRetry, switchingNote, taskAccess } from '../src/logic/cdc-session.js';
import { LoginRequiredError, RefusalError } from '../src/logic/errors.js';
import { header, scriptedFetch, type Scripted } from './helpers.js';

const HOST = 'cdc.example.test';
const me = (tryb: 'stare' | 'przerwa' | 'cdc' = 'cdc', cdcUrl = `https://${HOST}/v2`): Me => ({
  sub: 'sub-me', cdcUrl, companies: [{ firma: 'pilot', osoba: 'michal', tryb }],
});

/** A token source like the session: `A1`, then `A2` after a refresh. */
function tokens() {
  let current = 'A1';
  return {
    accessToken: vi.fn(async () => current),
    forceRefresh: vi.fn(async () => (current = 'A2')),
  };
}

/** Task access for a script of CDC answers. */
function access(script: Scripted[], who = me()) {
  const f = scriptedFetch(script);
  const session = tokens();
  return { a: taskAccess(who, 'pilot', { cdcHost: HOST, session, fetchFn: f.fetch }), calls: f.calls, session };
}

describe('taskAccess', () => {
  it('in mode cdc builds a client on cdcUrl with the session token', async () => {
    const { a, calls } = access([{ status: 200, body: { items: [] } }]);
    if (a.kind !== 'cdc') throw new Error(a.kind);
    expect(a.sub).toBe('sub-me');
    expect(await a.client.mine()).toEqual([]);
    expect(calls[0]!.url).toBe(`https://${HOST}/v2/orgs/pilot/tasks?mine=1`);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer A1');
  });

  it('tryb_stare_shows_switching_and_calls_no_cdc', () => {
    for (const tryb of ['stare', 'przerwa'] as const) {
      const { a, calls } = access([], me(tryb));
      expect(a).toEqual({ kind: 'switching', mode: tryb, note: switchingNote(tryb) });
      expect(calls).toHaveLength(0);
    }
    expect(switchingNote('stare')).toMatch(/^Przełączanie zadań/);
    expect(switchingNote('przerwa')).toBe(komunikat({ kod: 'PRZERWA' }));
  });

  it('an_empty_cdc_url_from_the_server_has_its_own_note', () => {
    const { a, calls } = access([], me('cdc', ''));
    expect(a).toMatchObject({ kind: 'refused', note: expect.stringMatching(/^CogniFly nie zna adresu CDC/) });
    expect(calls).toHaveLength(0);
  });

  it('host_outside_config_is_refused', () => {
    for (const url of ['https://evil.example/v2', `http://${HOST}/v2`, `https://user:pw@${HOST}/`, '', 'nie-adres']) {
      const { a, calls } = access([], me('cdc', url));
      expect(a.kind).toBe('refused');
      expect(calls).toHaveLength(0);
    }
    const noHost = taskAccess(me(), 'pilot', { cdcHost: '', session: tokens(), fetchFn: vi.fn() });
    expect(noHost).toMatchObject({ kind: 'refused', note: expect.stringMatching(/Zaktualizuj aplikację/) });
  });

  it('a company missing from /ja counts as switching (mode stare)', () => {
    const { a } = access([], { ...me(), companies: [] });
    expect(a).toMatchObject({ kind: 'switching', mode: 'stare' });
  });

  it('a 401 refreshes the token once; a 401 after a good refresh is a CDC refusal, not a logout', async () => {
    const { a, calls, session } = access([{ status: 401 }, { status: 200, body: { items: [] } }, { status: 401 }, { status: 401 }]);
    if (a.kind !== 'cdc') throw new Error(a.kind);
    await a.client.mine();
    expect(session.forceRefresh).toHaveBeenCalledTimes(1);
    expect(header(calls[1]!, 'Authorization')).toBe('Bearer A2');
    const e = await a.client.mine().catch((x: unknown) => x);
    expect(cdcFailure(e)).toBeInstanceOf(RefusalError);
    expect(cdcFailure(e)).toMatchObject({ code: CDC_LOGIN_REFUSED, text: expect.stringMatching(/^CDC nie przyjmuje logowania CogniFly/) });
  });

  it('a refresh that really fails passes LoginRequiredError on (logout)', async () => {
    const f = scriptedFetch([{ status: 401 }]);
    const session = { accessToken: vi.fn(async () => 'A1'), forceRefresh: vi.fn(async () => { throw new LoginRequiredError(); }) };
    const a = taskAccess(me(), 'pilot', { cdcHost: HOST, session, fetchFn: f.fetch });
    if (a.kind !== 'cdc') throw new Error(a.kind);
    const e = await a.client.mine().catch((x: unknown) => x);
    expect(cdcFailure(e)).toBeInstanceOf(LoginRequiredError);
  });
});

describe('cdcFailure', () => {
  it('refusal_texts_use_shared_dictionary', () => {
    const e = cdcFailure(new CdcError(409, { code: 'CONFLICT', powod: 'ZAJETE', dane: { wlasciciel: 'Ania' } }));
    expect(e).toBeInstanceOf(RefusalError);
    expect(e).toMatchObject({ code: 'ZAJETE', text: komunikat({ kod: 'ZAJETE', wlasciciel: 'Ania' }) });
    expect(cdcFailure(new CdcError(409, { powod: 'ZLY_STAN', dane: { stan: 'wolne' } }), 'zrobione'))
      .toMatchObject({ code: 'ZLY_STAN', text: komunikat({ kod: 'ZLY_STAN', stan: 'wolne' }, 'zrobione') });
    expect(cdcFailure(new CdcError(500))).toMatchObject({ code: 'BLAD', text: komunikat({ kod: 'BLAD', status: 500 }) });
    const other = new Error('x');
    expect(cdcFailure(other)).toBe(other);
  });
});

describe('readWithRetry', () => {
  const unreachable = () => new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' });

  it('timeout_retries_then_shows_text', async () => {
    const op = vi.fn(async () => { throw unreachable(); });
    const e = await readWithRetry(op).catch((x: unknown) => x);
    expect(op).toHaveBeenCalledTimes(2);
    expect(cdcFailure(e)).toMatchObject({ code: 'CDC_NIEDOSTEPNE', text: komunikat({ kod: 'CDC_NIEDOSTEPNE' }) });
  });

  it('a retry that answers wins; other errors are not retried', async () => {
    const flaky = vi.fn().mockRejectedValueOnce(unreachable()).mockResolvedValueOnce('ok');
    expect(await readWithRetry(flaky)).toBe('ok');
    const refused = vi.fn(async () => { throw new CdcError(404); });
    await expect(readWithRetry(refused)).rejects.toBeInstanceOf(CdcError);
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
