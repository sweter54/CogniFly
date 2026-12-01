import { describe, expect, test, vi } from 'vitest';
import type { TaskV1 as Task } from '@cognifly/wspolne/v1';
import { IntError } from '../../serwer/src/heartwood/klient.js';
import {
  buildImport, flagProblem, migrate, moveWork, readMigrateOptions, scheduleTime, titleOf,
  type EscalationSchedule, type FlagInfo, type ImportTask, type MigrateDeps, type MigrateOptions, type WorkClient,
} from '../skrypty/przenies-do-cdc.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const PRZERWA: FlagInfo = { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 61_000) };
const PEOPLE = [
  { osoba: 'michal', sub: 'sub-michal' },
  { osoba: 'szymon', sub: 'sub-szymon' },
];

const opts = (o: Partial<MigrateOptions> = {}): MigrateOptions => ({
  firma: 'pilot', etap: 'test', apply: true, printRule: false, personOfRule: 'michal',
  cdcIntUrl: 'https://int.example.test', heartwoodIntUrl: 'https://hw.example.test',
  scheduleGroup: 'cognifly-test-eskalacje', region: 'eu-central-1', ...o,
});
const task = (p: Partial<Task>): Task => ({
  id: 'zad_000000000001', firma: 'pilot', zdarzenieId: 'evt_1', kandydaci: ['michal'], stan: 'nowe',
  utworzono: '2026-11-30T10:00:00.000Z', opis: 'Nowy PR #12\nszczegóły', ...p,
});

/** Fake dependencies; every write is a spy. */
function fakes(o: { flag?: FlagInfo; tasks?: Task[]; people?: typeof PEOPLE | { osoba: string; sub?: string }[]; schedules?: EscalationSchedule[] } = {}) {
  const deps = {
    readFlag: vi.fn(async () => o.flag ?? PRZERWA),
    readTasks: vi.fn(async () => o.tasks ?? [task({})]),
    readPeople: vi.fn(async () => o.people ?? PEOPLE),
    listEscalations: vi.fn(async () => o.schedules ?? []),
    deleteEscalation: vi.fn(async () => {}),
    importTasks: vi.fn<MigrateDeps['importTasks']>(async (_f, ts) => ({ imported: ts.map((t) => t.id), skipped: [] })),
    work: {
      getWorkFiles: vi.fn<WorkClient['getWorkFiles']>(async () => ({ writer: null, closed: false, locks: [], hiddenLocks: 0, versions: [], refs: [] })),
      putWorkRef: vi.fn(async () => {}), deleteWorkRef: vi.fn(async () => {}), putWork: vi.fn(async () => {}),
    },
    now: () => NOW,
  } satisfies MigrateDeps;
  const lines: string[] = [];
  const writes = () => [deps.importTasks, deps.deleteEscalation, deps.work.putWorkRef, deps.work.deleteWorkRef, deps.work.putWork];
  return { deps, lines, log: (s: string) => lines.push(s), writes };
}
const imported = (f: ReturnType<typeof fakes>): ImportTask[] => f.deps.importTasks.mock.calls.flatMap((c) => c[1]);

describe('flag precondition', () => {
  test('import_refuses_without_przerwa_or_before_60s', async () => {
    const cases: FlagInfo[] = [
      { value: null, modifiedAt: null },
      { value: 'stare', modifiedAt: new Date(NOW.getTime() - 3_600_000) },
      { value: 'cdc', modifiedAt: new Date(NOW.getTime() - 3_600_000) },
      { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 30_000) },
      { value: 'przerwa', modifiedAt: null },
    ];
    for (const flag of cases) {
      const f = fakes({ flag });
      expect(await migrate(opts(), f.deps, f.log)).toBe(1);
      for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
      expect(f.lines.join('\n')).toContain('Odmowa');
    }
    const ok = fakes({ flag: { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 60_000) } });
    expect(await migrate(opts(), ok.deps, ok.log)).toBe(0);
    expect(ok.deps.importTasks).toHaveBeenCalledTimes(1);
  });

  test('flagProblem_names_the_reason', () => {
    expect(flagProblem({ value: 'cdc', modifiedAt: NOW }, NOW)).toContain('cdc');
    expect(flagProblem({ value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 5_000) }, NOW)).toContain('5 s');
    expect(flagProblem(PRZERWA, NOW)).toBeNull();
  });
});

