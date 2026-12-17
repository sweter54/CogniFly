import { describe, expect, it } from 'vitest';
import type { CdcAgent, CdcMeItem } from '@cognifly/wspolne/cdc';
import {
  disabledAgents, emptyText, firstTab, fold, galleryItems, lockedText, matches, skillFolder, summary, tabCounts, visible,
  type ReleasableSource,
} from '../src/logic/gallery.js';
import { parseSkillsList, type SkillRow } from '../src/logic/skills.js';

/** Rows as the client's list gives them. */
const rows = (...items: Record<string, unknown>[]): SkillRow[] =>
  parseSkillsList(JSON.stringify({ firms: [{ items }], personal: [] }))!.rows;
const item = (name: string, over: Record<string, unknown> = {}) =>
  ({ name, kind: 'skill', source: 'firma', installed: 1, released: 1, state: 'aktualny', ...over });
const me = (over: Partial<CdcMeItem> & Pick<CdcMeItem, 'id' | 'handle'>): CdcMeItem =>
  ({ kind: 'skill', scope: 'firma', source: 'heartwood', ...over });
const agent = (over: Partial<CdcAgent> & Pick<CdcAgent, 'id' | 'handle'>): CdcAgent =>
  ({ title: over.handle, scope: 'firma', source: 'heartwood', status: 'aktywny', version: 1, ...over });

