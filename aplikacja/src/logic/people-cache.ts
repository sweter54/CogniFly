// The people of the company shown in the main window (names behind `sub`,
// choices for "Przekaż…"). Kept only for the company and person it was
// loaded for: after a switch the old people never show up.
import type { Person } from '@cognifly/wspolne/api';

/** What the window uses to read people. */
export interface PeopleCache {
  /** Tells which company and person the view is for; a change forgets everything loaded. */
  use(key: string): void;
  /** The people of the current company (fetched once; a failed fetch is retried next time). */
  people(): Promise<Person[]>;
  /** Name of a person known by `sub` (the `sub` itself until names load). */
  nameOf(sub: string): string;
  /** Number of known names. */
  size(): number;
}

/**
 * Builds the cache.
 *
 * Call: `peopleCache(() => call('people.list', {}).then((r) => r.people))`.
 * Expects: a loader of the current company's people.
 * Output: the cache; call `use(company + email)` on every view first.
 * An answer that arrives after `use` got another key is returned to
 * its caller but not remembered.
 */
export function peopleCache(load: () => Promise<Person[]>): PeopleCache {
  let current = '';
  let loaded: Promise<Person[]> | null = null;
  const names = new Map<string, string>();
  return {
    use(key) {
      if (key === current) return;
      current = key;
      loaded = null;
      names.clear();
    },
    people() {
      if (loaded) return loaded;
      const key = current;
      const run: Promise<Person[]> = load().then((list) => {
        if (key === current) for (const p of list) if (p.sub) names.set(p.sub, p.osoba);
        return list;
      }).catch((e: unknown) => {
        if (loaded === run) loaded = null;
        throw e;
      });
      loaded = run;
      return run;
    },
    nameOf: (sub) => names.get(sub) ?? sub,
    size: () => names.size,
  };
}
