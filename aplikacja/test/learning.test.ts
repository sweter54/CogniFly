import { describe, expect, it } from 'vitest';
import { CdcError, type CdcClient, type MeWorkRules, type WorkRuleProposal } from '@cognifly/wspolne/cdc';
import { learningError, learningView, readLearning } from '../src/logic/learning.js';
import { LoginRequiredError, RefusalError } from '../src/logic/errors.js';

const RULES: MeWorkRules = {
  firma: [{ id: 1, scope: 'firma', n: 1, versions: 1, text: 'Kwoty zawsze z groszami.' }],
  osoba: [{ id: 7, scope: 'osoba', n: 2, versions: 3, text: 'Pisma zaczynaj od „Dzień dobry”.', skill: { kind: 'skill', id: 'skl_1', handle: 'pisma' } }],
  limits: { workRulesPerPerson: 3, workRuleChars: 300 },
};

const MEMORY: WorkRuleProposal = {
  id: 9, level: 'osoba', text: 'Faktury z <NIP> sprawdzaj na białej liście.', source: 'auto_memory', status: 'nowa',
  sourceNote: { file: 'feedback_faktury.md', text: 'Malwina: najpierw biała lista' }, createdAt: '2026-12-17T09:00:00Z',
};
const SAID: WorkRuleProposal = {
  id: 8, level: 'skill', skill: { kind: 'skill', id: 'skl_1' }, text: 'Najpierw biała lista.', source: 'wypowiedz', quote: 'najpierw sprawdzaj NIP', status: 'nowa',
  replacesRuleId: 7, createdAt: '2026-12-16T09:00:00Z',
};

/** A CDC client that answers only the two learning reads. */
function client(rules: () => Promise<MeWorkRules>, proposals: () => Promise<WorkRuleProposal[]>): CdcClient {
  return { meWorkRules: rules, workRuleProposals: proposals } as unknown as CdcClient;
}

const down = () => Promise.reject(new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' }));

describe('learningView', () => {
  it('lists only new proposals by number, with the command and where each came from', () => {
    const v = learningView(RULES, [MEMORY, { ...MEMORY, id: 10, status: 'przyjeta' }, SAID], null);
    expect(v.proposals).toEqual([
      { id: 8, text: SAID.text, level: 'skill', source: 'wypowiedz', quote: 'najpierw sprawdzaj NIP', replaces: 7, skill: 'skl_1', date: expect.any(String), command: '/cognifly:naucz-przyjmij 8' },
      { id: 9, text: MEMORY.text, level: 'osoba', source: 'auto_memory', note: MEMORY.sourceNote, date: expect.any(String), command: '/cognifly:naucz-przyjmij 9' },
    ]);
  });

  it('shows the company rules and the person\'s own with the limit counters', () => {
    const v = learningView(RULES, [], null);
    expect(v.firm).toEqual([{ id: 1, text: 'Kwoty zawsze z groszami.', version: '' }]);
    expect(v.mine).toEqual([{ id: 7, text: RULES.osoba[0]!.text, skill: 'pisma', version: 'wersja 2 z 3' }]);
    expect([v.mineCount, v.firmCount, v.charLimit]).toEqual(['1 z 3', '1', 300]);
  });

  it('keeps unread parts apart from empty ones', () => {
    expect(learningView(null, null, 'CDC nie odpowiada')).toEqual({
      proposals: null, firm: null, mine: null, mineCount: '', firmCount: '', charLimit: null, note: 'CDC nie odpowiada',
    });
  });
});

describe('readLearning', () => {
  it('reads the rules and the new proposals from CDC', async () => {
    const asked: unknown[] = [];
    const v = await readLearning(async () => client(async () => RULES, async (s?: string) => { asked.push(s); return [MEMORY]; }));
    expect(asked).toEqual(['nowa']);
    expect(v.note).toBeNull();
    expect(v.proposals?.map((p) => p.id)).toEqual([9]);
    expect(v.mine?.map((r) => r.id)).toEqual([7]);
  });

  it('says CDC does not answer and shows nothing it could not read; each read is tried twice', async () => {
    let tries = 0;
    const v = await readLearning(async () => client(() => { tries++; return down(); }, () => { tries++; return down(); }));
    expect(tries).toBe(4);
    expect([v.proposals, v.firm, v.mine]).toEqual([null, null, null]);
    expect(v.note).toMatch(/^CDC nie odpowiada/);
  });

  it('shows the part that was read when the other fails', async () => {
    const v = await readLearning(async () => client(async () => RULES, down));
    expect(v.proposals).toBeNull();
    expect(v.mine).toHaveLength(1);
    expect(v.note).toMatch(/^CDC nie odpowiada/);
  });

  it('gives both reasons when the two reads fail differently', async () => {
    const limit = () => Promise.reject(new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 3 } }));
    const v = await readLearning(async () => client(limit, down));
    expect(v.note).toMatch(/limit planu firmy \(3\).*CDC nie odpowiada/);
  });

  it('shows a 403 PLAN_LIMIT refusal with its limit', async () => {
    const limit = () => Promise.reject(new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 3, kind: 'workRulesPerPerson' } }));
    const v = await readLearning(async () => client(limit, async () => []));
    expect(v.note).toBe('CDC odmówił: przekroczony limit planu firmy (3). Limity ustawia MCS w Platformie.');
  });

  it('shows why there is no CDC client instead of failing', async () => {
    const v = await readLearning(async () => { throw new RefusalError('ZADANIA_POZA_CDC', 'Przełączanie zadań'); });
    expect(v).toMatchObject({ proposals: null, mine: null, note: 'Przełączanie zadań' });
  });

  it('passes on an ended session', async () => {
    await expect(readLearning(async () => client(() => Promise.reject(new LoginRequiredError()), async () => []))).rejects.toBeInstanceOf(LoginRequiredError);
  });
});

describe('learningError', () => {
  it('names the refusals of the plan and an older CDC', () => {
    expect(learningError(new CdcError(403, { code: 'NOT_IN_PLAN', dane: { reason: 'NO_PLAN' } }))).toBe('Plan firmy nie obejmuje nauki z poprawek.');
    expect(learningError(new CdcError(404, { code: 'NOT_FOUND' }))).toBe('CDC tej firmy nie ma jeszcze nauki z poprawek.');
    expect(learningError(new CdcError(403, { code: 'PLAN_LIMIT' }))).toContain('limit planu firmy.');
    expect(learningError(new CdcError(401))).toMatch(/^CDC nie przyjmuje logowania/);
    expect(learningError(new Error('x'))).toBe('Nie udało się odczytać nauki z poprawek. Spróbuj ponownie.');
  });
});