describe('galleryItems', () => {
  it('puts each row in its tab with the title without moj-', () => {
    const out = galleryItems(rows(
      item('test-faktury'), item('mcs-test-faktury', { source: 'MCS' }), item('moj-sprawdz-fakture', { source: 'prywatny' }),
    ), [], [], []);
    expect(out.map((i) => [i.tab, i.title, i.name])).toEqual([
      ['firma', 'test-faktury', 'test-faktury'], ['mcs', 'mcs-test-faktury', 'mcs-test-faktury'], ['moje', 'sprawdz-fakture', 'moj-sprawdz-fakture'],
    ]);
  });

  it('takes the description from the client and fills note, author and skills from CDC by id', () => {
    const [a] = galleryItems(rows(item('ksiegowa', { kind: 'agent', id: 'agt_1', description: 'Z klienta.' })), [
      me({ kind: 'agent', id: 'agt_1', handle: 'ksiegowa', description: 'Z CDC.', note: 'Wydanie 1', releasedBy: 'Michał', skills: ['faktury', 'mcs/vat', 'moj/notatki', '../x'] }),
    ], [], []);
    expect(a).toMatchObject({ description: 'Z klienta.', note: 'Wydanie 1', releasedBy: 'Michał', skills: ['faktury', 'vat', 'moj-notatki'] });
  });

  it('joins CDC by name on disk for an older client and shows no switch then', () => {
    const [b, p] = galleryItems(rows(item('moj-a', { source: 'prywatny' }), item('b')), [
      me({ id: 'skl_a', handle: 'a', scope: 'osoba', description: 'Prywatny opis.' }), me({ id: 'skl_b', handle: 'b', description: 'Firmowy.' }),
    ], [], []);
    expect(p).toMatchObject({ description: 'Prywatny opis.', toggle: null });
    expect(b).toMatchObject({ description: 'Firmowy.', toggle: null });
  });

  it('shows the switch for company and MCS items of a current client only', () => {
    const out = galleryItems(rows(
      item('a', { id: 'skl_a', off: false }), item('b', { id: 'skl_b', off: true, installed: null, state: 'nowy' }),
      item('c', { id: 'skl_c', off: true, requiredBy: ['ksiegowa'] }), item('moj-d', { source: 'prywatny', id: 'skl_d', off: false }),
      item('e', { id: 'skl_e' }),
    ), [], [], []);
    expect(out.map((i) => [i.name, i.toggle, i.disk, i.pending, i.onDisk])).toEqual([
      ['a', { on: true, lockedBy: [] }, 'aktualny', false, true],
      ['b', { on: false, lockedBy: [] }, 'wyłączony', false, false],
      ['c', { on: true, lockedBy: ['ksiegowa'] }, 'aktualny', false, true],
      ['e', null, 'aktualny', false, true],
      ['moj-d', null, 'aktualny', false, true],
    ]);
  });

  it('reads the rows of the final client contract (off: wyłączony u mnie, do usunięcia; required one installed)', () => {
    const out = galleryItems(rows(
      { name: 'raport', kind: 'skill', source: 'firma', installed: null, released: 1, state: 'nowy', id: 'skl_1', description: 'Raport miesięczny.', off: false, requiredBy: [], ref: 'raport' },
      item('stary', { id: 'skl_2', off: true, installed: null, state: 'wyłączony u mnie', requiredBy: [], ref: 'stary' }),
      item('wciaz', { id: 'skl_3', off: true, state: 'do usunięcia', requiredBy: [], ref: 'wciaz' }),
      item('wzory', { id: 'skl_4', off: true, requiredBy: ['ksiegowa'], ref: 'wzory' }),
    ), [], [], []);
    expect(out.map((i) => [i.name, i.disk, i.pending, i.onDisk, i.toggle])).toEqual([
      ['raport', 'do pobrania', true, false, { on: true, lockedBy: [] }],
      ['stary', 'wyłączony', false, false, { on: false, lockedBy: [] }],
      ['wciaz', 'do usunięcia', true, false, { on: false, lockedBy: [] }],
      ['wzory', 'aktualny', false, true, { on: true, lockedBy: ['ksiegowa'] }],
    ]);
  });

  it('shows no switch when CDC answers without off (an older CDC)', () => {
    const r = rows(item('a', { id: 'skl_a', off: false }));
    expect(galleryItems(r, [me({ id: 'skl_a', handle: 'a' })], [], [])[0]!.toggle).toBeNull();
    expect(galleryItems(r, [me({ id: 'skl_a', handle: 'a', off: false })], [], [])[0]!.toggle).toEqual({ on: true, lockedBy: [] });
  });

  it('names the state on disk', () => {
    const out = galleryItems(rows(
      item('a', { state: 'nowy', installed: null }), item('b', { state: 'do aktualizacji' }), item('c', { state: 'do usunięcia', released: null }),
      item('d', { id: 'skl_d', off: true }),
    ), [], [], []);
    expect(out.map((i) => [i.disk, i.pending, i.version])).toEqual([
      ['do pobrania', true, 1], ['do pobrania', true, 1], ['do usunięcia', true, 1], ['do usunięcia', true, 1],
    ]);
  });

  it('offers a release only of a source the person may release', () => {
    const sources: ReleasableSource[] = [
      { kind: 'skill', scope: 'firma', handle: 'a', canRelease: false },
      { kind: 'skill', scope: 'firma', handle: 'b', canRelease: true },
      { kind: 'skill', scope: 'osoba', handle: 'c', canRelease: true },
      { kind: 'skill', scope: 'firma', handle: 'm', canRelease: true },
    ];
    const out = galleryItems(rows(item('a'), item('b'), item('moj-c', { source: 'prywatny' }), item('m', { source: 'MCS' })), [], [], sources);
    expect(Object.fromEntries(out.map((i) => [i.name, i.release]))).toEqual({
      a: null, b: { kind: 'skill', scope: 'firma', handle: 'b' }, 'moj-c': { kind: 'skill', scope: 'osoba', handle: 'c' }, m: null,
    });
    const refused = galleryItems(rows(item('b', { id: 'skl_b' })), [me({ id: 'skl_b', handle: 'b', canRelease: false })], [], sources);
    expect(refused[0]!.release).toBeNull();
  });

  it('attaches the CDC status of an agent', () => {
    const out = galleryItems(rows(item('ksiegowa', { kind: 'agent', id: 'agt_1' }), item('moj-x', { kind: 'agent', source: 'prywatny' })), [],
      [agent({ id: 'agt_1', handle: 'ksiegowa', canEdit: false }), agent({ id: 'agt_2', handle: 'x', scope: 'osoba', status: 'wylaczony' })], []);
    expect(out.map((i) => i.status)).toEqual([
      { id: 'agt_1', on: true, scope: 'firma', canEdit: false }, { id: 'agt_2', on: false, scope: 'osoba', canEdit: true },
    ]);
  });
});

