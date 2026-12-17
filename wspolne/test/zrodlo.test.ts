import { describe, expect, it } from 'vitest';
import { asSource, installedRelease, pinWithSource, places, sameTree, type SourcePorts, type Tree } from '../src/zrodlo.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const tree = (o: Record<string, string>): Tree => new Map(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const text = (t: Tree, k: string): string => new TextDecoder().decode(t.get(k));

const head = (name: string): string => `---\nname: ${name}\ndescription: Notatki dnia.\n---\n\nZbierz notatki z dzisiejszych zadań.\n`;
const R1 = head('notatki-dnia');
const R2 = `${head('notatki-dnia')}\nZaczynaj każdą notatkę dnia nagłówkiem z datą.\n`;
const inst = (r: string): string => r.replace('name: notatki-dnia', 'name: moj-notatki-dnia');

describe('pure parts', () => {
  it('places of a skill and an agent', () => {
    expect(places('skill', 'a')).toEqual({ name: 'moj-a', installed: '.claude/skills/moj-a', source: 'Prywatne/skille/a' });
    expect(places('agent', 'a')).toEqual({ name: 'moj-a', installed: '.claude/agents/moj-a.md', source: 'Prywatne/agenci/a.md' });
  });

  it('asSource turns back only the name line of the front matter', () => {
    const t = asSource(tree({ 'SKILL.md': `${inst(R1)}name: moj-notatki-dnia\n`, 'wzory/a.md': 'name: moj-notatki-dnia' }), 'skill', 'notatki-dnia');
    expect(text(t, 'SKILL.md')).toBe(`${R1}name: moj-notatki-dnia\n`);
    expect(text(t, 'wzory/a.md')).toBe('name: moj-notatki-dnia');
    expect(text(asSource(tree({ '': '---\nname: "moj-x"\n---\nPomagaj.' }), 'agent', 'x'), '')).toBe('---\nname: x\n---\nPomagaj.');
    const other = tree({ 'SKILL.md': '---\nname: moj-y\n---\n' });
    expect(sameTree(asSource(other, 'skill', 'x'), other)).toBe(true);
  });

  it('sameTree compares names and bytes', () => {
    expect(sameTree(tree({ a: 'x' }), tree({ a: 'x' }))).toBe(true);
    expect(sameTree(tree({ a: 'x' }), tree({ a: 'y' }))).toBe(false);
    expect(sameTree(tree({ a: 'x' }), tree({ b: 'x' }))).toBe(false);
    expect(sameTree(tree({ a: 'x' }), tree({ a: 'x', b: '' }))).toBe(false);
  });

  it('installedRelease reads the private item only', () => {
    const out = JSON.stringify({ firms: [{ items: [
      { kind: 'skill', name: 'moj-a', source: 'firma', installed: 9 },
      { kind: 'skill', name: 'moj-a', source: 'prywatny', installed: 2 },
      { kind: 'agent', name: 'moj-b', source: 'prywatny', installed: null },
    ] }] });
    expect(installedRelease(out, 'skill', 'moj-a')).toBe(2);
    expect(installedRelease(out, 'agent', 'moj-b')).toBeNull();
    expect(installedRelease(out, 'agent', 'moj-a')).toBeNull();
    expect(installedRelease('nie json', 'skill', 'moj-a')).toBeNull();
  });
});

