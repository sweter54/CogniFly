import { describe, expect, it, vi } from 'vitest';
import { CdcError, type CdcClient, type MeWorkRules, type WorkRuleProposal } from '@cognifly/wspolne/cdc';
import {
  confirmation, decide, deleteRule, itemButtons, learningError, learningView, readLearning, undoItemRelease, undoRuleVersion, type DecisionDeps, type ItemRow,
  siblingIds,
} from '../src/logic/learning.js';
import { LoginRequiredError, RefusalError } from '../src/logic/errors.js';

const RULES: MeWorkRules = {
  firma: [{ id: 1, scope: 'firma', n: 1, versions: 1, text: 'Kwoty zawsze z groszami.' }],
  osoba: [{ id: 7, scope: 'osoba', n: 2, versions: 3, text: 'Pisma zaczynaj od „Dzień dobry”.', skill: { kind: 'skill', id: 'skl_1', handle: 'pisma' } }],
  limits: { workRulesPerPerson: 3, workRuleChars: 300 },
};

const MEMORY: WorkRuleProposal = {
  id: 9, sub: 'sub-ja', level: 'osoba', text: 'Faktury z <NIP> sprawdzaj na białej liście.', source: 'auto_memory', status: 'nowa',
  sourceNote: { file: 'feedback_faktury.md', text: 'Malwina: najpierw biała lista' }, createdAt: '2026-12-17T09:00:00Z',
};
const SAID: WorkRuleProposal = {
  id: 8, sub: 'sub-ja', level: 'skill', skill: { kind: 'skill', id: 'skl_1' }, text: 'Najpierw biała lista.', source: 'wypowiedz', quote: 'najpierw sprawdzaj NIP', status: 'nowa',
  replacesRuleId: 7, createdAt: '2026-12-16T09:00:00Z',
};

/** A CDC client that answers only the two learning reads. */
function client(rules: () => Promise<MeWorkRules>, proposals: () => Promise<WorkRuleProposal[]>): CdcClient {
  return { meWorkRules: rules, workRuleProposals: proposals, meItems: async () => [] } as unknown as CdcClient;
}

