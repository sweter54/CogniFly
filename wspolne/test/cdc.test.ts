import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Task } from '../src/api.js';
import { assertKnownState, cdcClient, CdcError, refusalOf, type FetchFn } from '../src/cdc.js';

interface Call { url: string; init: RequestInit }

/** JSON response helper. */
function reply(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
}

/** Fake fetch answering from a queue (the last answer repeats); records calls. */
function fake(...answers: (Response | (() => Response))[]): { fetchFn: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  let i = 0;
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    const a = answers[Math.min(i++, answers.length - 1)]!;
    return typeof a === 'function' ? a() : a.clone();
  };
  return { fetchFn, calls };
}

/** A minimal valid v2 task. */
function task(over: Partial<Task> = {}): Task {
  return {
    id: 'zad_aaaaaaaaaaaa', org: 'pilot', title: 'T', description: '', state: 'wolne', version: 1,
    candidates: [], createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...over,
  };
}

/** A client over the fake fetch. */
function client(fetchFn: FetchFn, over: Partial<Parameters<typeof cdcClient>[0]> = {}) {
  return cdcClient({
    cdcUrl: 'https://cdc.example.test', allowedHost: 'cdc.example.test', org: 'pilot',
    token: async () => 'tok-1', fetchFn, ...over,
  });
}

const header = (c: Call, name: string): string | undefined =>
  (c.init.headers as Record<string, string>)[name];

afterEach(() => { vi.useRealTimers(); });

