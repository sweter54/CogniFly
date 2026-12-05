import { describe, expect, it } from 'vitest';
import { clip, plural, shortName, shortPath, whenShort } from '../src/logic/text.js';

describe('plural', () => {
  it.each([
    [0, 'zadań'], [1, 'zadanie'], [2, 'zadania'], [4, 'zadania'], [5, 'zadań'], [11, 'zadań'], [12, 'zadań'],
    [14, 'zadań'], [21, 'zadań'], [22, 'zadania'], [101, 'zadań'], [112, 'zadań'], [124, 'zadania'],
  ])('%i → %s', (n, form) => expect(plural(n, 'zadanie', 'zadania', 'zadań')).toBe(form));
});

describe('shortPath', () => {
  const long = '/Users/a/Documents/CogniFlyWorkspace/Pliki/pilot/wspolne/Oferty/plik.txt';

  it('keeps a path that fits', () => {
    expect(shortPath('a/b.txt', 20)).toBe('a/b.txt');
    expect(shortPath(long, long.length)).toBe(long);
  });

  it('keeps the last whole segments behind …/', () => {
    expect(shortPath(long, 30)).toBe('…/wspolne/Oferty/plik.txt');
    expect(shortPath(long, 25)).toBe('…/wspolne/Oferty/plik.txt');
    expect(shortPath(long, 24)).toBe('…/Oferty/plik.txt');
    expect(shortPath(long, 12)).toBe('…/plik.txt');
  });

  it('never cuts a name that fits', () => {
    expect(shortPath(long, 9)).toBe('…plik.txt');
    expect(shortPath(long, 8)).toBe('plik.txt');
  });

  it('ends with the tail of a name longer than the limit', () => {
    expect(shortPath('/x/bardzo-dluga-nazwa.txt', 10)).toBe('…nazwa.txt');
    expect(shortPath('bardzo-dluga-nazwa.txt', 10)).toBe('…nazwa.txt');
  });

  it('keeps the trailing slash of a folder', () => {
    expect(shortPath('/a/bb/cc/folder/', 12)).toBe('…/cc/folder/');
  });

  it('counts characters, not UTF-16 units, and handles tiny limits', () => {
    expect(shortPath('/zażółć/gęślą/jaźń.txt', 16)).toBe('…/gęślą/jaźń.txt');
    expect(shortPath('/a/plik.txt', 1)).toBe('…');
    expect(shortPath('/a/plik.txt', 0)).toBe('…');
  });
});

describe('clip', () => {
  it('keeps short text and cuts long text with …', () => {
    expect(clip('krótki', 10)).toBe('krótki');
    expect(clip('bardzo długi opis zadania', 10)).toBe('bardzo dł…');
    expect(clip('ab   cd', 4)).toBe('ab…');
  });
});

describe('shortName', () => {
  it('a_name_that_fits_is_left_alone', () => {
    expect(shortName('cennik.xlsx', 50)).toBe('cennik.xlsx');
    expect(shortName('x'.repeat(50), 50)).toBe('x'.repeat(50));
  });

  it('a_long_name_is_cut_in_the_middle_and_keeps_its_extension_and_the_limit', () => {
    const name = 'Oferta_klient_ABC_wersja_koncowa_po_uwagach_dzialu_prawnego_i_zakupow.docx';
    const out = shortName(name, 50);
    expect(Array.from(out).length).toBe(50);
    expect(out.endsWith('.docx')).toBe(true);
    expect(out.startsWith('Oferta_klient_ABC')).toBe(true);
    expect(out).toContain('…');
  });

  it('the_tail_of_the_stem_before_the_extension_stays_visible', () => {
    const out = shortName('Raport_roczny_2025_wersja_robocza_do_konsultacji_z_zarzadem_FINAL.pdf', 40);
    expect(out.endsWith('FINAL.pdf')).toBe(true);
  });

  it('a_long_name_without_an_extension_keeps_head_and_tail', () => {
    const out = shortName(`${'a'.repeat(40)}${'b'.repeat(40)}`, 30);
    expect(Array.from(out).length).toBe(30);
    expect(out.startsWith('aaa')).toBe(true);
    expect(out.endsWith('bbb')).toBe(true);
    expect(out).toContain('…');
  });

  it('a_huge_or_odd_extension_is_not_treated_as_one', () => {
    const out = shortName(`a.${'x'.repeat(100)}`, 20);
    expect(Array.from(out).length).toBe(20);
    expect(shortName(`.${'h'.repeat(80)}`, 20).length).toBe(20); // a dotfile has no extension
  });

  it('a_folder_name_keeps_its_slash_and_emoji_are_not_split', () => {
    expect(shortName('Oferty/2026/Q4/', 50)).toBe('Oferty/2026/Q4/');
    const out = shortName('😀'.repeat(60), 11);
    expect(Array.from(out).length).toBe(11);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/); // no lone surrogate
  });

  it('a_tiny_limit_still_gives_something_short', () => {
    expect(Array.from(shortName('abcdefghij.txt', 3)).length).toBeLessThanOrEqual(3);
    expect(shortName('abc', 0)).toBe('…');
  });
});

describe('whenShort', () => {
  const now = new Date(2026, 11, 5, 15, 0); // 5 Dec 2026, 15:00
  const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).toISOString();

  it('today_and_yesterday_are_said_in_words_with_the_time', () => {
    expect(whenShort(at(2026, 12, 5, 11, 0), now)).toBe('dziś 11:00');
    expect(whenShort(at(2026, 12, 4, 23, 59), now)).toBe('wczoraj 23:59');
  });

  it('an_older_day_of_this_year_is_day_month_and_time', () => {
    expect(whenShort(at(2026, 11, 20, 9, 7), now)).toBe('20.11 09:07');
    expect(whenShort(at(2026, 12, 3, 0, 5), now)).toBe('3.12 00:05');
  });

  it('another_year_carries_the_year', () => {
    expect(whenShort(at(2025, 12, 5, 11, 0), now)).toBe('5.12.2025 11:00');
  });

  it('a_time_in_the_future_or_an_unreadable_text_does_not_pretend', () => {
    expect(whenShort(at(2026, 12, 6, 8, 0), now)).toBe('6.12 08:00');
    expect(whenShort('wczoraj wieczorem', now)).toBe('wczoraj wieczorem');
    expect(whenShort('', now)).toBe('');
  });

  it('midnight_is_the_start_of_a_new_day_not_a_24_hour_window', () => {
    expect(whenShort(at(2026, 12, 4, 0, 1), new Date(2026, 11, 5, 0, 30))).toBe('wczoraj 00:01');
    expect(whenShort(at(2026, 12, 3, 23, 59), new Date(2026, 11, 5, 0, 30))).toBe('3.12 23:59');
  });
});