const down = () => Promise.reject(new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' }));

describe('learningView', () => {
  it('lists only new proposals by number, with the command and where each came from', () => {
    const v = learningView(RULES, [MEMORY, { ...MEMORY, id: 10, status: 'przyjeta' }, SAID], null);
    expect(v.proposals).toEqual([
      { mine: false, id: 8, text: SAID.text, level: 'skill', source: 'wypowiedz', quote: 'najpierw sprawdzaj NIP', replaces: 7, skill: 'skl_1', skillKind: 'skill', date: expect.any(String), command: '/cognifly:naucz-przyjmij 8' },
      { mine: false, id: 9, text: MEMORY.text, level: 'osoba', source: 'auto_memory', note: MEMORY.sourceNote, date: expect.any(String), command: '/cognifly:naucz-przyjmij 9' },
    ]);
  });

  it('shows the company rules and the person\'s own with the limit counters', () => {
    const v = learningView(RULES, [], null);
    expect(v.firm).toEqual([{ id: 1, text: 'Kwoty zawsze z groszami.', version: '', n: 1, versions: 1 }]);
    expect(v.mine).toEqual([{ id: 7, text: RULES.osoba[0]!.text, skill: 'pisma', version: 'wersja 2 z 3', n: 2, versions: 3 }]);
    expect([v.mineCount, v.firmCount, v.charLimit]).toEqual(['1 z 3', '1', 300]);
  });

  it('keeps unread parts apart from empty ones', () => {
    expect(learningView(null, null, 'CDC nie odpowiada')).toEqual({
      proposals: null, firm: null, mine: null, mineCount: '', firmCount: '', charLimit: null, items: null, admin: false, note: 'CDC nie odpowiada',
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
    expect(v.note).toBe('Osiągnięto limit planu firmy (3). Zmienia go administrator firmy w Platformie.');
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

describe('decisions (buttons)', () => {
  /** Deps around a fake CDC client; records what reached Heartwood and the memory. */
  function decisionDeps(c: Partial<CdcClient>, folder = '/Users/m/Heartwood/pilot') {
    const calls = { release: [] as unknown[][], forget: [] as unknown[][], update: [] as string[] };
    const deps: DecisionDeps = {
      cdc: async () => c as CdcClient,
      folder: async () => folder,
      release: async (...a) => { calls.release.push(a); return { code: 0, stdout: '{"n":4,"id":"skl_1","unchanged":false}', stderr: '' }; },
      forget: async (...a) => { calls.forget.push(a); return { file: true, line: true }; },
      me: () => 'sub-ja',
      update: async (name) => { calls.update.push(name); return { code: 0, stdout: '' }; },
      list: async () => ({ code: 0, stdout: '' }),
      readSource: async () => ({ source: {}, installed: {} }),
      writeSource: async () => ({}),
    };
    return { deps, calls };
  }

  it('accepting cleans the source note only after CDC confirmed', async () => {
    const accepted = { proposal: { ...MEMORY, status: 'przyjeta' as const }, rule: { id: 3, scope: 'osoba' as const, n: 1, versions: 1, text: MEMORY.text } };
    const { deps, calls } = decisionDeps({ workRuleProposals: async () => [MEMORY], acceptWorkRuleProposal: async () => accepted });
    expect(await decide(deps, 'przyjmij', 9)).toEqual({
      ok: true, text: 'Propozycja 9 przyjęta. Reguła 3 obowiązuje od następnej sesji. Usunięto notatkę feedback_faktury.md z pamięci Claude.',
    });
    expect(calls.forget).toEqual([['/Users/m/Heartwood/pilot', 'feedback_faktury.md']]);
    const refused = decisionDeps({ workRuleProposals: async () => [MEMORY], acceptWorkRuleProposal: () => Promise.reject(new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 3, kind: 'workRulesPerPerson' } })) });
    expect(await decide(refused.deps, 'przyjmij', 9)).toEqual({ ok: false, text: 'Osiągnięto limit firmy (workRulesPerPerson: 3).' });
    expect(refused.calls.forget).toEqual([]);
  });

  it('a note shared with a proposal that still waits stays after the decision', async () => {
    const other = { ...MEMORY, id: 11 };
    const { deps, calls } = decisionDeps({ workRuleProposals: async () => [MEMORY, other], rejectWorkRuleProposal: async () => ({ ...MEMORY, status: 'odrzucona' as const }) });
    expect(await decide(deps, 'odrzuc', 9)).toEqual({
      ok: true, text: 'Propozycja 9 odrzucona. Notatka feedback_faktury.md zostaje w pamięci Claude: z tej samej notatki czeka jeszcze propozycja 11.',
    });
    expect(calls.forget).toEqual([]);
  });

  it('rejecting cleans the note too; without the company folder it says the note stayed', async () => {
    const { deps, calls } = decisionDeps({ workRuleProposals: async () => [MEMORY], rejectWorkRuleProposal: async () => ({ ...MEMORY, status: 'odrzucona' as const }) }, '');
    expect(await decide(deps, 'odrzuc', 9)).toEqual({ ok: true, text: 'Propozycja 9 odrzucona. Folder firmy nie działa: notatki feedback_faktury.md nie usunięto z pamięci Claude.' });
    expect(calls.forget).toEqual([]);
  });

  it('accepting a skill releases it, accepts with the release and downloads it', async () => {
    const item = { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 3 };
    const skill: WorkRuleProposal = { ...MEMORY, id: 10, level: 'skill', skill: { kind: 'skill', id: 'skl_1' } };
    const accept = vi.fn(async () => ({ proposal: { ...skill, status: 'przyjeta' as const, releaseN: 4 } }));
    const { deps, calls } = decisionDeps({ workRuleProposals: async () => [skill], meItems: async () => [item], acceptWorkRuleProposal: accept });
    const out = await decide(deps, 'przyjmij', 10);
    expect(out.ok).toBe(true);
    expect(out.text).toContain('Wydano wersję 4 (pisma).');
    expect(calls.release).toEqual([['/Users/m/Heartwood/pilot', 'pisma', 'skill', skill.text]]);
    expect(accept).toHaveBeenCalledWith(10, 4);
    expect(calls.update).toEqual(['']);
  });

  it('a skill is not released while the company folder does not run', async () => {
    const item = { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 3 };
    const skill: WorkRuleProposal = { ...MEMORY, id: 10, level: 'skill', skill: { kind: 'skill', id: 'skl_1' } };
    const { deps, calls } = decisionDeps({ workRuleProposals: async () => [skill], meItems: async () => [item] }, '');
    expect((await decide(deps, 'przyjmij', 10)).text).toMatch(/^Nie wydano skilla; propozycja czeka dalej\. Folder plików firmy nie działa/);
    expect(calls.release).toEqual([]);
  });

  it('CDC down while reading the proposals is a refusal with its text', async () => {
    const { deps } = decisionDeps({ workRuleProposals: down });
    await expect(decide(deps, 'przyjmij', 9)).rejects.toMatchObject({ code: 'LEARNING', text: expect.stringMatching(/^CDC nie odpowiada/) });
  });

  it('deletes and undoes rules and private skills like the commands', async () => {
    const del = vi.fn(async () => undefined);
    const me = { firma: [], osoba: [{ id: 7, scope: 'osoba' as const, n: 2, versions: 2, text: 't' }], limits: {} };
    const pin = vi.fn(async (_id: number, n: number) => ({ ...me.osoba[0]!, n }));
    const item = { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 2 };
    const pinItem = vi.fn(async () => undefined);
    const { deps, calls } = decisionDeps({
      deleteWorkRule: del, meWorkRules: async () => me, pinWorkRule: pin,
      meItems: async () => [item], itemReleases: async () => [{ n: 1, pinned: false }, { n: 2, pinned: true }], pinItemRelease: pinItem,
    });
    expect(await deleteRule(deps, 7)).toEqual({ ok: true, text: 'Reguła 7 usunięta; nie będzie się już ładować.' });
    expect(await undoRuleVersion(deps, 7)).toEqual({ ok: true, text: 'Reguła 7 wróciła do wersji 1.' });
    expect(await undoRuleVersion(deps, 7, 2)).toEqual({ ok: true, text: 'Reguła 7 wróciła do wersji 2.' });
    expect(await undoRuleVersion(deps, 7, 5)).toEqual({ ok: false, text: 'Reguła 7 nie ma wersji 5 (są: 1–2).' });
    expect(pin.mock.calls).toEqual([[7, 1], [7, 2]]);
    expect(await undoItemRelease(deps, 'skill', 'pisma')).toEqual({
      ok: false, text: 'Skill pisma wrócił do wydania 1. Wydanie 1 jest przypięte, ale nie udało się go pobrać na ten komputer, więc źródło (Prywatne/skille/pisma) zostało bez zmian. Powtórz w Claude: /cognifly:naucz-cofnij skill pisma 1 (nie pobieraj go wcześniej na ekranie Skille i agenci: komenda sama je pobierze i przywróci źródło).',
    });
    expect(pinItem).toHaveBeenCalledWith('skill', 'skl_1', 1);
    expect(calls.update).toEqual(['']);
    const admin = decisionDeps({ deleteWorkRule: () => Promise.reject(new CdcError(403, { code: 'FORBIDDEN', dane: { reason: 'ADMIN_ONLY' } })) });
    expect(await deleteRule(admin.deps, 1)).toEqual({ ok: false, text: 'To może zrobić tylko admin firmy.' });
  });

  it('a skill release that did not lead to an accept leaves the memory alone', async () => {
    const item = { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 3 };
    const skill: WorkRuleProposal = { ...MEMORY, id: 10, level: 'skill', skill: { kind: 'skill', id: 'skl_1' } };
    const limit = () => Promise.reject(new CdcError(403, { code: 'PLAN_LIMIT', dane: { limit: 1, kind: 'workRulesPerPerson' } }));
    const after = decisionDeps({ workRuleProposals: async () => [skill], meItems: async () => [item], acceptWorkRuleProposal: limit });
    expect((await decide(after.deps, 'przyjmij', 10)).text).toMatch(/^Wydano wersję 4 skilla, ale CDC nie przyjęło propozycji \(Osiągnięto limit/);
    const same = decisionDeps({ workRuleProposals: async () => [skill], meItems: async () => [item], itemReleases: async () => [{ n: 4, note: 'inna', pinned: true }] });
    same.deps.release = async () => ({ code: 0, stdout: '{"n":4,"id":"skl_1","unchanged":true}', stderr: '' });
    expect((await decide(same.deps, 'przyjmij', 10)).text).toMatch(/^Źródło skilla nie zmieniło się/);
    const refused = decisionDeps({ workRuleProposals: async () => [skill], meItems: async () => [item] });
    refused.deps.release = async () => ({ code: 1, stdout: '', stderr: 'Masz niewysłane zmiany.' });
    expect((await decide(refused.deps, 'przyjmij', 10)).text).toBe('Nie wydano skilla; propozycja czeka dalej. Masz niewysłane zmiany.');
    expect([...after.calls.forget, ...same.calls.forget, ...refused.calls.forget, ...after.calls.update]).toEqual([]);
  });

  it('a proposal already decided the same way is fine and its note still leaves the memory', async () => {
    const { deps, calls } = decisionDeps({ workRuleProposals: async () => [{ ...MEMORY, status: 'odrzucona' }] });
    expect(await decide(deps, 'odrzuc', 9)).toEqual({ ok: true, text: 'Propozycja 9 była już odrzucona. Usunięto notatkę feedback_faktury.md z pamięci Claude.' });
    expect(calls.forget).toHaveLength(1);
  });

  it('an ended session is passed on, not shown as a refusal', async () => {
    const ended = () => Promise.reject(new LoginRequiredError());
    const { deps } = decisionDeps({ workRuleProposals: async () => [MEMORY], acceptWorkRuleProposal: ended, deleteWorkRule: ended, meWorkRules: ended, meItems: ended });
    await expect(decide(deps, 'przyjmij', 9)).rejects.toBeInstanceOf(LoginRequiredError);
    await expect(deleteRule(deps, 7)).rejects.toBeInstanceOf(LoginRequiredError);
    await expect(undoRuleVersion(deps, 7)).rejects.toBeInstanceOf(LoginRequiredError);
    await expect(undoItemRelease(deps, 'skill', 'pisma')).rejects.toBeInstanceOf(LoginRequiredError);
  });

  it('the confirmation says the note stays while another own proposal from it waits', () => {
    const v = learningView(RULES, [MEMORY, { ...MEMORY, id: 10 }, { ...MEMORY, id: 11, sourceNote: { file: 'inna.md', text: 'x' } }], null, null, false, new Map(), 'sub-ja');
    const first = v.proposals!.find((p) => p.id === 9)!;
    const others = siblingIds(first, v.proposals);
    expect(others).toEqual([10]);
    const text = (d: 'przyjmij' | 'odrzuc') => confirmation({ kind: 'decide', decision: d, proposal: first, others }).lines.join(' ');
    for (const d of ['przyjmij', 'odrzuc'] as const) {
      expect(text(d)).toContain('zostaje w pamięci Claude');
      expect(text(d)).toContain('czeka jeszcze propozycja 10');
      expect(text(d)).not.toContain('zostanie usunięta');
    }
    const alone = v.proposals!.find((p) => p.id === 11)!;
    expect(siblingIds(alone, v.proposals)).toEqual([]);
    expect(confirmation({ kind: 'decide', decision: 'odrzuc', proposal: alone, others: [] }).lines.join(' ')).toContain('zostanie usunięta');
    expect(confirmation({ kind: 'decide', decision: 'odrzuc', proposal: first, others: [10, 12] }).lines.join(' ')).toContain('czekają jeszcze propozycje 10, 12');
  });

  it('the confirmation says what happens to which item', () => {
    const v = learningView(RULES, [MEMORY], null, null, false, new Map(), 'sub-ja');
    const accept = confirmation({ kind: 'decide', decision: 'przyjmij', proposal: v.proposals![0]! });
    expect(accept.title).toBe('Przyjąć propozycję 9?');
    expect(accept.lines[0]).toBe(`„${MEMORY.text}”`);
    expect(accept.lines.join(' ')).toContain('feedback_faktury.md');
    const undo = confirmation({ kind: 'undoRule', rule: v.mine![0]!, firm: false });
    expect(undo.lines[0]).toMatch(/^Obecna treść \(wersja 2\): „/); // the quoted text is the current one, not what comes back
    expect(undo.lines[1]).toContain('Zamiast niej wróci wersja 1');
    const back = confirmation({ kind: 'redoRule', rule: { ...v.mine![0]!, n: 1, versions: 2 }, firm: true });
    expect(back.title).toBe(`Przywrócić wersję 2 reguły ${v.mine![0]!.id}?`);
    expect(back.lines[0]).toMatch(/^Obecna treść \(wersja 1\): „/);
    expect(back.lines[1]).toContain('Zamiast niej wróci wersja 2');
    expect(back.lines[2]).toBe('To zasada firmy: zmiana dotyczy wszystkich.');
    expect(back.button).toBe('Przywróć');
    expect(confirmation({ kind: 'deleteRule', rule: v.firm![0]!, firm: true }).lines).toContain('To zasada firmy: zniknie u wszystkich.');
    expect(confirmation({ kind: 'undoItem', item: { kind: 'agent', handle: 'ksiegowa', n: 3, latest: 3 } }).title).toBe('Cofnąć agenta ksiegowa?');
    const agent = learningView(null, [{ ...SAID, skill: { kind: 'agent', id: 'agt_1' } }], null).proposals![0]!;
    expect(confirmation({ kind: 'decide', decision: 'przyjmij', proposal: agent }).lines[1]).toMatch(/^Aplikacja wyda nową wersję Twojego agenta agt_1 /);
  });
});

describe('private items on the screen', () => {
  it('lists only the person\'s own items and names the skill of a proposal', () => {
    const items = [
      { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 2 },
      { kind: 'agent' as const, id: 'agt_1', handle: 'ksiegowa', scope: 'firma' as const, source: 'heartwood' as const, n: 5 },
    ];
    const v = learningView(RULES, [{ ...SAID, skill: { kind: 'skill', id: 'skl_1' } }], null, items, true);
    expect(v.items).toEqual([{ kind: 'skill', handle: 'pisma', n: 2, latest: null }]);
    expect(v.proposals![0]!.skill).toBe('pisma');
    expect(v.admin).toBe(true);
    expect(learningView(null, null, null, items, false, new Map([['skill:skl_1', 4]])).items).toEqual([{ kind: 'skill', handle: 'pisma', n: 2, latest: 4 }]);
  });

  it('reads the releases of each own item side by side; a failed one only hides its newer release', async () => {
    const items = [
      { kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 1 },
      { kind: 'agent' as const, id: 'agt_1', handle: 'asystent', scope: 'osoba' as const, source: 'heartwood' as const, n: 2 },
      { kind: 'skill' as const, id: 'skl_9', handle: 'nowy', scope: 'osoba' as const, source: 'heartwood' as const },
      { kind: 'skill' as const, id: 'skl_2', handle: 'firmowy', scope: 'firma' as const, source: 'heartwood' as const, n: 1 },
    ];
    let open = 0;
    let most = 0;
    const releases = vi.fn(async (_kind: string, id: string) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open -= 1;
      if (id === 'agt_1') throw new CdcError(500, { code: 'BLAD' });
      return id === 'skl_9' ? [] : [{ n: 1, pinned: true }, { n: 3, pinned: false }, { n: 2, pinned: false }];
    });
    const c = { ...client(async () => RULES, async () => []), meItems: async () => items, itemReleases: releases } as unknown as CdcClient;
    const v = await readLearning(async () => c);
    expect(v.items).toEqual([
      { kind: 'agent', handle: 'asystent', n: 2, latest: null },
      { kind: 'skill', handle: 'nowy', n: null, latest: null },
      { kind: 'skill', handle: 'pisma', n: 1, latest: 3 },
    ]);
    expect(v.note).toBeNull();
    expect(v.mine).toHaveLength(1);
    expect(releases.mock.calls.map((x) => x[1]).sort()).toEqual(['agt_1', 'skl_1', 'skl_9']);
    expect(most).toBe(3);
  });

  it('an ended session while reading the releases is passed on', async () => {
    const items = [{ kind: 'skill' as const, id: 'skl_1', handle: 'pisma', scope: 'osoba' as const, source: 'heartwood' as const, n: 1 }];
    const c = { ...client(async () => RULES, async () => []), meItems: async () => items, itemReleases: () => Promise.reject(new LoginRequiredError()) } as unknown as CdcClient;
    await expect(readLearning(async () => c)).rejects.toBeInstanceOf(LoginRequiredError);
  });

  it('"Przywróć wydanie n+1" shows only when a newer release than the pinned one is known', () => {
    const row = (n: number | null, latest: number | null): ItemRow => ({ kind: 'skill', handle: 'pisma', n, latest });
    const labels = (i: ItemRow): string[] => itemButtons(i).map(([label]) => label);
    expect(labels(row(1, 3))).toEqual(['Przywróć wydanie 2']);
    expect(labels(row(2, 3))).toEqual(['Cofnij', 'Przywróć wydanie 3']);
    expect(labels(row(3, 3))).toEqual(['Cofnij']);
    expect(labels(row(2, null))).toEqual(['Cofnij']);
    expect(labels(row(null, 3))).toEqual(['Cofnij']);
    expect(labels(row(1, 1))).toEqual([]);
    expect(itemButtons(row(2, 3))[1]![1]).toEqual({ kind: 'redoItem', item: row(2, 3), n: 3 });
  });

  it('the confirmation of "Przywróć wydanie" says what CDC, the app and the source do', () => {
    const c = confirmation({ kind: 'redoItem', item: { kind: 'skill', handle: 'pisma', n: 1, latest: 3 }, n: 2 });
    expect(c.title).toBe('Przywrócić wydanie 2 skilla pisma?');
    expect(c.lines).toEqual([
      'CDC przypnie nowsze wydanie (2) zamiast obecnego (1), a aplikacja pobierze je na dysk. Obecne zostaje w CDC.',
      'Źródło w Heartwood (Prywatne/skille/pisma) wróci do tego wydania na tych samych zasadach co przy „Cofnij”: jeśli nie ma w nim Twoich zmian; inaczej zostanie bez zmian, a aplikacja powie dlaczego.',
    ]);
    expect(c.button).toBe('Przywróć');
    expect(confirmation({ kind: 'redoItem', item: { kind: 'agent', handle: 'asystent', n: 2, latest: 3 }, n: 3 }).title).toBe('Przywrócić wydanie 3 agenta asystent?');
  });
});

describe('undo of a private skill brings its source back (the pilot case)', () => {
  const head = (name: string): string => `---\nname: ${name}\ndescription: Notatki dnia.\n---\n\nZbierz notatki z dzisiejszych zadań.\n`;
  const R1 = head('notatki-dnia');
  const R2 = `${R1}\nZaczynaj każdą notatkę dnia nagłówkiem z datą.\n`;
  const inst = (r: string): string => r.replace('name: notatki-dnia', 'name: moj-notatki-dnia');
  const bytes = (s: string): number[] => Array.from(new TextEncoder().encode(s));
  const text = (b: number[] | undefined): string => new TextDecoder().decode(Uint8Array.from(b ?? []));
  const list = (installed: number): string => JSON.stringify({ firms: [{ org: 'pilot', items: [{ kind: 'skill', name: 'moj-notatki-dnia', source: 'prywatny', installed, released: 2 }] }] });

  /** Deps around a company folder in memory: CDC pins, the client downloads, the source is read and written. */
  function folder(source: string, installed: string, opts: { download?: string; folder?: string; pinned?: number } = {}) {
    const pinned = opts.pinned ?? 2;
    const disk = { source: { 'SKILL.md': bytes(source) } as Record<string, number[]>, installed: { 'SKILL.md': bytes(installed) } as Record<string, number[]>, n: pinned, next: pinned };
    const calls = { list: 0, update: [] as string[], writes: [] as unknown[][], pins: [] as unknown[][], log: [] as string[] };
    const c = {
      meItems: async () => [{ kind: 'skill', id: 'skl_1', handle: 'notatki-dnia', scope: 'osoba', source: 'heartwood', n: pinned }],
      itemReleases: async () => [{ n: 2, pinned: pinned === 2 }, { n: 1, pinned: pinned === 1 }],
      pinItemRelease: async (...a: unknown[]) => { calls.pins.push(a); disk.next = a[2] as number; },
    } as unknown as CdcClient;
    const deps: DecisionDeps = {
      cdc: async () => c,
      folder: async () => opts.folder ?? '/Users/m/Heartwood/pilot',
      release: async () => ({ code: 0, stdout: '', stderr: '' }),
      forget: async () => ({ file: false, line: false }),
      me: () => 'sub-ja',
      update: async (name) => {
        calls.update.push(name);
        if (opts.download === undefined) return { code: 1, stdout: '' };
        disk.installed = { 'SKILL.md': bytes(opts.download) };
        disk.n = disk.next;
        return { code: 0, stdout: '' };
      },
      list: async () => { calls.list++; return { code: 0, stdout: list(disk.n) }; },
      readSource: async () => ({ source: { ...disk.source }, installed: { ...disk.installed } }),
      writeSource: async (...a) => { calls.writes.push(a); disk.source = a[3]; return {}; },
      log: (line) => calls.log.push(line),
    };
    return { deps, disk, calls };
  }

  it('pins 1, downloads it and writes release 1 back to the source', async () => {
    const { deps, disk, calls } = folder(R2, inst(R2), { download: inst(R1) });
    expect(await undoItemRelease(deps, 'skill', 'notatki-dnia')).toEqual({
      ok: true, text: 'Skill notatki-dnia wrócił do wydania 1. Pobrano je na dysk i przywrócono źródło (Prywatne/skille/notatki-dnia), więc następne wydanie nie wróci do cofniętej zmiany.',
    });
    expect(text(disk.source['SKILL.md'])).toBe(R1);
    expect(calls.pins).toEqual([['skill', 'skl_1', 1]]);
    expect(calls.update).toEqual(['']);
    expect(calls.writes.map((w) => [...w.slice(0, 3), w[4]])).toEqual([['/Users/m/Heartwood/pilot', 'skill', 'notatki-dnia', []]]);
  });

  it('"Przywróć wydanie 2" after the undo pins 2, downloads it and writes release 2 back to the source', async () => {
    const { deps, disk, calls } = folder(R1, inst(R1), { download: inst(R2), pinned: 1 });
    expect(await undoItemRelease(deps, 'skill', 'notatki-dnia', 2)).toEqual({
      ok: true, text: 'Skill notatki-dnia wrócił do wydania 2. Pobrano je na dysk i przywrócono źródło (Prywatne/skille/notatki-dnia) do tego wydania.',
    });
    expect(text(disk.source['SKILL.md'])).toBe(R2);
    expect(calls.pins).toEqual([['skill', 'skl_1', 2]]);
  });

  it('a redo that could not be downloaded names the release to repeat with', async () => {
    const { deps, calls } = folder(R1, inst(R1), { pinned: 1 });
    expect((await undoItemRelease(deps, 'skill', 'notatki-dnia', 2)).text).toBe(
      'Skill notatki-dnia wrócił do wydania 2. Wydanie 2 jest przypięte, ale nie udało się go pobrać na ten komputer, więc źródło (Prywatne/skille/notatki-dnia) zostało bez zmian. Powtórz w Claude: /cognifly:naucz-cofnij skill notatki-dnia 2 (nie pobieraj go wcześniej na ekranie Skille i agenci: komenda sama je pobierze i przywróci źródło).',
    );
    expect(calls.pins).toEqual([['skill', 'skl_1', 2]]);
    expect((await undoItemRelease(deps, 'skill', 'notatki-dnia', 5)).text).toBe('Nie ma wydania 5 (są: 1, 2).');
  });

  it('removes only the files it read that release 1 does not have', async () => {
    const { deps, disk, calls } = folder(R2, inst(R2), { download: inst(R1) });
    const extra = Array.from(new TextEncoder().encode('x'));
    disk.source['wzory/a.md'] = extra;
    disk.installed['wzory/a.md'] = extra;
    const read = deps.readSource;
    deps.readSource = async (...a) => { const t = await read(...a); if (disk.n === 1) delete t.installed['wzory/a.md']; return t; };
    expect((await undoItemRelease(deps, 'skill', 'notatki-dnia')).ok).toBe(true);
    expect(calls.writes[0]?.[4]).toEqual(['wzory/a.md']);
  });

  it('own edits in the source stay; the text says why', async () => {
    const { deps, disk, calls } = folder(`${R2}moja zmiana\n`, inst(R2), { download: inst(R1) });
    const out = await undoItemRelease(deps, 'skill', 'notatki-dnia');
    expect(out.ok).toBe(false);
    expect(out.text).toMatch(/^Skill notatki-dnia wrócił do wydania 1\. Źródło \(Prywatne\/skille\/notatki-dnia\) ma zmiany spoza wydania 2/);
    expect(text(disk.source['SKILL.md'])).toBe(`${R2}moja zmiana\n`);
    expect(calls.writes).toEqual([]);
  });

  it('without the company folder CDC still pins, the source is not touched and the text says so', async () => {
    const { deps, calls } = folder(R2, inst(R2), { download: inst(R1), folder: '' });
    expect(await undoItemRelease(deps, 'skill', 'notatki-dnia')).toEqual({
      ok: false,
      text: 'Skill notatki-dnia wrócił do wydania 1. Folder plików firmy nie działa (Heartwood). Otwórz „Pliki”, żeby zobaczyć, czego brakuje. Źródło (Prywatne/skille/notatki-dnia) zostało bez zmian; gdy folder zadziała, powtórz w Claude: /cognifly:naucz-cofnij skill notatki-dnia 1 (nie pobieraj go wcześniej na ekranie Skille i agenci: komenda sama je pobierze i przywróci źródło).',
    });
    expect(calls.pins).toHaveLength(1);
    expect(calls.list + calls.update.length + calls.writes.length).toBe(0);
  });

  it('a refused pin reads but writes nothing; a failed write says the source may be changed in part', async () => {
    const none = folder(R2, inst(R2), { download: inst(R1) });
    (none.deps as { cdc: () => Promise<CdcClient> }).cdc = async () => ({ meItems: async () => [] }) as unknown as CdcClient;
    expect(await undoItemRelease(none.deps, 'skill', 'notatki-dnia')).toEqual({ ok: false, text: 'Nie ma Twojego prywatnego skilla „notatki-dnia”.' });
    expect([...none.calls.update, ...none.calls.writes]).toEqual([]);
    const failed = folder(R2, inst(R2), { download: inst(R1) });
    failed.deps.writeSource = async () => { throw 'WRITE_FAILED'; };
    expect((await undoItemRelease(failed.deps, 'skill', 'notatki-dnia')).text).toContain('Nie udało się zapisać źródła (Prywatne/skille/notatki-dnia), może być zmienione tylko w części');
    expect(failed.calls.log).toEqual(['learning source write: WRITE_FAILED']);
  });

  it('the confirmation names the source', () => {
    const c = confirmation({ kind: 'undoItem', item: { kind: 'agent', handle: 'asystent', n: 3, latest: 3 } });
    expect(c.lines).toEqual([
      'CDC przypnie wydanie sprzed obecnego (3), a aplikacja pobierze je na dysk.',
      'Źródło w Heartwood (Prywatne/agenci/asystent.md) wróci do tego wydania, jeśli nie ma w nim Twoich zmian; inaczej zostanie bez zmian, a aplikacja powie dlaczego.',
    ]);
  });
});

describe('etap 2: company skill and notes of others', () => {
  const FIRM_SKILL: WorkRuleProposal = {
    id: 40, sub: 'sub-malwina', level: 'skill', skill: { kind: 'skill', id: 'skl_f' }, itemScope: 'firma', text: 'Sprawdź NIP przed wysłaniem.',
    source: 'auto_memory', status: 'nowa', sourceNote: { file: 'faktury.md', text: 'n' }, createdAt: '2026-12-17T09:00:00Z',
  };
  const ITEMS = [{ kind: 'skill' as const, id: 'skl_f', handle: 'faktury', scope: 'firma' as const, source: 'heartwood' as const, n: 4 }];

  it('a company skill proposal is marked, named by its handle and not mine for the admin', () => {
    const v = learningView(RULES, [FIRM_SKILL, { ...MEMORY, sub: 'sub-ja' }], null, ITEMS, true, new Map(), 'sub-ja');
    expect(v.proposals![0]).toMatchObject({ id: 9, mine: true });
    expect(v.proposals![1]).toMatchObject({ id: 40, firmSkill: true, skill: 'faktury', mine: false });
    // the company item is not listed among the person's private items
    expect(v.items).toEqual([]);
    // rejecting someone else's proposal does not promise to remove a note
    expect(confirmation({ kind: 'decide', decision: 'odrzuc', proposal: v.proposals![1]! }).lines.join(' ')).not.toContain('faktury.md');
  });

  it('the app does not accept a company skill: it is accepted in Claude, nothing is released', async () => {
    const released: unknown[] = [];
    const deps: DecisionDeps = {
      cdc: async () => ({ workRuleProposals: async () => [FIRM_SKILL], meItems: async () => ITEMS }) as unknown as CdcClient,
      folder: async () => '/Users/m/Heartwood/pilot',
      release: async (...a) => { released.push(a); return { code: 0, stdout: '', stderr: '' }; },
      forget: async () => { throw new Error('nie wolno'); },
      me: () => 'sub-ja',
      update: async () => ({ code: 0, stdout: '' }),
      list: async () => ({ code: 0, stdout: '' }),
      readSource: async () => ({ source: {}, installed: {} }),
      writeSource: async () => ({}),
    };
    const r = await decide(deps, 'przyjmij', 40);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/^Skill firmy przyjmuje admin w Claude/);
    expect(released).toEqual([]);
  });

  it('an admin rejecting someone else\'s proposal leaves the note file of the same name alone', async () => {
    const forgot: unknown[] = [];
    const theirs = { ...MEMORY, sub: 'sub-malwina', level: 'firma' as const };
    const deps: DecisionDeps = {
      cdc: async () => ({ workRuleProposals: async () => [theirs], rejectWorkRuleProposal: async () => ({ ...theirs, status: 'odrzucona' }) }) as unknown as CdcClient,
      folder: async () => '/Users/m/Heartwood/pilot',
      release: async () => ({ code: 0, stdout: '', stderr: '' }),
      forget: async (...a) => { forgot.push(a); return { file: true, line: true }; },
      me: () => 'sub-ja',
      update: async () => ({ code: 0, stdout: '' }),
      list: async () => ({ code: 0, stdout: '' }),
      readSource: async () => ({ source: {}, installed: {} }),
      writeSource: async () => ({}),
    };
    expect(await decide(deps, 'odrzuc', 9)).toEqual({ ok: true, text: 'Propozycja 9 odrzucona.' });
    expect(forgot).toEqual([]);
  });
});
