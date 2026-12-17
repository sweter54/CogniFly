import { describe, expect, test, vi } from 'vitest';
import { CdcError, type CdcClient, type WorkRuleProposal } from '../src/cdc.js';
import { decideProposal, learningRefusal, parseRelease, undoItem, undoRule, type DecideDeps } from '../src/nauka.js';

const P: WorkRuleProposal = {
  id: 8, level: 'osoba', text: 'Pisma od „Dzień dobry”.', source: 'auto_memory', status: 'nowa',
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
  return { client: c, release, refusal: (e: unknown) => ({ stan: 'INNE', e }), forget } satisfies DecideDeps;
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
    expect(d.release).toHaveBeenCalledWith({ handle: 'pisma', kind: 'skill', note: SKILL.text });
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
