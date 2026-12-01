import { describe, expect, test, vi } from 'vitest';
import type { TaskV1 as Task } from '@cognifly/wspolne/v1';
import { IntError } from '../../serwer/src/heartwood/klient.js';
import {
  buildImport, escalationOf, flagProblem, migrate, moveWork, parseImportResult, readMigrateOptions, scheduleTime, titleOf,
  type EscalationSchedule, type FlagInfo, type ImportTask, type MigrateDeps, type MigrateOptions, type PersonRecord, type WorkClient,
} from '../skrypty/przenies-do-cdc.js';

const NOW = new Date('2026-12-01T12:00:00Z');
const PRZERWA: FlagInfo = { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 66_000) };
const PEOPLE: PersonRecord[] = [
  { osoba: 'michal', sub: 'sub-michal', active: true },
  { osoba: 'szymon', sub: 'sub-szymon', active: true },
];
/** A schedule of this company's task, firing 15 minutes after NOW. */
const sched = (id: string, o: Partial<EscalationSchedule> = {}): EscalationSchedule => ({
  name: `cognifly-test-esk-${id}`, taskId: id, firma: 'pilot', at: '2026-12-01T12:15:00.000Z', ...o,
});

const opts = (o: Partial<MigrateOptions> = {}): MigrateOptions => ({
  firma: 'pilot', etap: 'test', apply: true, printRule: false, personOfRule: 'michal',
  cdcIntUrl: 'https://int.example.test', heartwoodIntUrl: 'https://hw.example.test',
  scheduleGroup: 'cognifly-test-eskalacje', region: 'eu-central-1', ...o,
});
const task = (p: Partial<Task>): Task => ({
  id: 'zad_000000000001', firma: 'pilot', zdarzenieId: 'evt_1', kandydaci: ['michal'], stan: 'nowe',
  utworzono: '2026-11-30T10:00:00.000Z', opis: 'Nowy PR #12\nszczegóły', ...p,
});

/**
 * Fake dependencies; every write is a spy. Heartwood is faked like the real
 * one: a ref PUT on a `cdc:` work that was never created is 404 `WORK`.
 */
function fakes(o: { flag?: FlagInfo; tasks?: Task[]; people?: PersonRecord[]; schedules?: EscalationSchedule[] } = {}) {
  const deleted = new Set<string>();
  const works = new Set<string>();
  const deps = {
    readFlag: vi.fn(async () => o.flag ?? PRZERWA),
    readTasks: vi.fn(async () => o.tasks ?? [task({})]),
    readPeople: vi.fn(async () => o.people ?? PEOPLE),
    listEscalations: vi.fn(async () => (o.schedules ?? []).filter((x) => !deleted.has(x.name))),
    deleteEscalation: vi.fn(async (name: string) => { deleted.add(name); }),
    importTasks: vi.fn<MigrateDeps['importTasks']>(async (_f, ts) => ({ imported: ts.map((t) => t.id), skipped: [] })),
    work: {
      getWorkFiles: vi.fn<WorkClient['getWorkFiles']>(async () => ({ writer: null, closed: false, locks: [], hiddenLocks: 0, versions: [], refs: [] })),
      putWorkRef: vi.fn<WorkClient['putWorkRef']>(async (_org, id) => {
        if (id.startsWith('cdc:') && !works.has(id)) throw new IntError(404, 'NOT_FOUND', 'WORK');
      }),
      deleteWorkRef: vi.fn(async () => {}),
      putWork: vi.fn<WorkClient['putWork']>(async (_org, id) => { works.add(id); }),
    },
    now: () => NOW,
  } satisfies MigrateDeps;
  const lines: string[] = [];
  const writes = () => [deps.importTasks, deps.deleteEscalation, deps.work.putWorkRef, deps.work.deleteWorkRef, deps.work.putWork];
  return { deps, lines, log: (s: string) => lines.push(s), writes, works };
}
const imported = (f: ReturnType<typeof fakes>): ImportTask[] => f.deps.importTasks.mock.calls.flatMap((c) => c[1]);

