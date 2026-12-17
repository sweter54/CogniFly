import { describe, expect, it } from 'vitest';
import {
  REQUEST_ANCHOR, REQUEST_PAGE_PATH, entryOf, licencePath, isOriginLink, originLink, parseCatalogPage, parseEntry, parseOrigin, requestPageUrl,
} from '../src/logic/catalog.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const origin = { type: 'external' as const, repo: 'anthropics/skills', path: 'skills/pdf', commit: SHA, licence: 'Apache-2.0', licenceFile: null, scripts: true };
const item = (over: Record<string, unknown> = {}) => ({
  key: 'ext-pdf', kind: 'skill', handle: 'pdf', title: 'PDF', description: 'Czyta PDF.', products: ['cdc'], metadata: {},
  version: 2, status: 'published', publishedAt: '2026-12-17T10:00:00Z', publishedBy: 'mcs', ...over,
});

describe('catalog page', () => {
  it('reads items of the contract: origin, availableTo, no content', () => {
    const page = parseCatalogPage({ items: [item({ origin, availableTo: 'yes' }), item({ key: 'tajny', handle: 'tajny', availableTo: 'on-request' })], cursor: 'c2' });
    expect(page).toEqual({
      cursor: 'c2',
      items: [
        { key: 'ext-pdf', kind: 'skill', handle: 'pdf', title: 'PDF', description: 'Czyta PDF.', version: 2, availableTo: 'yes', origin: { ...origin, licenceFile: null } },
        { key: 'tajny', kind: 'skill', handle: 'tajny', title: 'PDF', description: 'Czyta PDF.', version: 2, availableTo: 'on-request', origin: null },
      ],
    });
  });

  it('takes an item without availableTo as installable (Platforma before the change)', () => {
    expect(parseEntry(item())?.availableTo).toBe('yes');
  });

  it('skips connectors, bad keys, handles, versions and availabilities', () => {
    for (const bad of [
      item({ kind: 'connector' }), item({ key: 'X' }), item({ handle: '../x' }), item({ version: 0 }), item({ version: '2' }),
      item({ availableTo: 'no' }), 'zle', null,
    ]) expect(parseEntry(bad)).toBeNull();
    expect(parseCatalogPage({ nope: [] })).toBeNull();
    expect(parseCatalogPage({ items: [], cursor: '' })).toEqual({ items: [], cursor: null });
  });

  it('skips an item whose origin is there but malformed (unknown provenance)', () => {
    for (const o of [
      { ...origin, type: 'github' }, { ...origin, repo: 'a/b/c' }, { ...origin, repo: 'a/..' }, { ...origin, commit: 'abc' },
      { ...origin, path: '../etc' }, { ...origin, path: '/abs' }, { ...origin, path: 'a\\b' }, 'x',
    ]) expect(parseEntry(item({ origin: o })), JSON.stringify(o)).toBeNull();
  });

  it('cleans the texts and fills a missing title with the key', () => {
    const e = parseEntry(item({ title: '  ', description: 'A\u0000B\n\n\n\nC' }))!;
    expect([e.title, e.description]).toEqual(['ext-pdf', 'A B\n\nC']);
    expect(parseOrigin({ ...origin, licence: '  MIT  ', licenceFile: 'skills/pdf/LICENSE.txt', scripts: 'tak' })).toMatchObject({ licence: 'MIT', licenceFile: 'skills/pdf/LICENSE.txt', scripts: false });
    expect(parseOrigin({ ...origin, path: '', licence: null, licenceFile: '../x' })).toMatchObject({ path: '', licence: null, licenceFile: null });
  });
});

describe('catalog keys and links', () => {
  const entries = [parseEntry(item({ origin }))!, parseEntry(item({ key: 'vat-v2', handle: 'vat' }))!];

  it('finds an item by key, else by the key without -vN', () => {
    expect(entryOf(entries, 'ext-pdf')?.key).toBe('ext-pdf');
    expect(entryOf(entries, 'ext-pdf-v3')?.key).toBe('ext-pdf');
    expect(entryOf(entries, 'vat-v2')?.key).toBe('vat-v2');
    expect(entryOf(entries, 'brak')).toBeUndefined();
    expect(entryOf(entries, null)).toBeUndefined();
  });

  it('links to the copied folder at the commit', () => {
    expect(originLink(origin)).toBe(`https://github.com/anthropics/skills/tree/${SHA}/skills/pdf`);
    expect(originLink({ ...origin, path: '' })).toBe(`https://github.com/anthropics/skills/tree/${SHA}`);
    expect(originLink({ ...origin, path: 'a b/ł' })).toBe(`https://github.com/anthropics/skills/tree/${SHA}/a%20b/%C5%82`);
  });

  it('opens only GitHub tree links of a commit', () => {
    expect(isOriginLink(originLink(origin))).toBe(true);
    expect(isOriginLink(originLink({ ...origin, path: 'a b/ł' }))).toBe(true);
    for (const bad of [
      `http://github.com/a/b/tree/${SHA}`, `https://github.com.evil.com/a/b/tree/${SHA}`, `https://u:p@github.com/a/b/tree/${SHA}`,
      `https://github.com/a/b/tree/main`, `https://github.com/a/b/tree/${SHA}?x=1`, `https://github.com/a/b/tree/${SHA}#x`,
      `https://github.com/a/b/blob/${SHA}/x`, `https://github.com/a/b/tree/${SHA}/../../../x`, 'javascript:alert(1)', 42,
    ]) expect(isOriginLink(bad), String(bad)).toBe(false);
  });

  it('builds the request page of the company in the panel from one constant', () => {
    expect(REQUEST_PAGE_PATH).toBe('/panel/firma/{org}/skille');
    expect(REQUEST_ANCHOR).toBe('#katalog-{key}');
    expect(requestPageUrl('https://x.execute-api.eu-central-1.amazonaws.com/', 'pilot-ksiegowosc', 'ext-xlsx')).toBe('https://x.execute-api.eu-central-1.amazonaws.com/panel/firma/pilot-ksiegowosc/skille#katalog-ext-xlsx');
    expect(requestPageUrl('https://x.example', 'pilot', 'ksiegowa-v3')).toBe('https://x.example/panel/firma/pilot/skille#katalog-ksiegowa');
  });

  it('puts the licence file, given relative to the item folder, under the item path', () => {
    expect(licencePath({ ...origin, path: 'document-skills/pdf', licenceFile: 'LICENSE.txt' })).toBe('document-skills/pdf/LICENSE.txt');
    expect(licencePath({ ...origin, path: '', licenceFile: 'LICENSE' })).toBe('LICENSE');
    expect(licencePath({ ...origin, licenceFile: null })).toBeNull();
  });
});
