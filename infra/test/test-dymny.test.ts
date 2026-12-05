import { describe, expect, test, vi } from 'vitest';
import type { Task } from '@cognifly/wspolne/api';
import { CdcError, type CdcClient } from '@cognifly/wspolne/cdc';
import { SCENARIOS, readSmokeOptions, smoke, type SmokeDeps, type SmokeOptions, type Who } from '../skrypty/test-dymny.js';

const OPTS: SmokeOptions = {
  firma: 'pilot', etap: 'test', apply: true, cdcUrl: 'https://cdc.example.test', cdcIntUrl: 'https://int.example.test', apiUrl: 'https://api.example.test',
  region: 'eu-central-1', s7Task: '', tokens: { A: 'tok-a', B: 'tok-b', maszyna: 'tok-m' }, subA: 'sub-a', subB: 'sub-b',
};
const GATE_OK = { ok: true, brak: [], ostrzezenia: [] };

interface World { tasks: Map<string, Task>; notes: Array<{ sub: string; taskId: string }>; contexts: Map<string, string>; calls: string[] }

/** In-memory CDC with the rules the smoke test relies on. */
function fakeCdc(opts: { noContext?: boolean; leakContext?: boolean } = {}) {
  const w: World = { tasks: new Map(), notes: [], contexts: new Map(), calls: [] };
  const subOf = (who: Who) => (who === 'A' ? 'sub-a' : who === 'B' ? 'sub-b' : 'sub-m');
  const get = (id: string) => w.tasks.get(id) ?? (() => { throw new CdcError(404); })();
  const put = (t: Task) => { w.tasks.set(t.id, { ...t, version: t.version + 1 }); return w.tasks.get(t.id)!; };
  let n = 0;
  const client = (who: Who): CdcClient => ({
    create: async (b) => {
      w.calls.push(`${who}.create`);
      const id = `zad_${String(++n).padStart(12, '0')}`;
      const t: Task = { id, org: 'pilot', title: b.title, description: b.description ?? '', state: 'wolne', version: 1, candidates: b.candidates,
        requester: subOf(who), createdAt: 'x', updatedAt: 'x' };
      w.tasks.set(id, t);
      return t;
    },
    mine: async () => [...w.tasks.values()].filter((t) => t.candidates.includes(subOf(who))),
    task: async (id) => get(id),
    take: async (id) => {
      w.calls.push(`${who}.take`);
      const t = get(id);
      if (t.state !== 'wolne') throw new CdcError(409, { powod: 'ZAJETE', dane: { wlasciciel: 'Ola' } });
      const { alarm: _alarm, ...rest } = t;
      return put({ ...rest, state: 'w_trakcie', ownerSub: subOf(who) });
    },
    state: async (id, b) => {
      w.calls.push(`${who}.state:${b.state}`);
      const t = get(id);
      if (b.state === 'do_akceptacji' && b.acceptor) w.notes.push({ sub: b.acceptor, taskId: id });
      return put({ ...t, state: b.state, ...(b.acceptor ? { acceptorSub: b.acceptor } : {}),
        ...(b.state === 'w_trakcie' && b.note ? { review: { note: b.note, by: subOf(who), at: 'x' } } : {}) });
    },
    release: async (id, b) => {
      w.calls.push(`${who}.release`);
      if (who === 'maszyna') throw new CdcError(403, { powod: 'TYLKO_OSOBA' });
      const t = get(id);
      const { ownerSub: _o, ...rest } = t;
      if (b.to) w.notes.push({ sub: b.to, taskId: id });
      return put({ ...rest, state: 'wolne', candidates: b.to ? [b.to] : t.candidates,
        ...(b.note && !b.to ? { returned: { note: b.note, by: subOf(who), at: 'x' } } : {}) });
    },
    patch: async () => { throw new Error('unused'); },
    addResult: async (id, b) => { w.contexts.set(`result|${id}`, b.text); return { id: 'r1' }; },
    results: async (id) => (w.contexts.has(`result|${id}`) ? [{ text: 'x' }] : []),
    events: async () => [{ type: 'created' }],
    contextPut: async (id, slot, b) => {
      if (opts.noContext) throw new CdcError(404, { powod: 'BRAK_MAGAZYNU' });
      w.contexts.set(`${subOf(who)}|${id}|${slot}`, b.tekst);
    },
    contextGet: async (id, slot) => {
      if (opts.noContext) return null;
      const text = w.contexts.get(`${subOf(who)}|${id}|${slot}`) ?? (opts.leakContext ? w.contexts.get(`${subOf('A')}|${id}|${slot}`) : undefined);
      return text === undefined ? null : { tekst: text, zapisano: 'x', maszyna: 'm' };
    },
    contextDelete: async (id, slot) => { w.contexts.delete(`${subOf(who)}|${id}|${slot}`); },
    contextList: async () => ({
      items: [...w.contexts.keys()].filter((k) => k.startsWith(`${subOf(who)}|`)).map((k) => ({ zadanie: k.split('|')[1]!, slot: k.split('|')[2] as 'package', zapisano: 'x', maszyna: 'm' })),
    }),
    notifications: async () => {
      const items = w.notes.filter((x) => x.sub === subOf(who)).map((x, i) => ({ id: `n${i}`, type: 't', taskId: x.taskId, title: 't', createdAt: 'x' }));
      return { items, unread: items.length };
    },
    markRead: async (ids) => ids.length,
  });
  const deps: SmokeDeps = {
    client: vi.fn(client),
    gate: vi.fn(async () => GATE_OK),
    legacyCall: vi.fn(async () => ({ status: 426, body: { kod: 'WYMAGA_AKTUALIZACJI' } })),
  };
  return { w, deps };
}

