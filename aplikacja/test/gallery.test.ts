import { describe, expect, it } from 'vitest';
import type { CdcAgent, CdcMeItem } from '@cognifly/wspolne/cdc';
import { parseFinding, type CatalogEntry, type CatalogOrigin, type OrgFinding } from '../src/logic/catalog.js';
import {
  FILTER_LABEL, UNCHECKED_LABEL, canRemoveFromFirm, disabledAgents, emptyText, filterFor, findingItems, markRequested, findingNote, findingState, firmItems, fold,
  galleryItems, installedGroups, keepSelection, lockedText, matches, moveSelection, offerNote, offerState, offers, panelCounts, panelFilters,
  removeConfirmation, requestedDay, requestedText, rowState, skillFolder, summary, visibleFindings, visibleOffers, type ReleasableSource,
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
  it('gives each row its source and the title without moj-, sorted by name', () => {
    const out = galleryItems(rows(
      item('test-faktury'), item('mcs-test-faktury', { source: 'MCS' }), item('moj-sprawdz-fakture', { source: 'prywatny' }),
    ), [], [], []);
    expect(out.map((i) => [i.source, i.title, i.name])).toEqual([
      ['mcs', 'mcs-test-faktury', 'mcs-test-faktury'], ['moje', 'sprawdz-fakture', 'moj-sprawdz-fakture'], ['firma', 'test-faktury', 'test-faktury'],
    ]);
  });

  it('takes the description from the client and fills note, author and skills from CDC by id', () => {
    const [a] = galleryItems(rows(item('ksiegowa', { kind: 'agent', id: 'agt_1', description: 'Z klienta.' })), [
      me({ kind: 'agent', id: 'agt_1', handle: 'ksiegowa', description: 'Z CDC.', note: 'Wydanie 1', releasedBy: 'Michał', skills: ['faktury', 'mcs/vat', 'moj/notatki', '../x'] }),
    ], [], []);
    expect(a).toMatchObject({ description: 'Z klienta.', note: 'Wydanie 1', releasedBy: 'Michał', skills: ['faktury', 'vat', 'moj-notatki'] });
  });

  it('joins CDC by name on disk for an older client and shows no switch then', () => {
    const [p, b] = galleryItems(rows(item('moj-a', { source: 'prywatny' }), item('b')), [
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
      ['moj-d', null, 'aktualny', false, true],
      ['e', null, 'aktualny', false, true],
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
    expect(out.map((i) => [i.disk, i.state, i.pending, i.version])).toEqual([
      ['do pobrania', 'do pobrania', true, 1], ['do pobrania', 'aktualizacja', true, 1], ['do usunięcia', 'do usunięcia', true, 1], ['do usunięcia', 'do usunięcia', true, 1],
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
    expect(out).toEqual([{ id: 'agt_b', title: 'b', source: 'firma' }, { id: 'agt_e', title: 'e', source: 'moje' }, { id: 'agt_f', title: 'f-v2', source: 'mcs' }]);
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
    expect(items.filter((i) => matches(i, 'FAKTURY')).map((i) => i.name)).toEqual(['mcs-test-faktury', 'test-faktury']);
    expect(items.filter((i) => matches(i, 'miesiaca lacznie')).map((i) => i.name)).toEqual(['zamkniecie']);
    expect(items.filter((i) => matches(i, 'rozliczenia')).map((i) => i.name)).toEqual(['test-agent-faktur']);
    expect(items.filter((i) => matches(i, '  ')).length).toBe(4);
    expect(items.filter((i) => matches(i, 'faktury vat')).length).toBe(0);
  });

  it('counts the panels with the filter and the search', () => {
    expect(panelCounts(items, [], 'wszystkie', 'faktur')).toEqual({ zainstalowane: 3, dostepne: 0 });
    expect(panelCounts(items, [], 'firma', 'faktur')).toEqual({ zainstalowane: 2, dostepne: 0 });
    expect(installedGroups(items, 'firma', 'faktur').rest.map((i) => i.name)).toEqual(['test-agent-faktur', 'test-faktury']);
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

  it('tells how to make a skill in an empty "Moje" and what "Dostępne" holds', () => {
    expect(emptyText('zainstalowane', 'moje', '')).toContain('Powiedz Claude «zapisz to jako skill»');
    expect(emptyText('zainstalowane', 'moje', 'x')).toBe('Nic nie pasuje do wyszukiwania.');
    expect(emptyText('dostepne', 'firma', '')).toContain('z katalogu MCS');
    expect(emptyText('dostepne', 'wszystkie', '')).toBe('Firma ma już wszystko, co MCS jej udostępnia.');
  });

  it('maps skill references to folders', () => {
    expect([skillFolder('a'), skillFolder('mcs/b'), skillFolder('moj/c')]).toEqual(['a', 'b', 'moj-c']);
  });
});

const ORIGIN: CatalogOrigin = {
  type: 'external', repo: 'anthropics/skills', path: 'document-skills/pdf', commit: 'a'.repeat(40),
  licence: 'Apache-2.0', licenceFile: 'document-skills/pdf/LICENSE.txt', scripts: true,
};
const entry = (key: string, over: Partial<CatalogEntry> = {}): CatalogEntry =>
  ({ key, kind: 'skill', handle: key, title: key, description: `Opis ${key}.`, version: 1, availableTo: 'yes', origin: null, ...over });

describe('external items in "Zainstalowane"', () => {
  it('joins the catalog key of /me/items with the origin, also with -vN', () => {
    const out = galleryItems(rows(
      item('pdf', { source: 'MCS', id: 'skl_1' }), item('vat', { source: 'MCS', id: 'skl_2' }), item('pdf2', { source: 'MCS', id: 'skl_3' }),
      item('firmowy', { id: 'skl_4' }),
    ), [
      me({ id: 'skl_1', handle: 'pdf', source: 'katalog', catalogKey: 'ext-pdf' }), me({ id: 'skl_2', handle: 'vat', source: 'katalog', catalogKey: 'vat' }),
      me({ id: 'skl_3', handle: 'pdf2', source: 'katalog', catalogKey: 'ext-pdf2-v3' }), me({ id: 'skl_4', handle: 'firmowy', catalogKey: 'ext-pdf' }),
    ], [], [], [entry('ext-pdf', { origin: ORIGIN }), entry('vat'), entry('ext-pdf2', { origin: { ...ORIGIN, path: 'pdf2' } })]);
    expect(out.map((i) => [i.name, i.source, i.catalogKey, i.origin?.path ?? null])).toEqual([
      ['firmowy', 'firma', null, null],
      ['pdf', 'zewnetrzne', 'ext-pdf', 'document-skills/pdf'],
      ['pdf2', 'zewnetrzne', 'ext-pdf2-v3', 'pdf2'],
      ['vat', 'mcs', 'vat', null],
    ]);
  });

  it('stays MCS when the catalog is not there', () => {
    const [i] = galleryItems(rows(item('pdf', { source: 'MCS', id: 'skl_1' })), [me({ id: 'skl_1', handle: 'pdf', source: 'katalog', catalogKey: 'ext-pdf' })], [], []);
    expect([i!.source, i!.origin]).toEqual(['mcs', null]);
  });
});

describe('list of "Zainstalowane"', () => {
  const items = galleryItems(rows(
    item('zeta'), item('alfa', { state: 'do aktualizacji' }), item('beta', { state: 'nowy', installed: null }),
    item('gamma', { source: 'MCS' }), item('moj-delta', { source: 'prywatny', state: 'do usunięcia', released: null }),
  ), [], [], []);

  it('puts what needs doing first, the rest by name', () => {
    const g = installedGroups(items, 'wszystkie', '');
    expect(g.todo.map((i) => [i.name, i.state])).toEqual([['alfa', 'aktualizacja'], ['beta', 'do pobrania'], ['moj-delta', 'do usunięcia']]);
    expect(g.rest.map((i) => i.name)).toEqual(['gamma', 'zeta']);
  });

  it('filters by source', () => {
    expect(installedGroups(items, 'mcs', '').rest.map((i) => i.name)).toEqual(['gamma']);
    expect(installedGroups(items, 'moje', '').todo.map((i) => i.name)).toEqual(['moj-delta']);
    expect(installedGroups(items, 'zewnetrzne', '')).toEqual({ todo: [], rest: [] });
  });

  it('names the row state from the client row', () => {
    const [r] = rows(item('x', { state: 'do aktualizacji' }));
    expect(rowState(r!)).toBe('aktualizacja');
    expect(rowState(rows(item('y', { state: 'do aktualizacji', installed: null }))[0]!)).toBe('do pobrania');
  });
});

describe('"Dostępne"', () => {
  const catalog = [
    entry('ext-pdf', { origin: ORIGIN, title: 'PDF' }), entry('vat', { version: 3 }), entry('ksiegowa', { kind: 'agent', version: 2 }),
    entry('tajny', { availableTo: 'on-request' }), entry('stary', { version: 2 }), entry('zawezony', { availableTo: 'on-request', version: 2 }),
  ];
  const firm = firmItems(
    [agent({ id: 'skl_v', handle: 'vat', source: 'katalog', catalogKey: 'vat', catalogVersion: 3 }), agent({ id: 'skl_s', handle: 'stary', source: 'katalog', catalogKey: 'stary', catalogVersion: 1 }),
      agent({ id: 'skl_z', handle: 'zawezony', source: 'katalog', catalogKey: 'zawezony', catalogVersion: 1 }), agent({ id: 'skl_k', handle: 'ksiegowa', source: 'heartwood' })],
    [agent({ id: 'agt_k', handle: 'ksiegowa-v1', source: 'katalog', catalogKey: 'ksiegowa', catalogVersion: 1 })],
  );

  it('admin: hides what the company has, offers install, upgrade and request', () => {
    const out = offers(catalog, { admin: true, firm, mine: [] });
    expect(out.map((o) => [o.catalogKey, o.action, o.source, o.firmVersion])).toEqual([
      ['ksiegowa', 'upgrade', 'mcs', 1],
      ['ext-pdf', 'install', 'zewnetrzne', null],
      ['stary', 'upgrade', 'mcs', 1],
      ['tajny', 'request', 'mcs', null],
    ]);
  });

  it('admin: a company skill with the same handle is not the catalog item', () => {
    const out = offers([entry('ksiegowa')], { admin: true, firm, mine: [] });
    expect(out.map((o) => o.action)).toEqual(['install']);
  });

  it('admin: a catalog item of the other kind with the same key does not hide it', () => {
    const out = offers([entry('ksiegowa', { kind: 'skill', version: 1 })], { admin: true, firm, mine: [] });
    expect(out.map((o) => [o.kind, o.action])).toEqual([['skill', 'install']]);
  });

  it('member: hides what the person gets, tells that the admin installs', () => {
    const out = offers(catalog, { admin: false, firm: [], mine: [me({ id: 'skl_v', handle: 'vat', source: 'katalog', catalogKey: 'vat' }), me({ id: 'x', handle: 'stary', catalogKey: 'stary' })] });
    expect(out.map((o) => [o.catalogKey, o.action])).toEqual([
      ['ksiegowa', 'admin-only'], ['ext-pdf', 'admin-only'], ['stary', 'admin-only'], ['tajny', 'request-admin-only'], ['zawezony', 'request-admin-only'],
    ]);
    expect(out.map(offerNote)).toContain('Zainstalować może admin firmy.');
  });

  it('filters and searches, also by the repository of the origin', () => {
    const out = offers(catalog, { admin: true, firm: [], mine: [] });
    expect(visibleOffers(out, 'zewnetrzne', '').map((o) => o.catalogKey)).toEqual(['ext-pdf']);
    expect(visibleOffers(out, 'wszystkie', 'anthropics').map((o) => o.catalogKey)).toEqual(['ext-pdf']);
    expect(visibleOffers(out, 'firma', '')).toEqual([]);
    expect(panelCounts([], out, 'mcs', '')).toEqual({ zainstalowane: 0, dostepne: 5 });
    expect(panelCounts([], out, 'firma', '')).toEqual({ zainstalowane: 0, dostepne: panelCounts([], out, 'wszystkie', '').dostepne });
    expect(panelCounts([], out, 'moje', '').dostepne).toBeGreaterThan(0);
  });

  it('names the state and what installing means', () => {
    const [up] = offers([entry('stary', { version: 2 })], { admin: true, firm, mine: [] });
    expect([offerState(up!), offerNote(up!)]).toEqual(['aktualizacja', 'W katalogu jest wersja 2. Firma ma wersję 1.']);
    const [ask] = offers([entry('tajny', { availableTo: 'on-request' })], { admin: true, firm: [], mine: [] });
    expect(offerState(ask!)).toBe('na prośbę');
    const [inst] = offers([entry('nowy', { version: 4 })], { admin: true, firm: [], mine: [] });
    expect(offerState(inst!)).toBe('wersja 4');
  });
});

describe('keyboard selection', () => {
  it('keeps a shown selection, else takes the first', () => {
    expect(keepSelection(['a', 'b'], 'b')).toBe('b');
    expect(keepSelection(['a', 'b'], 'c')).toBe('a');
    expect(keepSelection([], 'c')).toBeNull();
  });

  it('moves with the arrows and stops at the ends', () => {
    expect(moveSelection(['a', 'b', 'c'], 'b', 1)).toBe('c');
    expect(moveSelection(['a', 'b', 'c'], 'c', 1)).toBe('c');
    expect(moveSelection(['a', 'b', 'c'], 'a', -1)).toBe('a');
    expect(moveSelection(['a', 'b'], null, 1)).toBe('a');
    expect(moveSelection([], 'a', 1)).toBeNull();
  });
});

describe('filters per panel', () => {
  it('"Dostępne" has no "Firma" and "Moje"; a missing filter falls back to "Wszystkie"', () => {
    expect(panelFilters('zainstalowane')).toEqual(['wszystkie', 'firma', 'mcs', 'zewnetrzne', 'moje']);
    expect(panelFilters('dostepne')).toEqual(['wszystkie', 'mcs', 'zewnetrzne']);
    expect(filterFor('dostepne', 'firma')).toBe('wszystkie');
    expect(filterFor('dostepne', 'moje')).toBe('wszystkie');
    expect(filterFor('dostepne', 'zewnetrzne')).toBe('zewnetrzne');
    expect(filterFor('zainstalowane', 'mcs')).toBe('mcs');
  });
});

describe('"Do zamówienia"', () => {
  const SHA = 'cd'.repeat(20);
  const of = (over: Record<string, unknown> = {}): OrgFinding => parseFinding({
    source: '0123456789abcdef', repo: 'anthropics/skills', path: 'skills/xlsx', name: 'xlsx', description: 'Arkusze Excela.', licence: 'Apache-2.0',
    files: 4, scripts: 2, url: `https://github.com/anthropics/skills/tree/${SHA}/skills/xlsx`, ...over,
  })!;
  const found = [of(), of({ path: 'skills/pdf', name: 'pdf', scripts: 0, licence: undefined }), of({ path: 'skills/docx', name: 'docx', requestedAt: '2026-12-03T10:00:00Z' })];
  const catalog = [entry('ext-pdf', { origin: ORIGIN, title: 'PDF' }), entry('vat')];

  it('maps an OrgFinding to a FindingItem, not an offer', () => {
    expect(findingItems([of({ requestedAt: '2026-12-17T10:00:00Z' })], true)).toEqual([{
      key: 'znalezisko:0123456789abcdef:skills/xlsx', kind: 'skill', sourceId: '0123456789abcdef', path: 'skills/xlsx', repo: 'anthropics/skills',
      title: 'xlsx', description: 'Arkusze Excela.', licence: 'Apache-2.0', files: 4, scripts: 2,
      url: `https://github.com/anthropics/skills/tree/${SHA}/skills/xlsx`, requestedAt: '2026-12-17T10:00:00Z', action: 'requested',
    }]);
    expect(findingItems(found, true).map((f) => f.title)).toEqual(['docx', 'pdf', 'xlsx']);
    expect(UNCHECKED_LABEL).toBe('Niesprawdzony przez MCS');
  });

  it('a request the Platforma took shows as sent at once, the other findings stay as they were', () => {
    const items = findingItems(found, true);
    const after = markRequested(items, 'znalezisko:0123456789abcdef:skills/xlsx', '2026-12-18T00:01:30Z')!;
    expect(after.map((f) => [f.title, f.action, f.requestedAt])).toEqual([
      ['docx', 'requested', '2026-12-03T10:00:00Z'], ['pdf', 'request', null], ['xlsx', 'requested', '2026-12-18T00:01:30Z'],
    ]);
    expect(items.find((f) => f.title === 'xlsx')!.action).toBe('request');
    expect(markRequested(null, 'znalezisko:x:y', '2026-12-18T00:01:30Z')).toBeNull();
  });

  it('admin asks MCS, anyone else is told to ask the admin, a sent request shows its day', () => {
    const admin = findingItems(found, true);
    const member = findingItems(found, false);
    expect(admin.map((f) => [f.title, f.action])).toEqual([['docx', 'requested'], ['pdf', 'request'], ['xlsx', 'request']]);
    expect(member.map((f) => [f.title, f.action])).toEqual([['docx', 'requested'], ['pdf', 'admin-only'], ['xlsx', 'admin-only']]);
    expect(findingNote(member[1]!)).toBe('Poproś admina firmy.');
    expect(findingNote(admin[1]!)).toMatch(/^MCS jeszcze nie sprawdził tego skilla\./);
    expect(findingNote(admin[0]!)).toMatch(/^Prośba wysłana 03\.12\./);
    expect([findingState(admin[0]!), findingState(admin[1]!)]).toEqual(['prośba wysłana', 'do zamówienia']);
  });

  it('writes the day of a request as DD.MM', () => {
    expect(requestedDay('2026-12-17T10:00:00Z')).toBe('17.12');
    expect(requestedDay('2026-03-05T12:00:00Z')).toBe('05.03');
    expect(requestedDay('zle')).toBe('');
    expect(requestedText({ requestedAt: '2026-12-17T10:00:00Z' })).toBe('Prośba wysłana 17.12');
    expect(requestedText({ requestedAt: null })).toBeNull();
  });

  it('shows findings only under "Do zamówienia", and no offer there', () => {
    const list = findingItems(found, true);
    const out = offers(catalog, { admin: true, firm: [], mine: [] });
    for (const f of ['wszystkie', 'mcs', 'zewnetrzne'] as const) expect(visibleFindings(list, f, '')).toEqual([]);
    expect(visibleFindings(list, 'do-zamowienia', '').map((f) => f.title)).toEqual(['docx', 'pdf', 'xlsx']);
    expect(visibleFindings(null, 'do-zamowienia', '')).toEqual([]);
    expect(visibleOffers(out, 'do-zamowienia', '')).toEqual([]);
    expect(visibleOffers(out, 'wszystkie', '').map((o) => o.catalogKey)).toEqual(['ext-pdf', 'vat']);
    expect(visibleOffers(out, 'zewnetrzne', '').map((o) => o.catalogKey)).toEqual(['ext-pdf']);
    expect(visibleFindings(list, 'do-zamowienia', 'arkusze xlsx').map((f) => f.title)).toEqual(['xlsx']);
    expect(visibleFindings(list, 'do-zamowienia', 'skills/pdf').map((f) => f.title)).toEqual(['pdf']);
  });

  it('the filter is in "Dostępne" only while the Platforma lists findings', () => {
    expect(panelFilters('dostepne', true)).toEqual(['wszystkie', 'mcs', 'zewnetrzne', 'do-zamowienia']);
    expect(panelFilters('dostepne', false)).toEqual(['wszystkie', 'mcs', 'zewnetrzne']);
    expect(panelFilters('zainstalowane', true)).not.toContain('do-zamowienia');
    expect(filterFor('dostepne', 'do-zamowienia', true)).toBe('do-zamowienia');
    expect(filterFor('dostepne', 'do-zamowienia', false)).toBe('wszystkie');
    expect(filterFor('zainstalowane', 'do-zamowienia', true)).toBe('wszystkie');
    expect(FILTER_LABEL['do-zamowienia']).toBe('Do zamówienia');
  });

  it('counts the findings only under their filter', () => {
    const list = findingItems(found, true);
    const out = offers(catalog, { admin: true, firm: [], mine: [] });
    expect(panelCounts([], out, 'wszystkie', '', list).dostepne).toBe(2);
    expect(panelCounts([], out, 'do-zamowienia', '', list)).toEqual({ zainstalowane: 0, dostepne: 3 });
    expect(panelCounts([], out, 'do-zamowienia', '', null).dostepne).toBe(2);
    expect(emptyText('dostepne', 'do-zamowienia', '')).toMatch(/^MCS nie ma teraz/);
  });

  it('keeps an HTML description as text', () => {
    const [f] = findingItems([of({ description: '<img src=x onerror=alert(1)>' })], true);
    expect(f!.description).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('Usuń z firmy', () => {
  const out = galleryItems(rows(
    item('pdf', { source: 'MCS', id: 'skl_p' }), item('vat', { source: 'MCS', id: 'skl_v' }), item('raport', { id: 'skl_r' }),
    item('moj-notatki', { source: 'prywatny', id: 'skl_n' }), item('stary', { source: 'MCS' }), item('bez-cdc', { source: 'MCS', id: 'skl_x' }),
    item('ksiegowa', { kind: 'agent', source: 'MCS', id: 'agt_k' }), item('kadry', { kind: 'agent', id: 'agt_d' }),
    item('moj-asystent', { kind: 'agent', source: 'prywatny', id: 'agt_m' }),
  ), [
    me({ id: 'skl_p', handle: 'pdf', source: 'katalog', catalogKey: 'ext-pdf' }), me({ id: 'skl_v', handle: 'vat', source: 'katalog', catalogKey: 'vat' }),
    me({ id: 'skl_r', handle: 'raport' }), me({ id: 'skl_n', handle: 'notatki', scope: 'osoba', source: 'wlasny' }),
    me({ handle: 'stary', id: 'skl_s', source: 'katalog' }),
    me({ kind: 'agent', id: 'agt_k', handle: 'ksiegowa', source: 'katalog', catalogKey: 'ksiegowa', skills: ['mcs/vat', 'raport'] }),
    me({ kind: 'agent', id: 'agt_d', handle: 'kadry', skills: ['vat'] }),
    me({ kind: 'agent', id: 'agt_m', handle: 'asystent', scope: 'osoba', source: 'wlasny', skills: ['mcs/vat'] }),
  ], [], [], [{ key: 'ext-pdf', kind: 'skill', handle: 'pdf', title: 'PDF', description: null, version: 1, availableTo: 'yes', origin: { type: 'external', repo: 'anthropics/skills', path: 'skills/pdf', commit: 'ab'.repeat(20), licence: null, licenceFile: null, scripts: false } }]);
  const by = (name: string) => out.find((i) => i.name === name)!;

  it('is offered to an admin only, for a catalog item (MCS or external) of the company with an id (sorted by title)', () => {
    expect(out.map((i) => [i.name, i.source, i.scope, canRemoveFromFirm(i, true), canRemoveFromFirm(i, false)])).toEqual([
      ['moj-asystent', 'moje', 'osoba', false, false],
      ['bez-cdc', 'mcs', null, false, false],
      ['kadry', 'firma', 'firma', false, false],
      ['ksiegowa', 'mcs', 'firma', true, false],
      ['moj-notatki', 'moje', 'osoba', false, false],
      ['pdf', 'zewnetrzne', 'firma', true, false],
      ['raport', 'firma', 'firma', false, false],
      ['stary', 'mcs', 'firma', false, false],
      ['vat', 'mcs', 'firma', true, false],
    ]);
  });

  it('never for a private catalog item', () => {
    expect(canRemoveFromFirm({ source: 'mcs', scope: 'osoba', id: 'skl_1' }, true)).toBe(false);
  });

  it('asks with the company agents that use a skill, and says it can be installed again', () => {
    expect(removeConfirmation(by('vat'), out)).toEqual({
      title: 'Usunąć „vat” z firmy?',
      lines: [
        'Skill zniknie u wszystkich w firmie. CDC usuwa go na stałe razem z wydaniami; z komputerów zniknie przy najbliższym pobieraniu.',
        'Agenci firmy, którzy go używają, przestaną go mieć: kadry, ksiegowa.',
        'Możesz go potem zainstalować ponownie z „Dostępne”.',
      ],
      button: 'Usuń z firmy',
    });
    expect(removeConfirmation(by('pdf'), out).lines[1]).toBe('Jeśli używają go agenci firmy, przestaną go mieć.');
    expect(removeConfirmation(by('ksiegowa'), out).lines).toEqual([
      'Agent zniknie u wszystkich w firmie. CDC usuwa go na stałe razem z wydaniami; z komputerów zniknie przy najbliższym pobieraniu.',
      'Możesz go potem zainstalować ponownie z „Dostępne”.',
    ]);
  });
});