describe('disabledAgents', () => {
  it('lists agents off for everyone that have no card and may be turned on', () => {
    const items = galleryItems(rows(item('a', { kind: 'agent', id: 'agt_a' })), [], [], []);
    const out = disabledAgents([
      agent({ id: 'agt_a', handle: 'a', status: 'wylaczony' }), agent({ id: 'agt_b', handle: 'b', status: 'wylaczony' }),
      agent({ id: 'agt_c', handle: 'c', status: 'wylaczony', canEdit: false }), agent({ id: 'agt_d', handle: 'd' }),
      agent({ id: 'agt_e', handle: 'e', status: 'wylaczony', scope: 'osoba' }), agent({ id: 'agt_f', handle: 'f-v2', status: 'wylaczony', source: 'katalog' }),
    ], items);
    expect(out).toEqual([{ id: 'agt_b', title: 'b', tab: 'firma' }, { id: 'agt_e', title: 'e', tab: 'moje' }, { id: 'agt_f', title: 'f-v2', tab: 'mcs' }]);
  });
});

describe('search', () => {
  const items = galleryItems(rows(
    item('test-faktury', { description: 'Sprawdza faktury kosztowe.' }),
    item('mcs-test-faktury', { source: 'MCS', description: 'Faktury od MCS.' }),
    item('test-agent-faktur', { kind: 'agent', id: 'agt_1' }),
    item('zamkniecie', { description: 'Zamknięcie miesiąca, łącznie z VAT.' }),
  ), [me({ kind: 'agent', id: 'agt_1', handle: 'test-agent-faktur', skills: ['rozliczenia'] })], [], []);

  it('folds case and Polish letters', () => {
    expect(fold('Zamknięcie ŁĄCZNIE źdźbło')).toBe('zamkniecie lacznie zdzblo');
  });

  it('finds by name, description and the skills of an agent, every word', () => {
    expect(items.filter((i) => matches(i, 'FAKTURY')).map((i) => i.name)).toEqual(['test-faktury', 'mcs-test-faktury']);
    expect(items.filter((i) => matches(i, 'miesiaca lacznie')).map((i) => i.name)).toEqual(['zamkniecie']);
    expect(items.filter((i) => matches(i, 'rozliczenia')).map((i) => i.name)).toEqual(['test-agent-faktur']);
    expect(items.filter((i) => matches(i, '  ')).length).toBe(4);
    expect(items.filter((i) => matches(i, 'faktury vat')).length).toBe(0);
  });

  it('counts per tab and shows one tab', () => {
    expect(tabCounts(items, 'faktur')).toEqual({ firma: 2, mcs: 1, moje: 0 });
    expect(visible(items, 'firma', 'faktur').map((i) => i.name)).toEqual(['test-agent-faktur', 'test-faktury']);
  });

  it('opens the first tab with cards', () => {
    expect(firstTab(items)).toBe('firma');
    expect(firstTab(items.filter((i) => i.tab === 'mcs'))).toBe('mcs');
    expect(firstTab([])).toBe('firma');
  });
});

describe('card texts', () => {
  it('keeps the first sentence of a description', () => {
    expect(summary('Sprawdza faktury. Potem raportuje.')).toBe('Sprawdza faktury.');
    expect(summary('Linia bez kropki\nDruga')).toBe('Linia bez kropki');
    expect(summary('v1.2 jest nowa')).toBe('v1.2 jest nowa');
    expect(Array.from(summary('a'.repeat(300))!).length).toBe(140);
    expect(summary(null)).toBeNull();
  });

  it('names the agents that need a skill', () => {
    expect(lockedText(['ksiegowa'])).toBe('potrzebny agentowi ksiegowa');
    expect(lockedText(['a', 'b'])).toBe('potrzebny agentom a, b');
  });

  it('tells how to make a skill in an empty "Moje"', () => {
    expect(emptyText('moje', '')).toContain('Powiedz Claude «zapisz to jako skill»');
    expect(emptyText('moje', 'x')).toBe('Nic nie pasuje do wyszukiwania.');
  });

  it('maps skill references to folders', () => {
    expect([skillFolder('a'), skillFolder('mcs/b'), skillFolder('moj/c')]).toEqual(['a', 'b', 'moj-c']);
  });
});