describe('cdcClient requests', () => {
  test('sends_person_token_and_org_path', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    await client(fetchFn).task('zad_aaaaaaaaaaaa');
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/tasks/zad_aaaaaaaaaaaa');
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer tok-1');
    expect(calls[0]!.init.method).toBe('GET');
  });

  test('mine_follows_cursor', async () => {
    const { fetchFn, calls } = fake(
      reply(200, { items: [task({ id: 'zad_1' })], next: 'c 1' }),
      reply(200, { items: [task({ id: 'zad_2' })] }),
    );
    const all = await client(fetchFn).mine();
    expect(all.map((t) => t.id)).toEqual(['zad_1', 'zad_2']);
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/tasks?mine=1');
    expect(calls[1]!.url).toBe('https://cdc.example.test/orgs/pilot/tasks?mine=1&cursor=c%201');
  });

  test('mine_dedupes_by_id', async () => {
    const { fetchFn } = fake(
      reply(200, { items: [task({ id: 'zad_1', version: 1 })], next: 'c' }),
      reply(200, { items: [task({ id: 'zad_1', version: 2 }), task({ id: 'zad_2' })] }),
    );
    const all = await client(fetchFn).mine();
    expect(all.map((t) => [t.id, t.version])).toEqual([['zad_1', 2], ['zad_2', 1]]);
  });

  test('mine_stops_on_a_repeating_cursor', async () => {
    const { fetchFn, calls } = fake(reply(200, { items: [task({ id: 'zad_1' })], next: 'same' }));
    await client(fetchFn).mine();
    expect(calls.length).toBe(2);
  });

  test('mine_rejects_v1_state_as_cdc_niezgodne', async () => {
    const { fetchFn } = fake(reply(200, { items: [{ ...task(), state: 'nowe' }] }));
    const e = await client(fetchFn).mine().catch((x: unknown) => x);
    expect(refusalOf(e as CdcError).kod).toBe('CDC_NIEZGODNE');
  });

  test('token_refreshed_once_on_401', async () => {
    const tokens = ['old', 'new'];
    const token = vi.fn(async () => tokens.shift() ?? 'x');
    const { fetchFn, calls } = fake(reply(401, { code: 'UNAUTHORIZED' }), reply(200, task()));
    await client(fetchFn, { token }).task('zad_aaaaaaaaaaaa');
    expect(token).toHaveBeenCalledTimes(2);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer old');
    expect(header(calls[1]!, 'Authorization')).toBe('Bearer new');
  });

  test('second_401_is_not_retried_again', async () => {
    const { fetchFn, calls } = fake(reply(401, { code: 'UNAUTHORIZED' }));
    const e = await client(fetchFn).task('zad_aaaaaaaaaaaa').catch((x: unknown) => x);
    expect(calls.length).toBe(2);
    expect((e as CdcError).status).toBe(401);
  });

  test('results_and_events_are_read', async () => {
    const { fetchFn, calls } = fake(reply(200, [{ id: 'r1', text: 'a' }]), reply(200, [{ id: 'e1', kind: 'state' }]));
    const c = client(fetchFn);
    expect(await c.results('zad_1')).toEqual([{ id: 'r1', text: 'a' }]);
    expect(await c.events('zad_1')).toEqual([{ id: 'e1', kind: 'state' }]);
    expect(calls.map((x) => x.url)).toEqual([
      'https://cdc.example.test/orgs/pilot/tasks/zad_1/results',
      'https://cdc.example.test/orgs/pilot/tasks/zad_1/events',
    ]);
  });

  test('acceptors_and_space_members_are_read_as_subs', async () => {
    const { fetchFn, calls } = fake(
      reply(200, ['u1', 'u2', 'u1', 5, '']),
      reply(200, [{ org: 'pilot', spaceId: 's1', sub: 'u2', role: 'member' }, { sub: 'u3' }, { zle: 1 }]),
      reply(200, { zle: 1 }),
    );
    const c = client(fetchFn);
    expect(await c.acceptors('zad_1')).toEqual(['u1', 'u2']);
    expect(await c.spaceMembers('s 1')).toEqual(['u2', 'u3']);
    await expect(c.acceptors('zad_1')).rejects.toBeInstanceOf(CdcError);
    expect(calls.slice(0, 2).map((x) => x.url)).toEqual([
      'https://cdc.example.test/orgs/pilot/tasks/zad_1/acceptors',
      'https://cdc.example.test/orgs/pilot/spaces/s%201/members',
    ]);
  });

  test('take_posts_and_sends_if_match_only_with_version', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    const c = client(fetchFn);
    await c.take('zad_1');
    await c.take('zad_1', 4);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.url).toMatch(/\/tasks\/zad_1\/take$/);
    expect(header(calls[0]!, 'If-Match')).toBeUndefined();
    expect(header(calls[1]!, 'If-Match')).toBe('"4"');
  });

  test('state_sends_if_match_when_version_given', async () => {
    const { fetchFn, calls } = fake(reply(200, task({ state: 'do_akceptacji' })));
    await client(fetchFn).state('zad_1', { state: 'do_akceptacji', note: 'gotowe' }, 7);
    expect(calls[0]!.url).toMatch(/\/tasks\/zad_1\/state$/);
    expect(header(calls[0]!, 'If-Match')).toBe('"7"');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ state: 'do_akceptacji', note: 'gotowe' });
  });

  test('release_with_to_uses_release_route', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    await client(fetchFn).release('zad_1', { to: 'sub-2', note: 'dla Ciebie' }, 3);
    expect(calls[0]!.url).toMatch(/\/tasks\/zad_1\/release$/);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ to: 'sub-2', note: 'dla Ciebie' });
    expect(header(calls[0]!, 'If-Match')).toBe('"3"');
  });

  test('patch_requires_version', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    const c = client(fetchFn);
    await expect(c.patch('zad_1', { candidates: ['a'] }, undefined as never)).rejects.toThrow(/version/);
    expect(calls.length).toBe(0);
    await c.patch('zad_1', { candidates: ['a'] }, 2);
    expect(calls[0]!.init.method).toBe('PATCH');
    expect(header(calls[0]!, 'If-Match')).toBe('"2"');
  });

  test('add_result_posts_text_only', async () => {
    const { fetchFn, calls } = fake(reply(201, { id: 'r1' }));
    await client(fetchFn).addResult('zad_1', { text: 'wynik' });
    expect(calls[0]!.url).toMatch(/\/tasks\/zad_1\/results$/);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ text: 'wynik' });
  });

  test('notifications_returns_items_and_unread', async () => {
    const item = { id: 'n1', type: 'alarm', taskId: 'zad_1', title: 'Alarm', createdAt: 't' };
    const { fetchFn, calls } = fake(reply(200, { items: [item], unread: 12, next: 'x' }));
    expect(await client(fetchFn).notifications()).toEqual({ items: [item], unread: 12 });
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/notifications?unread=1');
  });

  test('mark_read_returns_count', async () => {
    const { fetchFn, calls } = fake(reply(200, { marked: 2 }));
    expect(await client(fetchFn).markRead(['n1', 'n2'])).toBe(2);
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/notifications/read');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ ids: ['n1', 'n2'] });
  });
});

describe('cdcClient safety', () => {
  test('times_out_after_25s_as_cdc_niedostepne', async () => {
    vi.useFakeTimers();
    const hang: FetchFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const pending = client(hang).task('zad_1').catch((x: unknown) => x);
    await vi.advanceTimersByTimeAsync(24_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const e = (await pending) as CdcError;
    expect(e).toBeInstanceOf(CdcError);
    expect(refusalOf(e).kod).toBe('CDC_NIEDOSTEPNE');
  });

  test('network_failure_is_cdc_niedostepne', async () => {
    const down: FetchFn = async () => { throw new TypeError('fetch failed'); };
    const e = await client(down).task('zad_1').catch((x: unknown) => x);
    expect(refusalOf(e as CdcError).kod).toBe('CDC_NIEDOSTEPNE');
  });

  test('rejects_non_https_url_without_sending_token', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    const token = vi.fn(async () => 'secret');
    const c = client(fetchFn, { cdcUrl: 'http://cdc.example.test', token });
    await expect(c.task('zad_1')).rejects.toBeInstanceOf(CdcError);
    expect(calls.length).toBe(0);
    expect(token).not.toHaveBeenCalled();
  });

  test('rejects_foreign_host_without_sending_token', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    const token = vi.fn(async () => 'secret');
    for (const cdcUrl of [
      'https://evil.example.test', 'https://cdc.example.test.evil.test',
      'https://cdc.example.test@evil.test', 'not a url',
    ]) {
      const c = client(fetchFn, { cdcUrl, token });
      await expect(c.mine()).rejects.toBeInstanceOf(CdcError);
    }
    expect(calls.length).toBe(0);
    expect(token).not.toHaveBeenCalled();
  });

  test('accepts_allowed_host_case_insensitively_and_with_trailing_slash', async () => {
    const { fetchFn, calls } = fake(reply(200, task()));
    await client(fetchFn, { cdcUrl: 'https://CDC.example.test/' }).task('zad_1');
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/tasks/zad_1');
  });

  test('assert_known_state_rejects_v1_names', () => {
    for (const state of ['nowe', 'wziete', 'eskalowane', 'odrzucone', 'usuniete', '', 'zrobione ']) {
      expect(() => assertKnownState({ ...task(), state } as unknown as Task)).toThrow(CdcError);
    }
    for (const state of ['wolne', 'w_trakcie', 'do_akceptacji', 'zrobione', 'anulowane'] as const) {
      expect(assertKnownState(task({ state })).state).toBe(state);
    }
  });
});

