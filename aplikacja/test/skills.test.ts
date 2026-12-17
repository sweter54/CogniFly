import { describe, expect, it } from 'vitest';
import { CdcError } from '@cognifly/wspolne/cdc';
import type { HwBrowse, HwStatus } from '../src/logic/heartwood.js';
import {
  agentChoices, agentOptions, companyFolderReady, diskName, hasUnsent, hasUpdates, isOff, parseSkillsList, readDefaultAgent,
  reportLines, skillsError, sourceLocations, sourcesOfLevel, unsentPaths, writeDefaultAgent,
} from '../src/logic/skills.js';
import { memoryStore } from '../src/logic/storage.js';

const row = (name: string, over: Record<string, unknown> = {}) => ({
  name, kind: 'agent', source: 'firma', installed: 1, released: 1, state: 'aktualny', ...over,
});
const list = (items: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ firms: [{ org: 'pilot', folder: '/x/.claude', items, foreign: [], above: { folder: null, items: [] }, warnings: [], notice: null, error: null, ...extra }], personal: [] });

describe('parseSkillsList', () => {
  it('reads rows, foreign items and notices', () => {
    const out = parseSkillsList(list([row('ksiegowa'), row('zamkniecie', { kind: 'skill', state: 'nowy', installed: null })], {
      foreign: [{ name: 'aws-cdk', kind: 'skill', origin: 'lokalny' }],
      notice: 'brak adresu CDC w Platformie: skille firmy niedostępne.',
      warnings: ['uwaga   jedna\nlinia'],
    }))!;
    expect(out.rows.map((r) => [r.name, r.state, r.installed])).toEqual([['ksiegowa', 'aktualny', 1], ['zamkniecie', 'nowy', null]]);
    expect(out.foreign).toEqual([{ name: 'aws-cdk', kind: 'skill', origin: 'lokalny' }]);
    expect(out.notice).toContain('brak adresu CDC');
    expect(out.warnings).toEqual(['uwaga jedna linia']);
  });

  it('reads the fields of a current client', () => {
    const [r] = parseSkillsList(list([row('faktury', {
      kind: 'skill', id: 'skl_1', description: '  Sprawdza\tfaktury.\r\nDruga linia.\u0007 ', off: false, requiredBy: ['ksiegowa', '../x', 5],
      ref: 'mcs/faktury', note: 'Nowe kroki', releasedBy: 'Michał R.',
    })]))!.rows;
    expect(r).toMatchObject({
      id: 'skl_1', description: 'Sprawdza faktury.\nDruga linia.', off: false, requiredBy: ['ksiegowa'], ref: 'mcs/faktury',
      note: 'Nowe kroki', releasedBy: 'Michał R.',
    });
  });

  it('tolerates an older client without the new fields', () => {
    const [r] = parseSkillsList(list([row('a')]))!.rows;
    expect(r).toMatchObject({ id: null, description: null, off: null, requiredBy: [], ref: null, note: null, releasedBy: null });
  });

  it('drops new fields of a wrong shape', () => {
    const [r] = parseSkillsList(list([row('a', { id: 'a/b c', off: 'tak', ref: '../x', description: 7, requiredBy: 'a' })]))!.rows;
    expect(r).toMatchObject({ id: null, off: null, ref: null, description: null, requiredBy: [] });
    const long = parseSkillsList(list([row('a', { description: 'x'.repeat(5000) })]))!.rows[0]!;
    expect(Array.from(long.description!).length).toBe(1024);
  });

  it('drops rows with an unknown state, source or an unsafe name', () => {
    const out = parseSkillsList(list([row('../zly'), row('ok', { state: 'wycofany' }), row('ok2', { source: 'git' }), row('dobry')]))!;
    expect(out.rows.map((r) => r.name)).toEqual(['dobry']);
  });

  it('takes foreign items of the folder above and of ~/.claude as elsewhere', () => {
    const json = JSON.stringify({
      firms: [{ items: [], foreign: [], above: { folder: '/p/.claude', items: [{ name: 'a', kind: 'skill', origin: 'lokalny' }] } }],
      personal: [{ name: 'b', kind: 'skill', origin: 'claude.ai' }],
    });
    expect(parseSkillsList(json)!.elsewhere.map((f) => f.name)).toEqual(['a', 'b']);
  });

  it('returns null for a reply that is not one company', () => {
    expect(parseSkillsList('nie json')).toBeNull();
    expect(parseSkillsList(JSON.stringify({ firms: [] }))).toBeNull();
    expect(parseSkillsList(JSON.stringify({ firms: [{ items: [] }, { items: [] }] }))).toBeNull();
    expect(parseSkillsList(JSON.stringify({ firms: [{ org: 'x' }] }))).toBeNull();
  });

  it('keeps a broken folder as an error', () => {
    const out = parseSkillsList(JSON.stringify({ firms: [{ error: 'zły config' }], personal: [] }))!;
    expect(out.rows).toEqual([]);
    expect(out.error).toBe('zły config');
  });
});

