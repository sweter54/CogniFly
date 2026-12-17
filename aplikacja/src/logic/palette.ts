// Command palette (⌘K): the entries it offers and the text filter (pure, no
// DOM). The window decides what each entry does from its `kind` and `key`.
import type { Task } from '@cognifly/wspolne/api';
import { STATE_BADGES } from './inbox-view.js';
import { SECTION_TITLES, type SectionId } from './sections.js';

/** What choosing an entry does. */
export type PaletteKind = 'section' | 'screen' | 'refresh' | 'task';

/** One line of the palette. */
export interface PaletteEntry {
  kind: PaletteKind;
  /** Section id, screen name or task id (`''` for `refresh`). */
  key: string;
  label: string;
  /** Short second line (the task's state), `''` when none. */
  hint: string;
}

/** Most entries the palette lists at once. */
export const MAX_ENTRIES = 12;

/** Screens of the sidebar below the sections. */
const SCREENS: readonly [string, string][] = [['files', 'Pliki'], ['skills', 'Skille i agenci'], ['learning', 'Nauka z poprawek'], ['settings', 'Ustawienia']];

/**
 * Entries the palette can offer.
 *
 * Call: `paletteEntries(tasks)`.
 * Expects: the person's tasks.
 * Output: the sections, the screens, "Odśwież" and one entry per task.
 */
export function paletteEntries(tasks: readonly Task[]): PaletteEntry[] {
  return [
    ...(Object.keys(SECTION_TITLES) as SectionId[]).map((id): PaletteEntry => ({ kind: 'section', key: id, label: SECTION_TITLES[id], hint: 'sekcja' })),
    ...SCREENS.map(([key, label]): PaletteEntry => ({ kind: 'screen', key, label, hint: 'ekran' })),
    { kind: 'refresh', key: '', label: 'Odśwież', hint: 'akcja' },
    ...tasks.map((t): PaletteEntry => ({ kind: 'task', key: t.id, label: t.title, hint: STATE_BADGES[t.state] })),
  ];
}

/**
 * Entries that match the typed text.
 *
 * Call: `filterEntries(entries, 'faktur')`.
 * Expects: the entries and the typed text (any case, diacritics ignored).
 * Output: at most `MAX_ENTRIES`; every word typed must occur in the label;
 * entries whose label starts with the text come first; an empty text lists
 * the sections, screens and the action (no tasks), so the palette opens as a menu.
 */
export function filterEntries(entries: readonly PaletteEntry[], query: string): PaletteEntry[] {
  const fold = (s: string): string => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l');
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries.filter((e) => e.kind !== 'task').slice(0, MAX_ENTRIES);
  const found = entries.filter((e) => {
    const label = fold(e.label);
    return words.every((w) => label.includes(w));
  });
  const starts = (e: PaletteEntry): number => (fold(e.label).startsWith(words[0]!) ? 0 : 1);
  return found.sort((a, b) => starts(a) - starts(b)).slice(0, MAX_ENTRIES);
}