describe('flag precondition', () => {
  test('import_refuses_without_przerwa_or_before_60s', async () => {
    const cases: FlagInfo[] = [
      { value: null, modifiedAt: null },
      { value: 'stare', modifiedAt: new Date(NOW.getTime() - 3_600_000) },
      { value: 'cdc', modifiedAt: new Date(NOW.getTime() - 3_600_000) },
      { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 30_000) },
      { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 64_000) },
      { value: 'przerwa', modifiedAt: null },
    ];
    for (const flag of cases) {
      const f = fakes({ flag });
      expect(await migrate(opts(), f.deps, f.log)).toBe(1);
      for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
      expect(f.lines.join('\n')).toContain('Odmowa');
    }
    const ok = fakes({ flag: { value: 'przerwa', modifiedAt: new Date(NOW.getTime() - 65_000) } });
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
      people: [{ osoba: 'michal', sub: 'sub-michal', active: true }, { osoba: 'szymon', active: true }],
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
    const deadlines = new Map([['zad_000000000001', '2026-12-01T12:15:00.000Z'], ['zad_000000000002', '2026-12-01T12:30:00.000Z']]);
    const { tasks, missing } = buildImport([
      task({ eskalujDo: [{ osoba: 'szymon', kanaly: ['email'] }] }),
      task({ id: 'zad_000000000002', stan: 'w_trakcie', wlasciciel: 'michal', eskalujDo: [{ osoba: 'szymon', kanaly: ['email'] }] }),
    ], PEOPLE, deadlines, NOW);
    expect(missing.size).toBe(0);
    expect(tasks[0]).toMatchObject({ escalateAt: '2026-12-01T12:15:00.000Z', escalateTo: ['sub-szymon'] });
    expect(tasks[1]).not.toHaveProperty('escalateAt');
    expect(tasks[1]).not.toHaveProperty('escalateTo');
  });

  test('deadline_comes_from_the_schedule_and_the_schedule_is_deleted_after_the_import', async () => {
    const order: string[] = [];
    const f = fakes({ schedules: [sched('zad_000000000001')] });
    f.deps.importTasks.mockImplementation(async (_f, ts) => { order.push('import'); return { imported: ts.map((t) => t.id), skipped: [] }; });
    f.deps.deleteEscalation.mockImplementation(async () => { order.push('delete'); });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(imported(f)[0]!.escalateAt).toBe('2026-12-01T12:15:00.000Z');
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
    expect(f.deps.work.putWorkRef).toHaveBeenCalledTimes(2); // 404 WORK, work created, retried once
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

  const withRef = (f: ReturnType<typeof fakes>) => f.deps.work.getWorkFiles.mockResolvedValue({
    writer: null, closed: false, locks: [], hiddenLocks: 0, versions: [], refs: [ref('Zadania/a.docx')],
  });

  test('missing_cdc_work_is_created_then_the_ref_is_moved_and_it_is_logged', async () => {
    const f = fakes();
    withRef(f);
    const order: string[] = [];
    f.deps.work.putWork.mockImplementation(async (_o, id, st) => { order.push(`work ${id} ${st.closed}`); f.works.add(id); });
    f.deps.work.deleteWorkRef.mockImplementation(async () => { order.push('delete old ref'); });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(order).toEqual(['work cdc:zad_000000000001 false', 'delete old ref', 'work cognifly:zad_000000000001 true']);
    expect(f.deps.work.putWork).toHaveBeenCalledWith('pilot', 'cdc:zad_000000000001', { writer: null, closed: false });
    expect(f.lines.join('\n')).toMatch(/cdc:zad_000000000001.*założono/);
  });

  test('a_rerun_after_the_work_was_created_does_not_create_it_again', async () => {
    const f = fakes();
    withRef(f);
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    const creations = f.deps.work.putWork.mock.calls.filter((c) => c[1] === 'cdc:zad_000000000001');
    expect(creations).toHaveLength(1);
  });

  test('a_failed_work_creation_fails_the_run_and_the_old_work_stays_open_with_its_ref', async () => {
    const f = fakes();
    withRef(f);
    f.deps.work.putWork.mockRejectedValue(new IntError(500, 'BOOM'));
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    expect(f.deps.work.putWorkRef).toHaveBeenCalledTimes(1);
    expect(f.deps.work.deleteWorkRef).not.toHaveBeenCalled();
    expect(f.deps.work.putWork).not.toHaveBeenCalledWith('pilot', 'cognifly:zad_000000000001', expect.anything());
    expect(f.lines.join('\n')).toMatch(/Praca zad_000000000001: błąd/);
  });

  test('a_ref_404_other_than_work_is_not_retried', async () => {
    const f = fakes();
    withRef(f);
    f.deps.work.putWorkRef.mockRejectedValue(new IntError(404, 'NOT_FOUND'));
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    expect(f.deps.work.putWorkRef).toHaveBeenCalledTimes(1);
    expect(f.deps.work.putWork).not.toHaveBeenCalled();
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
    const f = fakes({ people: [{ osoba: 'michal', active: true }] });
    expect(await migrate(opts({ printRule: true }), f.deps, f.log)).toBe(1);
    expect(f.lines.join('\n')).toContain('michal');
    expect(f.lines.join('\n')).not.toContain('pilot-github-pr');
  });
});