describe('people', () => {
  test('stops_on_person_without_sub_before_any_write', async () => {
    const f = fakes({
      tasks: [task({ kandydaci: ['michal', 'szymon'] }), task({ id: 'zad_000000000002', stan: 'w_trakcie', wlasciciel: 'ewa' })],
      people: [{ osoba: 'michal', sub: 'sub-michal' }, { osoba: 'szymon' }],
    });
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
    const out = f.lines.join('\n');
    expect(out).toContain('szymon: zad_000000000001');
    expect(out).toContain('ewa: zad_000000000002');
  });

  test('a_person_only_on_a_deleted_task_does_not_block', async () => {
    const f = fakes({ tasks: [task({}), task({ id: 'zad_000000000009', stan: 'usuniete', kandydaci: ['ewa'] })] });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
  });
});

describe('import body', () => {
  test('import_body_keeps_v1_state_names', async () => {
    const stany = ['nowe', 'wziete', 'w_trakcie', 'do_akceptacji', 'zrobione', 'eskalowane', 'odrzucone'] as const;
    const tasks = stany.map((stan, i) => task({
      id: `zad_00000000000${i + 1}`, stan, kandydaci: ['michal', 'szymon'],
      ...(stan === 'wziete' || stan === 'w_trakcie' || stan === 'do_akceptacji' ? { wlasciciel: 'michal' } : {}),
      ...(stan === 'do_akceptacji' ? { akceptujacy: 'szymon' } : {}),
      ...(stan === 'odrzucone' ? { odrzucenie: { osoba: 'szymon', powod: 'nie moje', czas: '2026-11-30T11:00:00.000Z' }, nadawca: 'michal' } : {}),
    }));
    const f = fakes({ tasks });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    const body = imported(f);
    expect(body.map((t) => t.state)).toEqual([...stany]);
    expect(body[0]).toMatchObject({ id: 'zad_000000000001', candidates: ['sub-michal', 'sub-szymon'], title: 'Nowy PR #12' });
    expect(body[1]!.ownerSub).toBe('sub-michal');
    expect(body[3]!.acceptorSub).toBe('sub-szymon');
    expect(body[6]).toMatchObject({ rejection: { note: 'nie moje', by: 'sub-szymon', at: '2026-11-30T11:00:00.000Z' }, requester: 'sub-michal' });
    expect(body[0]!.events[0]).toMatchObject({ at: '2026-11-30T10:00:00.000Z', kind: 'created' });
    expect(JSON.stringify(body)).not.toMatch(/"(michal|szymon)"/);
  });

  test('import_skips_usuniete', async () => {
    const f = fakes({ tasks: [task({}), task({ id: 'zad_000000000002', stan: 'usuniete' })] });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(imported(f).map((t) => t.id)).toEqual(['zad_000000000001']);
    expect(f.deps.work.getWorkFiles).toHaveBeenCalledTimes(1);
  });

  test('import_carries_escalation_deadline', () => {
    const subs = new Map([['michal', 'sub-michal'], ['szymon', 'sub-szymon']]);
    const deadlines = new Map([['zad_000000000001', '2026-12-01T10:15:00.000Z'], ['zad_000000000002', '2026-12-01T10:30:00.000Z']]);
    const { tasks, missing } = buildImport([
      task({ eskalujDo: [{ osoba: 'szymon', kanaly: ['email'] }] }),
      task({ id: 'zad_000000000002', stan: 'w_trakcie', wlasciciel: 'michal', eskalujDo: [{ osoba: 'szymon', kanaly: ['email'] }] }),
    ], subs, deadlines);
    expect(missing.size).toBe(0);
    expect(tasks[0]).toMatchObject({ escalateAt: '2026-12-01T10:15:00.000Z', escalateTo: ['sub-szymon'] });
    expect(tasks[1]).not.toHaveProperty('escalateAt');
    expect(tasks[1]).not.toHaveProperty('escalateTo');
  });

  test('deadline_comes_from_the_schedule_and_the_schedule_is_deleted_after_the_import', async () => {
    const order: string[] = [];
    const f = fakes({ schedules: [{ name: 'cognifly-test-esk-zad_000000000001', taskId: 'zad_000000000001', at: '2026-12-01T10:15:00.000Z' }] });
    f.deps.importTasks.mockImplementation(async (_f, ts) => { order.push('import'); return { imported: ts.map((t) => t.id), skipped: [] }; });
    f.deps.deleteEscalation.mockImplementation(async () => { order.push('delete'); });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(imported(f)[0]!.escalateAt).toBe('2026-12-01T10:15:00.000Z');
    expect(f.deps.deleteEscalation).toHaveBeenCalledWith('cognifly-test-esk-zad_000000000001');
    expect(order).toEqual(['import', 'delete']);
  });

  test('an_invalid_task_in_cdc_fails_the_run_but_the_others_are_finished', async () => {
    const f = fakes({ tasks: [task({}), task({ id: 'zad_000000000002' })] });
    f.deps.importTasks.mockResolvedValue({
      imported: ['zad_000000000001'], skipped: [{ id: 'zad_000000000002', reason: 'invalid', field: 'candidates' }],
    });
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    expect(f.deps.work.getWorkFiles).toHaveBeenCalledTimes(1);
    expect(f.lines.join('\n')).toContain('zad_000000000002 (invalid, pole candidates)');
  });
});

