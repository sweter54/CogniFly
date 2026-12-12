import type { Person } from '@cognifly/wspolne/api';
import { describe, expect, it, vi } from 'vitest';
import { peopleCache, personLabel } from '../src/logic/people-cache.js';

const ania: Person = { osoba: 'ania', sub: 'sub-ania' };
const bolek: Person = { osoba: 'bolek', sub: 'sub-bolek' };

describe('peopleCache', () => {
  it('loads_once_per_company_and_remembers_names', async () => {
    const load = vi.fn(async () => [ania]);
    const c = peopleCache(load);
    c.use('pilot:a@x.pl');
    expect(await c.people()).toEqual([ania]);
    expect(await c.people()).toEqual([ania]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(c.nameOf('sub-ania')).toBe('ania');
    expect(c.nameOf('sub-zzz')).toBe('sub-zzz');
  });

  it('forgets_people_and_names_when_the_company_or_person_changes', async () => {
    const load = vi.fn<() => Promise<Person[]>>().mockResolvedValueOnce([ania]).mockResolvedValueOnce([bolek]);
    const c = peopleCache(load);
    c.use('pilot:a@x.pl');
    await c.people();
    c.use('pilot:a@x.pl');
    expect(c.size()).toBe(1);
    c.use('acme:a@x.pl');
    expect(c.size()).toBe(0);
    expect(c.nameOf('sub-ania')).toBe('sub-ania');
    expect(await c.people()).toEqual([bolek]);
    expect(c.nameOf('sub-bolek')).toBe('bolek');
  });

  it('a_late_answer_of_the_old_company_does_not_fill_the_names_of_the_new_one', async () => {
    let release!: (p: Person[]) => void;
    const load = vi.fn<() => Promise<Person[]>>()
      .mockReturnValueOnce(new Promise<Person[]>((r) => { release = r; }))
      .mockResolvedValueOnce([bolek]);
    const c = peopleCache(load);
    c.use('pilot:a@x.pl');
    const late = c.people();
    c.use('acme:a@x.pl');
    release([ania]);
    await late;
    expect(c.size()).toBe(0);
    await c.people();
    expect(c.nameOf('sub-ania')).toBe('sub-ania');
  });

  it('a_failed_load_is_tried_again', async () => {
    const load = vi.fn<() => Promise<Person[]>>().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce([ania]);
    const c = peopleCache(load);
    c.use('k');
    await expect(c.people()).rejects.toThrow('x');
    expect(await c.people()).toEqual([ania]);
  });
});

describe('personLabel', () => {
  const known = (sub: string): string => (sub === 'sub-ania' ? 'ania' : sub);
  it('prefers_the_listed_name_then_own_name_and_never_shows_a_raw_id', () => {
    const me = { sub: 'sub-me', name: 'Michał' };
    expect(personLabel('sub-ania', me, known)).toBe('ania');
    expect(personLabel('sub-me', me, known)).toBe('Michał');
    expect(personLabel('333418b2-e0d1', me, known)).toBe('nieznana osoba');
    expect(personLabel('sub-me', { sub: 'sub-me', name: null }, known)).toBe('nieznana osoba');
  });
});
