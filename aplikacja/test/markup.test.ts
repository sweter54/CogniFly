import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('main.html', () => {
  it('has no id twice (screens look their parts up by id)', () => {
    const html = readFileSync(new URL('../main.html', import.meta.url), 'utf8');
    const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });
});
