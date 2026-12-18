import type { Task, TaskState } from '@cognifly/wspolne/api';
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { describe, expect, it, vi } from 'vitest';
import { accessMessage, ACCESS_EVERY_MS } from '../src/logic/access.js';
import { DEFAULT_CONFIG } from '../src/logic/config.js';
import { Controller, type Ports } from '../src/logic/controller.js';
import { errorCode, errorDetail, NetworkError } from '../src/logic/errors.js';
import type { HeartwoodPort, HwInfo, HwReply, HwRequest } from '../src/logic/heartwood.js';
import type { FetchFn } from '../src/logic/http.js';
import { memoryStore } from '../src/logic/storage.js';
import type { InboxView } from '../src/windows/protocol.js';
import type { SkillsView } from '../src/logic/skills-service.js';
import type { ActionResult, LearningView } from '../src/logic/learning.js';
import { rpcClient, rpcServer, RpcError } from '../src/logic/rpc.js';
import { jwt, memoryBus, memoryVault, STATUS_REPLY } from './helpers.js';

const NOW = 50_000_000;
const ME = 'sub-me';
const CDC = 'https://cdc.example.test';
/** The built-in connection of the tests: the pilot stack plus a CDC host. */
const BUILT_IN = { ...DEFAULT_CONFIG, cdcHost: 'cdc.example.test' };
const id = (n: number) => `zad_${String(n).padStart(12, '0')}`;
/** A CDC v2 task; by default free and offered to me. */
const task = (n: number, state: TaskState = 'wolne', over: Partial<Task> = {}): Task => ({
  id: id(n), org: 'pilot', title: `Review PR #${n}`, description: '', state, version: n + 10, candidates: [ME],
  createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...over,
});
/** An unread CDC notification. */
const note = (n: number, taskId?: string) => ({ id: `n${n}`, type: 'task.assigned', title: `Powiadomienie ${n}`, createdAt: '2026-12-01T10:00:00Z', ...(taskId ? { taskId } : {}) });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const goodSession = JSON.stringify({ accessToken: 'A', refreshToken: 'R', expiresAt: NOW + 3_600_000, email: 'm@x.pl', clientId: DEFAULT_CONFIG.clientId });
/** A controller with the test connection. */
const controller = (ports: Ports) => new Controller(ports, BUILT_IN);

const ROOT = '/Users/m/Heartwood';

/** Copies of one conflict as the daemon reports them (absolute local paths). */
const COPY_A = '/Users/m/Heartwood/pilot/w1/Kopie konfliktów/b (konflikt 2026-11-19 10-00).docx';
const COPY_B = '/Users/m/Heartwood/pilot/w1/Oferty/Kopie konfliktów/b (konflikt 2026-11-19 10-00).docx';
const DAEMON_CONFLICT = {
  space: 'ws:w1', path: 'b.docx', copyPath: COPY_A, at: '2026-11-19T10:00:00Z', message: 'Ktoś zmienił plik.', count: 2,
  copies: [{ copyPath: COPY_A, at: '2026-11-19T10:00:00Z' }, { copyPath: COPY_B, at: '2026-11-18T09:00:00Z' }],
};

/** The file server `GET /ja` hands out for a company in these tests. */
const hwOf = (firma: string) => ({ url: `https://${firma}.execute-api.eu-central-1.amazonaws.com`, wsUrl: `wss://${firma}ws.execute-api.eu-central-1.amazonaws.com/prod` });

/** Stored session whose access token carries `sub`. */
const sessionOf = (sub: string) => JSON.stringify({ accessToken: jwt({ sub }), refreshToken: 'R', expiresAt: NOW + 3_600_000, email: 'm@x.pl', clientId: DEFAULT_CONFIG.clientId });
/** One lock row of a `work-files` reply. */
const LOCK_W1 = { space: 'ws:w1', path: 'a.docx', folder: false, by: 'u-me', at: '2026-11-19T10:00:00Z', workId: `cdc:${id(7)}`, writer: 'u-me', localPath: null };
/** One version row of a `work-files` reply. */
const version = (seq: number) => ({ space: 'ws:w1', path: 'a.docx', seq, author: 'u-me', at: '2026-11-19T10:00:00Z', kind: 'put', localPath: null });
/** A `work-files` reply page. */
const workFiles = (versions: unknown[], cursor?: string): HwReply => ({
  ok: true, writer: 'u-me', closed: false, locks: [LOCK_W1], hiddenLocks: 1, versions, ...(cursor ? { cursor } : {}),
});
/** Daemon calls other than the background `status` reads. */
const daemonCalls = (hw: { calls: HwRequest[] }) => hw.calls.filter((r) => r.cmd !== 'status');

/**
 * Fake Heartwood port: scripted state, picked files and replies.
 *
 * Call: `fakeHeartwood()`; mutate `hw.state`, `hw.picked`, `hw.reply`.
 * Expects: nothing.
 * Output: the port plus its mutable script and recorded calls.
 */
function fakeHeartwood() {
  const hw = {
    state: 'running' as HwInfo['state'],
    /** Held until released: the daemon answers a call (computed at once) only after it. */
    callGate: Promise.resolve() as Promise<void>,
    picked: [] as string[],
    reply: (req: HwRequest): HwReply => (req.cmd === 'status' ? STATUS_REPLY : { ok: true, paths: req.paths ?? [] }),
    calls: [] as HwRequest[],
    skills: { code: 0, stdout: '' } as { code: number; stdout: string },
    skillCalls: [] as (string | null)[],
    /** Folder of each `skills` call, in order. */
    skillFolders: [] as string[],
    /** Answer of `itemText` (an `Error` rejects with its message as the code). */
    itemText: { text: 'Treść', truncated: false, files: ['SKILL.md'], more: false } as unknown,
    itemCalls: [] as [string, string, string][],
    /** Folder of each `call`, in order. */
    callFolders: [] as string[],
    /** Answer of `release` (`skille wydaj --json`). */
    release: { code: 0, stdout: '{"handle":"pisma","kind":"skill","scope":"osoba","n":2,"id":"skl_1","unchanged":false}\n', stderr: '' },
    releaseCalls: [] as [string, string, string, string][],
    /** Answer of `forgetMemory` (an `Error` rejects with its message as the code). */
    forget: { file: true, line: true } as { file: boolean; line: boolean } | Error,
    forgetCalls: [] as [string, string][],
  };
  const port: HeartwoodPort = {
    info: vi.fn(async (company: string): Promise<HwInfo> => ({ state: hw.state, root: ROOT, company })),
    setting: vi.fn(async () => ({ code: 0, stdout: '' })),
    call: vi.fn(async (folder: string, req: HwRequest) => {
      hw.callFolders.push(folder);
      hw.calls.push(req);
      const answer = hw.reply(req);
      await hw.callGate;
      return answer;
    }),
    skills: vi.fn(async (folder: string, update: string | null) => {
      hw.skillFolders.push(folder);
      hw.skillCalls.push(update);
      return hw.skills;
    }),
    release: vi.fn(async (folder: string, handle: string, kind: string, note: string) => {
      hw.releaseCalls.push([folder, handle, kind, note]);
      return hw.release;
    }),
    forgetMemory: vi.fn(async (folder: string, file: string) => {
      hw.forgetCalls.push([folder, file]);
      if (hw.forget instanceof Error) throw hw.forget.message;
      return hw.forget;
    }),
    itemText: vi.fn(async (folder: string, kind: string, name: string) => {
      hw.itemCalls.push([folder, kind, name]);
      if (hw.itemText instanceof Error) throw hw.itemText.message;
      return hw.itemText;
    }),
    pickFiles: vi.fn(async () => hw.picked),
    readItemSource: vi.fn(async () => ({ source: {}, installed: {} })),
    writeItemSource: vi.fn(async () => ({ written: 0, removed: 0 })),
  };
  return { hw, port };
}

/** One recorded CDC call: method, path after the org, body, `If-Match`. */
interface CdcCall { method: string; path: string; body: unknown; ifMatch?: string }

/** Fake backend: routes by URL; `tasks`, `notes` and answers are mutable. */
function setup(opts: { session?: string | null; tasks?: unknown[]; workFolder?: string; company?: string | null } = {}) {
  const state = {
    tasks: (opts.tasks ?? []) as unknown[], notes: [] as unknown[], unread: null as number | null, offline: false, cognito: [] as unknown[],
    firmy: [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }] as { firma: string; osoba: string; tryb: string; heartwood?: unknown; rola?: string }[],
    /** Answer of the Platforma `GET /catalog` (status, body); `null` = 404. */
    catalog: null as [number, unknown] | null, catalogCalls: [] as string[],
    /** Answer of the Platforma `GET /catalog/findings`; `null` = 404 (a Platforma before the route). */
    findings: null as [number, unknown] | null, findingsCalls: [] as string[],
    /** Answers of `POST /catalog/requests` in order (201 when none is left) and what was sent. */
    requests: [] as [number, unknown][], requestCalls: [] as { url: string; method: string; body: unknown }[],
    /** Companies without an address of their own get `hwOf(firma)`; `null` = none. */
    noFileServer: new Set<string>(),
    cdcUrl: CDC, contexts: null as unknown[] | null, cdcDown: false,
    /** Answer of Identity `GET /access`; an Error makes it fail like the network. */
    access: { active: true } as unknown, now: NOW, apiError: null as unknown,
    /** Access token the API accepts despite `apiError` (a fresh claim). */
    licensedToken: null as string | null, refreshes: 0, accessGate: Promise.resolve() as Promise<void>,
    /** Held until released: a CDC task list (computed at once) is delivered only after it. */
    tasksGate: Promise.resolve() as Promise<void>,
    /** CDC answer to a change by path end (a list is used up in order), else 200 with a task. */
    cdcAnswer: {} as Record<string, [number, unknown] | [number, unknown][]>, cdcCalls: [] as CdcCall[],
  };
  /** API licence refusal for a request, while `apiError` is set. */
  const refused = (init: RequestInit) => state.apiError
    && (init.headers as Record<string, string>).Authorization !== `Bearer ${state.licensedToken}`;
  /** Answers one CDC request. */
  const cdc = (url: string, init: RequestInit): Response => {
    if (state.cdcDown) throw new TypeError('timeout');
    const path = new URL(url).pathname.replace(/^\/orgs\/[^/]+/, '');
    const method = init.method ?? 'GET';
    if (method === 'GET' && path === '/tasks') return json(200, { items: state.tasks });
    if (method === 'GET' && path === '/notifications') return json(200, { items: state.notes, unread: state.unread ?? state.notes.length });
    if (method === 'GET' && path === '/me/context') return state.contexts ? json(200, { items: state.contexts }) : json(404, { code: 'NOT_FOUND' });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    state.cdcCalls.push({ method, path, body, ifMatch: (init.headers as Record<string, string>)['If-Match'] });
    if (path === '/notifications/read') return json(200, { marked: (body as { ids: string[] }).ids.length });
    const key = Object.keys(state.cdcAnswer).find((k) => path.endsWith(k));
    const planned = key === undefined ? undefined : state.cdcAnswer[key];
    const list = Array.isArray(planned) && (planned.length === 0 || Array.isArray(planned[0]));
    const answer = list ? (planned as [number, unknown][]).shift() : planned as [number, unknown] | undefined;
    if (answer) return json(answer[0], answer[1]);
    return json(200, path.endsWith('/results') ? { id: 'r1' } : task(1, 'w_trakcie'));
  };
  const fetch: FetchFn = vi.fn(async (url: string, init: RequestInit) => {
    if (state.offline) throw new TypeError('offline');
    if (url.startsWith('https://cognito-idp')) {
      state.cognito.push(JSON.parse(String(init.body)));
      if ((JSON.parse(String(init.body)) as { AuthFlow?: string }).AuthFlow === 'REFRESH_TOKEN_AUTH') {
        state.refreshes += 1;
        return json(200, { AuthenticationResult: { AccessToken: `A${state.refreshes + 1}`, ExpiresIn: 3600 } });
      }
      const target = (init.headers as Record<string, string>)['X-Amz-Target'];
      if (target?.endsWith('RevokeToken')) return json(200, {});
      if (target?.endsWith('InitiateAuth')) return json(200, { ChallengeName: 'EMAIL_OTP', Session: 'S' });
      const code = (JSON.parse(String(init.body)) as { ChallengeResponses: { EMAIL_OTP_CODE: string } }).ChallengeResponses.EMAIL_OTP_CODE;
      if (code !== '123456') return json(400, { __type: 'CodeMismatchException' });
      return json(200, { AuthenticationResult: { AccessToken: 'A', RefreshToken: 'R', ExpiresIn: 3600 } });
    }
    if (url.startsWith(`${DEFAULT_CONFIG.identityUrl}/access`)) {
      await state.accessGate;
      if (state.access instanceof Error) throw state.access;
      const org = new URL(url).searchParams.get('org');
      const answer = typeof state.access === 'function' ? state.access(org) : state.access;
      if (answer instanceof Error) throw answer;
      return json(200, answer);
    }
    if (url.startsWith(CDC)) {
      const answer = cdc(url, init);
      if (new URL(url).pathname.endsWith('/tasks')) await state.tasksGate;
      return answer;
    }
    if (url === `${DEFAULT_CONFIG.identityUrl}/me`) {
      return refused(init) ? json(403, state.apiError) : json(200, {
        sub: ME, email: 'm@x.pl',
        orgs: state.firmy.map((f) => ({ org: f.firma, name: f.firma, status: f.tryb === 'cdc' ? 'active' : 'suspended', role: f.rola ?? 'member', licences: {}, instances: [], endpoints: { cdc: state.cdcUrl } })),
      });
    }
    if (url.startsWith(`${DEFAULT_CONFIG.identityUrl}/catalog/findings?`)) {
      state.findingsCalls.push(url);
      return state.findings ? json(state.findings[0], state.findings[1]) : json(404, { code: 'NOT_FOUND' });
    }
    if (url.startsWith(`${DEFAULT_CONFIG.identityUrl}/catalog/requests?`)) {
      state.requestCalls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
      const answer = state.requests.shift() ?? [201, { id: 'req_1', type: 'finding' }];
      return json(answer[0], answer[1]);
    }
    if (url.startsWith(`${DEFAULT_CONFIG.identityUrl}/catalog?`)) {
      state.catalogCalls.push(url);
      return state.catalog ? json(state.catalog[0], state.catalog[1]) : json(404, { code: 'NOT_FOUND' });
    }
    const people = /\/orgs\/([^/]+)\/people$/.exec(url);
    if (people) {
      const mine = state.firmy.find((f) => f.firma === people[1]);
      return json(200, { items: [{ sub: 'sub-ania', name: 'ania', email: 'a@x.pl', status: 'active' }, { sub: ME, name: mine?.osoba, email: 'm@x.pl', status: 'active' }] });
    }
    return json(404, { kod: 'NIE_ZNALEZIONO' });
  });
  const views: InboxView[] = [];
  const { hw, port } = fakeHeartwood();
  const ports: Ports = {
    heartwood: port,
    store: memoryStore(),
    vault: memoryVault(opts.session === undefined ? goodSession : opts.session),
    fetch,
    notify: vi.fn(async () => undefined),
    render: (v) => void views.push(v),
    showScreen: vi.fn(async () => undefined),
    openUrl: vi.fn(async () => undefined),
    revealFolder: vi.fn(async () => undefined),
    pickFolder: vi.fn(async (): Promise<string | null> => '/Users/m/repo'),
    setBadge: vi.fn(async () => undefined),
    now: () => state.now,
  };
  // The person's own earlier choice: nothing about a company is built into the app.
  // `company: null` = a fresh install that never chose one.
  if (opts.company !== null) ports.store.setItem('cognifly.config', JSON.stringify({ company: opts.company ?? 'pilot', workFolder: opts.workFolder ?? '' }));
  return { c: controller(ports), ports, state, views, hw };
}

/** URLs of the CDC requests made so far. */
const cdcReads = (ports: Ports) => vi.mocked(ports.fetch).mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith(CDC));
/** Number of `mine=1` list reads so far. */
const listReads = (ports: Ports) => cdcReads(ports).filter((u) => u.includes('/tasks?mine=1')).length;

