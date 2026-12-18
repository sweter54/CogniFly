import { describe, expect, test, vi } from 'vitest';
import { CdcError, type CdcClient, type WorkRuleProposal } from '../src/cdc.js';
import { cleanUpDecidedByOthers, decideProposal, learningRefusal, parseRelease, undoItem, undoRule, type DecideDeps } from '../src/nauka.js';

const P: WorkRuleProposal = {
  id: 8, sub: 'sub-ja', level: 'osoba', text: 'Pisma od „Dzień dobry”.', source: 'auto_memory', status: 'nowa',
  sourceNote: { file: 'feedback_pisma.md', text: 'n' }, createdAt: '2026-12-17T09:00:00Z',
};
const SKILL: WorkRuleProposal = { ...P, id: 9, level: 'skill', skill: { kind: 'skill', id: 'skl_1' }, text: 'Najpierw biała lista.' };
const ITEM = { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 2 };

/** A CDC client with only what a test sets. */
function client(over: Partial<CdcClient>): CdcClient {
  return over as CdcClient;
}

/** Deps around a client; the release answers `rel`. */
function deps(c: CdcClient, rel: Awaited<ReturnType<DecideDeps['release']>> = { ok: true, n: 3, id: 'skl_1', unchanged: false }) {
  const release = vi.fn(async () => rel);
  const forget = vi.fn(async (_file: string) => ({ file: true, line: true }));
  return { client: c, release, refusal: (e: unknown) => ({ stan: 'INNE', e }), forget, me: 'sub-ja' } satisfies DecideDeps;
}

const byId = (...ps: WorkRuleProposal[]) => new Map(ps.map((p) => [p.id, p]));

describe('learningRefusal', () => {
  test('reads_cdc_refusals_and_leaves_the_rest_to_the_caller', () => {
    expect(learningRefusal(new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 3, kind: 'workRulesPerPerson' } }))).toEqual({
      stan: 'LIMIT', rodzaj: 'workRulesPerPerson', limit: 3, komunikat: 'Osiągnięto limit firmy (workRulesPerPerson: 3).',
    });
    expect(learningRefusal(new CdcError(409, { code: 'CONFLICT', dane: { reason: 'DECIDED', status: 'odrzucona' } }))?.komunikat).toBe('Propozycja jest już odrzucona.');
    expect(learningRefusal(new CdcError(403, { code: 'FORBIDDEN', dane: { reason: 'ADMIN_ONLY' } }))?.stan).toBe('TYLKO_ADMIN');
    expect(learningRefusal(new CdcError(500))).toEqual({ stan: 'BLAD', kod: 'HTTP_500' });
    expect(learningRefusal(new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' }))).toBeNull();
    expect(learningRefusal(new CdcError(401))).toBeNull();
    expect(learningRefusal(new Error('x'))).toBeNull();
  });
});

describe('parseRelease', () => {
  test('reads_the_last_json_line_or_the_clients_own_lines', () => {
    expect(parseRelease(0, 'podgląd\n{"n":3,"id":"skl_1","unchanged":false}\n', '')).toEqual({ ok: true, n: 3, id: 'skl_1', unchanged: false });
    expect(parseRelease(0, '{"unchanged":true}', '')).toEqual({ ok: true, n: null, id: null, unchanged: true });
    expect(parseRelease(1, 'x', 'Sprawdzenie: brak opisu\n\n')).toEqual({ ok: false, linie: ['Sprawdzenie: brak opisu'] });
    expect(parseRelease(null, '', '')).toEqual({ ok: false, linie: ['heartwood skille wydaj nie odpowiedział.'] });
  });
});