describe('cdcClient context', () => {
  const body = { tekst: 'pakiet', maszyna: 'Mac' };

  test('context_put_get_delete_roundtrip', async () => {
    const stored = { tekst: 'pakiet', zapisano: '2026-12-01T10:00:00Z', maszyna: 'Mac' };
    const { fetchFn, calls } = fake(reply(204), reply(200, stored), reply(204));
    const c = client(fetchFn);
    await c.contextPut('zad_1', 'package', body);
    expect(await c.contextGet('zad_1', 'package')).toEqual(stored);
    await c.contextDelete('zad_1', 'package');
    expect(calls.map((x) => `${x.init.method} ${x.url}`)).toEqual([
      'PUT https://cdc.example.test/orgs/pilot/me/context/zad_1/package',
      'GET https://cdc.example.test/orgs/pilot/me/context/zad_1/package',
      'DELETE https://cdc.example.test/orgs/pilot/me/context/zad_1/package',
    ]);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(body);
  });

  test('context_slot_snapshot_in_path', async () => {
    const { fetchFn, calls } = fake(reply(204));
    await client(fetchFn).contextPut('zad_1', 'snapshot', body);
    expect(calls[0]!.url).toMatch(/\/me\/context\/zad_1\/snapshot$/);
  });

  test('context_get_and_list_404_501_mean_no_context', async () => {
    for (const status of [404, 501]) {
      const { fetchFn } = fake(reply(status, { code: 'NOT_FOUND' }));
      const c = client(fetchFn);
      expect(await c.contextGet('zad_1', 'package')).toBeNull();
      expect(await c.contextList()).toEqual({ items: [] });
    }
  });

  test('context_get_other_errors_still_throw', async () => {
    const { fetchFn } = fake(reply(500, { code: 'INTERNAL' }));
    await expect(client(fetchFn).contextGet('zad_1', 'package')).rejects.toBeInstanceOf(CdcError);
  });

  test('context_delete_404_is_not_an_error', async () => {
    const { fetchFn } = fake(reply(404, { code: 'NOT_FOUND' }));
    await expect(client(fetchFn).contextDelete('zad_1', 'package')).resolves.toBeUndefined();
  });

  test('context_put_404_501_is_brak_magazynu', async () => {
    for (const status of [404, 501]) {
      const { fetchFn } = fake(reply(status, { code: 'NOT_FOUND' }));
      const e = await client(fetchFn).contextPut('zad_1', 'package', body).catch((x: unknown) => x);
      expect(refusalOf(e as CdcError).kod).toBe('BRAK_MAGAZYNU');
    }
  });

  test('context_put_over_20000_is_za_dlugi_locally', async () => {
    const { fetchFn, calls } = fake(reply(204));
    const c = client(fetchFn);
    const e = await c.contextPut('zad_1', 'package', { tekst: 'a'.repeat(20_001), maszyna: 'M' }).catch((x: unknown) => x);
    expect(refusalOf(e as CdcError).kod).toBe('ZA_DLUGI');
    expect(calls.length).toBe(0);
    await c.contextPut('zad_1', 'package', { tekst: 'a'.repeat(20_000), maszyna: 'M' });
    expect(calls.length).toBe(1);
  });

  test('context_put_counts_code_points_not_utf16_units', async () => {
    const { fetchFn, calls } = fake(reply(204));
    await client(fetchFn).contextPut('zad_1', 'package', { tekst: '😀'.repeat(20_000), maszyna: 'M' });
    expect(calls.length).toBe(1);
  });

  test('context_put_409_is_za_duzo', async () => {
    const { fetchFn } = fake(reply(409, { code: 'CONFLICT' }));
    const e = await client(fetchFn).contextPut('zad_1', 'package', body).catch((x: unknown) => x);
    expect(refusalOf(e as CdcError).kod).toBe('ZA_DUZO');
  });

  test('machine_name_truncated_to_60', async () => {
    const { fetchFn, calls } = fake(reply(204));
    await client(fetchFn).contextPut('zad_1', 'package', { tekst: 'x', maszyna: 'm'.repeat(80) });
    expect(JSON.parse(calls[0]!.init.body as string).maszyna).toBe('m'.repeat(60));
  });

  test('context_list_returns_meta_only', async () => {
    const meta = { zadanie: 'zad_1', slot: 'snapshot', zapisano: 't', maszyna: 'Mac' };
    const { fetchFn, calls } = fake(reply(200, { items: [{ ...meta, tekst: 'SEKRET' }] }));
    const out = await client(fetchFn).contextList();
    expect(out).toEqual({ items: [meta] });
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/me/context');
  });
});