const run = async (o: SmokeOptions, deps: SmokeDeps) => {
  const lines: string[] = [];
  const code = await smoke(o, deps, (s) => lines.push(s), 'r1');
  return { code, text: lines.join('\n'), lines };
};
const line = (text: string, id: string) => text.split('\n').find((l) => l.startsWith(`${id} `) && /(OK|BLAD|POMINIETY|CZEKA|RECZNE):/.test(l)) ?? '';

describe('test dymny', () => {
  test('smoke_dry_run_prints_the_plan_and_makes_no_call', async () => {
    const { deps } = fakeCdc();
    const r = await run({ ...OPTS, apply: false }, deps);
    expect(r.code).toBe(0);
    expect(deps.client).not.toHaveBeenCalled();
    expect(deps.gate).not.toHaveBeenCalled();
    expect(deps.legacyCall).not.toHaveBeenCalled();
    for (const s of SCENARIOS) expect(r.text).toContain(`${s.id} ${s.title}`);
    expect(SCENARIOS.map((s) => s.id)).toEqual(Array.from({ length: 14 }, (_, i) => `S${i + 1}`));
    expect(r.text).toContain('PODGLĄD');
    expect(r.text).toContain('ręcznie:');
  });

  test('smoke_makes_no_call_without_wykonaj_even_with_tokens', async () => {
    const o = readSmokeOptions(['--firma', 'pilot'], { CDC_URL: 'https://cdc.example.test', CDC_TOKEN_A: 'a', CDC_TOKEN_B: 'b', CDC_SUB_A: 'sa', CDC_SUB_B: 'sb' });
    expect(o.apply).toBe(false);
    const { deps } = fakeCdc();
    await run(o, deps);
    expect(deps.client).not.toHaveBeenCalled();
  });

  test('smoke_runs_s1_to_s14_client_column_and_cancels_its_tasks', async () => {
    const { deps, w } = fakeCdc();
    const r = await run(OPTS, deps);
    expect(r.code).toBe(0);
    for (const id of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S10', 'S11', 'S12', 'S13', 'S14']) expect(line(r.text, id), id).toContain(' OK:');
    expect(line(r.text, 'S7')).toContain('CZEKA');
    expect(line(r.text, 'S7')).toContain('--s7-zadanie zad_');
    expect(line(r.text, 'S8')).toContain('RECZNE');
    expect(line(r.text, 'S9')).toContain('POMINIETY');
    // Only the S7 task (kept for the second run) stays open; the others are cancelled.
    const open = [...w.tasks.values()].filter((t) => t.state !== 'anulowane');
    expect(open.map((t) => t.title)).toEqual(['[dymny r1] S7']);
    expect(r.text).toContain('docs/przepiecie-na-cdc.md');
  });

  test('smoke_s7_and_s9_use_the_task_of_the_earlier_run', async () => {
    const { deps, w } = fakeCdc();
    w.tasks.set('zad_aaaaaaaaaaaa', { id: 'zad_aaaaaaaaaaaa', org: 'pilot', title: 't', description: '', state: 'wolne', version: 1,
      candidates: ['sub-a', 'sub-b'], alarm: { kind: 'nikt_nie_wzial', at: '2026-12-01T10:10:00Z' }, createdAt: 'x', updatedAt: 'x' });
    const r = await run({ ...OPTS, s7Task: 'zad_aaaaaaaaaaaa' }, deps);
    expect(line(r.text, 'S7')).toContain(' OK:');
    expect(line(r.text, 'S9')).toContain(' OK:');
    expect(w.tasks.get('zad_aaaaaaaaaaaa')!.alarm).toBeUndefined();
  });

  test('smoke_s13_s14_skipped_with_message_when_context_routes_are_missing', async () => {
    const { deps } = fakeCdc({ noContext: true });
    const r = await run(OPTS, deps);
    expect(r.code).toBe(0);
    for (const id of ['S13', 'S14']) {
      expect(line(r.text, id), id).toContain('POMINIETY');
      expect(line(r.text, id), id).toContain('odroczone');
    }
  });

  test('smoke_s13_fails_when_another_person_can_read_the_context', async () => {
    const { deps } = fakeCdc({ leakContext: true });
    const r = await run(OPTS, deps);
    expect(r.code).toBe(1);
    expect(line(r.text, 'S13')).toContain('BLAD');
    expect(line(r.text, 'S14')).toContain('BLAD');
    expect(line(r.text, 'S4')).toContain(' OK:');
  });

  test('smoke_failed_gate_fails_s12_and_the_others_continue', async () => {
    const { deps } = fakeCdc();
    deps.gate = vi.fn(async () => ({ ok: false, brak: ['brak skrzynki'], ostrzezenia: [] }));
    const r = await run(OPTS, deps);
    expect(r.code).toBe(1);
    expect(line(r.text, 'S12')).toContain('brak skrzynki');
    expect(line(r.text, 'S14')).toContain(' OK:');
  });

  test('smoke_skips_s10_without_machine_token_and_s11_without_api_url', async () => {
    const { deps } = fakeCdc();
    const r = await run({ ...OPTS, tokens: { ...OPTS.tokens, maszyna: '' }, apiUrl: '' }, deps);
    expect(line(r.text, 'S10')).toContain('POMINIETY');
    expect(line(r.text, 'S11')).toContain('POMINIETY');
    expect(r.code).toBe(0);
  });

  test('smoke_s11_fails_when_the_retired_route_does_not_answer_426', async () => {
    const { deps } = fakeCdc();
    deps.legacyCall = vi.fn(async () => ({ status: 200, body: {} }));
    const r = await run(OPTS, deps);
    expect(line(r.text, 'S11')).toContain('BLAD');
  });
});

describe('readSmokeOptions', () => {
  const env = { CDC_URL: 'https://cdc.example.test', CDC_TOKEN_A: 'a', CDC_TOKEN_B: 'b', CDC_SUB_A: 'sa', CDC_SUB_B: 'sb' };

  test('requires --firma', () => {
    expect(() => readSmokeOptions([], env)).toThrow(/--firma/);
  });

  test('reads tokens and addresses from the environment only', () => {
    const o = readSmokeOptions(['--firma', 'pilot', '--wykonaj'], { ...env, CDC_TOKEN_MASZYNA: 'm', COGNIFLY_API_URL: 'https://api.example.test' });
    expect(o).toMatchObject({ apply: true, cdcUrl: env.CDC_URL, tokens: { A: 'a', B: 'b', maszyna: 'm' }, subA: 'sa', subB: 'sb', apiUrl: 'https://api.example.test' });
  });

  test('rejects_an_unknown_stage_and_a_non_https_cdc_address', () => {
    expect(() => readSmokeOptions(['--firma', 'pilot', '--etap', 'prod'], env)).toThrow(/Nieznany etap/);
    expect(() => readSmokeOptions(['--firma', 'pilot'], { ...env, COGNIFLY_ETAP: 'prod' })).toThrow(/Nieznany etap/);
    expect(() => readSmokeOptions(['--firma', 'pilot', '--cdc-url', 'http://cdc.example.test'], {})).toThrow(/https/);
    expect(readSmokeOptions(['--firma', 'pilot'], env).etap).toBe('test');
  });

  test('execute_run_starts_by_printing_the_target', async () => {
    const { deps } = fakeCdc();
    const r = await run(OPTS, deps);
    expect(r.lines[0]).toContain('"pilot"');
    expect(r.lines[0]).toContain('https://cdc.example.test');
  });

  test('wykonaj_needs_tokens_subs_and_an_https_address', () => {
    expect(() => readSmokeOptions(['--firma', 'pilot', '--wykonaj'], {})).toThrow(/CDC_URL.*CDC_TOKEN_A/);
    expect(() => readSmokeOptions(['--firma', 'pilot', '--wykonaj'], { ...env, CDC_URL: 'http://cdc.example.test' })).toThrow(/https/);
    expect(() => readSmokeOptions(['--firma', 'pilot'], {})).not.toThrow();
  });
});