describe('pinWithSource', () => {
  /** A company folder in memory: the source, the installed copy, the client's numbers. */
  function folder(source: Record<string, string>, installed: Record<string, string>, numbers: (number | null)[], download?: Record<string, string>) {
    const state = { source: tree(source), installed: tree(installed), writes: 0 };
    const ports: SourcePorts = {
      installed: async () => numbers.shift() ?? null,
      read: async () => ({ source: new Map(state.source), installed: new Map(state.installed) }),
      update: async () => { if (download) state.installed = tree(download); },
      write: async (target) => { state.writes++; state.source = new Map(target); },
    };
    return { state, ports };
  }
  const item = { kind: 'skill' as const, handle: 'notatki-dnia', retry: (n: number) => `Powtórz z ${n}.` };
  const pinned = (n: number) => async () => ({ stan: 'OK', uchwyt: 'notatki-dnia', n, poprzednio: 2 });

  it('the pilot case: undo pins 1 and the source goes back to release 1', async () => {
    const { state, ports } = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    const r = await pinWithSource(ports, item, pinned(1));
    expect(r).toMatchObject({ stan: 'OK', n: 1, zrodlo: { stan: 'PRZYWROCONE', sciezka: 'Prywatne/skille/notatki-dnia' } });
    expect(text(state.source, 'SKILL.md')).toBe(R1);
  });

  it('own edits stay and say why; a refused pin touches nothing', async () => {
    const edited = folder({ 'SKILL.md': `${R2}moja zmiana\n` }, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    const r = await pinWithSource(edited.ports, item, pinned(1));
    expect(r.zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringMatching(/ma zmiany spoza wydania 2.*Następne wydanie zawierałoby je/) });
    expect(edited.state.writes).toBe(0);
    const refused = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    expect(await pinWithSource(refused.ports, item, async () => ({ stan: 'NIE_MA_WCZESNIEJSZEJ' }))).toEqual({ stan: 'NIE_MA_WCZESNIEJSZEJ' });
    expect(refused.state.writes).toBe(0);
  });

  it('not downloaded: the retry sentence with the number; source as it was', async () => {
    const { state, ports } = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 2]);
    const r = await pinWithSource(ports, item, pinned(1));
    expect(r.zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringContaining('nie udało się go pobrać na ten komputer, więc źródło (Prywatne/skille/notatki-dnia) zostało bez zmian. Powtórz z 1.') });
    expect(state.writes).toBe(0);
  });

  it('already equal: ZGODNE without a write; no source: nothing written', async () => {
    const same = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R1) }, [1, 2], { 'SKILL.md': inst(R2) });
    expect((await pinWithSource(same.ports, item, pinned(2))).zrodlo).toEqual({ stan: 'ZGODNE', sciezka: 'Prywatne/skille/notatki-dnia' });
    expect(same.state.writes).toBe(0);
    const none = folder({}, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    expect((await pinWithSource(none.ports, item, pinned(1))).zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringMatching(/^Nie ma źródła/) });
    expect(none.state.writes).toBe(0);
  });

  it('files that cannot be read, an emptied copy or a failed write never lose the source', async () => {
    const unread = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    unread.ports.read = async () => { throw new Error('BAD_REQUEST'); };
    expect((await pinWithSource(unread.ports, item, pinned(1))).zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringMatching(/^Nie udało się odczytać źródła/) });
    const empty = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 1], {});
    expect((await pinWithSource(empty.ports, item, pinned(1))).zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringContaining('nie udało się go pobrać') });
    expect(empty.state.writes).toBe(0);
    const failed = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    failed.ports.write = async () => { throw new Error('WRITE_FAILED'); };
    expect((await pinWithSource(failed.ports, item, pinned(1))).zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringMatching(/^Nie udało się zapisać źródła/) });
  });

  it('a source changed between the pin and the write is left alone', async () => {
    const { state, ports } = folder({ 'SKILL.md': R2 }, { 'SKILL.md': inst(R2) }, [2, 1], { 'SKILL.md': inst(R1) });
    const update = ports.update;
    ports.update = async () => { await update(); state.source = tree({ 'SKILL.md': `${R2}w trakcie\n` }); };
    expect((await pinWithSource(ports, item, pinned(1))).zrodlo?.stan).toBe('NIE_PRZYWROCONO');
    expect(state.writes).toBe(0);
  });
});

describe('company skill (etap 2)', () => {
  it('places, the installed release and the source in claude/<name>/', () => {
    expect(places('skill', 'faktury', 'firma')).toEqual({ name: 'faktury', installed: '.claude/skills/faktury', source: 'claude/faktury' });
    expect(() => places('agent', 'x', 'firma')).toThrow('FIRM_AGENT');
    const out = JSON.stringify({ firms: [{ items: [
      { kind: 'skill', name: 'faktury', source: 'firma', installed: 5 },
      { kind: 'skill', name: 'faktury', source: 'prywatny', installed: 2 },
    ] }] });
    expect(installedRelease(out, 'skill', 'faktury', 'firma')).toBe(5);
    expect(installedRelease(out, 'skill', 'faktury')).toBe(2);
  });

  it('restores the company source; a write refused with a reason (a lock) says it as it is', async () => {
    const R5 = '---\nname: faktury\n---\nB\n';
    const R4 = '---\nname: faktury\n---\nA\n';
    const numbers = [5, 4];
    let source = tree({ 'SKILL.md': R5 });
    let installed = tree({ 'SKILL.md': R5 });
    const ports: SourcePorts = {
      installed: async () => numbers.shift() ?? null,
      read: async () => ({ source: new Map(source), installed: new Map(installed) }),
      update: async () => { installed = tree({ 'SKILL.md': R4 }); },
      write: async (target) => { source = new Map(target); },
    };
    const firm = { kind: 'skill' as const, handle: 'faktury', scope: 'firma' as const, retry: (n: number) => `Powtórz z ${n}.` };
    const r = await pinWithSource(ports, firm, async () => ({ stan: 'OK', n: 4 }));
    expect(r.zrodlo).toEqual({ stan: 'PRZYWROCONE', sciezka: 'claude/faktury' });
    expect(text(source, 'SKILL.md')).toBe(R4);

    numbers.push(5, 4);
    source = tree({ 'SKILL.md': R5 });
    installed = tree({ 'SKILL.md': R5 });
    ports.write = async () => { throw Object.assign(new Error('ZRODLO_FIRMY'), { komunikat: 'Blokadę trzyma Malwina.' }); };
    expect((await pinWithSource(ports, firm, async () => ({ stan: 'OK', n: 4 }))).zrodlo).toEqual({ stan: 'NIE_PRZYWROCONO', sciezka: 'claude/faktury', komunikat: 'Blokadę trzyma Malwina.' });
  });
});