describe('decideProposal: the note leaves memory only after a decision CDC confirmed', () => {
  test('ok_removes_that_note_once_refusals_and_errors_remove_nothing', async () => {
    const ok = deps(client({ rejectWorkRuleProposal: async () => ({ ...P, status: 'odrzucona' }) }));
    expect(await decideProposal(ok, 'odrzuc', 8, byId(P))).toMatchObject({ stan: 'OK', pamiec: { plik: 'feedback_pisma.md', usunieto: true, linia: true } });
    expect(ok.forget.mock.calls).toEqual([['feedback_pisma.md']]);
    const already = deps(client({}));
    expect(await decideProposal(already, 'przyjmij', 8, byId({ ...P, status: 'przyjeta' }))).toMatchObject({ stan: 'OK', juz: true, pamiec: { plik: 'feedback_pisma.md' } });
    const refused = deps(client({ acceptWorkRuleProposal: async () => { throw new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 3, kind: 'k' } }); } }));
    expect(await decideProposal(refused, 'przyjmij', 8, byId(P))).not.toHaveProperty('pamiec');
    expect(refused.forget).not.toHaveBeenCalled();
    const other = deps(client({}));
    expect(await decideProposal(other, 'przyjmij', 8, byId({ ...P, status: 'odrzucona' }))).toMatchObject({ stan: 'ROZSTRZYGNIETA' });
    expect(other.forget).not.toHaveBeenCalled();
    const noNote = deps(client({ rejectWorkRuleProposal: async () => ({ ...P, status: 'odrzucona', sourceNote: undefined }) }));
    expect(await decideProposal(noNote, 'odrzuc', 8, byId({ ...P, sourceNote: undefined }))).not.toHaveProperty('pamiec');
  });

  test('a_note_shared_by_two_proposals_stays_until_the_last_is_decided_case_from_the_pilot', async () => {
    const note = { file: 'korekty-nazwa-pliku.md', text: 'n' };
    const seven: WorkRuleProposal = { ...P, id: 7, sub: 'sub-ja', level: 'firma', replacesRuleId: 1, sourceNote: note };
    const eight: WorkRuleProposal = { ...P, id: 8, sub: 'sub-ja', sourceNote: note };
    const map = byId(seven, eight);
    const d = deps(client({
      acceptWorkRuleProposal: async (id: number) => ({ proposal: { ...map.get(id)!, status: 'przyjeta' as const } }),
      rejectWorkRuleProposal: async (id: number) => ({ ...map.get(id)!, status: 'odrzucona' as const }),
    }));
    expect(await decideProposal(d, 'przyjmij', 7, map)).toMatchObject({ stan: 'OK', pamiec: { plik: 'korekty-nazwa-pliku.md', zostaje: [8] } });
    expect(d.forget).not.toHaveBeenCalled();
    expect(map.get(7)!.status).toBe('przyjeta');
    expect(await decideProposal(d, 'odrzuc', 8, map)).toMatchObject({ stan: 'OK', pamiec: { plik: 'korekty-nazwa-pliku.md', usunieto: true } });
    expect(d.forget.mock.calls).toEqual([['korekty-nazwa-pliku.md']]);
  });

  test('keep_note_leaves_the_note_for_draft_items_still_in_the_flow_and_the_decision_stands', async () => {
    const note = { file: 'jpk-vat.md', text: 'n' };
    const eleven: WorkRuleProposal = { ...P, id: 11, sub: 'sub-ja', sourceNote: note };
    const map = byId(eleven);
    const d = deps(client({ acceptWorkRuleProposal: async () => ({ proposal: { ...eleven, status: 'przyjeta' as const } }) }));
    expect(await decideProposal(d, 'przyjmij', 11, map, { keepNote: true })).toMatchObject({ stan: 'OK', pamiec: { plik: 'jpk-vat.md', zostawiona: true } });
    expect(d.forget).not.toHaveBeenCalled();
    expect(map.get(11)!.status).toBe('przyjeta');
  });

  test('a_proposal_of_another_author_does_not_keep_the_note_an_unknown_author_does', async () => {
    const note = { file: 'a.md', text: 'n' };
    const mine: WorkRuleProposal = { ...P, id: 7, sub: 'sub-ja', sourceNote: note };
    const reject = async () => ({ ...mine, status: 'odrzucona' as const });
    const other = deps(client({ rejectWorkRuleProposal: reject }));
    expect((await decideProposal(other, 'odrzuc', 7, byId(mine, { ...P, id: 9, sub: 'sub-inny', level: 'firma', sourceNote: note }))).pamiec).toMatchObject({ usunieto: true });
    const unknown = deps(client({ rejectWorkRuleProposal: reject }));
    expect((await decideProposal(unknown, 'odrzuc', 7, byId(mine, { ...P, id: 9, sourceNote: note }))).pamiec).toEqual({ plik: 'a.md', zostaje: [9] });
    const decided = deps(client({ rejectWorkRuleProposal: reject }));
    expect((await decideProposal(decided, 'odrzuc', 7, byId(mine, { ...P, id: 9, sub: 'sub-ja', status: 'przyjeta', sourceNote: note }))).pamiec).toMatchObject({ usunieto: true });
  });

  test('a_failed_removal_keeps_the_decision_and_says_why', async () => {
    const d = deps(client({ rejectWorkRuleProposal: async () => ({ ...P, status: 'odrzucona' }) }));
    d.forget.mockRejectedValueOnce('WRITE_FAILED');
    expect(await decideProposal(d, 'odrzuc', 8, byId(P))).toMatchObject({ stan: 'OK', pamiec: { plik: 'feedback_pisma.md', blad: 'WRITE_FAILED' } });
    d.forget.mockRejectedValueOnce(new Error('coś dłuższego'));
    expect((await decideProposal(d, 'odrzuc', 8, byId(P))).pamiec).toEqual({ plik: 'feedback_pisma.md', blad: 'NIE_USUNIETO' });
  });
});