describe('agents', () => {
  const cdc = (handle: string, scope: 'firma' | 'osoba', source: 'katalog' | 'heartwood' | 'wlasny' = 'heartwood') =>
    ({ id: `agt_${handle}`, handle, title: handle, scope, source, status: 'aktywny' as const, version: 1 });

  it('names agents on disk like the client does', () => {
    expect(diskName(cdc('a', 'osoba'))).toBe('moj-a');
    expect(diskName(cdc('dokumenty-v2', 'firma', 'katalog'))).toBe('dokumenty');
    expect(diskName(cdc('ksiegowa', 'firma'))).toBe('ksiegowa');
  });

  it('offers ready and downloadable agents, not removed ones or skills', () => {
    const rows = parseSkillsList(list([
      row('zeta'), row('alfa', { state: 'do aktualizacji' }), row('nowy-a', { state: 'nowy', installed: null }),
      row('stary', { state: 'do usunięcia' }), row('sk', { kind: 'skill' }),
    ]))!.rows;
    expect(agentChoices(rows)).toEqual([
      { name: 'alfa', download: false }, { name: 'nowy-a', download: true }, { name: 'zeta', download: false },
    ]);
  });

  it('knows when something can be downloaded', () => {
    expect(hasUpdates(parseSkillsList(list([row('a')]))!.rows)).toBe(false);
    expect(hasUpdates(parseSkillsList(list([row('a'), row('b', { state: 'nowy', installed: null })]))!.rows)).toBe(true);
  });

  it('an item turned off waits for "Pobierz" only while it is still on disk', () => {
    const rows = (over: Record<string, unknown>) => parseSkillsList(list([row('a', { id: 'agt_a', off: true, ...over })]))!.rows;
    expect(hasUpdates(rows({ installed: null, state: 'nowy' }))).toBe(false);
    expect(hasUpdates(rows({ installed: 1 }))).toBe(true);
    expect(hasUpdates(rows({ installed: 1, requiredBy: ['b'] }))).toBe(false);
    expect(isOff(rows({ requiredBy: ['b'] })[0]!)).toBe(false);
  });

  it('does not offer an agent the person turned off', () => {
    const rows = parseSkillsList(list([row('a', { off: true, id: 'agt_a' }), row('b', { off: false, id: 'agt_b' })]))!.rows;
    expect(agentChoices(rows).map((c) => c.name)).toEqual(['b']);
  });
});

describe('agentOptions', () => {
  it('puts "Bez agenta" first and marks downloads', () => {
    expect(agentOptions([{ name: 'a', download: false }, { name: 'b', download: true }])).toEqual([
      { value: '', label: 'Bez agenta', download: false },
      { value: 'a', label: 'a', download: false },
      { value: 'b', label: 'b (do pobrania)', download: true },
    ]);
  });
});

describe('session folder', () => {
  it('is ready only for the running daemon on exactly that folder', () => {
    expect(companyFolderReady({ state: 'running', root: '/h/Heartwood/pilot' })).toBe(true);
    expect(companyFolderReady({ state: 'no_service', root: '/h/Heartwood/pilot' })).toBe(false);
    expect(companyFolderReady({ state: 'not_installed', root: '/h/Heartwood/pilot' })).toBe(false);
    expect(companyFolderReady({ state: 'running', root: '' })).toBe(false);
  });

});

describe('default agent', () => {
  it('is remembered per company and cleared', () => {
    const store = memoryStore();
    writeDefaultAgent(store, 'a', 'ksiegowa');
    writeDefaultAgent(store, 'b', 'moj-x');
    expect(readDefaultAgent(store, 'a')).toBe('ksiegowa');
    writeDefaultAgent(store, 'a', null);
    expect(readDefaultAgent(store, 'a')).toBeNull();
    expect(readDefaultAgent(store, 'b')).toBe('moj-x');
  });

  it('ignores a stored name that is not valid', () => {
    const store = memoryStore();
    store.setItem('cognifly.skills.agent', JSON.stringify({ a: '../zly' }));
    expect(readDefaultAgent(store, 'a')).toBeNull();
  });
});