describe('work references', () => {
  const ref = (path: string, deleted = false) => ({ space: 'ws:wspolne', path, by: 'sub-michal', at: '2026-11-30T10:00:00Z', seq: 1, deleted });

  test('refs_moved_and_old_work_closed', async () => {
    const f = fakes();
    f.deps.work.getWorkFiles.mockResolvedValue({
      writer: 'sub-michal', closed: false, locks: [], hiddenLocks: 0, versions: [], refs: [ref('Zadania/a.docx'), ref('Zadania/b.docx', true)],
    });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(f.deps.work.getWorkFiles).toHaveBeenCalledWith('pilot', 'cognifly:zad_000000000001');
    expect(f.deps.work.putWorkRef).toHaveBeenCalledTimes(1);
    expect(f.deps.work.putWorkRef).toHaveBeenCalledWith('pilot', 'cdc:zad_000000000001', { space: 'ws:wspolne', path: 'Zadania/a.docx' });
    expect(f.deps.work.deleteWorkRef).toHaveBeenCalledWith('pilot', 'cognifly:zad_000000000001', { space: 'ws:wspolne', path: 'Zadania/a.docx' });
    expect(f.deps.work.putWork).toHaveBeenCalledWith('pilot', 'cognifly:zad_000000000001', { writer: null, closed: true });
  });

  test('moveWork_adds_the_new_ref_before_removing_the_old_one_and_skips_missing_or_closed_work', async () => {
    const calls: string[] = [];
    const work = fakes().deps.work;
    work.getWorkFiles.mockResolvedValue({ writer: null, closed: true, locks: [], hiddenLocks: 0, versions: [], refs: [ref('a')] });
    work.putWorkRef.mockImplementation(async () => { calls.push('put'); });
    work.deleteWorkRef.mockImplementation(async () => { calls.push('delete'); });
    expect(await moveWork(work, 'pilot', 'zad_000000000001')).toBe(1);
    expect(calls).toEqual(['put', 'delete']);
    expect(work.putWork).not.toHaveBeenCalled();

    work.getWorkFiles.mockRejectedValue(new IntError(404, 'NOT_FOUND'));
    expect(await moveWork(work, 'pilot', 'zad_000000000002')).toBe(0);
    work.getWorkFiles.mockRejectedValue(new IntError(500, 'BOOM'));
    await expect(moveWork(work, 'pilot', 'zad_000000000003')).rejects.toThrow(/500/);
  });

  test('a_heartwood_failure_for_one_task_fails_the_run_and_the_next_task_still_runs', async () => {
    const f = fakes({ tasks: [task({}), task({ id: 'zad_000000000002' })] });
    f.deps.work.getWorkFiles.mockRejectedValueOnce(new IntError(500, 'BOOM'));
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    expect(f.deps.work.getWorkFiles).toHaveBeenCalledTimes(2);
  });
});