describe('dry run', () => {
  test('dry_run_writes_nothing', async () => {
    const f = fakes({
      schedules: [sched('zad_000000000001')],
      flag: { value: 'stare', modifiedAt: null },
    });
    expect(await migrate(opts({ apply: false }), f.deps, f.log)).toBe(0);
    for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
    expect(f.deps.work.getWorkFiles).not.toHaveBeenCalled();
    expect(f.lines.join('\n')).toContain('usunięcia po potwierdzeniu importu: 1');
    expect(f.lines.join('\n')).toContain('PODGLĄD');
    expect(f.lines.join('\n')).toContain('Uwaga');
  });

  test('a_dry_run_still_lists_people_without_sub', async () => {
    const f = fakes({ people: [] });
    expect(await migrate(opts({ apply: false }), f.deps, f.log)).toBe(1);
  });
});

describe('CDC import answer and schedule names (final review f)', () => {
  test('parseImportResult accepts the CDC shape and refuses anything else in Polish', () => {
    const ok = { imported: ['zad_1'], skipped: [{ id: 'zad_2', reason: 'exists' }] };
    expect(parseImportResult(ok)).toEqual(ok);
    for (const bad of [null, {}, { imported: [] }, { skipped: [] }, { imported: 'x', skipped: [] }, [], 'ok']) {
      expect(() => parseImportResult(bad)).toThrow(/Nieoczekiwana odpowiedź CDC na import/);
    }
  });

  test('a malformed import answer stops the run before any schedule or work is touched', async () => {
    const f = fakes({ schedules: [sched('zad_000000000001')] });
    f.deps.importTasks.mockImplementation(async () => parseImportResult({ ok: true }));
    await expect(migrate(opts(), f.deps, f.log)).rejects.toThrow(/import/);
    expect(f.deps.deleteEscalation).not.toHaveBeenCalled();
    expect(f.deps.work.getWorkFiles).not.toHaveBeenCalled();
  });

  test('escalationOf keeps only schedules named prefix + zadanieId of their input', () => {
    const P = 'cognifly-test-esk-';
    const input = (z: string) => JSON.stringify({ firma: 'pilot', zadanieId: z });
    expect(escalationOf(`${P}zad_1`, P, input('zad_1'), 'at(2026-12-01T12:15:00)')).toEqual({
      name: `${P}zad_1`, taskId: 'zad_1', firma: 'pilot', at: '2026-12-01T12:15:00.000Z',
    });
    expect(escalationOf(`${P}zad_1`, P, input('zad_2'), undefined)).toBeNull();
    expect(escalationOf(`${P}zad_1`, P, JSON.stringify({ firma: 'pilot' }), undefined)).toBeNull();
    expect(escalationOf(`${P}zad_1`, P, 'nie json', undefined)).toBeNull();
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
    expect(() => readMigrateOptions(['--firma', 'pilot', '--etap', 'prod'], {})).toThrow(/Nieznany etap/);
    expect(() => readMigrateOptions(['--firma', 'pilot'], { COGNIFLY_ETAP: 'dev' })).toThrow(/Nieznany etap/);
    expect(readMigrateOptions(['--firma', 'pilot'], {})).toMatchObject({ apply: false, printRule: false, etap: 'test', scheduleGroup: 'cognifly-test-eskalacje' });
    expect(readMigrateOptions(['--firma', 'pilot', '--zastosuj', '--wypisz-regule'], { CDC_INT_URL: 'https://x' })).toMatchObject({ apply: true, printRule: true, cdcIntUrl: 'https://x' });
    expect(() => readMigrateOptions([], {})).toThrow(/--firma/);
  });
});