describe('decideProposal', () => {
  test('accepts_a_rule_and_carries_the_note_file', async () => {
    const accept = vi.fn(async () => ({ proposal: { ...P, status: 'przyjeta' as const }, rule: { id: 3, scope: 'osoba' as const, n: 1, versions: 1, text: P.text } }));
    const r = await decideProposal(deps(client({ acceptWorkRuleProposal: accept })), 'przyjmij', 8, byId(P));
    expect(accept).toHaveBeenCalledWith(8);
    expect(r).toMatchObject({ id: 8, stan: 'OK', propozycja: { stan: 'przyjeta', notatka: { file: 'feedback_pisma.md' } }, regula: { id: 3 } });
  });

  test('an_earlier_same_decision_is_ok_and_a_different_one_is_refused', async () => {
    const c = client({});
    expect(await decideProposal(deps(c), 'odrzuc', 8, byId({ ...P, status: 'odrzucona' }))).toMatchObject({ stan: 'OK', juz: true });
    expect(await decideProposal(deps(c), 'przyjmij', 8, byId({ ...P, status: 'odrzucona' }))).toMatchObject({ stan: 'ROZSTRZYGNIETA' });
    expect(await decideProposal(deps(c), 'przyjmij', 99, byId(P))).toMatchObject({ id: 99, stan: 'NIE_ZNALEZIONO' });
    const reject = vi.fn(async () => { throw new CdcError(409, { code: 'CONFLICT', dane: { reason: 'DECIDED', status: 'odrzucona' } }); });
    expect(await decideProposal(deps(client({ rejectWorkRuleProposal: reject })), 'odrzuc', 8, byId(P))).toMatchObject({ stan: 'OK', juz: true });
  });

  test('accepts_a_skill_as_a_release_and_then_with_its_number', async () => {
    const accept = vi.fn(async () => ({ proposal: { ...SKILL, status: 'przyjeta' as const, releaseN: 3 } }));
    const d = deps(client({ meItems: async () => [ITEM], acceptWorkRuleProposal: accept }));
    const r = await decideProposal(d, 'przyjmij', 9, byId(SKILL));
    expect(d.release).toHaveBeenCalledWith({ handle: 'pisma', kind: 'skill', note: SKILL.text, scope: 'osoba' });
    expect(accept).toHaveBeenCalledWith(9, 3);
    expect(r).toMatchObject({ stan: 'OK', wydanie: 3, uchwyt: 'pisma' });
  });

  test('an_unchanged_source_is_taken_only_for_the_release_of_this_proposal', async () => {
    const accept = vi.fn(async () => ({ proposal: SKILL }));
    const unchanged = { ok: true as const, n: 2, id: 'skl_1', unchanged: true };
    const other = deps(client({ meItems: async () => [ITEM], itemReleases: async () => [{ n: 2, note: 'inna', pinned: true }], acceptWorkRuleProposal: accept }), unchanged);
    expect(await decideProposal(other, 'przyjmij', 9, byId(SKILL))).toMatchObject({ stan: 'ZRODLO_BEZ_ZMIAN' });
    const same = deps(client({ meItems: async () => [ITEM], itemReleases: async () => [{ n: 2, note: SKILL.text, pinned: true }], acceptWorkRuleProposal: accept }), unchanged);
    expect(await decideProposal(same, 'przyjmij', 9, byId(SKILL))).toMatchObject({ stan: 'OK', wydanie: 2 });
  });

  test('a_refused_release_or_accept_says_so', async () => {
    const no = deps(client({ meItems: async () => [ITEM] }), { ok: false, linie: ['niewysłane zmiany'] });
    expect(await decideProposal(no, 'przyjmij', 9, byId(SKILL))).toMatchObject({ stan: 'NIE_WYDANO', linie: ['niewysłane zmiany'] });
    const fail = vi.fn(async () => { throw new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 1 } }); });
    const after = deps(client({ meItems: async () => [ITEM], acceptWorkRuleProposal: fail }));
    expect(await decideProposal(after, 'przyjmij', 9, byId(SKILL))).toMatchObject({ stan: 'WYDANO_BEZ_PRZYJECIA', wydanie: 3, przyczyna: { stan: 'LIMIT' } });
    expect(await decideProposal(deps(client({ meItems: async () => [] })), 'przyjmij', 9, byId(SKILL))).toMatchObject({ stan: 'BRAK_SKILLA' });
  });
});