describe('refusalOf', () => {
  /** Runs one failing call and returns the thrown error. */
  async function fail(status: number, body: unknown): Promise<CdcError> {
    const { fetchFn } = fake(reply(status, body));
    return (await client(fetchFn).take('zad_1').catch((x: unknown) => x)) as CdcError;
  }

  test('refusal_passes_powod_and_data', async () => {
    const e = await fail(409, { code: 'CONFLICT', powod: 'ZAJETE', wlasciciel: 'Anna' });
    expect(refusalOf(e)).toEqual({ kod: 'ZAJETE', wlasciciel: 'Anna' });
    const z = await fail(409, {
      code: 'CONFLICT', powod: 'ZLY_STAN', stan: 'wolne', dozwolone: ['w_trakcie'], wersja: 4,
    });
    expect(refusalOf(z)).toEqual({ kod: 'ZLY_STAN', stan: 'wolne', dozwolone: ['w_trakcie'], wersja: 4 });
    const r = await fail(403, { code: 'FORBIDDEN', powod: 'BRAK_UPRAWNIEN', wymagana_rola: 'admin' });
    expect(refusalOf(r)).toEqual({ kod: 'BRAK_UPRAWNIEN', wymagana_rola: 'admin' });
    const p = await fail(400, { code: 'BAD_REQUEST', powod: 'WYMAGA_POWODU', pole: 'note' });
    expect(refusalOf(p)).toEqual({ kod: 'WYMAGA_POWODU', pole: 'note' });
  });

  test('refusal_ignores_data_of_wrong_type', async () => {
    const e = await fail(409, { powod: 'ZAJETE', wlasciciel: { x: 1 }, dozwolone: 'nope', wersja: '4' });
    expect(refusalOf(e)).toEqual({ kod: 'ZAJETE' });
  });

  test('refusal_without_powod_is_blad_with_status', async () => {
    for (const [status, code] of [[409, 'CONFLICT'], [403, 'FORBIDDEN'], [400, 'BAD_REQUEST'], [500, 'INTERNAL']] as const) {
      const e = await fail(status, { code, stan: 'wolne' });
      expect(refusalOf(e)).toEqual({ kod: 'BLAD', status });
    }
  });

  test('refusal_with_unknown_powod_is_blad_with_status', async () => {
    const e = await fail(409, { code: 'CONFLICT', powod: 'COS_NOWEGO' });
    expect(refusalOf(e)).toEqual({ kod: 'BLAD', status: 409 });
    const proto = await fail(409, { code: 'CONFLICT', powod: 'toString' });
    expect(refusalOf(proto)).toEqual({ kod: 'BLAD', status: 409 });
  });

  test('refusal_no_access_is_brak_dostepu_firmy', async () => {
    const e = await fail(403, { code: 'NO_ACCESS' });
    expect(refusalOf(e)).toEqual({ kod: 'BRAK_DOSTEPU_FIRMY' });
  });

  test('refusal_404_is_nie_znaleziono', async () => {
    const e = await fail(404, { code: 'NOT_FOUND' });
    expect(refusalOf(e)).toEqual({ kod: 'NIE_ZNALEZIONO' });
  });

  test('refusal_non_json_error_body_is_blad', async () => {
    const { fetchFn } = fake(new Response('<html>bad gateway</html>', { status: 502 }));
    const e = (await client(fetchFn).take('zad_1').catch((x: unknown) => x)) as CdcError;
    expect(refusalOf(e)).toEqual({ kod: 'BLAD', status: 502 });
  });
});

describe('cdcClient create', () => {
  test('create_posts_the_draft_to_org_tasks_and_returns_the_task', async () => {
    const { fetchFn, calls } = fake(reply(201, task({ id: 'zad_nowe' })));
    const draft = { title: 'T', candidates: ['sub-a'], requester: 'sub-b', externalKey: 'github:review:o/r#4:m:x' };
    const created = await client(fetchFn).create(draft);
    expect(created.id).toBe('zad_nowe');
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/tasks');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(draft);
    expect(header(calls[0]!, 'Authorization')).toBe('Bearer tok-1');
  });

  test('create_rejects_v1_state_as_cdc_niezgodne', async () => {
    const { fetchFn } = fake(reply(201, { ...task(), state: 'nowe' }));
    const e = await client(fetchFn).create({ title: 'T', candidates: [] }).catch((x: unknown) => x);
    expect(refusalOf(e as CdcError).kod).toBe('CDC_NIEZGODNE');
  });
});

