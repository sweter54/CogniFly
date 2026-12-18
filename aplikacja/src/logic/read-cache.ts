// A short-lived cache of slow reads (skills, learning) that also joins a read already in flight.

/**
 * Remembers the answer of a read for a short time.
 *
 * Call: `cache.get('skills', () => read())`; `cache.clear()` after a change.
 * Expects: reads that may be shared between callers (the same data for the same key).
 * Output: the cached answer while it is fresh, the read in flight when there is one,
 * else a new read. A failed read is not kept. `force` skips a fresh answer (Odśwież).
 */
export class ReadCache {
  private readonly entries = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(private readonly ttlMs: number, private readonly now: () => number = Date.now) {}

  /** The answer for `key`: cached, in flight, or read now. */
  get<T>(key: string, read: () => Promise<T>, force = false): Promise<T> {
    const hit = this.entries.get(key);
    if (hit && !force && this.now() - hit.at < this.ttlMs) return hit.value as Promise<T>;
    const value = read();
    const entry = { at: this.now(), value };
    this.entries.set(key, entry);
    value.catch(() => { if (this.entries.get(key) === entry) this.entries.delete(key); });
    return value;
  }

  /** Forgets everything: something changed, or the person or company is another. */
  clear(): void {
    this.entries.clear();
  }
}
