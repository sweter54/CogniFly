import { describe, expect, it } from 'vitest';
import {
  REQUEST_ANCHOR, REQUEST_PAGE_PATH, entryOf, licencePath, isOriginLink, listFindings, originLink, parseCatalogPage, parseEntry, parseFinding, parseFindings,
  parseOrigin, requestFinding, requestPageUrl, type PlatformaCall,
} from '../src/logic/catalog.js';
import { ApiError } from '../src/logic/errors.js';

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

describe('findings ("Do zamówienia")', () => {
  const finding = (over: Record<string, unknown> = {}) => ({
    source: '0123456789abcdef', repo: 'anthropics/skills', path: 'skills/xlsx', name: 'xlsx', description: 'Arkusze Excela.', licence: 'Apache-2.0',
    files: 4, scripts: 2, url: `https://github.com/anthropics/skills/tree/${SHA}/skills/xlsx`, ...over,
  });

  it('reads an OrgFinding of the contract', () => {
    expect(parseFinding(finding({ requestedAt: '2026-12-17T10:00:00.000Z' }))).toEqual({
      source: '0123456789abcdef', repo: 'anthropics/skills', path: 'skills/xlsx', name: 'xlsx', description: 'Arkusze Excela.', licence: 'Apache-2.0',
      files: 4, scripts: 2, url: `https://github.com/anthropics/skills/tree/${SHA}/skills/xlsx`, requestedAt: '2026-12-17T10:00:00.000Z',
    });
    expect(parseFinding(finding({ licence: undefined, description: '' }))).toMatchObject({ licence: null, description: null, requestedAt: null });
    expect(parseFinding(finding({ path: '' }))?.path).toBe('');
  });

  it('skips a finding with a bad source, repository, folder, name or count', () => {
    for (const bad of [
      finding({ source: '../x' }), finding({ source: 1 }), finding({ repo: 'a/b/c' }), finding({ path: '../etc' }), finding({ path: 'a\\b' }),
      finding({ name: '  ' }), finding({ files: -1 }), finding({ scripts: 1.5 }), finding({ files: '3' }), 'x', null,
    ]) expect(parseFinding(bad), JSON.stringify(bad)).toBeNull();
  });

  it('keeps only a GitHub tree link of a commit of its own repository, and a requestedAt that is a date', () => {
    for (const url of [`https://github.com/anthropics/skills/tree/main/skills/xlsx`, `https://github.com/evil/skills/tree/${SHA}/skills/xlsx`, 'javascript:alert(1)', 42]) {
      expect(parseFinding(finding({ url }))?.url, String(url)).toBeNull();
    }
    expect(parseFinding(finding({ requestedAt: 'wczoraj' }))?.requestedAt).toBeNull();
  });

  it('keeps an HTML description as plain text', () => {
    expect(parseFinding(finding({ description: '<img src=x onerror=alert(1)>', name: '<b>x</b>' }))).toMatchObject({ description: '<img src=x onerror=alert(1)>', name: '<b>x</b>' });
  });

  it('reads the answer: no list is null, one finding per source and folder', () => {
    expect(parseFindings({ items: [] })).toBeNull();
    expect(parseFindings({ findings: [finding(), finding(), finding({ path: 'skills/pdf' }), { zle: 1 }] })?.map((f) => f.path)).toEqual(['skills/xlsx', 'skills/pdf']);
  });

  it('listFindings: the route, and any answer other than 200 is an ApiError with the Platforma code', async () => {
    const answers: [number, unknown][] = [[200, { findings: [finding()] }], [404, { code: 'NOT_FOUND' }], [400, { code: 'BAD_REQUEST', field: 'key' }], [403, {}], [200, {}]];
    const seen: string[] = [];
    const call: PlatformaCall = async (method, path) => {
      seen.push(`${method} ${path}`);
      const [status, json] = answers.shift()!;
      return { status, json };
    };
    expect((await listFindings(call, 'pilot ksiegowosc')).map((f) => f.name)).toEqual(['xlsx']);
    expect(seen).toEqual(['GET /catalog/findings?product=cdc&org=pilot%20ksiegowosc']);
    await expect(listFindings(call, 'pilot')).rejects.toEqual(new ApiError(404, 'NOT_FOUND'));
    await expect(listFindings(call, 'pilot')).rejects.toEqual(new ApiError(400, 'BAD_REQUEST'));
    await expect(listFindings(call, 'pilot')).rejects.toEqual(new ApiError(403, 'HTTP_403'));
    await expect(listFindings(call, 'pilot')).rejects.toEqual(new ApiError(200, 'FINDINGS_INVALID'));
  });

  it('requestFinding: the body of the contract, 201 only is success', async () => {
    const sent: unknown[] = [];
    const answers: [number, unknown][] = [[201, { id: 'r' }], [200, {}], [409, { code: 'TOO_MANY_REQUESTS' }]];
    const call: PlatformaCall = async (method, path, body) => {
      sent.push([method, path, body]);
      const [status, json] = answers.shift()!;
      return { status, json };
    };
    await requestFinding(call, 'pilot', '0123456789abcdef', 'skills/xlsx');
    expect(sent).toEqual([['POST', '/catalog/requests?org=pilot', { type: 'finding', source: '0123456789abcdef', path: 'skills/xlsx' }]]);
    await expect(requestFinding(call, 'pilot', 's', 'p')).rejects.toEqual(new ApiError(200, 'HTTP_200'));
    await expect(requestFinding(call, 'pilot', 's', 'p')).rejects.toEqual(new ApiError(409, 'TOO_MANY_REQUESTS'));
  });
});