describe('Controller', () => {
  it('without a session opens the login window and does not poll', async () => {
    const { c, ports } = setup({ session: null });
    expect((await c.start()).loggedIn).toBe(false);
    expect(ports.showScreen).toHaveBeenCalledWith('login');
    expect(ports.fetch).not.toHaveBeenCalled();
  });

  it('reads tasks and notifications from CDC with the session token', async () => {
    const { c, ports } = setup({ tasks: [task(1), task(2, 'w_trakcie', { ownerSub: ME })] });
    const v = await c.start();
    expect(v).toMatchObject({ sub: ME, taskMode: 'cdc', tasksNote: null, unread: 0 });
    expect(v.tasks.map((t) => t.id)).toEqual([id(1), id(2)]);
    const call = vi.mocked(ports.fetch).mock.calls.find(([u]) => String(u).startsWith(`${CDC}/orgs/pilot/tasks?mine=1`))!;
    expect((call[1].headers as Record<string, string>).Authorization).toBe('Bearer A');
  });

  it('first_poll_only_remembers; new_notification_toasts_once_by_id with the title only', async () => {
    const { c, ports, state } = setup();
    state.notes = [note(1)];
    await c.start();
    expect(ports.notify).not.toHaveBeenCalled();
    state.notes = [note(1), note(2, id(1))];
    await c.poll();
    await c.poll();
    expect(ports.notify).toHaveBeenCalledTimes(1);
    expect(ports.notify).toHaveBeenCalledWith('CogniFly', 'Powiadomienie 2');
  });

  it('badge_uses_unread_from_cdc', async () => {
    const { c, ports, state } = setup();
    state.notes = [note(1)];
    state.unread = 7;
    const v = await c.start();
    expect(v.unread).toBe(7);
    expect(ports.setBadge).toHaveBeenLastCalledWith(7);
    await c.logout();
    expect(c.current().unread).toBe(0);
  });

  it('offline keeps tasks and session, marks offline, recovers', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    state.offline = true;
    const v = await c.poll();
    expect(v).toMatchObject({ loggedIn: true, offline: true });
    expect(v.tasks).toHaveLength(1);
    expect(await ports.vault.read()).not.toBeNull();
    state.offline = false;
    expect(await c.poll()).toMatchObject({ offline: false, tasksNote: null });
  });

  it('timeout_retries_then_shows_text', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    const before = listReads(ports);
    state.cdcDown = true;
    const v = await c.poll();
    expect(listReads(ports) - before).toBe(2);
    expect(v).toMatchObject({ tasksNote: komunikat({ kod: 'CDC_NIEDOSTEPNE' }), offline: true });
    expect(v.tasks).toHaveLength(1);
    state.cdcDown = false;
    expect(await c.poll()).toMatchObject({ tasksNote: null, offline: false });
  });

  it('v1_state_shows_server_not_v2_and_renders_no_task', async () => {
    const { c, state } = setup({ tasks: [task(1)] });
    await c.start();
    state.tasks = [task(1), { ...task(2), state: 'nowe' }];
    const v = await c.poll();
    expect(v.tasks).toEqual([]);
    expect(v.tasksNote).toBe('Serwer CDC jeszcze nie na v2.');
  });

  it('tryb_przerwa_shows_the_pause_and_calls_no_cdc; the switch to cdc shows up at the next poll', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'przerwa' }];
    state.notes = [note(1)];
    const v = await c.start();
    expect(v).toMatchObject({ taskMode: 'przerwa', tasks: [], unread: 0, tasksNote: komunikat({ kod: 'PRZERWA' }) });
    expect(cdcReads(ports)).toEqual([]);
    await expect(c.handlers()['inbox.take']!({ id: id(1) })).rejects.toMatchObject({ code: 'PRZERWA' });
    expect(cdcReads(ports)).toEqual([]);
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }];
    expect(await c.poll()).toMatchObject({ taskMode: 'cdc', tasksNote: null, tasks: [task(1)] });
  });

  it('host_outside_config_is_refused: no CDC call, the reason is shown', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    state.cdcUrl = 'https://evil.example/';
    const v = await c.start();
    expect(v.tasksNote).toMatch(/Zaktualizuj aplikację/);
    expect(vi.mocked(ports.fetch).mock.calls.filter(([u]) => String(u).startsWith('https://evil'))).toEqual([]);
  });

  it('a CDC 401 after a good refresh keeps the session and the poll (CDC refuses the CogniFly login)', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    state.notes = [note(1)];
    await c.start();
    const screens = vi.mocked(ports.showScreen).mock.calls.length;
    const base = vi.mocked(ports.fetch).getMockImplementation()!;
    vi.mocked(ports.fetch).mockImplementation(async (url, init) => (String(url).startsWith(CDC) ? json(401, {}) : base(url, init)));
    const v = await c.poll();
    expect(state.refreshes).toBeGreaterThanOrEqual(1);
    expect(v).toMatchObject({ loggedIn: true, tasks: [], notifications: [], unread: 0, tasksNote: expect.stringMatching(/^CDC nie przyjmuje logowania CogniFly/) });
    expect(await ports.vault.read()).not.toBeNull();
    expect(vi.mocked(ports.showScreen).mock.calls.length).toBe(screens);
    const before = listReads(ports);
    await c.poll();
    expect(listReads(ports)).toBeGreaterThan(before);
  });

  it('a CDC 401 whose refresh really fails logs out (WYMAGA_LOGOWANIA)', async () => {
    const { c, ports } = setup({ tasks: [task(1)] });
    await c.start();
    const base = vi.mocked(ports.fetch).getMockImplementation()!;
    vi.mocked(ports.fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith(CDC)) return json(401, {});
      if (String(url).startsWith('https://cognito-idp')) return json(400, { __type: 'NotAuthorizedException' });
      return base(url, init);
    });
    const v = await c.poll();
    expect(v).toMatchObject({ loggedIn: false, tasks: [], sub: null });
    expect(ports.showScreen).toHaveBeenLastCalledWith('login');
  });

  it('a pause of the company between two polls stops every CDC call at the next poll', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    expect((await c.start()).tasks).toHaveLength(1);
    const before = cdcReads(ports).length;
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'przerwa' }];
    const v = await c.poll();
    expect(cdcReads(ports).length).toBe(before);
    expect(v).toMatchObject({ taskMode: 'przerwa', tasks: [], tasksNote: komunikat({ kod: 'PRZERWA' }) });
    await expect(c.handlers()['inbox.take']!({ id: id(1) })).rejects.toMatchObject({ code: 'PRZERWA' });
    expect(cdcReads(ports).length).toBe(before);
  });

  it('the first poll of an app run only remembers, even with a stored memory', async () => {
    const { ports, state } = setup();
    ports.store.setItem('cognifly.seen.v2', JSON.stringify(['n1']));
    state.notes = [note(1), note(2), note(3)];
    const c = controller(ports);
    await c.start();
    expect(ports.notify).not.toHaveBeenCalled();
    state.notes = [note(1), note(2), note(3), note(4)];
    await c.poll();
    expect(vi.mocked(ports.notify).mock.calls).toEqual([['CogniFly', 'Powiadomienie 4']]);
  });

  it('who the person is is forgotten on logout and login (another person on the same computer)', async () => {
    const { c, state } = setup({ tasks: [task(1)] });
    expect((await c.start()).sub).toBe(ME);
    await c.logout();
    expect(c.current().sub).toBeNull();
    const h = c.handlers();
    await h['login.sendCode']!({ email: 'm@x.pl' });
    state.firmy = [{ firma: 'pilot', osoba: 'ania', tryb: 'cdc' }];
    await h['login.confirm']!({ code: '123456' });
    expect(c.current()).toMatchObject({ sub: null, osoba: null, tasks: [] });
    await c.poll();
    expect(c.current().osoba).toBe('ania');
  });

  it('a /ja answer arriving after logout keeps nothing of the old person', async () => {
    const { c, ports } = setup({ tasks: [task(1)] });
    await c.start();
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const base = vi.mocked(ports.fetch).getMockImplementation()!;
    vi.mocked(ports.fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/me')) await gate;
      return base(url, init);
    });
    const poll = c.poll();
    await vi.waitFor(() => expect(vi.mocked(ports.fetch).mock.calls.filter(([u]) => String(u).endsWith('/me')).length).toBe(2));
    await c.logout();
    open();
    await poll;
    expect(c.current()).toMatchObject({ loggedIn: false, sub: null, osoba: null, taskMode: null, tasks: [], tasksNote: null, offline: false });
    expect((await c.handlers()['account.get']!({})) as { companies: unknown[] }).toMatchObject({ companies: [] });
  });

  it('a /ja answer of the old session arriving after a new login is dropped', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    let held = true;
    const base = vi.mocked(ports.fetch).getMockImplementation()!;
    vi.mocked(ports.fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/me') && held) {
        held = false;
        const old = await base(url, init); // answered for the old person
        await gate;
        return old;
      }
      return base(url, init);
    });
    const poll = c.poll();
    await vi.waitFor(() => expect(held).toBe(false));
    await c.logout();
    const h = c.handlers();
    await h['login.sendCode']!({ email: 'm@x.pl' });
    state.firmy = [{ firma: 'pilot', osoba: 'ania', tryb: 'cdc' }];
    await h['login.confirm']!({ code: '123456' });
    open();
    await poll;
    expect(c.current()).toMatchObject({ loggedIn: true, osoba: null, sub: null }); // the old answer (michal) was dropped
    await c.poll();
    expect(c.current()).toMatchObject({ loggedIn: true, osoba: 'ania', sub: ME });
  });

  it('a transient /ja failure keeps the tasks, marks offline and is not "switching"', async () => {
    const { c, ports } = setup({ tasks: [task(1)] });
    await c.start();
    const base = vi.mocked(ports.fetch).getMockImplementation()!;
    vi.mocked(ports.fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/me')) throw new TypeError('offline');
      return base(url, init);
    });
    const v = await c.poll();
    expect(v).toMatchObject({ offline: true, taskMode: 'cdc', tasksNote: null });
    expect(v.tasks).toHaveLength(1);
  });

  it('a revoked session forgets the person (sub)', async () => {
    const { c, ports } = setup({ tasks: [task(1)] });
    await c.start();
    vi.mocked(ports.fetch).mockImplementation(async (url) => json(String(url).includes('cognito') ? 400 : 401, { __type: 'NotAuthorizedException' }));
    await c.poll();
    expect(c.current()).toMatchObject({ loggedIn: false, sub: null, osoba: null });
  });

  it('login: wrong code keeps the pending login, right code stores session and polls', async () => {
    const { c, ports } = setup({ session: null, tasks: [task(1)] });
    await c.start();
    const h = c.handlers();
    expect(await h['login.sendCode']!({ email: 'm@x.pl' })).toEqual({ email: 'm@x.pl' });
    await expect(h['login.confirm']!({ code: '000000' })).rejects.toMatchObject({ code: 'WRONG_CODE' });
    expect(await h['login.confirm']!({ code: '123456' })).toEqual({ email: 'm@x.pl' });
    expect(JSON.parse((await ports.vault.read())!)).toMatchObject({ accessToken: 'A', email: 'm@x.pl', clientId: DEFAULT_CONFIG.clientId });
    expect(c.current().loggedIn).toBe(true);
  });

  it('a revoked session switches to the login screen and clears the vault', async () => {
    const { ports } = setup({ session: JSON.stringify({ accessToken: 'A', refreshToken: 'R', expiresAt: NOW, email: 'm@x.pl', clientId: DEFAULT_CONFIG.clientId }) });
    const revoked: FetchFn = vi.fn(async (url: string) => json(url.includes('cognito') ? 400 : 401, { __type: 'NotAuthorizedException' }));
    const c = controller({ ...ports, fetch: revoked });
    expect((await c.start()).loggedIn).toBe(false);
    expect(ports.showScreen).toHaveBeenCalledWith('login');
    expect(await ports.vault.read()).toBeNull();
  });

  it('confirm without sendCode fails with NO_PENDING_LOGIN', async () => {
    const { c } = setup({ session: null });
    await expect(c.handlers()['login.confirm']!({ code: '123456' })).rejects.toMatchObject({ code: 'NO_PENDING_LOGIN' });
  });

  it('take sends the version of the view; ZAJETE comes back with the dictionary text', async () => {
    const { c, state } = setup({ tasks: [task(1)] });
    await c.start();
    state.cdcAnswer['/take'] = [409, { code: 'CONFLICT', powod: 'ZAJETE', wlasciciel: 'szymon' }];
    await expect(c.handlers()['inbox.take']!({ id: id(1) })).rejects.toMatchObject({ code: 'ZAJETE', text: 'szymon już to wzięła/wziął.' });
    expect(state.cdcCalls).toEqual([{ method: 'POST', path: `/tasks/${id(1)}/take`, body: undefined, ifMatch: '"11"' }]);
  });

  it('refusal_texts_use_shared_dictionary on the way to the window', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    state.cdcAnswer['/state'] = [409, { powod: 'ZLY_STAN', stan: 'do_akceptacji' }];
    const b = memoryBus();
    await rpcServer(b('background'), c.handlers(), errorCode, errorDetail);
    const call = await rpcClient(b('main'), 'main');
    const err = await call('task.finish', { id: id(1) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err).toMatchObject({ code: 'ZLY_STAN', detail: komunikat({ kod: 'ZLY_STAN', stan: 'do_akceptacji' }, 'zrobione') });
  });

  it('taken here: the view remembers it (the Claude button stays "Pracuj w Claude")', async () => {
    const { c } = setup({ tasks: [task(1)] });
    await c.start();
    await c.handlers()['inbox.take']!({ id: id(1) });
    expect((await c.poll()).takenHere).toEqual([id(1)]);
  });

  it('a task not in the view is not sent (NIE_ZNALEZIONO); a bad id is BAD_TASK_ID', async () => {
    const { c, state } = setup({ tasks: [] });
    await c.start();
    await expect(c.handlers()['inbox.take']!({ id: id(5) })).rejects.toMatchObject({ code: 'NIE_ZNALEZIONO' });
    await expect(c.handlers()['inbox.take']!({ id: '../x' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
    expect(state.cdcCalls).toEqual([]);
  });

  it('stale_version_refreshes_list', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    state.cdcAnswer['/take'] = [412, { powod: 'NIEAKTUALNE', wersja: 12 }];
    state.tasks = [task(1, 'wolne', { version: 12 })];
    await expect(c.handlers()['inbox.take']!({ id: id(1) })).rejects.toMatchObject({ code: 'NIEAKTUALNE' });
    await vi.waitFor(() => expect(c.current().tasks[0]!.version).toBe(12));
    expect(listReads(ports)).toBe(2);
  });

  it('a refusal that shows the list is out of date (someone took the task) refreshes the list', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    state.cdcAnswer['/take'] = [409, { powod: 'ZAJETE', wlasciciel: 'Ania' }];
    state.tasks = [task(1, 'w_trakcie', { version: 12, ownerSub: 'sub-ania' })];
    await expect(c.handlers()['inbox.take']!({ id: id(1) })).rejects.toMatchObject({ code: 'ZAJETE' });
    await vi.waitFor(() => expect(c.current().tasks[0]!.state).toBe('w_trakcie'));
    expect(listReads(ports)).toBe(2);
  });

  it('two changes of one task run one after the other, not at the same time', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    const h = c.handlers();
    const first = h['task.release']!({ id: id(1), to: 'sub-ania' });
    const second = h['task.release']!({ id: id(1), note: 'Nie mój obszar' });
    await Promise.allSettled([first, second]);
    expect(state.cdcCalls.map((x) => x.path)).toEqual([`/tasks/${id(1)}/release`, `/tasks/${id(1)}/release`]);
  });

  it('release: hand over to a sub, or give up with a reason; checks before sending', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    const h = c.handlers();
    await h['task.release']!({ id: id(1), to: 'sub-ania' });
    await h['task.release']!({ id: id(1), note: '  Nie mój obszar ' });
    expect(state.cdcCalls.map((x) => [x.path, x.body, x.ifMatch])).toEqual([
      [`/tasks/${id(1)}/release`, { to: 'sub-ania' }, '"11"'],
      [`/tasks/${id(1)}/release`, { note: 'Nie mój obszar' }, '"11"'],
    ]);
    await expect(h['task.release']!({ id: id(1), note: ' ' })).rejects.toMatchObject({ code: 'WYMAGA_POWODU', text: 'Podaj powód.' });
    await expect(h['task.release']!({ id: id(1), to: 'a b' })).rejects.toMatchObject({ code: 'ZLY_ADRESAT' });
    expect(state.cdcCalls).toHaveLength(2);
  });

  it('returned task: change candidates (PATCH with the version) and cancel', async () => {
    const returned = task(1, 'wolne', { candidates: ['x'], requester: ME, returned: { note: 'nie', by: 'x', at: '' } });
    const { c, state } = setup({ tasks: [returned] });
    await c.start();
    const h = c.handlers();
    await h['task.setCandidates']!({ id: id(1), candidates: ['sub-ania', 'sub-ania', 'sub-b'] });
    await h['task.cancel']!({ id: id(1) });
    expect(state.cdcCalls.map((x) => [x.method, x.path, x.body, x.ifMatch])).toEqual([
      ['PATCH', `/tasks/${id(1)}`, { candidates: ['sub-ania', 'sub-b'] }, '"11"'],
      ['POST', `/tasks/${id(1)}/state`, { state: 'anulowane' }, '"11"'],
    ]);
    await expect(h['task.setCandidates']!({ id: id(1), candidates: [] })).rejects.toMatchObject({ code: 'ZLY_ADRESAT' });
  });

  it('accept and send back set the state; send back needs a reason', async () => {
    const { c, state } = setup({ tasks: [task(1, 'do_akceptacji', { acceptorSub: ME, ownerSub: 'x' })] });
    await c.start();
    const h = c.handlers();
    await h['task.accept']!({ id: id(1) });
    await h['task.sendBack']!({ id: id(1), reason: 'Brak testów' });
    expect(state.cdcCalls.map((x) => x.body)).toEqual([{ state: 'zrobione' }, { state: 'w_trakcie', note: 'Brak testów' }]);
    await expect(h['task.sendBack']!({ id: id(1), reason: '' })).rejects.toMatchObject({ code: 'WYMAGA_POWODU' });
  });

  it('submit_dialog_sends_result_before_state', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    await c.handlers()['task.submit']!({ id: id(1), result: ' Zrobione: PR #4 ' });
    expect(state.cdcCalls.map((x) => [x.path, x.body])).toEqual([
      [`/tasks/${id(1)}/results`, { text: 'Zrobione: PR #4' }],
      [`/tasks/${id(1)}/state`, { state: 'do_akceptacji' }],
    ]);
  });

  it('submit without a result sends only the state', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    await c.handlers()['task.submit']!({ id: id(1) });
    expect(state.cdcCalls.map((x) => x.path)).toEqual([`/tasks/${id(1)}/state`]);
  });

  it('zly_akceptujacy_opens_person_picker; retry_after_refusal_does_not_resend_result', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    state.cdcAnswer['/state'] = [[400, { powod: 'ZLY_AKCEPTUJACY' }]];
    const b = memoryBus();
    await rpcServer(b('background'), c.handlers(), errorCode, errorDetail);
    const call = await rpcClient(b('main'), 'main');
    const err = await call('task.submit', { id: id(1), result: 'Wynik' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'ZLY_AKCEPTUJACY', detail: komunikat({ kod: 'ZLY_AKCEPTUJACY' }) });
    await call('task.submit', { id: id(1), result: 'Wynik', acceptor: 'sub-ania' });
    expect(state.cdcCalls.map((x) => [x.path.replace(/^.*\//, ''), x.body])).toEqual([
      ['results', { text: 'Wynik' }],
      ['state', { state: 'do_akceptacji' }],
      ['state', { state: 'do_akceptacji', acceptor: 'sub-ania' }],
    ]);
    await expect(c.handlers()['task.submit']!({ id: id(1), acceptor: 'a b' })).rejects.toMatchObject({ code: 'ZLY_AKCEPTUJACY' });
  });

  it('heartwood.setting passes a checked setting to the client and reads the files again; refuses the rest', async () => {
    const { c, ports } = setup({ tasks: [] });
    await c.start();
    const h = c.handlers();
    await h['heartwood.setting']!({ name: 'edit-prompt-delay', mins: 20 });
    expect(ports.heartwood.setting).toHaveBeenCalledWith(ROOT, 'edit-prompt-delay', 20);
    for (const p of [{ name: 'edit-prompt-delay', mins: 61 }, { name: 'lock-release-after', mins: 14 }, { name: 'x', mins: 20 }, { name: 'edit-prompt-delay', mins: 1.5 }, { name: 'edit-prompt-delay', mins: '5' }]) {
      await expect(h['heartwood.setting']!(p)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    vi.mocked(ports.heartwood.setting).mockResolvedValueOnce({ code: 2, stdout: '' });
    await expect(h['heartwood.setting']!({ name: 'lock-release-after', mins: 60 })).rejects.toMatchObject({ code: 'SETTING_FAILED' });
    expect(ports.heartwood.setting).toHaveBeenCalledTimes(2);
  });

  it('a_notification_of_a_finished_task_is_hidden_and_marked_read', async () => {
    const { c, state } = setup({ tasks: [task(1, 'zrobione'), task(2, 'w_trakcie')] });
    state.notes = [note(1, id(1)), note(2, id(2))];
    await c.start();
    expect(c.current()).toMatchObject({ unread: 1, notifications: [note(2, id(2))] });
    expect(state.cdcCalls.filter((x) => x.path === '/notifications/read').map((x) => x.body)).toEqual([{ ids: ['n1'] }]);
  });

  it('opening_task_marks_all_its_notifications_read; reading_notification_keeps_flag', async () => {
    const alarm = task(1, 'wolne', { alarm: { kind: 'nikt_nie_wzial', at: '' } });
    const { c, ports, state } = setup({ tasks: [alarm] });
    state.notes = [note(1, id(1)), note(2), note(3, id(1))];
    await c.start();
    expect(ports.setBadge).toHaveBeenLastCalledWith(3);
    expect(await c.handlers()['task.opened']!({ id: id(1) })).toEqual({ ok: true });
    expect(state.cdcCalls).toEqual([{ method: 'POST', path: '/notifications/read', body: { ids: ['n1', 'n3'] }, ifMatch: undefined }]);
    expect(c.current()).toMatchObject({ unread: 1, notifications: [note(2)] });
    expect(c.current().tasks[0]!.alarm).toEqual({ kind: 'nikt_nie_wzial', at: '' });
    expect(ports.setBadge).toHaveBeenLastCalledWith(1);
    await c.handlers()['task.opened']!({ id: id(1) });
    expect(state.cdcCalls).toHaveLength(1);
  });

  it('opening_task_marks_notification_read when the app is opened on it (link)', async () => {
    const { ports, state } = setup({ tasks: [task(1)], workFolder: '/Users/m' });
    state.notes = [note(1, id(1))];
    const c = controller(ports);
    await c.start();
    await c.focusTask(id(1));
    expect(state.cdcCalls.map((x) => x.body)).toEqual([{ ids: ['n1'] }]);
    expect(ports.showScreen).toHaveBeenLastCalledWith('inbox', id(1));
  });

  it('notifications.read marks only entries of the view', async () => {
    const { c, state } = setup();
    state.notes = [note(1), note(2)];
    await c.start();
    await c.handlers()['notifications.read']!({ ids: ['n2', 'obcy'] });
    expect(state.cdcCalls.map((x) => x.body)).toEqual([{ ids: ['n2'] }]);
  });

  it('notifications.readAll marks every entry of the page and shows the rest after the refresh', async () => {
    const { c, state } = setup();
    state.notes = [note(1), note(2)];
    state.unread = 5;
    await c.start();
    expect(c.current()).toMatchObject({ unread: 5 });
    await c.handlers()['notifications.readAll']!({});
    expect(state.cdcCalls.map((x) => x.body)).toEqual([{ ids: ['n1', 'n2'] }]);
    expect(c.current().notifications).toEqual([]);
  });

  it('saved_state_label_shows_date_and_machine_from_cdc_context_list; no_context_routes_in_cdc_means_no_label_and_no_error', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    const v = await c.start();
    expect(v).toMatchObject({ savedState: {}, tasksNote: null, offline: false });
    state.contexts = [{ zadanie: id(1), slot: 'package', zapisano: new Date(2026, 11, 5, 9, 7).toISOString(), maszyna: 'iMac' }];
    expect((await c.poll()).savedState).toEqual({ [id(1)]: 'Zapisany stan pracy: 5.12 09:07, iMac' });
    expect(c.current().savedWork).toEqual([{ taskId: id(1), at: new Date(2026, 11, 5, 9, 7).toISOString(), when: '5.12 09:07', machine: 'iMac' }]);
  });

  it('tells whether the last autosave try failed', async () => {
    const { ports } = setup({ tasks: [] });
    const failing = controller({ ...ports, readAutosaveStatus: async () => JSON.stringify({ enabled: true, lastError: 'ZA_DUZO' }) });
    expect(await failing.start()).toMatchObject({ autosaveFailed: true });
    const fine = controller({ ...ports, readAutosaveStatus: async () => JSON.stringify({ enabled: true }) });
    expect(await fine.start()).toMatchObject({ autosaveFailed: false });
  });

  it('reads threads and the autosave status from the local ports (errors mean none)', async () => {
    const w = 'local_1fb5034c-8723-4c40-85c5-981eca105464';
    const { ports } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    const c = controller({
      ...ports,
      readThreads: async () => JSON.stringify({ pilot: { [id(1)]: { sesja: w, czas: '2026-12-01T10:00:00Z' } } }),
      readAutosaveStatus: async () => JSON.stringify({ enabled: true }),
    });
    expect(await c.start()).toMatchObject({ threads: { [id(1)]: w }, autosave: 'Stan pracy zapisuje się sam' });
    const broken = controller({ ...ports, readThreads: async () => { throw new Error('no command'); }, readAutosaveStatus: async () => '{' });
    expect(await broken.start()).toMatchObject({ threads: {}, autosave: null });
  });

  it('loads who I am; a single company is chosen automatically', async () => {
    const { c, ports, state } = setup({ tasks: [] });
    state.firmy = [{ firma: 'acme', osoba: 'm.roszkowski', tryb: 'cdc' }];
    await c.start();
    expect(c.current().osoba).toBe('m.roszkowski');
    expect(JSON.parse(ports.store.getItem('cognifly.config')!).company).toBe('acme');
    expect(await c.handlers()['account.get']!({})).toEqual({
      email: 'm@x.pl', osoba: 'm.roszkowski', company: 'acme', companies: [{ firma: 'acme', osoba: 'm.roszkowski', tryb: 'cdc', cdcUrl: CDC, rola: 'member', nazwa: 'acme' }],
      files: [{ firma: 'acme', server: null, folder: ROOT, exists: true }],
    });
  });

  it('account.get tells every company its own local folder (Platforma gives no file server)', async () => {
    const { c, state } = setup({ tasks: [], workFolder: '/Users/m/Praca' });
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
    await c.start();
    expect((await c.handlers()['account.get']!({}) as { files: unknown }).files).toEqual([
      { firma: 'acme', server: null, folder: ROOT, exists: true },
      { firma: 'pilot', server: null, folder: ROOT, exists: true },
    ]);
  });

  it('account.get takes each company\'s folder from the daemon and says when a company has none', async () => {
    const { c, ports, state } = setup({ tasks: [], workFolder: '/Users/m/Praca' });
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'bearly', osoba: 'mr', tryb: 'cdc' }];
    await c.start();
    vi.mocked(ports.heartwood.info).mockImplementation(async (company: string) => (
      company === 'bearly'
        ? { state: 'no_folder' as const, root: '/Users/m/Heartwood/bearly', company }
        : { state: 'running' as const, root: '/Users/m/pilotDawid', company }
    ));
    expect((await c.handlers()['account.get']!({}) as { files: { firma: string; folder: string; exists: boolean }[] }).files.map((r) => [r.firma, r.folder, r.exists]))
      .toEqual([['bearly', '/Users/m/Heartwood/bearly', false], ['pilot', '/Users/m/pilotDawid', true]]);
  });

  it('account.get keeps the guessed folder when the daemon lookup fails', async () => {
    const { c, ports, state } = setup({ tasks: [], workFolder: '/Users/m/Praca' });
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }];
    await c.start();
    vi.mocked(ports.heartwood.info).mockRejectedValue(new Error('NOT_RUNNING'));
    expect((await c.handlers()['account.get']!({}) as { files: unknown }).files).toEqual([{ firma: 'pilot', server: null, folder: '~/Heartwood/pilot', exists: true }]);
  });

  describe('a fresh install knows no company', () => {
    /** Same as `setup`, but nothing is stored: the person never chose a company. */
    const fresh = () => setup({ tasks: [], company: null });

    it('with one company it is chosen quietly: no "you left" notification, no banner', async () => {
      const { c, ports, state } = fresh();
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      const v = await c.start();
      expect(v).toMatchObject({ company: 'acme', chooseCompany: false, blocked: null });
      expect(ports.notify).not.toHaveBeenCalled();
    });

    it('with several companies the person must choose, and no banner blames a company they never had', async () => {
      const { c, ports, state } = fresh();
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }, { firma: 'beta', osoba: 'mb', tryb: 'cdc' }];
      const v = await c.start();
      expect(v).toMatchObject({ company: '', chooseCompany: true, blocked: null, tasks: [] });
      expect(ports.notify).not.toHaveBeenCalled();
      expect(ports.heartwood.info).not.toHaveBeenCalled();
    });

    it('sends no company header before there is one (GET /ja needs none)', async () => {
      const { c, ports, state } = fresh();
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }, { firma: 'beta', osoba: 'mb', tryb: 'cdc' }];
      await c.start();
      const ja = vi.mocked(ports.fetch).mock.calls.find(([u]) => String(u).endsWith('/me'))!;
      expect(ja[1].headers as Record<string, string>).not.toHaveProperty('X-Cognifly-Firma');
    });
  });

  it('switches company only to one the person belongs to', async () => {
    const { c, state, ports } = setup({ tasks: [] });
    state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
    await c.start();
    const h = c.handlers();
    await expect(h['config.setCompany']!({ company: 'obca', yes: true })).rejects.toMatchObject({ code: 'BAD_COMPANY' });
    expect(await h['config.setCompany']!({ company: 'acme', yes: true })).toEqual({ ok: true });
    expect(c.current().osoba).toBe('mr');
    await c.poll();
    expect(cdcReads(ports).at(-1)).toMatch(new RegExp(`^${CDC}/orgs/acme/`));
  });

  it('logout (rpc) clears the vault and the view', async () => {
    const { c, ports } = setup({ tasks: [task(1)] });
    await c.start();
    expect(await c.handlers()['session.logout']!({ yes: true })).toEqual({ ok: true });
    expect(await ports.vault.read()).toBeNull();
    expect(c.current()).toMatchObject({ loggedIn: false, tasks: [], email: null, sub: null, notifications: [] });
  });

  it('logout revokes the refresh token at Cognito and still logs out when that fails', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    await c.handlers()['session.logout']!({ yes: true });
    const revoke = state.cognito.find((b) => (b as { Token?: string }).Token);
    expect(revoke).toEqual({ Token: expect.any(String), ClientId: DEFAULT_CONFIG.clientId });
    const again = setup({ tasks: [task(1)] });
    await again.c.start();
    again.state.offline = true;
    await again.c.handlers()['session.logout']!({ yes: true });
    expect(await again.ports.vault.read()).toBeNull();
    expect(ports).toBeDefined();
  });

  it('a network error surfaces as NetworkError to the login window', async () => {
    const { c, state } = setup({ session: null });
    state.offline = true;
    await expect(c.handlers()['login.sendCode']!({ email: 'm@x.pl' })).rejects.toBeInstanceOf(NetworkError);
  });

  it('an answer arriving after logout is dropped (no old tasks, no seen-set)', async () => {
    const { c, ports, state } = setup({ tasks: [task(1)] });
    await c.start();
    state.tasks = [task(1), task(2)];
    state.notes = [note(1)];
    const poll = c.poll();
    await c.logout();
    await poll;
    expect(c.current()).toMatchObject({ loggedIn: false, tasks: [] });
    expect(ports.store.getItem('cognifly.seen.v2')).toBeNull();
    expect(ports.notify).not.toHaveBeenCalled();
  });

  it('a revoked session clears the notification memory', async () => {
    const { ports } = setup({ tasks: [task(1)] });
    ports.store.setItem('cognifly.seen.v2', JSON.stringify(['n1']));
    const revoked: FetchFn = vi.fn(async (url: string) => json(url.includes('cognito') ? 400 : 401, { __type: 'NotAuthorizedException' }));
    const c = controller({ ...ports, vault: memoryVault(JSON.stringify({ accessToken: 'A', refreshToken: 'R', expiresAt: NOW, email: 'm@x.pl', clientId: DEFAULT_CONFIG.clientId })), fetch: revoked });
    await c.start();
    expect(ports.store.getItem('cognifly.seen.v2')).toBeNull();
  });

  it('a keychain refusal at start opens the login screen instead of failing', async () => {
    const { ports } = setup();
    const c = controller({ ...ports, vault: { read: async () => { throw 'VAULT_ERROR'; }, write: async () => undefined, remove: async () => undefined } });
    expect((await c.start()).loggedIn).toBe(false);
    expect(ports.showScreen).toHaveBeenCalledWith('login');
  });

  it('opens Claude with only the task id and the company folder, or the work folder without the service', async () => {
    const { c, ports, hw } = setup();
    await c.start();
    const h = c.handlers();
    await h['config.setWorkFolder']!({ path: '/Users/m/repo' });
    expect(await h['task.openInClaude']!({ id: id(1) })).toEqual({ ok: true });
    const url = new URL((ports.openUrl as ReturnType<typeof vi.fn>).mock.calls[0]![0] as string);
    expect(url.searchParams.get('q')).toBe(`Pracuj nad zadaniem CogniFly ${id(1)}`);
    expect(url.searchParams.get('folder')).toBe(ROOT);
    hw.state = 'no_service';
    await h['task.openInClaude']!({ id: id(1), newThread: true });
    expect(new URL((ports.openUrl as ReturnType<typeof vi.fn>).mock.calls[1]![0] as string).searchParams.get('folder')).toBe('/Users/m/repo');
  });

  it('reports CLAUDE_NOT_FOUND when the OS cannot open claude://', async () => {
    const { ports } = setup();
    ports.store.setItem('cognifly.config', JSON.stringify({ ...DEFAULT_CONFIG, workFolder: '/Users/m' }));
    const c = controller({ ...ports, openUrl: async () => { throw new Error('no handler'); } });
    await expect(c.handlers()['task.openInClaude']!({ id: id(1) })).rejects.toMatchObject({ code: 'CLAUDE_NOT_FOUND' });
    await expect(c.handlers()['task.openInClaude']!({ id: 'x&q=1' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
  });

  it('folder picker: returns the choice, null on cancel, refuses unsafe paths', async () => {
    const { ports } = setup();
    const c = controller(ports);
    const pick = c.handlers()['config.pickFolder']!;
    expect(await pick({ current: '../zle' })).toEqual({ path: '/Users/m/repo' });
    expect(ports.pickFolder).toHaveBeenCalledWith('');
    const cancelled = controller({ ...ports, pickFolder: async () => null });
    expect(await cancelled.handlers()['config.pickFolder']!({ current: '/Users/m' })).toEqual({ path: null });
    const unsafe = controller({ ...ports, pickFolder: async () => '/Volumes/x/../y' });
    await expect(unsafe.handlers()['config.pickFolder']!({ current: '' })).rejects.toMatchObject({ code: 'BAD_FOLDER' });
  });

  it('work folder is required: setup opens after login, Claude waits', async () => {
    const { c, ports } = setup({ tasks: [] });
    await c.start();
    expect(ports.showScreen).toHaveBeenCalledWith('login');
    const h = c.handlers();
    await expect(h['task.openInClaude']!({ id: id(1) })).rejects.toMatchObject({ code: 'NO_WORK_FOLDER' });
    await expect(h['config.setWorkFolder']!({ path: 'wzgledny' })).rejects.toMatchObject({ code: 'BAD_FOLDER' });
    expect(await h['config.setWorkFolder']!({ path: '/Users/m/repo' })).toEqual({ ok: true });
    expect(c.current().workFolder).toBe('/Users/m/repo');
    expect(JSON.parse(ports.store.getItem('cognifly.config')!).workFolder).toBe('/Users/m/repo');
    await h['task.openInClaude']!({ id: id(1) });
    expect(ports.openUrl).toHaveBeenCalledTimes(1);
  });

  it('logged in with a folder: no setup screen at start', async () => {
    const { ports } = setup({ tasks: [] });
    ports.store.setItem('cognifly.config', JSON.stringify({ ...DEFAULT_CONFIG, workFolder: '/Users/m' }));
    await controller(ports).start();
    expect(ports.showScreen).not.toHaveBeenCalled();
  });

  it('focusTask: fetches the inbox, then shows it with the task highlighted', async () => {
    const { ports } = setup({ tasks: [task(1, 'zrobione')] });
    ports.store.setItem('cognifly.config', JSON.stringify({ ...DEFAULT_CONFIG, workFolder: '/Users/m' }));
    const c = controller(ports);
    await c.start();
    await c.focusTask(id(1));
    expect(c.current().tasks[0]!.state).toBe('zrobione');
    expect(ports.showScreen).toHaveBeenLastCalledWith('inbox', id(1));
  });

  it('focusTask before setup shows the setup instead', async () => {
    const { c, ports } = setup({ session: null });
    await c.start();
    await c.focusTask(id(1));
    expect(ports.showScreen).toHaveBeenLastCalledWith('login');
  });

  it('people.list returns the company people with their sub', async () => {
    const { c } = setup({ tasks: [] });
    await c.start();
    expect(await c.handlers()['people.list']!({})).toEqual({ people: [{ osoba: 'ania', sub: 'sub-ania' }, { osoba: 'michal', sub: ME }] });
  });

  it('people.allowed narrows by acceptors and by space members, and falls back to null', async () => {
    const { c, state } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME, spaceId: 'sp1' }), task(2, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    const allowed = c.handlers()['people.allowed']!;
    state.cdcAnswer['/acceptors'] = [200, ['sub-ania']];
    expect(await allowed({ id: id(1), purpose: 'acceptors' })).toEqual({ subs: ['sub-ania'] });
    state.cdcAnswer['/members'] = [200, [{ sub: ME, role: 'member' }, { sub: 'sub-ania', role: 'member' }]];
    expect(await allowed({ id: id(1), purpose: 'candidates' })).toEqual({ subs: [ME, 'sub-ania'] });
    expect(await allowed({ id: id(2), purpose: 'candidates' })).toEqual({ subs: null }); // no space: no narrowing
    state.cdcAnswer['/acceptors'] = [403, { code: 'FORBIDDEN' }];
    expect(await allowed({ id: id(1), purpose: 'acceptors' })).toEqual({ subs: null });
    state.cdcAnswer['/members'] = [200, []];
    expect(await allowed({ id: id(1), purpose: 'candidates' })).toEqual({ subs: null }); // an empty list narrows nothing
    expect(await allowed({ id: id(9), purpose: 'acceptors' })).toEqual({ subs: null });
  });

  it('openInClaude puts a cleaned session title in a new-session link only', async () => {
    const { c, ports } = setup({ workFolder: '/Users/m/repo', tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    await c.start();
    const h = c.handlers();
    await h['task.openInClaude']!({ id: id(1), newThread: true, title: 'Mój  tytuł\n<b>' });
    const url = new URL(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]);
    expect(url.searchParams.get('q')).toBe(`Pracuj nad zadaniem CogniFly ${id(1)}. Nazwij tę sesję: „Mój tytuł b”.`);
    await expect(h['task.openInClaude']!({ id: id(1), title: 5 })).rejects.toMatchObject({ code: 'BAD_TITLE' });
  });

  it('openInClaude returns to the local thread unless a new one is asked for', async () => {
    const w = 'local_1fb5034c-8723-4c40-85c5-981eca105464';
    const { ports } = setup({ tasks: [task(1, 'w_trakcie', { ownerSub: ME }), task(2, 'w_trakcie', { ownerSub: ME })] });
    ports.store.setItem('cognifly.config', JSON.stringify({ ...DEFAULT_CONFIG, workFolder: '/Users/m' }));
    const c = controller({ ...ports, readThreads: async () => JSON.stringify({ pilot: { [id(1)]: { sesja: w }, [id(2)]: { sesja: 'zly' } } }) });
    await c.start();
    const h = c.handlers();
    const opened = () => (ports.openUrl as ReturnType<typeof vi.fn>).mock.calls.map(([u]) => String(u));
    await h['task.openInClaude']!({ id: id(1) });
    await h['task.openInClaude']!({ id: id(1), newThread: true });
    await h['task.openInClaude']!({ id: id(2) });
    expect(opened()[0]).toBe(`claude://code/continue?session=${w}`);
    expect(opened()[1]).toMatch(/^claude:\/\/code\/new\?/);
    expect(opened()[2]).toMatch(/^claude:\/\/code\/new\?/);
  });

  describe('files (Heartwood)', () => {
    const lockId = id(7);

    it('after login asks the service for the company folder; the app starts and stops nothing', async () => {
      const { c, ports, hw } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)] });
      const v = await c.start();
      expect(ports.heartwood.info).toHaveBeenCalledWith('pilot');
      expect(Object.keys(ports.heartwood).sort()).toEqual(['call', 'forgetMemory', 'info', 'itemText', 'pickFiles', 'readItemSource', 'release', 'setting', 'skills', 'writeItemSource']);
      expect(v.files.info).toEqual({ state: 'running', root: ROOT, company: 'pilot' });
      expect(hw.callFolders[0]).toBe(ROOT);
    });

    it.each(['no_service', 'not_served', 'not_installed', 'no_folder'] as const)('%s: the inbox works, no status is read and no daemon call is made', async (state) => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)] });
      hw.state = state;
      const v = await c.start();
      expect(v.tasks).toHaveLength(1);
      expect(v.files.info.state).toBe(state);
      expect(v.files.status).toBeNull();
      expect(hw.calls).toEqual([]);
    });

    it('the state is read again at each poll, so a service installed meanwhile is noticed', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      hw.state = 'no_service';
      await c.start();
      hw.state = 'running';
      const v = await c.poll();
      expect(v.files.info.state).toBe('running');
      expect(v.files.status?.connected).toBe(true);
    });

    it('files need no work folder: the folder is the one of heartwood init', async () => {
      const { c, ports } = setup({ tasks: [] });
      const v = await c.start();
      expect(ports.heartwood.info).toHaveBeenCalledWith('pilot');
      expect(v.files.info.state).toBe('running');
    });

    it('files.revealRoot opens the folder of the active company in Finder', async () => {
      const { c, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      expect(await c.handlers()['files.revealRoot']!({})).toEqual({ ok: true });
      expect(ports.revealFolder).toHaveBeenCalledWith(ROOT);
    });

    it('files.revealRoot before a folder is known says so and opens nothing', async () => {
      const { c, ports } = setup({ tasks: [] });
      vi.mocked(ports.heartwood.info).mockRejectedValue('BAD_REQUEST');
      await c.start();
      await expect(c.handlers()['files.revealRoot']!({})).rejects.toMatchObject({ code: 'NO_ROOT' });
      expect(ports.revealFolder).not.toHaveBeenCalled();
    });

    it('files.revealRoot reports a refusal of the OS as OPEN_FAILED', async () => {
      const { c, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      vi.mocked(ports.revealFolder).mockRejectedValueOnce(new Error('no such folder'));
      await expect(c.handlers()['files.revealRoot']!({})).rejects.toMatchObject({ code: 'OPEN_FAILED' });
    });

    it('a work folder change does not touch the files: their folder comes from heartwood init', async () => {
      const { c, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      await c.handlers()['config.setWorkFolder']!({ path: '/Users/m/inne' });
      expect(c.current().files.status).not.toBeNull();
      await c.poll();
      expect(ports.heartwood.info).toHaveBeenLastCalledWith('pilot');
    });

    it('running daemon: status is read at each poll and counted', async () => {
      const { c } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      const v = await c.start();
      expect(v.files.status?.connected).toBe(true);
      expect(v.files.counts).toEqual({ conflicts: 2, unsent: 7 });
      expect(await c.handlers()['files.get']!({})).toEqual(v.files);
    });

    it('a company change asks about the folder of the new company and shows no old status meanwhile', async () => {
      const { c, state, ports, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      await c.start();
      expect(c.current().files.counts.conflicts).toBe(2);
      hw.state = 'no_folder';
      await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
      expect(c.current().files).toMatchObject({ status: null, counts: { conflicts: 0, unsent: 0 } });
      await c.poll();
      expect(ports.heartwood.info).toHaveBeenLastCalledWith('acme');
      expect(c.current().files.info).toMatchObject({ state: 'no_folder', company: 'acme' });
    });

    it('lock refuses paths outside root without calling the daemon', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.calls = [];
      hw.picked = [`${ROOT}/w1/a.docx`, '/Users/m/Desktop/x.docx'];
      await expect(c.handlers()['task.lockFiles']!({ id: lockId })).rejects.toMatchObject({ code: 'OUTSIDE' });
      expect(hw.calls).toEqual([]);
    });

    it('lockFiles locks the picked files per space with the work id and keeps no memory', async () => {
      const { c, hw, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      const picked = [`${ROOT}/w1/a.docx`, `${ROOT}/w2/b.xlsx`];
      hw.picked = picked;
      expect(await c.handlers()['task.lockFiles']!({ id: lockId })).toEqual({ paths: picked });
      expect(daemonCalls(hw)).toEqual([
        { cmd: 'lock', workId: `cdc:${lockId}`, paths: [picked[0]] },
        { cmd: 'lock', workId: `cdc:${lockId}`, paths: [picked[1]] },
      ]);
      expect(ports.store.getItem('cognifly.heartwood.locks')).toBeNull();
    });

    it('lockFiles and releaseFiles send at most 98 paths per request', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.picked = Array.from({ length: 150 }, (_, i) => `${ROOT}/w1/f${i}.docx`);
      await c.handlers()['task.lockFiles']!({ id: lockId });
      expect(daemonCalls(hw).filter((r) => r.cmd === 'lock').map((r) => (r.paths as string[]).length)).toEqual([98, 52]);
      hw.calls = [];
      const locks = Array.from({ length: 150 }, (_, i) => ({ ...LOCK_W1, path: `f${i}.docx` }));
      hw.reply = (req) => {
        if (req.cmd === 'work-files') return { ...workFiles([]), locks };
        if (req.cmd === 'release') return { ok: true, space: req.space, paths: req.paths };
        return STATUS_REPLY;
      };
      await c.handlers()['task.releaseFiles']!({ id: lockId });
      expect(daemonCalls(hw).filter((r) => r.cmd === 'release').map((r) => (r.paths as string[]).length)).toEqual([98, 52]);
    });

    it('a cancelled picker locks nothing; a bad task id is refused', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.calls = [];
      expect(await c.handlers()['task.lockFiles']!({ id: lockId })).toEqual({ paths: [] });
      await expect(c.handlers()['task.lockFiles']!({ id: 'x' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
      expect(hw.calls).toEqual([]);
    });

    it('a daemon refusal surfaces as its code', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.picked = [`${ROOT}/w1/a.docx`];
      hw.reply = () => ({ ok: false, code: 'LOCKED', message: 'Plik blokuje Ania.' });
      await expect(c.handlers()['task.lockFiles']!({ id: lockId })).rejects.toMatchObject({ code: 'LOCKED' });
    });

    it('task.files calls work-files with the work id, merges version pages and returns me', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [], session: sessionOf('u-me') });
      await c.start();
      hw.reply = (req) => {
        if (req.cmd !== 'work-files') return STATUS_REPLY;
        if (req.cursor === undefined) return workFiles([version(3)], 'p2');
        return workFiles([version(2), { bad: true }]);
      };
      const r = await c.handlers()['task.files']!({ id: lockId });
      expect(daemonCalls(hw)).toEqual([
        { cmd: 'work-files', workId: `cdc:${lockId}` },
        { cmd: 'work-files', workId: `cdc:${lockId}`, cursor: 'p2' },
      ]);
      expect(r).toEqual({
        id: lockId,
        me: 'u-me',
        files: { writer: 'u-me', closed: false, locks: [LOCK_W1], hiddenLocks: 1, versions: [version(3), version(2)] },
      });
    });

    it('task.files stops after 20 pages and keeps the cursor; a bad reply is BAD_RESPONSE', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.reply = (req) => (req.cmd === 'work-files' ? workFiles([version(1)], 'more') : STATUS_REPLY);
      const r = await c.handlers()['task.files']!({ id: lockId }) as { files: { versions: unknown[]; cursor?: string }; me: unknown };
      expect(daemonCalls(hw)).toHaveLength(20);
      expect(r.files.versions).toHaveLength(20);
      expect(r.files.cursor).toBe('more');
      expect(r.me).toBeNull();
      hw.reply = (req) => (req.cmd === 'work-files' ? { ok: true, writer: 5 } : STATUS_REPLY);
      await expect(c.handlers()['task.files']!({ id: lockId })).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
      await expect(c.handlers()['task.files']!({ id: 'zad_x' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
    });

    it('releaseFiles without a path releases every visible lock, one call per space', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      const locks = [LOCK_W1, { ...LOCK_W1, path: 'Oferty', folder: true }, { ...LOCK_W1, space: 'ws:w2', path: 'b.xlsx' }];
      hw.reply = (req) => {
        if (req.cmd === 'work-files') return { ...workFiles([]), locks };
        if (req.cmd === 'release') return { ok: true, space: req.space, paths: req.paths };
        return STATUS_REPLY;
      };
      expect(await c.handlers()['task.releaseFiles']!({ id: lockId })).toEqual({ paths: ['a.docx', 'Oferty', 'b.xlsx'] });
      expect(daemonCalls(hw).filter((r) => r.cmd === 'release')).toEqual([
        { cmd: 'release', space: 'ws:w1', paths: ['a.docx', 'Oferty'] },
        { cmd: 'release', space: 'ws:w2', paths: ['b.xlsx'] },
      ]);
    });

    it('releaseFiles with space and path releases one lock; a bad path is refused first', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.calls = [];
      const h = c.handlers();
      expect(await h['task.releaseFiles']!({ id: lockId, space: 'ws:w1', path: 'Oferty/a.docx' })).toEqual({ paths: ['Oferty/a.docx'] });
      expect(daemonCalls(hw)).toEqual([{ cmd: 'release', space: 'ws:w1', paths: ['Oferty/a.docx'] }]);
      hw.calls = [];
      for (const path of ['../a', '/abs', 'a//b', 'a/', '', 'a\u0007b']) {
        await expect(h['task.releaseFiles']!({ id: lockId, space: 'ws:w1', path })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }
      await expect(h['task.releaseFiles']!({ id: lockId, space: '', path: 'a' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(hw.calls).toEqual([]);
    });

    it('files.tree passes space and folder and returns the parsed level', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      const entry = { path: 'Oferty/a.docx', localPath: null, folder: false, state: 'free' };
      hw.reply = (req) => (req.cmd === 'files' ? { ok: true, space: 'ws:w1', folder: 'Oferty', selected: false, entries: [entry, 7] } : STATUS_REPLY);
      const h = c.handlers();
      expect(await h['files.tree']!({ space: 'ws:w1', folder: 'Oferty' })).toEqual({ space: 'ws:w1', folder: 'Oferty', selected: false, entries: [entry] });
      await h['files.tree']!({ space: 'ws:w1' });
      expect(daemonCalls(hw)).toEqual([{ cmd: 'files', space: 'ws:w1', folder: 'Oferty' }, { cmd: 'files', space: 'ws:w1' }]);
      hw.calls = [];
      await expect(h['files.tree']!({ space: 'ws:w1', folder: '../x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.tree']!({ space: 'x'.repeat(201) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(daemonCalls(hw)).toEqual([]);
      hw.reply = () => ({ ok: true, space: 'ws:w1' });
      await expect(h['files.tree']!({ space: 'ws:w1' })).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    });

    it('files.lockFor checks the task id and path before locking with space and work id', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.calls = [];
      const h = c.handlers();
      await expect(h['files.lockFor']!({ taskId: 'x', space: 'ws:w1', path: 'a.docx' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
      await expect(h['files.lockFor']!({ taskId: lockId, space: 'ws:w1', path: '../a.docx' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.lockFor']!({ taskId: lockId, space: 'ws:w1', path: 'a/../b' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(daemonCalls(hw)).toEqual([]);
      expect(await h['files.lockFor']!({ taskId: lockId, space: 'ws:w1', path: 'Oferty/a.docx' })).toEqual({ ok: true });
      expect(await h['files.lockFor']!({ taskId: lockId, space: 'ws:w1', path: 'Oferty', folder: true })).toEqual({ ok: true });
      expect(daemonCalls(hw)).toEqual([
        { cmd: 'lock', space: 'ws:w1', workId: `cdc:${lockId}`, paths: ['Oferty/a.docx'] },
        { cmd: 'lock', space: 'ws:w1', workId: `cdc:${lockId}`, paths: ['Oferty'], folder: true },
      ]);
    });

    it('request release, history and download work with a space path', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.reply = (req) => {
        if (req.cmd === 'history') return { ok: true, versions: [] };
        if (req.cmd === 'download') return { ok: true, copy: '/Users/m/Downloads/a.docx' };
        return { ok: true };
      };
      hw.calls = [];
      const h = c.handlers();
      expect(await h['files.requestRelease']!({ space: 'ws:w1', path: 'a.docx' })).toEqual({ ok: true });
      expect(await h['files.history']!({ space: 'ws:w1', path: 'Oferty/' })).toEqual({ versions: [], path: 'Oferty/' });
      expect(await h['files.history']!({ space: 'ws:w1', path: '' })).toEqual({ versions: [], path: '' });
      expect(await h['files.download']!({ space: 'ws:w1', path: 'a.docx', version: 2 })).toEqual({ copy: '/Users/m/Downloads/a.docx' });
      expect(daemonCalls(hw)).toEqual([
        { cmd: 'request-release', space: 'ws:w1', path: 'a.docx' },
        { cmd: 'history', space: 'ws:w1', path: 'Oferty/' },
        { cmd: 'history', space: 'ws:w1', path: '' },
        { cmd: 'download', space: 'ws:w1', path: 'a.docx', version: 2 },
      ]);
      hw.calls = [];
      await expect(h['files.requestRelease']!({ space: 'ws:w1', path: 'a/' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.download']!({ space: 'ws:w1', path: 'a/', version: 2 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.history']!({ space: 'ws:w1', path: '../' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.history']!({ space: 'ws:w1', path: `${ROOT}/w1/a.docx` })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(daemonCalls(hw)).toEqual([]);
    });

    it('a transport failure (string code from invoke) surfaces as its code', async () => {
      const { c, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      (ports.heartwood.call as ReturnType<typeof vi.fn>).mockRejectedValueOnce('NOT_RUNNING');
      await expect(c.handlers()['files.history']!({ path: `${ROOT}/w1/a.docx` })).rejects.toMatchObject({ code: 'NOT_RUNNING' });
    });

    it('history, download and restore pass checked params to the daemon', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      const path = `${ROOT}/w1/a.docx`;
      const version = { seq: 3, versionId: 'v3', sha256: 'ab', size: 1, author: 'ania', at: '2026-11-19T10:00:00Z', kind: 'put' };
      hw.reply = (req) => {
        if (req.cmd === 'history') return { ok: true, space: 'ws:w1', path: 'a.docx', versions: [version] };
        if (req.cmd === 'download') return { ok: true, copy: `${ROOT}/w1/a (v3).docx` };
        return { ok: true };
      };
      const h = c.handlers();
      expect(await h['files.history']!({ path })).toEqual({ versions: [version], path });
      expect(await h['files.download']!({ path, version: 3 })).toEqual({ copy: `${ROOT}/w1/a (v3).docx` });
      expect(await h['files.restore']!({ path, version: 3 })).toEqual({ ok: true });
      expect(hw.calls).toContainEqual({ cmd: 'restore', path, version: 3 });
      await expect(h['files.download']!({ path, version: -1 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.history']!({ path: '/etc/passwd' })).rejects.toMatchObject({ code: 'OUTSIDE' });
    });

    it('select and unselect pass space, topics and confirmation', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      const h = c.handlers();
      expect(await h['files.select']!({ space: 'w1', topics: ['umowy'] })).toEqual({ ok: true });
      expect(await h['files.unselect']!({ space: 'w1', yes: true })).toEqual({ ok: true });
      expect(hw.calls).toContainEqual({ cmd: 'select', space: 'w1', topics: ['umowy'] });
      expect(hw.calls).toContainEqual({ cmd: 'unselect', space: 'w1', yes: true });
      await expect(h['files.select']!({ space: '' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('pickPath returns a picked file under root, null on cancel', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      expect(await c.handlers()['files.pickPath']!({})).toEqual({ path: null });
      hw.picked = [`${ROOT}/w1/a.docx`];
      expect(await c.handlers()['files.pickPath']!({})).toEqual({ path: `${ROOT}/w1/a.docx` });
    });

    it('a daemon refusal reaches the window with its code and Polish text', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.picked = [`${ROOT}/w1/a.docx`];
      hw.reply = () => ({ ok: false, code: 'LOCKED', message: 'Plik blokuje Ania.' });
      const b = memoryBus();
      await rpcServer(b('background'), c.handlers(), errorCode, errorDetail);
      const call = await rpcClient(b('main'), 'main');
      const err = await call('task.lockFiles', { id: lockId }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RpcError);
      expect(err).toMatchObject({ code: 'LOCKED', detail: 'Plik blokuje Ania.' });
      expect(await call('task.lockFiles', { id: 'x' }).catch((e: unknown) => e)).toMatchObject({ code: 'BAD_TASK_ID', detail: undefined });
    });

    it('logout while the daemon answers: the late answer is dropped and the next login reads files again', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      let open!: () => void;
      hw.callGate = new Promise((r) => { open = r; });
      const starting = c.start();
      await vi.waitFor(() => expect(hw.calls.length).toBe(1));
      await c.logout();
      open();
      await starting;
      expect(c.current().files.status).toBeNull();
      const h = c.handlers();
      await h['login.sendCode']!({ email: 'm@x.pl' });
      await h['login.confirm']!({ code: '123456' });
      await c.poll();
      expect(c.current().files.counts).toEqual({ conflicts: 2, unsent: 7 });
    });

    it('files.send hands every waiting change to the daemon, space by space, and keeps the locks', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      const unsent = [{ space: 'ws:a', path: 'x.xlsx', op: 'put' }, { space: 'ws:b', path: 'y.docx', op: 'put' }, { space: 'ws:a', path: 'Dir/z.docx', op: 'put' }];
      hw.reply = (req) => (req.cmd === 'status' ? { ...STATUS_REPLY, unsent } : { ok: true });
      await c.start();
      const sent: unknown[] = [];
      const before = hw.reply;
      hw.reply = (req) => { if (req.cmd === 'send') sent.push(req); return before(req); };
      expect(await c.handlers()['files.send']!({})).toEqual({ sent: 3 });
      expect(sent).toEqual([
        { cmd: 'send', space: 'ws:a', paths: ['x.xlsx', 'Dir/z.docx'], keepLock: true },
        { cmd: 'send', space: 'ws:b', paths: ['y.docx'], keepLock: true },
      ]);
    });

    it('files.revert throws away one file only and refuses folders and bad paths', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      const sent: unknown[] = [];
      hw.reply = (req) => { if (req.cmd === 'revert') sent.push(req); return req.cmd === 'status' ? STATUS_REPLY : { ok: true }; };
      await c.start();
      expect(await c.handlers()['files.revert']!({ space: 'ws:a', path: 'Dir/x.xlsx' })).toEqual({ ok: true });
      expect(sent).toEqual([{ cmd: 'revert', space: 'ws:a', paths: ['Dir/x.xlsx'] }]);
      for (const bad of [{ space: 'ws:a', path: '' }, { space: 'ws:a', path: 'Dir/' }, { space: 'ws:a', path: '../x' }, { space: 'ws:a' }, {}]) {
        await expect(c.handlers()['files.revert']!(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }
      expect(sent).toHaveLength(1);
    });

    it('files.send sends one file when asked and refuses a bad path', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      const sent: unknown[] = [];
      hw.reply = (req) => { if (req.cmd === 'send') sent.push(req); return req.cmd === 'status' ? STATUS_REPLY : { ok: true }; };
      await c.start();
      expect(await c.handlers()['files.send']!({ space: 'ws:a', path: 'x.xlsx' })).toEqual({ sent: 1 });
      expect(sent).toEqual([{ cmd: 'send', space: 'ws:a', paths: ['x.xlsx'], keepLock: true }]);
      await expect(c.handlers()['files.send']!({ space: 'ws:a', path: '../x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(c.handlers()['files.send']!({ space: 'ws:a' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('task.history reads events and results, newest first, and names a part CDC refused', async () => {
      const { c, state } = setup({ tasks: [task(1, 'w_trakcie')] });
      state.cdcAnswer['/events'] = [200, [{ kind: 'created', at: '2026-12-01T10:00:00Z', actor: 'system:connector-mail' }, { kind: 'state_changed', at: '2026-12-02T10:00:00Z', actor: ME, data: { from: 'wolne', to: 'w_trakcie' } }]];
      state.cdcAnswer['/results'] = [500, { code: 'BLAD' }];
      await c.start();
      const r = await c.handlers()['task.history']!({ id: 'zad_0123456789ab' }) as { id: string; history: { events: { text: string }[]; results: unknown[]; missing: string[] } };
      expect(r.history.events.map((e) => e.text)).toEqual(['Stan: Do wzięcia → W trakcie', 'Zadanie utworzone']);
      expect(r.history.results).toEqual([]);
      expect(r.history.missing).toEqual(['wyniki']);
      await expect(c.handlers()['task.history']!({ id: 'zle' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
    });

    it('files.reveal opens the local folder of a selected space under the root', async () => {
      const { c, hw, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      const spaces = [{ space: 'ws:w1', folder: `${ROOT}/w1`, lastSeq: 1, serverSeq: 1, unsent: 0 }];
      hw.reply = (req) => (req.cmd === 'status' ? { ...STATUS_REPLY, spaces } : { ok: true });
      await c.start();
      const h = c.handlers();
      expect(await h['files.reveal']!({ space: 'ws:w1', folder: '' })).toEqual({ ok: true });
      await h['files.reveal']!({ space: 'ws:w1', folder: 'Oferty/2026/' });
      expect(ports.revealFolder).toHaveBeenNthCalledWith(1, `${ROOT}/w1`);
      expect(ports.revealFolder).toHaveBeenNthCalledWith(2, `${ROOT}/w1/Oferty/2026`);
      await h['files.reveal']!({ space: 'ws:w1', folder: 'Narzedzia/Evil.app' });
      expect(ports.revealFolder).toHaveBeenLastCalledWith(`${ROOT}/w1/Narzedzia/Evil.app`);
      expect(ports.openUrl).not.toHaveBeenCalled();
    });

    it('files.reveal refuses bad folders, unselected spaces and paths outside the root', async () => {
      const { c, hw, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      const spaces = [{ space: 'ws:w1', folder: `${ROOT}/w1`, lastSeq: 1, serverSeq: 1, unsent: 0 }, { space: 'ws:x', folder: '/tmp/x', lastSeq: 1, serverSeq: 1, unsent: 0 }];
      hw.reply = (req) => (req.cmd === 'status' ? { ...STATUS_REPLY, spaces } : { ok: true });
      await c.start();
      const h = c.handlers();
      await expect(h['files.reveal']!({ space: 'ws:w1', folder: '../x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.reveal']!({ space: 'ws:w1', folder: 7 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(h['files.reveal']!({ space: 'ws:w2', folder: '' })).rejects.toMatchObject({ code: 'NOT_LOCAL' });
      await expect(h['files.reveal']!({ space: 'ws:x', folder: '' })).rejects.toMatchObject({ code: 'OUTSIDE' });
      expect(ports.revealFolder).not.toHaveBeenCalled();
      vi.mocked(ports.revealFolder).mockRejectedValueOnce('Not allowed to open path');
      await expect(h['files.reveal']!({ space: 'ws:w1', folder: '' })).rejects.toMatchObject({ code: 'OPEN_FAILED' });
    });

    it('files.reveal passes on the daemon error instead of NOT_LOCAL', async () => {
      const { c, ports } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      (ports.heartwood.call as ReturnType<typeof vi.fn>).mockRejectedValueOnce('TIMEOUT');
      await expect(c.handlers()['files.reveal']!({ space: 'ws:w1', folder: '' })).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(ports.revealFolder).not.toHaveBeenCalled();
    });

    describe('adopt, resolve and conflict copies', () => {
      const W1 = `${ROOT}/w1`;
      const SPACES = [{ space: 'ws:w1', folder: W1, lastSeq: 1, serverSeq: 1, unsent: 0 }, { space: 'user:u-me', folder: `${ROOT}/Prywatne`, lastSeq: 1, serverSeq: 1, unsent: 0 }];
      const mine = task(7, 'w_trakcie', { ownerSub: ME, title: 'Oferta: Acme/2026' });
      const notMine = task(8, 'w_trakcie', { ownerSub: 'sub-ania' });
      const dir = (path: string) => ({ path, localPath: null, folder: true, state: 'free', lockFolder: false });

      /**
       * Controller with a selected space, two tasks and a daemon that
       * answers `files` with `zadania` and `adopt` like the contract.
       */
      async function adoptSetup(zadania: unknown = { ok: true, space: 'ws:w1', folder: 'Zadania', selected: true, entries: [] }) {
        const t = setup({ workFolder: '/Users/m/repo', tasks: [mine, notMine] });
        t.hw.reply = (req) => {
          if (req.cmd === 'status') return { ...STATUS_REPLY, spaces: SPACES, conflicts: [DAEMON_CONFLICT] };
          if (req.cmd === 'files') return zadania as HwReply;
          if (req.cmd === 'adopt') {
            const folder = `Zadania/${String(req.taskFolder)}`;
            return { ok: true, space: 'ws:w1', folder, moved: (req.paths as string[]).map((from) => ({ from, to: `${W1}/${folder}/x` })) };
          }
          return { ok: true };
        };
        await t.c.start();
        return t;
      }

      it('adopt requires an explicit task', async () => {
        const { c, hw } = await adoptSetup();
        const h = c.handlers();
        const paths = [`${W1}/luzem.txt`];
        await expect(h['files.adopt']!({ paths })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
        await expect(h['files.adopt']!({ paths, taskId: '' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
        await expect(h['files.adopt']!({ paths, taskId: notMine.id })).rejects.toMatchObject({ code: 'TASK_NOT_LOCKABLE' });
        await expect(h['files.adopt']!({ paths, taskId: id(99) })).rejects.toMatchObject({ code: 'TASK_NOT_LOCKABLE' });
        expect(daemonCalls(hw)).toEqual([]);
      });

      it('adopt makes a new task folder from the description', async () => {
        const { c, hw } = await adoptSetup();
        const paths = [`${W1}/luzem.txt`, `${W1}/Oferty/nowy.docx`];
        const r = await c.handlers()['files.adopt']!({ paths, taskId: mine.id });
        const taskFolder = `Oferta Acme-2026 (${mine.id})`;
        expect(daemonCalls(hw)).toEqual([
          { cmd: 'files', space: 'ws:w1', folder: 'Zadania' },
          { cmd: 'adopt', paths, workId: `cdc:${mine.id}`, taskFolder },
        ]);
        expect(r).toEqual({ folder: `Zadania/${taskFolder}`, moved: paths.map((from) => ({ from, to: `${W1}/Zadania/${taskFolder}/x` })) });
      });

      it('adopt finds the space of a folder written with a trailing slash', async () => {
        const { c, hw } = await adoptSetup();
        const base = hw.reply;
        hw.reply = (req) => (req.cmd === 'status' ? { ...STATUS_REPLY, spaces: [{ ...SPACES[0], folder: `${W1}/` }] } : base(req));
        await c.handlers()['files.adopt']!({ paths: [`${W1}/luzem.txt`], taskId: mine.id });
        expect(daemonCalls(hw)[0]).toEqual({ cmd: 'files', space: 'ws:w1', folder: 'Zadania' });
      });

      it('adopt reuses the existing folder of the task', async () => {
        const entries = [dir('Zadania/Inna (zad_000000000001)'), dir(`Zadania/Stara nazwa (${mine.id})`)];
        const { c, hw } = await adoptSetup({ ok: true, space: 'ws:w1', folder: 'Zadania', selected: true, entries });
        await c.handlers()['files.adopt']!({ paths: [`${W1}/luzem.txt`], taskId: mine.id });
        expect(daemonCalls(hw)[1]).toMatchObject({ cmd: 'adopt', taskFolder: `Stara nazwa (${mine.id})` });
      });

      it('adopt without a Zadania topic yet uses the new name', async () => {
        const { c, hw } = await adoptSetup({ ok: false, code: 'NOT_FOUND', message: 'Nie ma tematu.' });
        await c.handlers()['files.adopt']!({ paths: [`${W1}/luzem.txt`], taskId: mine.id });
        expect(daemonCalls(hw)[1]).toMatchObject({ cmd: 'adopt', taskFolder: `Oferta Acme-2026 (${mine.id})` });
      });

      it('adopt refuses bad paths before any daemon call', async () => {
        const { c, hw } = await adoptSetup();
        const h = c.handlers();
        const taskId = mine.id;
        await expect(h['files.adopt']!({ paths: [], taskId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.adopt']!({ paths: 'x', taskId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.adopt']!({ paths: ['/etc/passwd'], taskId })).rejects.toMatchObject({ code: 'OUTSIDE' });
        await expect(h['files.adopt']!({ paths: [`${W1}/../x`], taskId })).rejects.toMatchObject({ code: 'OUTSIDE' });
        await expect(h['files.adopt']!({ paths: [`${W1}/a`, `${ROOT}/w2/b`], taskId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.adopt']!({ paths: [`${ROOT}/Prywatne/a`], taskId })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.adopt']!({ paths: [`${ROOT}/w9/a`], taskId })).rejects.toMatchObject({ code: 'NOT_LOCAL' });
        expect(daemonCalls(hw)).toEqual([]);
      });

      it('adopt passes the daemon refusal with its Polish text', async () => {
        const { c, hw } = await adoptSetup();
        const base = hw.reply;
        hw.reply = (req) => (req.cmd === 'adopt' ? { ok: false, code: 'LOCKED', message: 'Folder zadania blokuje Ania.' } : base(req));
        const b = memoryBus();
        await rpcServer(b('background'), c.handlers(), errorCode, errorDetail);
        const call = await rpcClient(b('main'), 'main');
        const err = await call('files.adopt', { paths: [`${W1}/luzem.txt`], taskId: mine.id }).catch((e: unknown) => e);
        expect(err).toMatchObject({ code: 'LOCKED', detail: 'Folder zadania blokuje Ania.' });
      });

      it('resolve clears a whole file or one copy', async () => {
        const { c, hw } = await adoptSetup();
        const h = c.handlers();
        expect(await h['files.resolve']!({ space: 'ws:w1', path: 'b.docx' })).toEqual({ ok: true });
        const copyPath = COPY_A;
        await h['files.resolve']!({ copyPath });
        expect(daemonCalls(hw)).toEqual([{ cmd: 'resolve', space: 'ws:w1', path: 'b.docx' }, { cmd: 'resolve', copyPath }]);
      });

      it('resolve takes exactly one target', async () => {
        const { c, hw } = await adoptSetup();
        const h = c.handlers();
        const copyPath = `${W1}/Kopie konfliktów/b.docx`;
        await expect(h['files.resolve']!({})).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.resolve']!({ copyPath, space: 'ws:w1', path: 'b.docx' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.resolve']!({ space: 'ws:w1', path: '../b' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        await expect(h['files.resolve']!({ copyPath: '/tmp/Kopie konfliktów/b.docx' })).rejects.toMatchObject({ code: 'OUTSIDE' });
        expect(daemonCalls(hw)).toEqual([]);
      });

      it('a copy the daemon did not report is refused even when its name looks like a conflict copy', async () => {
        const { c, ports, hw } = await adoptSetup();
        const h = c.handlers();
        const forged = `${W1}/Kopie konfliktów/wlasna.docx`;
        await expect(h['files.resolve']!({ copyPath: forged })).rejects.toMatchObject({ code: 'NOT_COPY' });
        await expect(h['files.revealCopy']!({ copyPath: forged })).rejects.toMatchObject({ code: 'NOT_COPY' });
        expect(daemonCalls(hw)).toEqual([]);
        expect(ports.revealFolder).not.toHaveBeenCalled();
      });

      it('revealCopy shows only conflict copies under the root', async () => {
        const { c, ports } = await adoptSetup();
        const h = c.handlers();
        const copy = COPY_B;
        expect(await h['files.revealCopy']!({ copyPath: copy })).toEqual({ ok: true });
        expect(ports.revealFolder).toHaveBeenCalledWith(copy);
        await expect(h['files.revealCopy']!({ copyPath: `${W1}/Oferty/b.docx` })).rejects.toMatchObject({ code: 'NOT_COPY' });
        await expect(h['files.revealCopy']!({ copyPath: '/tmp/Kopie konfliktów/b.docx' })).rejects.toMatchObject({ code: 'OUTSIDE' });
        await expect(h['files.revealCopy']!({ copyPath: 7 })).rejects.toMatchObject({ code: 'OUTSIDE' });
        expect(ports.revealFolder).toHaveBeenCalledTimes(1);
        vi.mocked(ports.revealFolder).mockRejectedValueOnce('denied');
        await expect(h['files.revealCopy']!({ copyPath: copy })).rejects.toMatchObject({ code: 'OPEN_FAILED' });
      });
    });

    it('task.focus shows the task in the inbox and checks the id', async () => {
      const { ports } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)] });
      ports.store.setItem('cognifly.config', JSON.stringify({ ...DEFAULT_CONFIG, workFolder: '/Users/m' }));
      const c = controller(ports);
      await c.start();
      expect(await c.handlers()['task.focus']!({ id: id(1) })).toEqual({ ok: true });
      expect(ports.showScreen).toHaveBeenLastCalledWith('inbox', id(1));
      await expect(c.handlers()['task.focus']!({ id: 'zle' })).rejects.toMatchObject({ code: 'BAD_TASK_ID' });
    });

    it('logout clears the files view and leaves the service alone', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      await c.start();
      hw.calls = [];
      await c.handlers()['session.logout']!({ yes: true });
      expect(daemonCalls(hw)).toEqual([]);
      expect(c.current().files.status).toBeNull();
    });
  });

  describe('unsent files gate', () => {
    /** Status reply whose spaces hold `unsent` changes in total. */
    const withUnsent = (unsent: number) => (req: HwRequest): HwReply =>
      req.cmd === 'status' ? { ...STATUS_REPLY, spaces: [{ space: 'ws:w1', folder: '/x/w1', lastSeq: 1, serverSeq: 1, unsent }] } : { ok: true };

    it.each([
      ['session.logout', {}],
      ['config.setCompany', { company: 'acme' }],
    ] as const)('%s is refused with UNSENT_FILES while changes wait, and goes through with yes', async (method, params) => {
      const { c, hw, state } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      hw.reply = withUnsent(3);
      await c.start();
      const h = c.handlers();
      await expect(h[method]!(params)).rejects.toMatchObject({ code: 'UNSENT_FILES' });
      expect(c.current().files.info.state).toBe('running');
      expect(c.current().loggedIn).toBe(true);
      await expect(h[method]!({ ...params, yes: true })).resolves.toEqual({ ok: true });
    });

    it('nothing is refused when nothing waits to be sent', async () => {
      const { c, hw, state } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      hw.reply = withUnsent(0);
      await c.start();
      await expect(c.handlers()['config.setCompany']!({ company: 'acme' })).resolves.toEqual({ ok: true });
    });

    it('the same company and a service that does not run are not gated', async () => {
      const { c, hw, state } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      hw.reply = withUnsent(3);
      await c.start();
      const h = c.handlers();
      await expect(h['config.setCompany']!({ company: 'pilot' })).resolves.toEqual({ ok: true });
      hw.state = 'no_service';
      await c.poll();
      await expect(h['session.logout']!({})).resolves.toEqual({ ok: true });
    });

    it('the tray logout keeps the session and reports false while changes wait', async () => {
      const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
      hw.reply = withUnsent(2);
      await c.start();
      expect(await c.logoutFromTray()).toBe(false);
      expect(c.current().loggedIn).toBe(true);
      hw.reply = withUnsent(0);
      expect(await c.logoutFromTray()).toBe(true);
      expect(c.current().loggedIn).toBe(false);
    });
  });

  describe('access check (Identity)', () => {
    /** Paths of all requests so far, in order (Identity and API). */
    const paths = (ports: Ports) => vi.mocked(ports.fetch).mock.calls.map(([u]) => new URL(String(u)).pathname);
    const accessCalls = (ports: Ports) => paths(ports).filter((p) => p === '/access').length;
    const inboxCalls = (ports: Ports) => listReads(ports);

    it('start_checks_access_before_poll', async () => {
      const { c, ports } = setup({ tasks: [task(1)] });
      await c.start();
      const calls = vi.mocked(ports.fetch).mock.calls;
      expect(String(calls[0]![0])).toBe(`${DEFAULT_CONFIG.identityUrl}/access?product=cognifly&org=pilot`);
      expect((calls[0]![1].headers as Record<string, string>).Authorization).toBe('Bearer A');
      expect(paths(ports)[1]).toBe('/me');
      expect(new Set(paths(ports).slice(2))).toEqual(new Set(['/orgs/pilot/people', '/orgs/pilot/tasks', '/orgs/pilot/notifications', '/orgs/pilot/me/context']));
      expect(c.current().blocked).toBeNull();
    });

    it('company_change_checks_access_for_the_new_company', async () => {
      const { c, ports, state } = setup({ tasks: [] });
      state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc' }, { firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      await c.start();
      await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
      await c.poll();
      expect(accessOrgs(ports)).toEqual(['pilot', 'acme']);
    });

    /** Orgs asked in `GET /access`, in order. */
    const accessOrgs = (ports: Ports) => vi.mocked(ports.fetch).mock.calls.map(([u]) => new URL(String(u)))
      .filter((u) => u.pathname === '/access').map((u) => u.searchParams.get('org'));
    const STALE_ACCESS = (ok: string) => (org: string | null) => (org === ok ? { active: true } : { active: false, reason: 'NOT_MEMBER' });

    it('stale_company_not_member_moves_to_the_only_company_and_says_so', async () => {
      const { c, ports, state } = setup({ tasks: [] });
      ports.log = vi.fn();
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      state.access = STALE_ACCESS('acme');
      const v = await c.start();
      expect(v).toMatchObject({ loggedIn: true, blocked: null, osoba: 'mr' });
      expect(accessOrgs(ports)).toEqual(['pilot', 'acme']);
      expect(ports.notify).toHaveBeenCalledWith('CogniFly — zmiana firmy', 'Nie należysz już do firmy pilot — przełączono na firmę acme.');
      expect(ports.log).toHaveBeenCalledWith('company changed: pilot -> acme (not a member)');
    });

    it('stale_company_with_two_companies_blocks_until_the_person_chooses', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      ports.log = vi.fn();
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }, { firma: 'beta', osoba: 'mb', tryb: 'cdc' }];
      state.access = STALE_ACCESS('beta');
      const v = await c.start();
      expect(v).toMatchObject({ loggedIn: true, blocked: 'Nie należysz już do firmy pilot — wybierz firmę w Ustawieniach.', tasks: [], chooseCompany: true });
      expect(await ports.vault.read()).not.toBeNull();
      expect(paths(ports).filter((p) => p.endsWith('/tasks'))).toHaveLength(0);
      expect(ports.notify).not.toHaveBeenCalled();
      expect(ports.log).toHaveBeenCalledWith('company pilot left; choice needed among 2');
      expect(c.current().blocked).not.toBeNull();
      await c.handlers()['config.setCompany']!({ company: 'beta', yes: true });
      const after = await c.poll();
      expect(after).toMatchObject({ blocked: null, tasks: [task(1)], chooseCompany: false });
      expect(accessOrgs(ports).at(-1)).toBe('beta');
    });

    it('stale_company_seen_by_ja_after_a_failed_access_check_blocks_with_two_companies', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }, { firma: 'beta', osoba: 'mb', tryb: 'cdc' }];
      state.access = new TypeError('offline');
      const v = await c.start();
      expect(v).toMatchObject({ blocked: 'Nie należysz już do firmy pilot — wybierz firmę w Ustawieniach.', tasks: [], offline: false });
      expect(paths(ports).filter((p) => p.endsWith('/tasks'))).toHaveLength(0);
    });

    it('company_choice_clears_the_files_view_and_does_not_ask_about_the_left_company', async () => {
      const { c, ports, state } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)] });
      await c.start();
      const asked = vi.mocked(ports.heartwood.info).mock.calls.length;
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }, { firma: 'beta', osoba: 'mb', tryb: 'cdc' }];
      state.access = STALE_ACCESS('beta');
      state.now += ACCESS_EVERY_MS;
      await c.poll();
      expect(c.current().blocked).toBe('Nie należysz już do firmy pilot — wybierz firmę w Ustawieniach.');
      await c.poll();
      expect(vi.mocked(ports.heartwood.info).mock.calls.length).toBe(asked);
      expect(c.current().files.status).toBeNull();
    });

    it('automatic_company_change_cleans_up_like_a_manual_one', async () => {
      const { c, ports, state } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)] });
      await c.start();
      expect(c.current().tasks).toHaveLength(1);
      state.firmy = [{ firma: 'acme', osoba: 'mr', tryb: 'cdc' }];
      state.access = STALE_ACCESS('acme');
      state.tasks = [task(2)];
      state.now += ACCESS_EVERY_MS;
      const v = await c.poll();
      expect(ports.heartwood.info).toHaveBeenLastCalledWith('acme');
      expect(v).toMatchObject({ osoba: 'mr', tasks: [task(2)] });
      // seen memory was cleared: the new company's tasks are counted, not announced
      expect(vi.mocked(ports.notify).mock.calls.map(([t]) => t)).toEqual(['CogniFly — zmiana firmy']);
    });

    it('access_checked_every_five_minutes', async () => {
      const { c, ports, state } = setup({ tasks: [] });
      await c.start();
      state.now += ACCESS_EVERY_MS - 1;
      await c.poll();
      expect(accessCalls(ports)).toBe(1);
      state.now += 1;
      await c.poll();
      expect(accessCalls(ports)).toBe(2);
    });

    it('licence_expired_blocks_polling_and_shows_reason', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)], workFolder: '/Users/m/repo' });
      await c.start();
      state.access = { active: false, reason: 'LICENCE_EXPIRED' };
      state.now += ACCESS_EVERY_MS;
      const v = await c.poll();
      expect(v).toMatchObject({ loggedIn: true, blocked: accessMessage('LICENCE_EXPIRED') });
      expect(v.tasks).toHaveLength(1);
      expect(inboxCalls(ports)).toBe(1);
      const h = c.handlers();
      const actions: [keyof typeof h, unknown][] = [
        ['inbox.take', { id: id(1) }], ['task.finish', { id: id(1) }], ['task.accept', { id: id(1) }],
        ['task.sendBack', { id: id(1), reason: 'x' }], ['task.release', { id: id(1), note: 'x' }], ['task.cancel', { id: id(1) }],
        ['task.release', { id: id(1), to: 'sub-ania' }], ['task.setCandidates', { id: id(1), candidates: ['sub-ania'] }],
        ['task.submit', { id: id(1), result: 'x' }],
        ['task.openInClaude', { id: id(1) }],
      ];
      const before = vi.mocked(ports.fetch).mock.calls.length;
      for (const [m, p] of actions) await expect(h[m]!(p)).rejects.toMatchObject({ code: 'BLOCKED' });
      expect(vi.mocked(ports.fetch).mock.calls.length).toBe(before);
      expect(ports.openUrl).not.toHaveBeenCalled();
    });

    it('not_member_logs_out', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      state.access = { active: false, reason: 'NOT_MEMBER' };
      const v = await c.start();
      expect(v).toMatchObject({ loggedIn: false, tasks: [], blocked: accessMessage('NOT_MEMBER') });
      expect(await ports.vault.read()).toBeNull();
      expect(ports.showScreen).toHaveBeenLastCalledWith('login');
      expect(inboxCalls(ports)).toBe(0);
      state.access = { active: true };
      const h = c.handlers();
      await h['login.sendCode']!({ email: 'm@x.pl' });
      await h['login.confirm']!({ code: '123456' });
      await c.poll();
      expect(c.current()).toMatchObject({ loggedIn: true, blocked: null });
      expect(accessCalls(ports)).toBe(2);
    });

    it('access_network_error_does_not_block', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      state.access = new TypeError('offline');
      const v = await c.start();
      expect(v).toMatchObject({ loggedIn: true, blocked: null });
      expect(v.tasks).toHaveLength(1);
      await c.poll();
      expect(accessCalls(ports)).toBe(2);
    });

    it('active_again_unblocks_and_polls', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      state.access = { active: false, reason: 'NO_LICENCE' };
      expect((await c.start()).blocked).toBe(accessMessage('NO_LICENCE'));
      expect(inboxCalls(ports)).toBe(0);
      state.access = { active: true };
      const v = await c.poll();
      expect(v.blocked).toBeNull();
      expect(v.tasks).toHaveLength(1);
      expect(inboxCalls(ports)).toBe(1);
    });

    it('api_licence_error_forces_access_check', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      let checks = 0;
      state.access = () => (checks++ === 0 ? { active: true } : { active: false, reason: 'LICENCE_EXPIRED' });
      state.apiError = { kod: 'LICENCJA_WYGASLA' };
      const v = await c.start();
      expect(accessCalls(ports)).toBe(2);
      expect(v).toMatchObject({ blocked: accessMessage('LICENCE_EXPIRED'), offline: false });
    });

    it('concurrent checks share one request', async () => {
      const { c, ports, state } = setup({ tasks: [] });
      await c.start();
      state.now += ACCESS_EVERY_MS;
      await Promise.all([c.checkAccessIfDue(), c.checkAccessIfDue(true), c.poll()]);
      expect(accessCalls(ports)).toBe(2);
    });

    it('restored_licence_refreshes_token_and_retries', async () => {
      const { c, ports, state } = setup({ tasks: [task(1), task(2)] });
      state.apiError = { kod: 'BRAK_LICENCJI' };
      state.licensedToken = 'A2';
      const v = await c.start();
      expect(state.refreshes).toBe(1);
      expect(v).toMatchObject({ offline: false, blocked: null });
      expect(v.tasks).toHaveLength(2);
      expect(accessCalls(ports)).toBe(2);
    });

    it('still_refused_after_refresh_blocks_with_licence_text', async () => {
      const { c, state } = setup({ tasks: [task(1)] });
      state.apiError = { kod: 'LICENCJA_WYGASLA' };
      const v = await c.start();
      expect(state.refreshes).toBe(1);
      expect(v).toMatchObject({ offline: false, blocked: accessMessage('LICENCE_EXPIRED') });
      expect(v.tasks).toHaveLength(0);
    });

    it('unblocking refreshes the token before fetching the inbox', async () => {
      const { c, ports, state } = setup({ tasks: [task(1)] });
      state.access = { active: false, reason: 'NO_LICENCE' };
      await c.start();
      state.access = { active: true };
      await c.poll();
      expect(state.refreshes).toBe(1);
      const inbox = vi.mocked(ports.fetch).mock.calls.find(([u]) => String(u).includes('/tasks?mine=1'))!;
      expect((inbox[1].headers as Record<string, string>).Authorization).toBe('Bearer A2');
    });

    it('blocking clears offline', async () => {
      const { c, state } = setup({ tasks: [] });
      state.access = new TypeError('offline');
      state.offline = true;
      await c.start();
      expect(c.current().offline).toBe(true);
      state.offline = false;
      state.access = { active: false, reason: 'ORG_SUSPENDED' };
      expect(await c.poll()).toMatchObject({ offline: false, blocked: accessMessage('ORG_SUSPENDED') });
    });

    it('a new session does not reuse an access check of the old one', async () => {
      const { c, ports, state } = setup({ tasks: [] });
      await c.start();
      let open!: () => void;
      state.accessGate = new Promise((r) => { open = r; });
      const old = c.checkAccessIfDue(true);
      await c.logout();
      const h = c.handlers();
      await h['login.sendCode']!({ email: 'm@x.pl' });
      await h['login.confirm']!({ code: '123456' });
      const fresh = c.poll();
      open();
      await Promise.all([old, fresh]);
      expect(accessCalls(ports)).toBe(3);
    });

    it('no access check when logged out', async () => {
      const { c, ports } = setup({ session: null });
      await c.start();
      await c.checkAccessIfDue(true);
      expect(ports.fetch).not.toHaveBeenCalled();
    });
  });
});

describe('Controller: company status', () => {
  const pilot = { firma: 'pilot', osoba: 'michal', tryb: 'cdc' };
  const acme = { firma: 'acme', osoba: 'mr', tryb: 'cdc' };
  const beta = { firma: 'beta', osoba: 'mb', tryb: 'przerwa' };
  const status = (c: Controller, force?: boolean) => c.handlers()['company.status']!(force === undefined ? {} : { force });
  /** Orgs asked in `GET /access`, in order. */
  const accessOrgs = (ports: Ports) => vi.mocked(ports.fetch).mock.calls.map(([u]) => new URL(String(u)))
    .filter((u) => u.pathname === '/access').map((u) => u.searchParams.get('org'));

  it('company_status_checks_every_company_and_fills_the_view', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme, beta];
    state.access = (org: string | null) => (org === 'acme' ? { active: false, reason: 'NO_LICENCE' } : { active: true });
    await c.start();
    await status(c);
    expect(c.current().licences).toEqual({ pilot: { state: 'active' }, acme: { state: 'inactive', reason: 'NO_LICENCE' }, beta: { state: 'active' } });
    expect(c.current().companies.map((m) => m.firma)).toEqual(['pilot', 'acme', 'beta']);
    expect(c.current().company).toBe('pilot');
  });

  it('a_company_that_does_not_answer_is_unchecked_and_the_others_are_kept', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme];
    state.access = (org: string | null) => (org === 'acme' ? new TypeError('offline') : { active: true });
    await c.start();
    await status(c);
    expect(c.current().licences).toEqual({ pilot: { state: 'active' }, acme: { state: 'unchecked' } });
  });

  it('company_status_uses_the_cache_for_five_minutes_and_force_skips_it', async () => {
    const { c, ports, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme];
    await c.start();
    await status(c);
    const asked = accessOrgs(ports).length;
    await status(c);
    expect(accessOrgs(ports)).toHaveLength(asked);
    await status(c, true);
    expect(accessOrgs(ports)).toHaveLength(asked + 2);
    state.now += ACCESS_EVERY_MS;
    await status(c);
    expect(accessOrgs(ports)).toHaveLength(asked + 4);
  });

  it('every_company_shows_pending_until_its_answer_comes', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme];
    await c.start();
    let release!: () => void;
    state.accessGate = new Promise<void>((r) => { release = r; });
    const running = status(c);
    await Promise.resolve();
    expect(c.current().licences).toEqual({ pilot: { state: 'pending' }, acme: { state: 'pending' } });
    release();
    await running;
    expect(c.current().licences).toEqual({ pilot: { state: 'active' }, acme: { state: 'active' } });
  });

  it('a_company_switch_keeps_the_licence_results_of_every_company', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme];
    await c.start();
    await status(c);
    await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
    expect(c.current()).toMatchObject({ company: 'acme', licences: { pilot: { state: 'active' }, acme: { state: 'active' } } });
  });

  it('a_result_arriving_after_logout_is_dropped', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme];
    await c.start();
    let release!: () => void;
    state.accessGate = new Promise<void>((r) => { release = r; });
    const running = status(c);
    await Promise.resolve();
    await c.logout();
    release();
    await running;
    expect(c.current()).toMatchObject({ licences: {}, companies: [], company: '', chooseCompany: false });
  });

  it('start_with_a_stored_company_not_in_cdc_and_another_in_cdc_asks_for_a_choice', async () => {
    const { c, ports, state } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)] });
    state.firmy = [{ ...pilot, tryb: 'stare' }, acme];
    const v = await c.start();
    expect(v).toMatchObject({ loggedIn: true, chooseCompany: true, tasks: [], company: 'pilot', blocked: null, offline: false });
    expect(cdcReads(ports)).toEqual([]);
    expect(c.current().files.status).toBeNull();
    expect((await c.poll()).offline).toBe(false);
    await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
    const after = await c.poll();
    expect(after).toMatchObject({ chooseCompany: false, company: 'acme', tasks: [task(1)] });
  });

  it('start_with_a_stored_company_in_cdc_keeps_it', async () => {
    const { c, state } = setup({ tasks: [task(1)] });
    state.firmy = [pilot, acme];
    expect(await c.start()).toMatchObject({ chooseCompany: false, company: 'pilot', tasks: [task(1)] });
  });

  it('start_with_several_companies_none_in_cdc_asks_for_a_choice', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [{ ...pilot, tryb: 'stare' }, { ...acme, tryb: 'przerwa' }];
    expect(await c.start()).toMatchObject({ chooseCompany: true, tasks: [], company: 'pilot', offline: false });
  });

  it('start_with_one_company_not_in_cdc_does_not_ask_for_a_choice', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [{ ...pilot, tryb: 'stare' }];
    expect(await c.start()).toMatchObject({ chooseCompany: false, company: 'pilot' });
  });

  it('logout_clears_the_company_part_of_the_view', async () => {
    const { c, state } = setup({ tasks: [] });
    state.firmy = [pilot, acme];
    await c.start();
    await status(c);
    await c.logout();
    expect(c.current()).toMatchObject({ licences: {}, companies: [], company: '', chooseCompany: false });
  });
});


