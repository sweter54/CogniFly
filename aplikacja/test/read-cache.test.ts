import { describe, expect, it } from 'vitest';
import { ReadCache } from '../src/logic/read-cache.js';

describe('ReadCache', () => {
  it('shares one read between callers', async () => {
    const cache = new ReadCache(1000, () => 0);
    let calls = 0;
    const read = async (): Promise<number> => ++calls;
    expect(await Promise.all([cache.get('k', read), cache.get('k', read)])).toEqual([1, 1]);
    expect(calls).toBe(1);
  });
  it('reads again once the answer is stale', async () => {
    let t = 0;
    const cache = new ReadCache(1000, () => t);
    let calls = 0;
    const read = async (): Promise<number> => ++calls;
    await cache.get('k', read);
    t = 1001;
    expect(await cache.get('k', read)).toBe(2);
  });
  it('force and clear skip the cache', async () => {
    const cache = new ReadCache(1000, () => 0);
    let calls = 0;
    const read = async (): Promise<number> => ++calls;
    await cache.get('k', read);
    expect(await cache.get('k', read, true)).toBe(2);
    cache.clear();
    expect(await cache.get('k', read)).toBe(3);
  });
  it('does not keep a failed read', async () => {
    const cache = new ReadCache(1000, () => 0);
    await expect(cache.get('k', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await Promise.resolve();
    expect(await cache.get('k', async () => 5)).toBe(5);
  });
  it('keeps keys apart', async () => {
    const cache = new ReadCache(1000, () => 0);
    expect(await cache.get('a', async () => 1)).toBe(1);
    expect(await cache.get('b', async () => 2)).toBe(2);
  });
});