describe('agents and releases', () => {
  const agent = { id: 'agt_1', handle: 'ksiegowa', title: 'Księgowa', scope: 'firma', source: 'heartwood', status: 'aktywny', version: 3, pinnedRelease: 2, instructions: 'x' };

  test('agents_lists_the_fields_the_app_uses', async () => {
    const { fetchFn, calls } = fake(reply(200, [agent]));
    const out = await client(fetchFn).agents();
    expect(out).toEqual([{ id: 'agt_1', handle: 'ksiegowa', title: 'Księgowa', scope: 'firma', source: 'heartwood', status: 'aktywny', version: 3, pinnedRelease: 2 }]);
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/agents');
  });

  test('agents_refuses_an_unknown_status', async () => {
    const { fetchFn } = fake(reply(200, [{ ...agent, status: 'dziwny' }]));
    const e = await client(fetchFn).agents().catch((x: unknown) => x) as CdcError;
    expect(refusalOf(e).kod).toBe('CDC_NIEZGODNE');
  });

  test('set_agent_status_sends_patch_with_if_match', async () => {
    const { fetchFn, calls } = fake(reply(200, { ...agent, status: 'wylaczony', version: 4 }));
    const out = await client(fetchFn).setAgentStatus('agt_1', 'wylaczony', 3);
    expect(out.status).toBe('wylaczony');
    expect(calls[0]!.init.method).toBe('PATCH');
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/agents/agt_1');
    expect(header(calls[0]!, 'If-Match')).toBe('"3"');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ status: 'wylaczony' });
  });

  test('agent_and_skill_rights_are_read_when_cdc_gives_them', async () => {
    const withRights = { ...agent, canEdit: false, canRelease: false, reason: 'ADMIN_ONLY' };
    const { fetchFn } = fake(reply(200, [withRights, { id: 'x' }]));
    const [a] = await client(fetchFn).skills();
    expect(a).toMatchObject({ canEdit: false, canRelease: false, reason: 'ADMIN_ONLY' });
    expect((await client(fake(reply(200, [agent])).fetchFn).agents())[0]!.canEdit).toBeUndefined();
  });

  test('my_role_reads_the_role_from_me', async () => {
    const { fetchFn, calls } = fake(reply(200, { org: 'pilot', sub: 's', role: 'admin', spaces: [] }));
    expect(await client(fetchFn).myRole()).toBe('admin');
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/me');
    expect(await client(fake(reply(200, { org: 'pilot' })).fetchFn).myRole()).toBeNull();
  });

  test('me_items_asks_for_all_and_keeps_only_the_fields_the_app_uses', async () => {
    const item = {
      kind: 'agent', id: 'agt_1', handle: 'ksiegowa', scope: 'firma', source: 'heartwood', n: 2, sha256: 'ab', url: 'https://s3/x',
      skills: ['faktury', 'mcs/vat'], description: 'Opis', note: 'Nowe', releasedBy: 'Michał', off: true, requiredBy: ['a'],
      canEdit: false, canRelease: true,
    };
    const { fetchFn, calls } = fake(reply(200, { items: [item, { kind: 'plugin', id: 'x', handle: 'x', scope: 'firma' }, { ...item, id: 7 }, 'zle'] }));
    expect(await client(fetchFn).meItems()).toEqual([{
      kind: 'agent', id: 'agt_1', handle: 'ksiegowa', scope: 'firma', source: 'heartwood', n: 2, skills: ['faktury', 'mcs/vat'],
      description: 'Opis', note: 'Nowe', releasedBy: 'Michał', off: true, requiredBy: ['a'], canEdit: false, canRelease: true,
    }]);
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/me/items?all=1');
  });

  test('me_items_of_an_older_cdc_has_no_new_fields', async () => {
    const { fetchFn } = fake(reply(200, { items: [{ kind: 'skill', id: 'skl_1', handle: 'a', scope: 'osoba', source: 'heartwood', n: 1, skills: [1] }] }));
    expect(await client(fetchFn).meItems()).toEqual([{ kind: 'skill', id: 'skl_1', handle: 'a', scope: 'osoba', source: 'heartwood', n: 1 }]);
  });

  test('set_item_off_puts_and_deletes_the_off_mark', async () => {
    const { fetchFn, calls } = fake(reply(204));
    await client(fetchFn).setItemOff('skill', 'skl/1', true);
    await client(fetchFn).setItemOff('agent', 'agt_1', false);
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['PUT', 'https://cdc.example.test/orgs/pilot/me/items/skill/skl%2F1/off'],
      ['DELETE', 'https://cdc.example.test/orgs/pilot/me/items/agent/agt_1/off'],
    ]);
  });

  test('set_item_off_keeps_the_reason_of_a_refusal', async () => {
    const { fetchFn } = fake(reply(400, { code: 'BAD_REQUEST', reason: 'OWN_ITEM' }));
    const e = await client(fetchFn).setItemOff('skill', 'skl_1', true).catch((x: unknown) => x) as CdcError;
    expect([e.status, e.dane.reason]).toEqual([400, 'OWN_ITEM']);
  });

  test('me_items_and_lists_carry_the_catalog_key_and_version', async () => {
    const mcs = { kind: 'skill', id: 'skl_9', handle: 'pdf', scope: 'firma', source: 'katalog', catalogKey: 'ext-pdf', n: 2 };
    expect((await client(fake(reply(200, { items: [mcs] })).fetchFn).meItems())[0]).toMatchObject({ catalogKey: 'ext-pdf' });
    const [a] = await client(fake(reply(200, [{ ...agent, source: 'katalog', catalogKey: 'ksiegowa', catalogVersion: 3 }])).fetchFn).agents();
    expect(a).toMatchObject({ catalogKey: 'ksiegowa', catalogVersion: 3 });
    const [b] = await client(fake(reply(200, [{ ...agent, catalogKey: 7, catalogVersion: 1.5 }])).fetchFn).skills();
    expect(b!.catalogKey).toBeUndefined();
    expect(b!.catalogVersion).toBeUndefined();
  });

  test('install_from_catalog_posts_the_key_to_the_kind_route', async () => {
    const { fetchFn, calls } = fake(reply(201, { id: 'skl_5', handle: 'pdf', title: 'PDF', catalogVersion: 2, body: 'x' }), reply(201, { id: 'agt_5', handle: 'k' }));
    expect(await client(fetchFn).installFromCatalog('skill', 'ext-pdf')).toEqual({ id: 'skl_5', handle: 'pdf', title: 'PDF', catalogVersion: 2 });
    expect(await client(fetchFn).installFromCatalog('agent', 'ksiegowa')).toEqual({ id: 'agt_5', handle: 'k', title: 'k' });
    expect(calls.map((c) => [c.init.method, c.url, JSON.parse(c.init.body as string)])).toEqual([
      ['POST', 'https://cdc.example.test/orgs/pilot/skills/install', { catalogKey: 'ext-pdf' }],
      ['POST', 'https://cdc.example.test/orgs/pilot/agents/install', { catalogKey: 'ksiegowa' }],
    ]);
  });

  test('install_from_catalog_keeps_the_field_of_a_conflict_and_rejects_a_strange_answer', async () => {
    const e = await client(fake(reply(409, { code: 'CONFLICT', field: 'handle' })).fetchFn).installFromCatalog('skill', 'ext-pdf').catch((x: unknown) => x) as CdcError;
    expect([e.status, e.code, e.dane.field]).toEqual([409, 'CONFLICT', 'handle']);
    const odd = await client(fake(reply(201, { ok: true })).fetchFn).installFromCatalog('skill', 'ext-pdf').catch((x: unknown) => x) as CdcError;
    expect(refusalOf(odd).kod).toBe('CDC_NIEZGODNE');
  });

  test('upgrade_agent_posts_to_its_upgrade_route', async () => {
    const { fetchFn, calls } = fake(reply(200, { ...agent, catalogVersion: 4 }));
    expect(await client(fetchFn).upgradeAgent('agt/1')).toMatchObject({ id: 'agt_1', catalogVersion: 4 });
    expect([calls[0]!.init.method, calls[0]!.url, calls[0]!.init.body]).toEqual(['POST', 'https://cdc.example.test/orgs/pilot/agents/agt%2F1/upgrade', '{}']);
  });

  test('upgrade_skill_posts_to_its_upgrade_route_with_an_optional_version', async () => {
    const { fetchFn, calls } = fake(reply(200, { id: 'skl_1', handle: 'vat', title: 'VAT', catalogVersion: 3, body: 'x' }), reply(200, { id: 'skl_2', handle: 'vat-v2', title: 'VAT' }));
    expect(await client(fetchFn).upgradeSkill('skl/1')).toEqual({ id: 'skl_1', handle: 'vat', title: 'VAT', catalogVersion: 3 });
    await client(fetchFn).upgradeSkill('skl_1', 2);
    expect(calls.map((c) => [c.init.method, c.url, c.init.body])).toEqual([
      ['POST', 'https://cdc.example.test/orgs/pilot/skills/skl%2F1/upgrade', '{}'],
      ['POST', 'https://cdc.example.test/orgs/pilot/skills/skl_1/upgrade', '{"version":2}'],
    ]);
  });

  test('delete_item_deletes_the_kind_route_with_the_id', async () => {
    const { fetchFn, calls } = fake(reply(204));
    await client(fetchFn).deleteItem('skill', 'skl/1');
    await client(fetchFn).deleteItem('agent', 'agt_1');
    expect(calls.map((c) => [c.init.method, c.url, c.init.body])).toEqual([
      ['DELETE', 'https://cdc.example.test/orgs/pilot/skills/skl%2F1', undefined],
      ['DELETE', 'https://cdc.example.test/orgs/pilot/agents/agt_1', undefined],
    ]);
  });

  test('delete_item_keeps_the_reason_of_a_refusal', async () => {
    const { fetchFn } = fake(reply(403, { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' }));
    const e = await client(fetchFn).deleteItem('skill', 'skl_1').catch((x: unknown) => x) as CdcError;
    expect([e.status, e.code, e.dane.reason]).toEqual([403, 'FORBIDDEN', 'ADMIN_ONLY']);
  });

  test('plan_limit_keeps_its_data', async () => {
    const { fetchFn } = fake(reply(403, { code: 'PLAN_LIMIT', limit: 2, kind: 'agentsPerPerson' }));
    const e = await client(fetchFn).setAgentStatus('agt_1', 'aktywny', 3).catch((x: unknown) => x) as CdcError;
    expect(e.code).toBe('PLAN_LIMIT');
    expect(e.dane.limit).toBe(2);
  });

  test('preview_reads_files_diff_checks_and_pending', async () => {
    const { fetchFn, calls } = fake(reply(200, {
      exists: true, pinned: { n: 1, releasedAt: 't', releasedBy: 'sub-m' },
      files: [{ path: 'a/SKILL.md', versionId: 'v1', sha256: 'ab', size: 5, author: 'Michał' }],
      diff: { added: [], changed: [{ path: 'a/SKILL.md', author: 'Michał' }], removed: [{ path: 'a/x.md' }], unchanged: 2 },
      pending: [{ path: 'a/SKILL.md', by: 'Ania', since: '10:12' }],
      checks: [{ code: 'BLOKADA', message: 'Ania edytuje' }], agentsUsing: [{ id: 'agt_1', handle: 'k', scope: 'firma' }],
    }));
    const p = await client(fetchFn).previewSource({ kind: 'skill', scope: 'firma', handle: 'a' });
    expect(p.files[0]).toEqual({ path: 'a/SKILL.md', versionId: 'v1', sha256: 'ab', size: 5, author: 'Michał' });
    expect(p.diff.removed).toEqual([{ path: 'a/x.md' }]);
    expect(p.checks[0]!.code).toBe('BLOKADA');
    expect(p.pending[0]!.by).toBe('Ania');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ kind: 'skill', scope: 'firma', handle: 'a' });
  });

  test('preview_refuses_a_file_without_a_version', async () => {
    const { fetchFn } = fake(reply(200, { exists: false, files: [{ path: 'a' }] }));
    const e = await client(fetchFn).previewSource({ kind: 'skill', scope: 'osoba', handle: 'a' }).catch((x: unknown) => x) as CdcError;
    expect(refusalOf(e).kod).toBe('CDC_NIEZGODNE');
  });

  test('release_sends_the_previews_files_unchanged', async () => {
    const files = [{ path: 'a/SKILL.md', versionId: 'v1', sha256: 'ab', author: 'M' }];
    const { fetchFn, calls } = fake(reply(201, { item: {}, release: { n: 4 } }));
    const out = await client(fetchFn).releaseSource({ kind: 'skill', scope: 'firma', handle: 'a' }, files, 'zmiana');
    expect(out).toEqual({ n: 4 });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ kind: 'skill', scope: 'firma', handle: 'a', files, note: 'zmiana' });
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/releases');
  });
});