describe('schedules of other firms and of refused tasks (fix round 1)', () => {
  const A = 'zad_000000000001';
  const B = 'zad_000000000002';
  const FOREIGN = 'zad_0000000000ff';

  test('a_foreign_firm_schedule_is_never_deleted_in_dry_run_count_or_execute', async () => {
    const schedules = [sched(A), sched(FOREIGN, { firma: 'inna' }), sched('zad_0000000000fe', { firma: null })];
    const dry = fakes({ schedules });
    expect(await migrate(opts({ apply: false }), dry.deps, dry.log)).toBe(0);
    expect(dry.lines.join('\n')).toContain('usunięcia po potwierdzeniu importu: 1 (harmonogramów innych firm w grupie: 2');
    const f = fakes({ schedules });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(f.deps.deleteEscalation.mock.calls.map((c) => c[0])).toEqual([`cognifly-test-esk-${A}`]);
  });

  test('a_schedule_of_a_task_with_the_same_id_in_another_firm_does_not_give_a_deadline', async () => {
    const f = fakes({ schedules: [sched(A, { firma: 'inna', at: '2026-12-01T13:00:00.000Z' })] });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(imported(f)[0]!.escalateAt).toBe(NOW.toISOString());
    expect(f.deps.deleteEscalation).not.toHaveBeenCalled();
  });

  test('a_schedule_of_a_task_cdc_marked_invalid_stays_and_the_rerun_still_has_its_deadline', async () => {
    const f = fakes({ tasks: [task({ id: A }), task({ id: B })], schedules: [sched(A), sched(B, { at: '2026-12-01T12:40:00.000Z' })] });
    f.deps.importTasks.mockResolvedValueOnce({ imported: [A], skipped: [{ id: B, reason: 'invalid', field: 'candidates' }] });
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    expect(f.deps.deleteEscalation.mock.calls.map((c) => c[0])).toEqual([`cognifly-test-esk-${A}`]);
    // the operator repaired the data; the second run sees the schedule of B and sends its time
    f.deps.importTasks.mockClear();
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    const again = imported(f);
    expect(again.map((t) => t.id)).toEqual([A, B]);
    expect(again.find((t) => t.id === B)!.escalateAt).toBe('2026-12-01T12:40:00.000Z');
    expect(f.deps.deleteEscalation.mock.calls.map((c) => c[0])).toContain(`cognifly-test-esk-${B}`);
  });

  test('overdue_escalation_is_due_now_and_listed_in_dry_run_and_run', async () => {
    const tasks = [task({ id: A }), task({ id: B }), task({ id: 'zad_000000000003' })];
    const schedules = [sched(B, { at: '2026-12-01T11:00:00.000Z' }), sched('zad_000000000003')];
    for (const apply of [false, true]) {
      const f = fakes({ tasks, schedules });
      expect(await migrate(opts({ apply }), f.deps, f.log)).toBe(0);
      expect(f.lines.join('\n')).toContain(`Zaległa eskalacja`);
      expect(f.lines.join('\n')).toContain(`${A}, ${B}`);
      expect(f.lines.join('\n')).not.toMatch(/Zaległa eskalacja[^\n]*zad_000000000003/);
      if (apply) {
        const body = imported(f);
        expect(body[0]!.escalateAt).toBe(NOW.toISOString());
        expect(body[1]!.escalateAt).toBe(NOW.toISOString());
        expect(body[2]!.escalateAt).toBe('2026-12-01T12:15:00.000Z');
      }
    }
  });
});

describe('removed people (fix round 1)', () => {
  const REMOVED: PersonRecord = { osoba: 'ewa', sub: 'sub-ewa', active: false };

  test('a_removed_person_with_a_sub_on_a_finished_task_does_not_stop_the_import', async () => {
    const f = fakes({
      tasks: [task({ stan: 'zrobione', wlasciciel: 'ewa', nadawca: 'ewa', kandydaci: ['ewa', 'michal'] })],
      people: [...PEOPLE, REMOVED],
    });
    expect(await migrate(opts(), f.deps, f.log)).toBe(0);
    expect(imported(f)[0]).toMatchObject({ ownerSub: 'sub-ewa', requester: 'sub-ewa', candidates: ['sub-ewa', 'sub-michal'] });
  });

  test('a_removed_person_in_escalate_to_stops_before_any_write_with_its_own_message', async () => {
    const f = fakes({
      tasks: [task({ eskalujDo: [{ osoba: 'ewa', kanaly: ['email'] }] })],
      people: [...PEOPLE, REMOVED],
    });
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    for (const w of f.writes()) expect(w).not.toHaveBeenCalled();
    const out = f.lines.join('\n');
    expect(out).toContain('usunięte z firmy w escalateTo');
    expect(out).toContain('ewa: zad_000000000001');
    expect(out).not.toContain('Osoby bez sub');
  });

  test('a_person_without_any_sub_is_still_reported_as_missing_even_if_removed', async () => {
    const f = fakes({ tasks: [task({ wlasciciel: 'ewa', stan: 'w_trakcie' })], people: [...PEOPLE, { osoba: 'ewa', active: false }] });
    expect(await migrate(opts(), f.deps, f.log)).toBe(1);
    expect(f.lines.join('\n')).toContain('Osoby bez sub');
  });

  test('the_rule_never_names_a_removed_person', async () => {
    const f = fakes({ people: [{ osoba: 'michal', sub: 'sub-michal', active: false }] });
    expect(await migrate(opts({ printRule: true }), f.deps, f.log)).toBe(1);
  });
});