describe('undo', () => {
  test('a_rule_goes_back_one_version_and_not_below_the_first', async () => {
    const pin = vi.fn(async (_id: number, n: number) => ({ id: 7, scope: 'osoba' as const, n, versions: 3, text: 't' }));
    const me = { firma: [], osoba: [{ id: 7, scope: 'osoba' as const, n: 3, versions: 3, text: 't' }, { id: 8, scope: 'osoba' as const, n: 1, versions: 1, text: 'u' }], limits: {} };
    const c = client({ meWorkRules: async () => me, pinWorkRule: pin });
    expect(await undoRule(c, 7)).toMatchObject({ stan: 'OK', regula: { n: 2 }, poprzednio: 3 });
    expect(await undoRule(c, 8, 1)).toMatchObject({ stan: 'OK', regula: { n: 1 }, poprzednio: 1 });
    expect(await undoRule(c, 7, 4)).toEqual({ stan: 'NIE_MA_WERSJI', komunikat: 'Reguła 7 nie ma wersji 4 (są: 1–3).' });
    expect(pin.mock.calls).toEqual([[7, 2], [8, 1]]);
    expect(await undoRule(c, 8)).toMatchObject({ stan: 'NIE_MA_WCZESNIEJSZEJ' });
    expect(await undoRule(c, 9)).toMatchObject({ stan: 'NIE_ZNALEZIONO' });
  });

  test('a_private_skill_goes_back_to_the_release_before_the_pinned_one', async () => {
    const pin = vi.fn(async () => undefined);
    const c = client({ meItems: async () => [ITEM], itemReleases: async () => [{ n: 1, pinned: false }, { n: 2, pinned: true }, { n: 3, pinned: false }], pinItemRelease: pin });
    expect(await undoItem(c, 'skill', 'pisma')).toEqual({ stan: 'OK', uchwyt: 'pisma', n: 1, poprzednio: 2 });
    expect(pin).toHaveBeenCalledWith('skill', 'skl_1', 1);
    expect(await undoItem(c, 'agent', 'pisma')).toMatchObject({ stan: 'NIE_ZNALEZIONO' });
  });

  test('a_given_release_is_pinned_also_a_newer_one_unknown_is_refused', async () => {
    const pin = vi.fn(async () => undefined);
    const c = client({ meItems: async () => [ITEM], itemReleases: async () => [{ n: 2, pinned: false }, { n: 1, pinned: true }], pinItemRelease: pin });
    expect(await undoItem(c, 'skill', 'pisma', 2)).toEqual({ stan: 'OK', uchwyt: 'pisma', n: 2, poprzednio: 1 });
    expect(pin).toHaveBeenCalledWith('skill', 'skl_1', 2);
    expect(await undoItem(c, 'skill', 'pisma', 7)).toEqual({ stan: 'NIE_MA_WYDANIA', komunikat: 'Nie ma wydania 7 (są: 1, 2).' });
    expect(pin).toHaveBeenCalledTimes(1);
  });
});