describe('skills and agents', () => {
  const FOLDER = '/Users/m/Praca';
  const COMPANY_ROOT = '/Users/m/Heartwood/pilot';
  const LIST = (items: unknown[]) => JSON.stringify({ firms: [{ org: 'pilot', folder: `${COMPANY_ROOT}/.claude`, items, foreign: [], above: { folder: null, items: [] }, warnings: [], notice: null, error: null }], personal: [] });
  const AGENT = { id: 'agt_1', handle: 'ksiegowa', title: 'Księgowa', scope: 'firma', source: 'heartwood', status: 'aktywny', version: 3 };

  /** A started controller whose daemon runs on the company's folder. */
  async function running(over: { stdout?: string; agents?: unknown[]; rola?: string } = {}) {
    const s = setup({ workFolder: FOLDER, tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    if (over.rola) s.state.firmy = [{ firma: 'pilot', osoba: 'michal', tryb: 'cdc', rola: over.rola }];
    vi.mocked(s.ports.heartwood.info).mockResolvedValue({ state: 'running', root: COMPANY_ROOT, company: 'pilot' });
    s.hw.skills = { code: 0, stdout: over.stdout ?? LIST([{ name: 'ksiegowa', kind: 'agent', source: 'firma', installed: 1, released: 1, state: 'aktualny' }]) };
    s.state.cdcAnswer['/agents'] = Array.from({ length: 8 }, () => [200, over.agents ?? [AGENT]] as [number, unknown]);
    await s.c.start();
    return s;
  }

  it('opens a new session in the company folder with the chosen agent', async () => {
    const { c, ports } = await running();
    await c.handlers()['task.openInClaude']!({ id: id(1), newThread: true, agent: 'ksiegowa' });
    const url = new URL(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]);
    expect(url.searchParams.get('folder')).toBe(COMPANY_ROOT);
    expect(url.searchParams.get('q')).toContain('@agent-ksiegowa');
    expect(url.searchParams.get('q')).toBe(`@agent-ksiegowa Pracuj nad zadaniem CogniFly ${id(1)}`);
  });

  it('refuses an agent that is not a valid name, before any link is made', async () => {
    const { c, ports } = await running();
    vi.mocked(ports.openUrl).mockClear();
    await expect(c.handlers()['task.openInClaude']!({ id: id(1), newThread: true, agent: 'x y' })).rejects.toMatchObject({ code: 'BAD_AGENT' });
    expect(ports.openUrl).not.toHaveBeenCalled();
  });

  it('refuses an agent while the company folder does not run, and keeps the work folder', async () => {
    const { c, ports, hw } = setup({ workFolder: FOLDER, tasks: [task(1, 'w_trakcie', { ownerSub: ME })] });
    hw.state = 'no_service';
    await c.start();
    await expect(c.handlers()['task.openInClaude']!({ id: id(1), newThread: true, agent: 'ksiegowa' })).rejects.toMatchObject({ code: 'NOT_READY' });
    await c.handlers()['task.openInClaude']!({ id: id(1), newThread: true });
    expect(new URL(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]).searchParams.get('folder')).toBe(FOLDER);
  });

  it('lists the gallery from the client, with the notes of CDC and the agent status', async () => {
    const { c, hw, state } = await running({
      stdout: LIST([{ name: 'ksiegowa', kind: 'agent', source: 'firma', installed: 1, released: 1, state: 'aktualny', id: 'agt_1', description: 'Księguje.', off: false, requiredBy: [] }]),
    });
    state.cdcAnswer['/me/items'] = [200, { items: [{ kind: 'agent', id: 'agt_1', handle: 'ksiegowa', scope: 'firma', source: 'heartwood', n: 1, note: 'Pierwsza', releasedBy: 'Michał', skills: ['faktury'], off: false }] }];
    const view = await c.handlers()['skills.list']!({}) as SkillsView;
    expect(view.ready).toBe(true);
    expect(view.items).toMatchObject([{
      name: 'ksiegowa', source: 'firma', description: 'Księguje.', note: 'Pierwsza', releasedBy: 'Michał', skills: ['faktury'],
      toggle: { on: true, lockedBy: [] }, status: { id: 'agt_1', on: true, canEdit: true },
    }]);
    expect(view.cdcNote).toBeNull();
    expect(hw.skillCalls.at(-1)).toBeNull();
  });

  it('keeps the gallery from the client when CDC does not answer', async () => {
    const { c, state } = await running();
    state.cdcDown = true;
    const view = await c.handlers()['skills.list']!({}) as SkillsView;
    expect(view.items.map((i) => i.name)).toEqual(['ksiegowa']);
    expect(view.cdcNote).toMatch(/^Bez notatek/);
  });

  it('"U mnie" asks CDC and then brings the disk in line for that item', async () => {
    const { c, hw, state } = await running({ stdout: 'skill faktury: usunięty.\n' });
    state.cdcAnswer['/off'] = [[204, undefined], [204, undefined]];
    expect(await c.handlers()['skills.setOff']!({ kind: 'skill', id: 'skl_1', name: 'faktury', off: true })).toEqual({ ok: true, report: ['skill faktury: usunięty.'] });
    await c.handlers()['skills.setOff']!({ kind: 'skill', id: 'skl_1', name: 'faktury', off: false });
    expect(state.cdcCalls.slice(-2).map((x) => [x.method, x.path])).toEqual([['PUT', '/me/items/skill/skl_1/off'], ['DELETE', '/me/items/skill/skl_1/off']]);
    expect(hw.skillCalls.slice(-2)).toEqual(['faktury', 'faktury']);
  });

  it('"U mnie" refusals are Polish and leave the disk alone', async () => {
    const { c, hw, state } = await running();
    const calls = hw.skillCalls.length;
    state.cdcAnswer['/off'] = [[404, { code: 'NOT_FOUND' }], [400, { code: 'BAD_REQUEST', reason: 'OWN_ITEM' }], [403, { code: 'FORBIDDEN', reason: 'PERSON_ONLY' }]];
    await expect(c.handlers()['skills.setOff']!({ kind: 'skill', id: 'skl_1', name: 'faktury', off: true })).rejects.toMatchObject({ code: 'ITEM_OFF', text: 'Nie dostajesz już tej pozycji. Odśwież listę.' });
    await expect(c.handlers()['skills.setOff']!({ kind: 'skill', id: 'skl_1', name: 'faktury', off: true })).rejects.toMatchObject({ text: 'Swojej pozycji nie wyłączasz przełącznikiem „Włączony u mnie”.' });
    await expect(c.handlers()['skills.setOff']!({ kind: 'skill', id: 'skl_1', name: 'faktury', off: true })).rejects.toMatchObject({ text: 'Pozycję wyłącza u siebie tylko sama osoba, na swoim koncie.' });
    expect(hw.skillCalls.length).toBe(calls);
    for (const bad of [{ kind: 'x', id: 'a', name: 'a', off: true }, { kind: 'skill', id: 'a/b', name: 'a', off: true }, { kind: 'skill', id: 'a', name: '../a', off: true }, { kind: 'skill', id: 'a', name: 'a', off: 'tak' }]) {
      await expect(c.handlers()['skills.setOff']!(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
  });

  it('reads the preview from the company folder; an item not on disk says to download it', async () => {
    const { c, hw } = await running();
    expect(await c.handlers()['skills.text']!({ kind: 'skill', name: 'faktury' })).toEqual({ text: 'Treść', truncated: false, files: ['SKILL.md'], more: false });
    expect(hw.itemCalls.at(-1)).toEqual([COMPANY_ROOT, 'skill', 'faktury']);
    hw.itemText = new Error('NOT_FOUND');
    await expect(c.handlers()['skills.text']!({ kind: 'agent', name: 'moj-a' })).rejects.toMatchObject({ code: 'NOT_ON_DISK', text: 'Pobierz, żeby zobaczyć treść.' });
    await expect(c.handlers()['skills.text']!({ kind: 'skill', name: '../x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('opens Claude in the company folder with the agent', async () => {
    const { c, ports } = await running();
    await c.handlers()['skills.openAgent']!({ name: 'ksiegowa' });
    const url = new URL(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]);
    expect(url.searchParams.get('folder')).toBe(COMPANY_ROOT);
    expect(url.searchParams.get('q')).toBe('@agent-ksiegowa ');
    await expect(c.handlers()['skills.openAgent']!({ name: 'x y' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('shows only a note while the company folder does not run', async () => {
    const { c, hw } = setup({ workFolder: FOLDER });
    hw.state = 'no_service';
    await c.start();
    expect(await c.handlers()['skills.list']!({})).toMatchObject({ ready: false, list: null, items: [], disabled: [] });
    expect(hw.skillCalls).toEqual([]);
  });

  it('offers the agents on disk as choices', async () => {
    const { c } = await running();
    expect(await c.handlers()['skills.choices']!({})).toEqual({ ready: true, choices: [{ name: 'ksiegowa', download: false }], defaultAgent: null });
    await c.handlers()['skills.setDefaultAgent']!({ name: 'ksiegowa' });
    expect(await c.handlers()['skills.choices']!({})).toMatchObject({ defaultAgent: 'ksiegowa' });
    await expect(c.handlers()['skills.setDefaultAgent']!({ name: '../x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('downloads with the client: all, or one valid name', async () => {
    const { c, hw } = await running({ stdout: 'agent ksiegowa: zainstalowany (wydanie 1).\n' });
    expect(await c.handlers()['skills.update']!({ name: '' })).toEqual({ ok: true, report: ['agent ksiegowa: zainstalowany (wydanie 1).'] });
    await c.handlers()['skills.update']!({ name: 'ksiegowa' });
    expect(hw.skillCalls).toEqual(['', 'ksiegowa']);
    expect(hw.skillFolders).toEqual([COMPANY_ROOT, COMPANY_ROOT]);
    await expect(c.handlers()['skills.update']!({ name: '--json' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  const SHA = 'ab'.repeat(20);
  const ORIGIN = { type: 'external', repo: 'anthropics/skills', path: 'skills/pdf', commit: SHA, licence: 'Apache-2.0', licenceFile: null, scripts: true };
  const entry = (key: string, over: Record<string, unknown> = {}) => ({ key, kind: 'skill', handle: key, title: key, description: `O ${key}.`, version: 1, availableTo: 'yes', ...over });
  const MCS_LIST = LIST([
    { name: 'pdf', kind: 'skill', source: 'MCS', installed: 1, released: 1, state: 'aktualny', id: 'skl_p', off: false, requiredBy: [] },
  ]);
  const ME_PDF = { kind: 'skill', id: 'skl_p', handle: 'pdf', scope: 'firma', source: 'katalog', n: 1, catalogKey: 'ext-pdf', off: false };

  it('member: "Dostępne" from the catalog with the token, without what the person gets, and the external badge', async () => {
    const { c, state } = await running({ stdout: MCS_LIST });
    state.cdcAnswer['/me/items'] = [200, { items: [ME_PDF] }];
    state.catalog = [200, { items: [entry('ext-pdf', { origin: ORIGIN }), entry('vat'), entry('tajny', { availableTo: 'on-request' })] }];
    const view = await c.handlers()['skills.list']!({}) as SkillsView;
    expect(state.catalogCalls.at(-1)).toBe(`${DEFAULT_CONFIG.identityUrl}/catalog?product=cdc&org=pilot`);
    expect(view.items.map((i) => [i.name, i.source, i.origin?.repo])).toEqual([['pdf', 'zewnetrzne', 'anthropics/skills']]);
    expect(view.admin).toBe(false);
    expect(view.offers.map((o) => [o.catalogKey, o.action])).toEqual([['tajny', 'request-admin-only'], ['vat', 'admin-only']]);
    expect(view.catalogNote).toBeNull();
  });

  it('admin: hides what the company has, offers install and an upgrade of an older version', async () => {
    const { c, state } = await running({ stdout: MCS_LIST, rola: 'admin' });
    state.cdcAnswer['/me/items'] = [200, { items: [ME_PDF] }];
    state.cdcAnswer['/skills'] = [200, [
      { id: 'skl_p', handle: 'pdf', title: 'pdf', scope: 'firma', source: 'katalog', status: 'aktywny', version: 1, catalogKey: 'ext-pdf', catalogVersion: 1 },
      { id: 'skl_v', handle: 'vat', title: 'vat', scope: 'firma', source: 'katalog', status: 'aktywny', version: 1, catalogKey: 'vat', catalogVersion: 1 },
    ]];
    state.catalog = [200, { items: [entry('ext-pdf', { origin: ORIGIN }), entry('vat', { version: 2 }), entry('nowy')] }];
    const view = await c.handlers()['skills.list']!({}) as SkillsView;
    expect(view.admin).toBe(true);
    expect(view.offers.map((o) => [o.catalogKey, o.action, o.firmVersion])).toEqual([['nowy', 'install', null], ['vat', 'upgrade', 1]]);
  });

  it('keeps "Zainstalowane" when the catalog refuses or fails, with a Polish note', async () => {
    const { c, state } = await running({ stdout: MCS_LIST });
    state.catalog = [403, { code: 'FORBIDDEN', reason: 'NO_LICENCE' }];
    let view = await c.handlers()['skills.list']!({}) as SkillsView;
    expect(view.items.map((i) => i.name)).toEqual(['pdf']);
    expect([view.offers, view.catalogNote]).toEqual([[], expect.stringMatching(/^Brak dostępu do katalogu/)]);
    state.catalog = [500, {}];
    expect(await c.handlers()['skills.list']!({})).toBe(view); // within a minute the list is reused
    view = await c.handlers()['skills.list']!({ force: true }) as SkillsView; // Odśwież reads again
    expect(view.catalogNote).toMatch(/^Nie udało się wczytać katalogu/);
  });

  describe('"Do zamówienia"', () => {
    const SRC = '0123456789abcdef';
    const finding = (path: string, over: Record<string, unknown> = {}) => ({
      source: SRC, repo: 'anthropics/skills', path, name: path.split('/').at(-1), description: `O ${path}.`, licence: 'Apache-2.0', files: 3, scripts: 1,
      url: `https://github.com/anthropics/skills/tree/${SHA}/${path}`, ...over,
    });

    it('reads the findings next to the catalog with the same token; admin asks, a sent request keeps its date', async () => {
      const { c, state, ports } = await running({ stdout: MCS_LIST, rola: 'admin' });
      state.cdcAnswer['/me/items'] = [200, { items: [] }];
      state.cdcAnswer['/skills'] = [200, []];
      state.catalog = [200, { items: [entry('vat')] }];
      state.findings = [200, { findings: [finding('skills/xlsx'), finding('skills/docx', { requestedAt: '2026-12-17T10:00:00Z' })] }];
      const view = await c.handlers()['skills.list']!({}) as SkillsView;
      expect(state.findingsCalls.at(-1)).toBe(`${DEFAULT_CONFIG.identityUrl}/catalog/findings?product=cdc&org=pilot`);
      expect(view.findings?.map((f) => [f.title, f.action, f.requestedAt])).toEqual([['docx', 'requested', '2026-12-17T10:00:00Z'], ['xlsx', 'request', null]]);
      expect(view.offers.map((o) => o.catalogKey)).toEqual(['vat']);
      const auth = (part: string) => vi.mocked(ports.fetch).mock.calls.filter(([u]) => String(u).includes(part)).map(([, init]) => (init.headers as Record<string, string>).Authorization).at(-1);
      expect(auth('/catalog/findings?')).toBe(auth('/catalog?'));
      expect(auth('/catalog/findings?')).toMatch(/^Bearer /);
    });

    it('a person who is not the admin is told to ask the admin', async () => {
      const { c, state } = await running({ stdout: MCS_LIST });
      state.findings = [200, { findings: [finding('skills/xlsx')] }];
      const view = await c.handlers()['skills.list']!({}) as SkillsView;
      expect([view.admin, view.findings?.map((f) => f.action)]).toEqual([false, ['admin-only']]);
    });

    it('a 404 or 400 of an older Platforma (or any other refusal) hides the filter and leaves the rest of the screen alone', async () => {
      const { c, state } = await running({ stdout: MCS_LIST, rola: 'admin' });
      state.cdcAnswer['/me/items'] = [200, { items: [] }];
      state.cdcAnswer['/skills'] = [200, []];
      state.cdcAnswer['/agents'] = [200, [AGENT]]; // read again for every answer below
      state.catalog = [200, { items: [entry('vat'), entry('ext-pdf', { origin: ORIGIN })] }];
      for (const answer of [null, [400, { code: 'BAD_REQUEST', field: 'key' }], [403, { code: 'FORBIDDEN' }], [500, {}], [200, { nope: [] }]] as ([number, unknown] | null)[]) {
        state.findings = answer;
        const view = await c.handlers()['skills.list']!({}) as SkillsView;
        expect(view.findings, JSON.stringify(answer)).toBeNull();
        expect(view.offers.map((o) => o.catalogKey)).toEqual(['ext-pdf', 'vat']);
        expect(view.items.map((i) => i.name)).toEqual(['pdf']);
        expect(view.catalogNote).toBeNull();
      }
    });

    it('"Poproś MCS o przyjęcie" sends the finding to the Platforma with the person token', async () => {
      const { c, state } = await running({ rola: 'admin' });
      expect(await c.handlers()['skills.requestFinding']!({ source: SRC, path: 'skills/xlsx' })).toEqual({ ok: true });
      expect(state.requestCalls).toEqual([{ url: `${DEFAULT_CONFIG.identityUrl}/catalog/requests?org=pilot`, method: 'POST', body: { type: 'finding', source: SRC, path: 'skills/xlsx' } }]);
      await c.handlers()['skills.requestFinding']!({ source: SRC, path: '' });
      expect(state.requestCalls.at(-1)!.body).toEqual({ type: 'finding', source: SRC, path: '' });
    });

    it('every refusal of the request is Polish', async () => {
      const { c, state } = await running({ rola: 'admin' });
      const cases: [[number, unknown], string][] = [
        [[403, { code: 'FORBIDDEN' }], 'Prosić MCS może tylko admin firmy.'],
        [[404, { code: 'NOT_FOUND' }], 'Tego skilla nie ma już w źródle. Odśwież listę.'],
        [[409, { code: 'REQUEST_PENDING' }], 'Prośba już wysłana.'],
        [[409, { code: 'ALREADY_AVAILABLE' }], 'MCS już przyjął ten skill. Odśwież listę.'],
        [[409, { code: 'TOO_MANY_REQUESTS' }], 'Firma ma za dużo otwartych próśb do MCS.'],
        [[409, { code: 'REQUEST_DECIDED' }], 'Nie udało się. Spróbuj ponownie.'],
        [[400, { code: 'BAD_REQUEST', field: 'path' }], 'Nie udało się. Spróbuj ponownie.'],
        [[500, {}], 'Nie udało się. Spróbuj ponownie.'],
      ];
      for (const [answer, text] of cases) {
        state.requests.push(answer);
        await expect(c.handlers()['skills.requestFinding']!({ source: SRC, path: 'skills/xlsx' }), text).rejects.toMatchObject({ code: 'REQUEST_FINDING', text });
      }
    });

    it('refuses bad parameters before anything is sent', async () => {
      const { c, state } = await running({ rola: 'admin' });
      for (const bad of [{}, { source: SRC }, { path: 'x' }, { source: '../x', path: 'x' }, { source: SRC, path: '../x' }, { source: SRC, path: '/abs' }, { source: SRC, path: 'a\\b' }, { source: SRC, path: 7 }, { source: 'a'.repeat(65), path: 'x' }]) {
        await expect(c.handlers()['skills.requestFinding']!(bad), JSON.stringify(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }
      expect(state.requestCalls).toEqual([]);
    });
  });

  it('"Zainstaluj dla firmy": CDC first, then everything is downloaded', async () => {
    const { c, hw, state } = await running({ stdout: 'skill vat: zainstalowany (wydanie 1).\n', rola: 'admin' });
    state.cdcAnswer['/skills/install'] = [201, { id: 'skl_v', handle: 'vat', title: 'VAT', catalogVersion: 1 }];
    expect(await c.handlers()['skills.install']!({ kind: 'skill', key: 'vat' })).toEqual({ title: 'VAT', ok: true, report: ['skill vat: zainstalowany (wydanie 1).'] });
    expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'POST', path: '/skills/install', body: { catalogKey: 'vat' } });
    expect(hw.skillCalls.at(-1)).toBe('');
  });

  it('install refusals are Polish and nothing is downloaded', async () => {
    const { c, hw, state } = await running({ rola: 'admin' });
    const calls = hw.skillCalls.length;
    state.cdcAnswer['/agents/install'] = [[409, { code: 'CONFLICT', field: 'handle' }], [403, { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' }], [400, { code: 'BAD_REQUEST', field: 'catalogKey' }]];
    await expect(c.handlers()['skills.install']!({ kind: 'agent', key: 'ksiegowa' })).rejects.toMatchObject({ code: 'INSTALL', text: expect.stringMatching(/^Nazwa tej pozycji jest już zajęta w firmie/) });
    await expect(c.handlers()['skills.install']!({ kind: 'agent', key: 'ksiegowa' })).rejects.toMatchObject({ text: 'Instalować dla firmy może tylko admin firmy.' });
    await expect(c.handlers()['skills.install']!({ kind: 'agent', key: 'ksiegowa' })).rejects.toMatchObject({ text: expect.stringMatching(/^Tej pozycji nie ma w katalogu/) });
    expect(hw.skillCalls.length).toBe(calls);
    for (const bad of [{ kind: 'skill', key: 'X' }, { kind: 'plugin', key: 'vat' }, { kind: 'skill' }]) {
      await expect(c.handlers()['skills.install']!(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
  });

  it('"Aktualizuj dla firmy": an agent and a skill by their upgrade routes, on the company\'s newest row of the key', async () => {
    const katalog = { ...AGENT, id: 'agt_k', handle: 'ksiegowa-v1', source: 'katalog', catalogKey: 'ksiegowa', catalogVersion: 1 };
    const { c, hw, state } = await running({ rola: 'admin', agents: [AGENT, katalog] });
    state.cdcAnswer['/agents/agt_k/upgrade'] = [200, { ...katalog, catalogVersion: 2 }];
    expect(await c.handlers()['skills.upgrade']!({ kind: 'agent', key: 'ksiegowa' })).toMatchObject({ title: 'Księgowa', ok: true });
    expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'POST', path: '/agents/agt_k/upgrade', body: {} });
    const vat = { handle: 'vat', title: 'VAT', scope: 'firma', source: 'katalog', status: 'aktywny', version: 1, catalogKey: 'vat' };
    state.cdcAnswer['/skills'] = [200, [
      { ...vat, id: 'skl_v1', catalogVersion: 1 }, { ...vat, id: 'skl_v2', handle: 'vat-v2', catalogVersion: 2 },
      { ...vat, id: 'skl_x', source: 'heartwood', catalogKey: undefined },
    ]];
    state.cdcAnswer['/skills/skl_v2/upgrade'] = [200, { id: 'skl_v2', handle: 'vat-v2', title: 'VAT', catalogVersion: 3 }];
    expect(await c.handlers()['skills.upgrade']!({ kind: 'skill', key: 'vat' })).toMatchObject({ title: 'VAT' });
    expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'POST', path: '/skills/skl_v2/upgrade', body: {} });
    expect(hw.skillCalls.slice(-2)).toEqual(['', '']);
    await expect(c.handlers()['skills.upgrade']!({ kind: 'agent', key: 'brak' })).rejects.toMatchObject({ code: 'UPGRADE', text: 'Firma nie ma tego agenta. Odśwież listę.' });
    await expect(c.handlers()['skills.upgrade']!({ kind: 'skill', key: 'brak' })).rejects.toMatchObject({ code: 'UPGRADE', text: 'Firma nie ma tego skilla. Odśwież listę.' });
    state.cdcAnswer['/skills/skl_v2/upgrade'] = [409, { code: 'CONFLICT', field: 'version' }];
    await expect(c.handlers()['skills.upgrade']!({ kind: 'skill', key: 'vat' })).rejects.toMatchObject({ code: 'UPGRADE', text: 'Ta wersja jest już zainstalowana w firmie. Odśwież listę.' });
  });

  it('"Aktualizuj dla firmy" of a skill on a CDC without its upgrade route installs the newer version, as before', async () => {
    const { c, hw, state } = await running({ rola: 'admin' });
    state.cdcAnswer['/skills'] = [200, [{ id: 'skl_v1', handle: 'vat', title: 'VAT', scope: 'firma', source: 'katalog', status: 'aktywny', version: 1, catalogKey: 'vat', catalogVersion: 1 }]];
    state.cdcAnswer['/skills/skl_v1/upgrade'] = [404, { code: 'NOT_FOUND' }];
    state.cdcAnswer['/skills/install'] = [201, { id: 'skl_v2', handle: 'vat-v2', title: 'VAT', catalogVersion: 2 }];
    expect(await c.handlers()['skills.upgrade']!({ kind: 'skill', key: 'vat' })).toMatchObject({ title: 'VAT' });
    expect(state.cdcCalls.slice(-2)).toMatchObject([
      { method: 'POST', path: '/skills/skl_v1/upgrade', body: {} },
      { method: 'POST', path: '/skills/install', body: { catalogKey: 'vat' } },
    ]);
    expect(hw.skillCalls.at(-1)).toBe('');
  });

  it('"Usuń z firmy": a catalog item of the company is deleted in CDC, then everything is downloaded', async () => {
    const { c, hw, state } = await running({ stdout: 'skill pdf: usunięty.\n', rola: 'admin' });
    state.cdcAnswer['/skills'] = [200, [{ id: 'skl_p', handle: 'pdf', title: 'pdf', scope: 'firma', source: 'katalog', status: 'aktywny', version: 1, catalogKey: 'ext-pdf', catalogVersion: 1 }]];
    expect(await c.handlers()['skills.uninstall']!({ kind: 'skill', id: 'skl_p', name: 'pdf' })).toEqual({ ok: true, report: ['skill pdf: usunięty.'] });
    expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'DELETE', path: '/skills/skl_p', body: undefined });
    expect(hw.skillCalls.at(-1)).toBe('');
  });

  it('"Usuń z firmy" refusals are Polish and nothing is deleted from disk', async () => {
    const katalog = { ...AGENT, id: 'agt_k', handle: 'ksiegowa-v1', source: 'katalog', catalogKey: 'ksiegowa', catalogVersion: 1 };
    const { c, hw, state } = await running({ rola: 'admin', agents: [AGENT, katalog] });
    const calls = hw.skillCalls.length;
    state.cdcAnswer['/agents/agt_k'] = [[403, { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' }], [404, { code: 'NOT_FOUND' }]];
    await expect(c.handlers()['skills.uninstall']!({ kind: 'agent', id: 'agt_k', name: 'ksiegowa' })).rejects.toMatchObject({ code: 'UNINSTALL', text: 'Usuwać z firmy może tylko admin firmy.' });
    expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'DELETE', path: '/agents/agt_k' });
    await expect(c.handlers()['skills.uninstall']!({ kind: 'agent', id: 'agt_k', name: 'ksiegowa' })).rejects.toMatchObject({ text: 'Firma nie ma już tej pozycji. Odśwież listę.' });
    const deletes = state.cdcCalls.filter((x) => x.method === 'DELETE').length;
    await expect(c.handlers()['skills.uninstall']!({ kind: 'agent', id: AGENT.id, name: 'ksiegowa' })).rejects.toMatchObject({ code: 'UNINSTALL', text: 'Tu usuwasz z firmy tylko pozycje z katalogu MCS.' });
    await expect(c.handlers()['skills.uninstall']!({ kind: 'agent', id: 'agt_brak', name: 'x' })).rejects.toMatchObject({ text: 'Firma nie ma już tej pozycji. Odśwież listę.' });
    expect(state.cdcCalls.filter((x) => x.method === 'DELETE').length).toBe(deletes);
    expect(hw.skillCalls.length).toBe(calls);
    for (const bad of [{ kind: 'skill', id: '../x', name: 'pdf' }, { kind: 'plugin', id: 'skl_p', name: 'pdf' }, { kind: 'skill', id: 'skl_p', name: '--json' }, { kind: 'skill', name: 'pdf' }]) {
      await expect(c.handlers()['skills.uninstall']!(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
  });

  it('"Poproś MCS o udostępnienie" opens the company page of the panel; origins open only on GitHub', async () => {
    const { c, ports } = await running();
    await c.handlers()['skills.requestAccess']!({ key: 'ext-xlsx-v2' });
    expect(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]).toBe(`${DEFAULT_CONFIG.identityUrl}/panel/firma/pilot/skille#katalog-ext-xlsx`);
    for (const bad of [{}, { key: 'X#y' }, { key: '../a' }]) {
      await expect(c.handlers()['skills.requestAccess']!(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    const link = `https://github.com/anthropics/skills/tree/${SHA}/skills/pdf`;
    await c.handlers()['skills.openOrigin']!({ url: link });
    expect(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]).toBe(link);
    vi.mocked(ports.openUrl).mockClear();
    for (const url of ['https://evil.example/x', `https://github.com/a/b/tree/${SHA}?q=1`, 'claude://x']) {
      await expect(c.handlers()['skills.openOrigin']!({ url })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(ports.openUrl).not.toHaveBeenCalled();
  });

  it('switches an agent with the version just read and explains a plan limit', async () => {
    const { c, state } = await running();
    state.cdcAnswer['/agents/agt_1'] = [200, { ...AGENT, status: 'wylaczony', version: 4 }];
    expect(await c.handlers()['skills.agentStatus']!({ id: 'agt_1', status: 'wylaczony' })).toEqual({ ok: true });
    expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'PATCH', path: '/agents/agt_1', body: { status: 'wylaczony' }, ifMatch: '"3"' });
    state.cdcAnswer['/agents/agt_1'] = [403, { code: 'PLAN_LIMIT', limit: 2, kind: 'agentsPerPerson' }];
    await expect(c.handlers()['skills.agentStatus']!({ id: 'agt_1', status: 'aktywny' })).rejects.toMatchObject({ code: 'AGENT_STATUS' });
    await expect(c.handlers()['skills.agentStatus']!({ id: 'agt_1', status: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  describe('Nauka z poprawek', () => {
    const RULES = { firma: [{ id: 1, scope: 'firma', n: 1, versions: 1, text: 'Kwoty z groszami.' }], osoba: [{ id: 7, scope: 'osoba', ownerSub: ME, n: 1, versions: 1, text: 'Pisma od „Dzień dobry”.' }], limits: { workRulesPerPerson: 3 } };
    const PROPOSAL = { id: 8, sub: ME, sessionId: 's', level: 'osoba', text: 'Faktury z <NIP> na białą listę.', source: 'auto_memory', quote: '', sourceNote: { file: 'feedback_faktury.md', text: 'notatka' }, status: 'nowa', createdAt: '2026-12-17T09:00:00Z' };

    it('reads the proposals and the rules from CDC and changes nothing', async () => {
      const { c, state } = await running();
      state.cdcAnswer['/me/work-rules'] = [200, RULES];
      state.cdcAnswer['/work-rule-proposals'] = [200, [PROPOSAL]];
      state.cdcAnswer['/me/items'] = [200, { items: [] }];
      const before = state.cdcCalls.length;
      const view = await c.handlers()['learning.list']!({}) as LearningView;
      expect(view.note).toBeNull();
      expect(view.proposals).toMatchObject([{ id: 8, source: 'auto_memory', note: { file: 'feedback_faktury.md', text: 'notatka' }, command: '/cognifly:naucz-przyjmij 8' }]);
      expect(view.firm).toMatchObject([{ id: 1, text: 'Kwoty z groszami.' }]);
      expect(view.mine).toMatchObject([{ id: 7 }]);
      expect(view.mineCount).toBe('1 z 3');
      const calls = state.cdcCalls.slice(before);
      expect(calls.map((x) => [x.method, x.path]).sort()).toEqual([['GET', '/me/items'], ['GET', '/me/work-rules'], ['GET', '/work-rule-proposals']]);
    });

    it('says CDC does not answer instead of failing', async () => {
      const { c, state } = await running();
      state.cdcDown = true;
      const view = await c.handlers()['learning.list']!({}) as LearningView;
      expect([view.proposals, view.firm, view.mine]).toEqual([null, null, null]);
      expect(view.note).toMatch(/^CDC nie odpowiada/);
    });

    it('shows a 403 PLAN_LIMIT refusal', async () => {
      const { c, state } = await running();
      state.cdcAnswer['/me/work-rules'] = [403, { code: 'PLAN_LIMIT', limit: 3, kind: 'workRulesPerPerson' }];
      state.cdcAnswer['/work-rule-proposals'] = [200, []];
      state.cdcAnswer['/me/items'] = [200, { items: [] }];
      const view = await c.handlers()['learning.list']!({}) as LearningView;
      expect(view.proposals).toEqual([]);
      expect(view.note).toBe('Osiągnięto limit planu firmy (3). Zmienia go administrator firmy w Platformie.');
    });

    it('"Przyjmij" accepts in CDC, then removes the note from Claude\'s memory in the company folder', async () => {
      const { c, state, hw } = await running();
      state.cdcAnswer['/work-rule-proposals'] = [200, [PROPOSAL]];
      state.cdcAnswer['/accept'] = [200, { proposal: { ...PROPOSAL, status: 'przyjeta' }, rule: { id: 9, scope: 'osoba', n: 1, versions: 1, text: PROPOSAL.text } }];
      const out = await c.handlers()['learning.decide']!({ id: 8, decision: 'przyjmij' }) as ActionResult;
      expect(out).toEqual({ ok: true, text: 'Propozycja 8 przyjęta. Reguła 9 obowiązuje od następnej sesji. Usunięto notatkę feedback_faktury.md z pamięci Claude.' });
      expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'POST', path: '/work-rule-proposals/8/accept' });
      expect(hw.forgetCalls).toEqual([[COMPANY_ROOT, 'feedback_faktury.md']]);
    });

    it('a refused decision leaves the memory alone; bad parameters are refused', async () => {
      const { c, state, hw } = await running();
      state.cdcAnswer['/work-rule-proposals'] = [200, [PROPOSAL]];
      state.cdcAnswer['/reject'] = [404, { code: 'NOT_FOUND' }];
      expect(await c.handlers()['learning.decide']!({ id: 8, decision: 'odrzuc' })).toEqual({ ok: false, text: 'Nie ma takiej propozycji albo reguły (albo nie jest Twoja).' });
      expect(hw.forgetCalls).toEqual([]);
      for (const bad of [{ id: 8, decision: 'usun' }, { id: '8', decision: 'przyjmij' }, { id: 0, decision: 'odrzuc' }]) {
        await expect(c.handlers()['learning.decide']!(bad)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }
      await expect(c.handlers()['learning.undoItem']!({ kind: 'skill', handle: 'moj-pisma' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('"Cofnij" a private skill pins the earlier release, downloads it and checks the source', async () => {
      const { c, state, hw } = await running();
      state.cdcAnswer['/me/items'] = [200, { items: [{ kind: 'skill', id: 'skl_1', handle: 'pisma', scope: 'osoba', source: 'heartwood', n: 2 }] }];
      state.cdcAnswer['/skills/skl_1/releases'] = [200, [{ n: 1, pinned: false }, { n: 2, pinned: true }]];
      state.cdcAnswer['/pin'] = [200, {}];
      const out = await c.handlers()['learning.undoItem']!({ kind: 'skill', handle: 'pisma' }) as ActionResult;
      expect(out.ok).toBe(false); // pinned, but the source could not follow: shown as a problem
      expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'POST', body: { n: 1 } });
      // list before the pin, download, list after (the fake client installs nothing: the source stays)
      expect(hw.skillCalls.slice(-3)).toEqual([null, '', null]);
      expect(out.text).toContain('Wydanie 1 jest przypięte, ale nie udało się go pobrać');
    });

    it('"Przywróć wydanie" pins the newer release n; a bad n is refused', async () => {
      const { c, state } = await running();
      state.cdcAnswer['/me/items'] = [200, { items: [{ kind: 'skill', id: 'skl_1', handle: 'pisma', scope: 'osoba', source: 'heartwood', n: 1 }] }];
      state.cdcAnswer['/skills/skl_1/releases'] = [200, [{ n: 1, pinned: true }, { n: 2, pinned: false }]];
      state.cdcAnswer['/pin'] = [200, {}];
      const out = await c.handlers()['learning.undoItem']!({ kind: 'skill', handle: 'pisma', n: 2 }) as ActionResult;
      expect(state.cdcCalls.at(-1)).toMatchObject({ method: 'POST', body: { n: 2 } });
      expect(out.text).toMatch(/^Skill pisma wrócił do wydania 2\. .*\/cognifly:naucz-cofnij skill pisma 2 /);
      const before = state.cdcCalls.length;
      for (const n of [0, -1, 1.5, '2', null]) {
        await expect(c.handlers()['learning.undoItem']!({ kind: 'skill', handle: 'pisma', n })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }
      expect(state.cdcCalls.length).toBe(before);
    });

    it('reads the releases of each private item; one that fails only loses its latest release', async () => {
      const { c, state } = await running();
      state.cdcAnswer['/me/work-rules'] = [200, RULES];
      state.cdcAnswer['/work-rule-proposals'] = [200, []];
      state.cdcAnswer['/me/items'] = [200, { items: [
        { kind: 'skill', id: 'skl_1', handle: 'pisma', scope: 'osoba', source: 'heartwood', n: 1 },
        { kind: 'skill', id: 'skl_2', handle: 'umowy', scope: 'osoba', source: 'heartwood', n: 2 },
        { kind: 'skill', id: 'skl_3', handle: 'firmowy', scope: 'firma', source: 'heartwood', n: 1 },
      ] }];
      state.cdcAnswer['/skills/skl_1/releases'] = [200, [{ n: 1, pinned: true }, { n: 3, pinned: false }, { n: 2, pinned: false }]];
      state.cdcAnswer['/skills/skl_2/releases'] = [500, { code: 'BLAD' }];
      const before = state.cdcCalls.length;
      const view = await c.handlers()['learning.list']!({}) as LearningView;
      expect(view.items).toEqual([{ kind: 'skill', handle: 'pisma', n: 1, latest: 3 }, { kind: 'skill', handle: 'umowy', n: 2, latest: null }]);
      expect(view.note).toBeNull();
      expect(view.firm).toMatchObject([{ id: 1 }]);
      // the company's item is not read
      expect(state.cdcCalls.slice(before).filter((x) => x.path.endsWith('/releases')).map((x) => x.path).sort()).toEqual(['/skills/skl_1/releases', '/skills/skl_2/releases']);
    });

    it('"Przejrzyj w Claude" opens a new session in the company folder with /cognifly:naucz', async () => {
      const { c, ports, hw } = await running();
      await c.handlers()['learning.review']!({});
      const url = new URL(vi.mocked(ports.openUrl).mock.calls.at(-1)![0]);
      expect(`${url.protocol}//${url.host}${url.pathname}`).toBe('claude://code/new');
      expect(url.searchParams.get('q')).toBe('/cognifly:naucz');
      expect(url.searchParams.get('folder')).toBe(COMPANY_ROOT);
      hw.state = 'no_service';
      vi.mocked(ports.heartwood.info).mockResolvedValue({ state: 'no_service', root: '' } as never);
      await expect(c.handlers()['learning.review']!({})).rejects.toMatchObject({ code: 'NOT_READY' });
    });
  });
});

describe('Controller: refresh races', () => {
  const pilot = { firma: 'pilot', osoba: 'michal', tryb: 'cdc' };
  const acme = { firma: 'acme', osoba: 'mr', tryb: 'cdc' };
  /** Lets pending promises and zero timers run. */
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));
  /** A gate and its release. */
  const gate = () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    return { held, release };
  };

  it('a_poll_of_the_old_company_does_not_fill_the_view_of_the_new_one', async () => {
    const { c, state } = setup({ tasks: [task(1)] });
    state.firmy = [pilot, acme];
    await c.start();
    const g = gate();
    state.tasksGate = g.held;
    const running = c.poll();
    await settle();
    state.tasks = [task(2, 'wolne', { org: 'acme' })];
    await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
    const asked = c.poll(); // the refresh the person asks for after the switch
    g.release();
    await running;
    expect(await asked).toMatchObject({ company: 'acme', tasks: [task(2, 'wolne', { org: 'acme' })] });
  });

  it('a_status_read_of_the_old_company_does_not_repaint_the_cleared_files_view', async () => {
    const { c, state, hw, views } = setup({ workFolder: '/Users/m/repo', tasks: [] });
    state.firmy = [pilot, acme];
    await c.start();
    const g = gate();
    hw.callGate = g.held;
    const refreshing = c.handlers()['files.refresh']!({});
    await settle();
    const before = views.length;
    hw.reply = (req) => (req.cmd === 'status' ? { ...STATUS_REPLY, conflicts: [] } : { ok: true });
    await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
    g.release();
    await refreshing;
    await settle();
    // the first (pilot) status carried a conflict; nothing painted after the files view was cleared may show it
    const cleared = views.findIndex((v, i) => i >= before && v.files.status === null);
    expect(cleared).toBeGreaterThan(-1);
    expect(views.slice(cleared).filter((v) => (v.files.status?.conflicts.length ?? 0) > 0)).toEqual([]);
  });

  it('a_task_action_refreshes_with_a_poll_that_began_after_it', async () => {
    const { c, state } = setup({ tasks: [task(1)] });
    await c.start();
    const g = gate();
    state.tasksGate = g.held;
    const running = c.poll(); // reads the task as it is before the action
    await settle();
    state.tasks = [task(1, 'w_trakcie', { ownerSub: ME, version: 99 })];
    const taken = c.handlers()['inbox.take']!({ id: id(1) });
    await settle();
    g.release();
    await running;
    await taken;
    await vi.waitFor(() => expect(c.current().tasks[0]).toMatchObject({ state: 'w_trakcie', version: 99 }));
  });
});

describe('Controller: company choice and refusals', () => {
  const pilot = { firma: 'pilot', osoba: 'michal', tryb: 'cdc' };
  const acme = { firma: 'acme', osoba: 'mr', tryb: 'cdc' };
  const beta = { firma: 'beta', osoba: 'mb', tryb: 'przerwa' };

  it('a_company_not_in_cdc_chosen_on_purpose_stays_the_company', async () => {
    const { c, state, ports } = setup({ workFolder: '/Users/m/repo', tasks: [task(1)], company: 'beta' });
    state.firmy = [pilot, beta];
    expect(await c.start()).toMatchObject({ chooseCompany: true, company: 'beta' });
    await c.handlers()['config.setCompany']!({ company: 'beta', yes: true });
    const v = await c.poll();
    expect(v).toMatchObject({ chooseCompany: false, company: 'beta', taskMode: 'przerwa' });
    expect((await c.poll()).chooseCompany).toBe(false);
    expect(ports.heartwood.info).toHaveBeenLastCalledWith('beta');
  });

  it('picking_a_company_clears_the_choice_block_even_when_identity_does_not_answer', async () => {
    const { c, state } = setup({ tasks: [task(1)], company: 'gone' });
    state.firmy = [pilot, acme];
    state.access = new TypeError('offline');
    expect(await c.start()).toMatchObject({ chooseCompany: true });
    expect(c.current().blocked).not.toBeNull();
    await c.handlers()['config.setCompany']!({ company: 'acme', yes: true });
    expect(c.current()).toMatchObject({ blocked: null, company: 'acme', chooseCompany: false });
  });

  it('a_403_no_access_from_ja_says_so_instead_of_no_connection', async () => {
    const { c, state } = setup({ tasks: [] });
    state.apiError = { kod: 'BRAK_DOSTEPU' };
    const v = await c.start();
    expect(v.offline).toBe(false);
    expect(v.tasksNote).toMatch(/konta nie ma w CogniFly/);
  });
});

describe('Controller: daemon status and service state', () => {
  it('a_status_the_daemon_refuses_or_garbles_gives_its_code_to_the_banner', async () => {
    const { c, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
    hw.reply = (req) => (req.cmd === 'status' ? { ok: true, running: 'yes' } : { ok: true });
    expect((await c.start()).files).toMatchObject({ status: null, statusError: 'BAD_STATUS' });
    hw.reply = (req) => (req.cmd === 'status' ? { ok: false, code: 'BAD_RESPONSE' } : { ok: true });
    expect((await c.poll()).files).toMatchObject({ status: null, statusError: 'BAD_RESPONSE' });
    hw.reply = (req) => (req.cmd === 'status' ? STATUS_REPLY : { ok: true });
    expect((await c.poll()).files.statusError ?? null).toBeNull();
  });

  it('not_installed_is_tried_again_at_the_next_poll', async () => {
    const { c, ports, hw } = setup({ workFolder: '/Users/m/repo', tasks: [] });
    hw.state = 'not_installed';
    await c.start();
    expect(c.current().files.info.state).toBe('not_installed');
    hw.state = 'running';
    const v = await c.poll();
    expect(ports.heartwood.info).toHaveBeenCalledTimes(2);
    expect(v.files.info.state).toBe('running');
  });
});