describe('work rules (Nauka z poprawek, read only)', () => {
  const rule = { id: 7, scope: 'osoba', ownerSub: 'sub-m', skill: { kind: 'skill', id: 'skl_1', handle: 'sprawdz-fakture' }, n: 2, versions: 3, text: 'Pisma zaczynaj od „Dzień dobry”.', createdBy: 'sub-m', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z' };
  const firm = { id: 1, scope: 'firma', n: 1, versions: 1, text: 'Kwoty zawsze z groszami.' };

  test('work_rules_reads_both_lists_and_the_known_limits', async () => {
    const { fetchFn, calls } = fake(reply(200, { firma: [firm], osoba: [rule, { ...rule, id: 0 }, 'zle'], limits: { workRulesPerPerson: 3, firmWorkRules: 10, workRuleChars: 300, inne: 5 } }));
    const out = await client(fetchFn).meWorkRules();
    expect(out.firma).toEqual([firm]);
    expect(out.osoba).toEqual([{ id: 7, scope: 'osoba', skill: { kind: 'skill', id: 'skl_1', handle: 'sprawdz-fakture' }, n: 2, versions: 3, text: rule.text, updatedAt: rule.updatedAt }]);
    expect(out.limits).toEqual({ workRulesPerPerson: 3, firmWorkRules: 10, workRuleChars: 300 });
    expect([calls[0]!.init.method, calls[0]!.url]).toEqual(['GET', 'https://cdc.example.test/orgs/pilot/me/work-rules']);
  });

  test('work_rules_keeps_a_rule_only_on_the_list_of_its_scope_and_no_limit_without_a_key', async () => {
    const out = await client(fake(reply(200, { firma: [rule], osoba: [firm] })).fetchFn).meWorkRules();
    expect(out).toEqual({ firma: [], osoba: [], limits: {} });
  });

  test('work_rules_without_the_two_lists_is_an_unknown_answer', async () => {
    const e = await client(fake(reply(200, { firma: [] })).fetchFn).meWorkRules().catch((x: unknown) => x) as CdcError;
    expect(e.powod).toBe('CDC_NIEZGODNE');
  });

  test('proposals_ask_for_one_status_and_skip_malformed_entries', async () => {
    const memory = { id: 8, sub: 'sub-m', sessionId: 's', level: 'osoba', text: 'Pisz <NIP> zamiast numeru.', source: 'auto_memory', quote: '', sourceNote: { file: 'feedback_pisma.md', text: 'Notatka <e-mail>' }, status: 'nowa', createdAt: '2026-12-17T09:00:00Z' };
    const said = { id: 9, level: 'skill', skill: { kind: 'skill', id: 'skl_1' }, text: 'Najpierw biała lista.', source: 'wypowiedz', quote: 'najpierw sprawdzaj NIP', status: 'przyjeta', releaseN: 2, replacesRuleId: 3, createdAt: '2026-12-17T10:00:00Z' };
    const { fetchFn, calls } = fake(reply(200, [memory, said, { ...memory, id: 10, source: 'mail' }, { ...memory, id: 11, status: 'inna' }, { ...memory, createdAt: undefined }]));
    const out = await client(fetchFn).workRuleProposals('nowa');
    expect(out).toEqual([
      { id: 8, sub: 'sub-m', level: 'osoba', text: memory.text, source: 'auto_memory', status: 'nowa', createdAt: memory.createdAt, sourceNote: memory.sourceNote },
      { id: 9, level: 'skill', skill: { kind: 'skill', id: 'skl_1' }, text: said.text, source: 'wypowiedz', quote: said.quote, status: 'przyjeta', releaseN: 2, replacesRuleId: 3, createdAt: said.createdAt },
    ]);
    expect(calls[0]!.url).toBe('https://cdc.example.test/orgs/pilot/work-rule-proposals?status=nowa');
    await client(fetchFn).workRuleProposals();
    expect(calls[1]!.url).toBe('https://cdc.example.test/orgs/pilot/work-rule-proposals');
  });

  test('proposals_of_stage_2_keep_the_admin_source_the_item_scope_and_who_decided', async () => {
    const firmSkill = { id: 12, sub: 'sub-m', level: 'skill', skill: { kind: 'skill', id: 'skl_f' }, itemScope: 'firma', text: 't', source: 'auto_memory', quote: '', status: 'przyjeta', decidedBy: 'sub-admin', createdAt: '2026-12-17T09:00:00Z' };
    const admin = { id: 13, sub: 'sub-admin', level: 'firma', text: 'Zasada.', source: 'admin', quote: '', status: 'przyjeta', decidedBy: 'sub-admin', createdAt: '2026-12-17T09:00:00Z' };
    const out = await client(fake(reply(200, [firmSkill, admin, { ...admin, id: 14, itemScope: 'inny' }])).fetchFn).workRuleProposals();
    expect(out[0]).toMatchObject({ id: 12, itemScope: 'firma', decidedBy: 'sub-admin' });
    expect(out[1]).toMatchObject({ id: 13, source: 'admin', decidedBy: 'sub-admin' });
    expect(out[2]).not.toHaveProperty('itemScope');
  });

  test('write_firm_rule_is_one_post_with_source_admin_and_reads_either_answer', async () => {
    const proposal = { id: 13, sub: 'sub-admin', level: 'firma', text: 'Zasada <NIP>.', source: 'admin', quote: '', status: 'przyjeta', createdAt: '2026-12-17T09:00:00Z' };
    const rule = { id: 3, scope: 'firma', n: 2, versions: 2, text: 'Zasada <NIP>.' };
    const both = fake(reply(201, { proposal, rule }));
    expect(await client(both.fetchFn).writeFirmRule({ text: 'Zasada 5250001009.', replaces: 3, sessionId: 's' })).toEqual({
      proposal: expect.objectContaining({ id: 13, source: 'admin' }), rule: { id: 3, scope: 'firma', n: 2, versions: 2, text: rule.text },
    });
    expect([both.calls[0]!.init.method, both.calls[0]!.url]).toEqual(['POST', 'https://cdc.example.test/orgs/pilot/work-rule-proposals']);
    expect(JSON.parse(String(both.calls[0]!.init.body))).toEqual({ level: 'firma', source: 'admin', text: 'Zasada 5250001009.', replaces: 3, sessionId: 's' });
    const alone = await client(fake(reply(201, proposal)).fetchFn).writeFirmRule({ text: 'x' });
    expect(alone).toEqual({ proposal: expect.objectContaining({ id: 13 }) });
  });

  test('work_rules_refusal_keeps_the_plan_limit_data', async () => {
    const e = await client(fake(reply(403, { code: 'PLAN_LIMIT', limit: 3, kind: 'workRulesPerPerson' })).fetchFn).meWorkRules().catch((x: unknown) => x) as CdcError;
    expect([e.status, e.code, e.dane.limit, e.dane.kind]).toEqual([403, 'PLAN_LIMIT', 3, 'workRulesPerPerson']);
  });
});
