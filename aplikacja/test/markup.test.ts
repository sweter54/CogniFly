import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('main.html', () => {
  it('has no id twice (screens look their parts up by id)', () => {
    const html = readFileSync(new URL('../main.html', import.meta.url), 'utf8');
    const ids = Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it('has the hidden "Do zamówienia" filter of the skills screen', () => {
    const html = readFileSync(new URL('../main.html', import.meta.url), 'utf8');
    expect(html).toMatch(/<button type="button" data-filter="do-zamowienia" aria-pressed="false" hidden>Do zamówienia<\/button>/);
  });
});

describe('windows', () => {
  it('never put text in the page as HTML (texts of external repositories go in as textContent)', () => {
    const files = readdirSync(new URL('../src/windows/', import.meta.url), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    expect(files).toContain('screens/skills.ts');
    for (const f of files) {
      const code = readFileSync(new URL(`../src/windows/${f}`, import.meta.url), 'utf8');
      expect(code, f).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });
});