describe('etap 2: notes leave only the memory of the author', () => {
  const note = { file: 'feedback_pisma.md', text: 'n' };
  test('a_decision_about_someone_elses_proposal_or_without_me_removes_no_note', async () => {
    const theirs: WorkRuleProposal = { ...P, sub: 'sub-malwina', level: 'firma', sourceNote: note };
    const admin = deps(client({ acceptWorkRuleProposal: async () => ({ proposal: { ...theirs, status: 'przyjeta' as const, decidedBy: 'sub-ja' } }) }));
    const r = await decideProposal(admin, 'przyjmij', 8, byId(theirs));
    expect(r).toMatchObject({ stan: 'OK' });
    expect(r).not.toHaveProperty('pamiec');
    expect(admin.forget).not.toHaveBeenCalled();
    const unknown = { ...deps(client({ rejectWorkRuleProposal: async () => ({ ...P, status: 'odrzucona' as const }) })), me: null };
    expect(await decideProposal(unknown, 'odrzuc', 8, byId(P))).not.toHaveProperty('pamiec');
    expect(unknown.forget).not.toHaveBeenCalled();
  });

  test('clean_up_removes_notes_of_own_proposals_someone_else_decided', async () => {
    const forget = vi.fn(async (file: string) => ({ file: file !== 'gone.md', line: false }));
    const own = (id: number, file: string, over: Partial<WorkRuleProposal>): WorkRuleProposal => ({ ...P, id, sourceNote: { file, text: 't' }, ...over });
    const all = [
      own(1, 'b.md', { status: 'przyjeta', decidedBy: 'sub-admin' }),
      own(2, 'a.md', { status: 'odrzucona', decidedBy: 'sub-admin' }),
      own(3, 'c.md', { status: 'przyjeta', decidedBy: 'sub-ja' }),
      own(4, 'd.md', { status: 'przyjeta', decidedBy: 'sub-ja', sub: 'sub-malwina' }),
      own(5, 'e.md', { status: 'przyjeta' }),
      own(6, 'f.md', { status: 'odrzucona', decidedBy: 'sub-admin' }),
      own(7, 'f.md', { status: 'nowa' }),
      own(8, 'gone.md', { status: 'odrzucona', decidedBy: 'sub-admin' }),
    ];
    expect(await cleanUpDecidedByOthers({ forget }, all, 'sub-ja')).toEqual([
      { plik: 'a.md', usunieto: true, linia: false }, { plik: 'b.md', usunieto: true, linia: false }, { plik: 'f.md', zostaje: [7] },
    ]);
    expect(forget.mock.calls.map((c) => c[0])).toEqual(['a.md', 'b.md', 'gone.md']);
    expect(await cleanUpDecidedByOthers({ forget }, all, null)).toEqual([]);
  });
});

