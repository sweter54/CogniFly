import { describe, expect, it } from 'vitest';
import type { Task } from '@cognifly/wspolne/api';
import { descriptionText, hasOwnDescription, needsExpand } from '../src/logic/task-description.js';

const task = (over: Partial<Task>): Task => ({
  id: 'zad_000000000001', org: 'pilot', title: 'Review PR #1', description: '', state: 'wolne', version: 1, candidates: [], createdAt: '', updatedAt: '', ...over,
});

describe('descriptionText', () => {
  it('shows_the_description_and_says_so_when_there_is_none_or_it_repeats_the_title', () => {
    expect(descriptionText(task({ description: 'Sprawdź zmiany w module płatności.' }))).toBe('Sprawdź zmiany w module płatności.');
    expect(descriptionText(task({ description: '' }))).toBe('Brak opisu.');
    expect(descriptionText(task({ description: '  ' }))).toBe('Brak opisu.');
    expect(descriptionText(task({ description: 'Review PR #1' }))).toBe('Brak dodatkowego opisu.');
  });
});

describe('hasOwnDescription', () => {
  it('is_true_only_for_text_that_says_more_than_the_title', () => {
    expect(hasOwnDescription(task({ description: 'więcej' }))).toBe(true);
    expect(hasOwnDescription(task({ description: ' Review PR #1 ' }))).toBe(false);
    expect(hasOwnDescription(task({ description: '' }))).toBe(false);
  });
});

describe('needsExpand', () => {
  it('a_short_description_needs_no_toggle', () => {
    expect(needsExpand('krótki')).toBe(false);
    expect(needsExpand('a\nb\nc\nd')).toBe(false); // exactly 3 line breaks
    expect(needsExpand('x'.repeat(240))).toBe(false);
  });

  it('more_than_three_line_breaks_or_240_characters_needs_one', () => {
    expect(needsExpand('a\nb\nc\nd\ne')).toBe(true);
    expect(needsExpand('x'.repeat(241))).toBe(true);
  });
});
