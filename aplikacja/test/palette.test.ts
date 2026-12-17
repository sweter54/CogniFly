import type { Task } from '@cognifly/wspolne/api';
import { describe, expect, it } from 'vitest';
import { filterEntries, MAX_ENTRIES, paletteEntries } from '../src/logic/palette.js';

const task = (id: string, title: string): Task => ({ id, title, state: 'w_trakcie' }) as unknown as Task;

describe('palette', () => {
  const entries = paletteEntries([task('zad_1', 'Zestawienie niezapłaconych faktur'), task('zad_2', 'Łączenie plików klienta')]);

  it('opens as a menu: sections, screens and refresh, no tasks', () => {
    const labels = filterEntries(entries, '').map((e) => e.label);
    expect(labels).toEqual(['Moje', 'Nowe', 'Do akceptacji', 'Alarmy', 'Wszystkie otwarte', 'Zakończone', 'Pliki', 'Skille i agenci', 'Nauka z poprawek', 'Ustawienia', 'Odśwież']);
  });

  it('finds by every typed word, ignoring case and Polish letters', () => {
    expect(filterEntries(entries, 'FAKTUR zestaw').map((e) => e.key)).toEqual(['zad_1']);
    expect(filterEntries(entries, 'laczenie').map((e) => e.key)).toEqual(['zad_2']);
    expect(filterEntries(entries, 'zakonczone').map((e) => e.label)).toEqual(['Zakończone']);
  });

  it('puts labels that start with the text first and caps the list', () => {
    expect(filterEntries(entries, 'pl').map((e) => e.label)).toEqual(['Pliki', 'Zestawienie niezapłaconych faktur', 'Łączenie plików klienta']);
    expect(filterEntries(Array.from({ length: 40 }, (_, i) => ({ kind: 'task' as const, key: String(i), label: `Zadanie ${i}`, hint: '' })), 'zadanie')).toHaveLength(MAX_ENTRIES);
  });
});