describe('etap 2: company skill', () => {
  const TEXT = 'Przed wysłaniem faktury sprawdź NIP.';
  const FIRM: WorkRuleProposal = { ...P, id: 40, sub: 'sub-malwina', level: 'skill', skill: { kind: 'skill', id: 'skl_f' }, itemScope: 'firma', text: TEXT };
  const FIRM_ITEM = { kind: 'skill' as const, id: 'skl_f', handle: 'faktury', scope: 'firma' as const, source: 'heartwood' as const, n: 4, canRelease: true };

  function firmDeps(over: Partial<CdcClient> = {}, opts: { push?: { ok: boolean; linie: string[] }; rel?: Awaited<ReturnType<DecideDeps['release']>>; releases?: { n: number; note?: string; pinned: boolean }[] } = {}) {
    const calls: string[] = [];
    const c = client({
      meItems: async () => [ITEM, FIRM_ITEM],
      myRole: async () => { calls.push('role'); return 'admin'; },
      itemReleases: async () => opts.releases ?? [{ n: 4, note: 'stara', pinned: true }],
      acceptWorkRuleProposal: async (_id: number, n?: number) => { calls.push(`accept ${n}`); return { proposal: { ...FIRM, status: 'przyjeta' as const, releaseN: n } }; },
      ...over,
    });
    const d = deps(c, opts.rel ?? { ok: true, n: 5, id: 'skl_f', unchanged: false });
    d.release.mockImplementation(async () => { calls.push('release'); return opts.rel ?? { ok: true, n: 5, id: 'skl_f', unchanged: false }; });
    const push = vi.fn(async (handle: string) => { calls.push(`push ${handle}`); return opts.push ?? { ok: true, linie: [] }; });
    const update = vi.fn(async () => { calls.push('update'); return true; });
    return { deps: { ...d, push, update }, calls };
  }

  test('order_right_push_release_accept_update', async () => {
    const { deps: d, calls } = firmDeps();
    const r = await decideProposal(d, 'przyjmij', 40, byId(FIRM));
    expect(calls).toEqual(['role', 'push faktury', 'release', 'accept 5', 'update']);
    expect(d.release).toHaveBeenCalledWith({ handle: 'faktury', kind: 'skill', note: TEXT, scope: 'firma' });
    expect(r).toMatchObject({ stan: 'OK', wydanie: 5, uchwyt: 'faktury', zakres: 'firma', aktualizacja: true });
    // the admin decided about Malwina's proposal: her note stays with her
    expect(r).not.toHaveProperty('pamiec');
  });

  test('without_the_right_nothing_reaches_the_shared_space', async () => {
    const { deps: d, calls } = firmDeps({ myRole: async () => { calls.push('role'); return 'member'; } });
    const r = await decideProposal(d, 'przyjmij', 40, byId(FIRM));
    expect(r).toMatchObject({ stan: 'TYLKO_ADMIN', lokalnie: 'claude/faktury/SKILL.md' });
    expect(String(r.komunikat)).toMatch(/heartwood zwolnij --odrzuc claude\/faktury\/SKILL\.md/);
    expect(calls).toEqual(['role']);
  });

  test('a_failed_push_stops_before_the_release', async () => {
    const { deps: d, calls } = firmDeps({}, { push: { ok: false, linie: ['Brak blokady.'] } });
    expect(await decideProposal(d, 'przyjmij', 40, byId(FIRM))).toMatchObject({ stan: 'NIE_WYSLANO', linie: ['Brak blokady.'] });
    expect(calls).toEqual(['role', 'push faktury']);
  });

  test('a_repeat_after_a_failed_accept_takes_the_release_over_without_sending_again', async () => {
    const { deps: d, calls } = firmDeps({}, { releases: [{ n: 5, note: TEXT, pinned: true }, { n: 4, note: 'stara', pinned: false }], rel: { ok: true, n: 5, id: 'skl_f', unchanged: true } });
    expect(await decideProposal(d, 'przyjmij', 40, byId(FIRM))).toMatchObject({ stan: 'OK', wydanie: 5 });
    expect(calls).toEqual(['role', 'release', 'accept 5', 'update']);
  });

  test('the_app_has_no_push_a_company_skill_is_accepted_in_claude', async () => {
    const { deps: full, calls } = firmDeps();
    const { push: _p, update: _u, ...d } = full;
    expect(await decideProposal(d, 'przyjmij', 40, byId(FIRM))).toMatchObject({ stan: 'W_CLAUDE' });
    expect(calls).toEqual([]);
  });

  test('not_from_heartwood_agents_and_an_older_cdc', async () => {
    const own = firmDeps({ meItems: async () => [{ ...FIRM_ITEM, source: 'wlasny' as const }] });
    expect(await decideProposal(own.deps, 'przyjmij', 40, byId(FIRM))).toMatchObject({ stan: 'NIE_Z_HEARTWOOD' });
    const agent = firmDeps({ meItems: async () => [{ ...FIRM_ITEM, kind: 'agent' as const }] });
    expect(await decideProposal(agent.deps, 'przyjmij', 40, byId({ ...FIRM, skill: { kind: 'agent', id: 'skl_f' } }))).toMatchObject({ stan: 'AGENT_FIRMY' });
    // a CDC without itemScope: the person's own item first, else the company's
    const old = firmDeps({ meItems: async () => [FIRM_ITEM] });
    const { itemScope: _s, ...noScope } = FIRM;
    expect(await decideProposal(old.deps, 'przyjmij', 40, byId(noScope))).toMatchObject({ stan: 'OK', zakres: 'firma' });
    expect(learningRefusal(new CdcError(403, { code: 'FORBIDDEN', dane: { reason: 'NOT_FROM_HEARTWOOD' } }))?.stan).toBe('NIE_Z_HEARTWOOD');
    expect(learningRefusal(new CdcError(400, { code: 'VALIDATION', dane: { field: 'skill', reason: 'NOT_FROM_HEARTWOOD' } }))?.stan).toBe('NIE_Z_HEARTWOOD');
  });

  test('undo_of_a_company_skill_pins_the_company_item_only', async () => {
    const pin = vi.fn(async () => undefined);
    const c = client({ meItems: async () => [ITEM, FIRM_ITEM], itemReleases: async () => [{ n: 4, pinned: true }, { n: 3, pinned: false }], pinItemRelease: pin });
    expect(await undoItem(c, 'skill', 'faktury', undefined, 'firma')).toEqual({ stan: 'OK', uchwyt: 'faktury', n: 3, poprzednio: 4 });
    expect(pin).toHaveBeenCalledWith('skill', 'skl_f', 3);
    expect(await undoItem(client({ meItems: async () => [ITEM] }), 'skill', 'pisma', undefined, 'firma')).toMatchObject({ stan: 'NIE_ZNALEZIONO', komunikat: 'Nie ma skilla firmy „pisma”.' });
    expect(await undoItem(client({ meItems: async () => [{ ...FIRM_ITEM, source: 'katalog' as const }] }), 'skill', 'faktury', undefined, 'firma')).toMatchObject({ stan: 'NIE_Z_HEARTWOOD' });
  });
});
