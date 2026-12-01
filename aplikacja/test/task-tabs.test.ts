import type { Task } from '@cognifly/wspolne/api';
import { describe, expect, it } from 'vitest';
import { defaultTab, descriptionText, nextTab, TASK_TABS, TAB_LABELS } from '../src/logic/task-tabs.js';

const task = (over: Partial<Task>): Task => ({
  id: 'zad_000000000001', org: 'pilot', title: 'Nowy commit w PR #22', description: '', state: 'w_trakcie', version: 1, candidates: [],
  createdAt: '', updatedAt: '', ...over,
});

describe('tabs', () => {
  it('are_opis_akcje_pliki_in_that_order_with_polish_labels', () => {
    expect(TASK_TABS).toEqual(['opis', 'akcje', 'pliki']);
    expect(TAB_LABELS).toEqual({ opis: 'Opis', akcje: 'Akcje', pliki: 'Pliki' });
  });
});

describe('defaultTab', () => {
  it('opens_the_description_when_it_says_more_than_the_title', () => {
    expect(defaultTab(task({ description: 'Zmiany w pliku X, sprawdź test Y.' }))).toBe('opis');
  });

  it('opens_the_actions_when_there_is_no_description_or_it_repeats_the_title', () => {
    expect(defaultTab(task({ description: '' }))).toBe('akcje');
    expect(defaultTab(task({ description: '   ' }))).toBe('akcje');
    expect(defaultTab(task({ description: ' Nowy commit w PR #22 ' }))).toBe('akcje');
  });
});

describe('descriptionText', () => {
  it('shows_the_description_as_it_is', () => {
    expect(descriptionText(task({ description: 'Linia 1\nLinia 2' }))).toBe('Linia 1\nLinia 2');
  });

  it('says_so_when_there_is_none_or_it_repeats_the_title', () => {
    expect(descriptionText(task({ description: '' }))).toBe('Brak opisu.');
    expect(descriptionText(task({ description: 'Nowy commit w PR #22' }))).toBe('Brak dodatkowego opisu.');
  });
});

describe('nextTab', () => {
  it('moves_with_the_arrow_keys_and_wraps_around', () => {
    expect(nextTab('opis', 'ArrowRight')).toBe('akcje');
    expect(nextTab('pliki', 'ArrowRight')).toBe('opis');
    expect(nextTab('opis', 'ArrowLeft')).toBe('pliki');
    expect(nextTab('akcje', 'ArrowLeft')).toBe('opis');
  });
});