describe('rule', () => {
  test('rule_printed_with_subs_without_gate', async () => {
    const f = fakes({ flag: { value: 'stare', modifiedAt: null } });
    expect(await migrate(opts({ printRule: true, apply: false }), f.deps, f.log)).toBe(0);
    const rule = JSON.parse(f.lines.join('\n'));
    expect(rule).toMatchObject({
      id: 'pilot-github-pr', gdy: { zrodlo: 'github', typ: 'github.pr.*' },
      powiadom: { osoby: ['sub-michal'] }, przydziel: { osoby: ['sub-michal'] },
    });
    expect(f.deps.readFlag).not.toHaveBeenCalled();
    expect(f.deps.readTasks).not.toHaveBeenCalled();
    for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
  });

  test('rule_is_not_printed_when_the_person_has_no_sub', async () => {
    const f = fakes({ people: [{ osoba: 'michal' }] });
    expect(await migrate(opts({ printRule: true }), f.deps, f.log)).toBe(1);
    expect(f.lines.join('\n')).toContain('michal');
    expect(f.lines.join('\n')).not.toContain('pilot-github-pr');
  });
});

describe('dry run', () => {
  test('dry_run_writes_nothing', async () => {
    const f = fakes({
      schedules: [{ name: 'cognifly-test-esk-zad_000000000001', taskId: 'zad_000000000001', at: null }],
      flag: { value: 'stare', modifiedAt: null },
    });
    expect(await migrate(opts({ apply: false }), f.deps, f.log)).toBe(0);
    for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
    expect(f.deps.work.getWorkFiles).not.toHaveBeenCalled();
    expect(f.lines.join('\n')).toContain('PODGLĄD');
    expect(f.lines.join('\n')).toContain('Uwaga');
  });

  test('a_dry_run_still_lists_people_without_sub', async () => {
    const f = fakes({ people: [] });
    expect(await migrate(opts({ apply: false }), f.deps, f.log)).toBe(1);
  });
});

describe('helpers', () => {
  test('scheduleTime_reads_the_at_expression', () => {
    expect(scheduleTime('at(2026-12-01T10:15:00)')).toBe('2026-12-01T10:15:00.000Z');
    expect(scheduleTime('rate(1 hour)')).toBeNull();
    expect(scheduleTime(undefined)).toBeNull();
  });

  test('titleOf_takes_the_first_line_and_falls_back_to_the_id', () => {
    expect(titleOf('\n  Pierwsza linia \nDruga', 'zad_1')).toBe('Pierwsza linia');
    expect(titleOf('', 'zad_1')).toBe('Zadanie zad_1');
    expect([...titleOf('x'.repeat(400), 'zad_1')]).toHaveLength(300);
  });

  test('readMigrateOptions_defaults_to_a_preview', () => {
    expect(readMigrateOptions(['--firma', 'pilot'], {})).toMatchObject({ apply: false, printRule: false, etap: 'test', scheduleGroup: 'cognifly-test-eskalacje' });
    expect(readMigrateOptions(['--firma', 'pilot', '--zastosuj', '--wypisz-regule'], { CDC_INT_URL: 'https://x' })).toMatchObject({ apply: true, printRule: true, cdcIntUrl: 'https://x' });
    expect(() => readMigrateOptions([], {})).toThrow(/--firma/);
  });
});