describe('sources', () => {
  const level = (space: string, folder: string, entries: { path: string; folder: boolean }[]): HwBrowse =>
    ({ space, folder, selected: true, entries: entries.map((e) => ({ ...e, localPath: null, state: 'free' as const })) } as unknown as HwBrowse);

  it('asks for private sources only with a sub', () => {
    expect(sourceLocations('').map((l) => l.space)).toEqual(['ws:claude', 'ws:claude']);
    expect(sourceLocations('sub-1').map((l) => `${l.space}/${l.folder}`)).toEqual(['ws:claude/', 'ws:claude/_agenci', 'user:sub-1/skille', 'user:sub-1/agenci']);
  });

  it('lists skill folders and skips files and the agents folder', () => {
    const out = sourcesOfLevel(level('ws:claude', '', [
      { path: 'zamkniecie-miesiaca', folder: true }, { path: '_agenci', folder: true }, { path: 'README.md', folder: false }, { path: 'Zly Folder', folder: true },
    ]), 'skill', 'firma');
    expect(out).toEqual([{ kind: 'skill', scope: 'firma', handle: 'zamkniecie-miesiaca', space: 'ws:claude', path: 'zamkniecie-miesiaca/' }]);
  });

  it('lists agent files by their .md name', () => {
    const out = sourcesOfLevel(level('user:s', 'agenci', [{ path: 'agenci/asystent.md', folder: false }, { path: 'agenci/notatki.txt', folder: false }]), 'agent', 'osoba');
    expect(out.map((s) => [s.handle, s.path])).toEqual([['asystent', 'agenci/asystent.md']]);
  });

  it('finds unsent changes at or below a source', () => {
    const status = { pending: [
      { space: 'ws:claude', path: 'a/SKILL.md', op: 'put', status: 'queued' },
      { space: 'ws:claude', path: 'ab/SKILL.md', op: 'put', status: 'queued' },
      { space: 'user:s', path: 'a/SKILL.md', op: 'put', status: 'queued' },
    ] } as unknown as HwStatus;
    const src = { space: 'ws:claude', path: 'a/' };
    expect(unsentPaths(status, src)).toEqual(['a/SKILL.md']);
    expect(hasUnsent(status, src)).toBe(true);
    expect(hasUnsent(null, src)).toBe(false);
  });
});

describe('skillsError', () => {
  const err = (status: number, code: string, dane: Record<string, unknown> = {}) => new CdcError(status, { code, dane });

  it('explains the refusals of CDC in Polish', () => {
    expect(skillsError(err(403, 'FORBIDDEN', { reason: 'ADMIN_ONLY' }))).toContain('admin firmy');
    expect(skillsError(err(403, 'PLAN_LIMIT', { limit: 3 }))).toContain('(3)');
    expect(skillsError(err(403, 'NOT_IN_PLAN'))).toContain('planu');
    expect(skillsError(err(503, 'SOURCE_UNAVAILABLE', { source: 'platforma' }))).toContain('Platformie');
    expect(skillsError(err(503, 'SOURCE_UNAVAILABLE', { source: 'heartwood' }))).toContain('Heartwood');
    expect(skillsError(err(409, 'VERSION_CONFLICT'))).toContain('zmieniła się');
    expect(skillsError(err(422, 'RELEASE_CHECKS', { checks: [{ code: 'BLOKADA', message: 'Ania edytuje' }] }))).toContain('Ania edytuje');
  });

  it('falls back to the shared dictionary and to a plain text', () => {
    expect(skillsError(new CdcError(0, { powod: 'CDC_NIEDOSTEPNE' }))).toContain('CDC nie odpowiada');
    expect(skillsError(new Error('x'))).toBe('Nie udało się. Spróbuj ponownie.');
  });
});

describe('reportLines', () => {
  it('keeps short non-empty lines', () => {
    expect(reportLines('skill a: zainstalowany (wydanie 1).\n\n  \nWszystko aktualne.\n')).toEqual(['skill a: zainstalowany (wydanie 1).', 'Wszystko aktualne.']);
    expect(reportLines('x\n'.repeat(30))).toHaveLength(12);
  });
});
