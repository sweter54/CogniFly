// `cognifly nauka` (proxy to the learning routes of CDC#50) and the
// SessionStart hook `zasady.mjs`, against fakes of Platforma Identity, CDC
// and the Heartwood client (design „Uczenie z poprawek”, version 3).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeServer, freshCli, makeCert } from './helpers/fakes.mjs';
import { MAX_CHARS, REMINDER, text } from '../hooks/zasady.mjs';

const KORZEN = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = join(KORZEN, 'hooks', 'zasady.mjs');
const ORG = '/orgs/pilot';
const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

let bazaTmp, built, cert, cdc, cdcHandler;
beforeAll(async () => {
  bazaTmp = mkdtempSync(join(tmpdir(), 'cog-nauka-'));
  built = await freshCli(bazaTmp);
  cert = makeCert(bazaTmp);
  cdc = await fakeServer((r) => cdcHandler(r), cert);
}, 30_000);
afterAll(() => { cdc.s.close(); rmSync(bazaTmp, { recursive: true, force: true }); });

let tmp, kat, konf, firma, api, trasy, hw;
beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cog-n-'));
  kat = join(tmp, 'kat'); mkdirSync(kat, { mode: 0o700 });
  konf = join(tmp, 'konf.json');
  firma = join(tmp, 'firma'); mkdirSync(firma);
  // the configured default company is another one: learning must use the folder's company
  writeFileSync(konf, JSON.stringify({ adresTozsamosci: 'http://x', region: 'eu-central-1', klientCognito: 'KLIENT1', firmaDomyslna: 'inna' }));
  writeFileSync(join(kat, 'sesja.json'), JSON.stringify({ accessToken: 'ACC', idToken: 'ID', refreshToken: 'REF', wygasa: Date.now() + 3_600_000, klient: 'KLIENT1' }), { mode: 0o600 });
  api = await fakeServer((r) => (r.url === '/me'
    ? { status: 200, body: { sub: 'sub-ja', orgs: ['pilot', 'inna'].map((org) => ({ org, status: 'active', endpoints: { cdc: cdc.url } })) } }
    : { status: 404, body: {} }));
  trasy = {};
  cdc.log.length = 0;
  cdcHandler = (r) => trasy[`${r.method} ${r.url}`]?.(r) ?? { status: 404, body: { code: 'NOT_FOUND' } };
  // fake Heartwood client: answers from hw.status / hw.wydaj, logs its calls
  hw = { status: { code: 0, out: JSON.stringify({ ok: true, folder: { path: firma, org: 'pilot', server: 'https://hw', files: firma } }) }, wydaj: { code: 0, out: '' } };
  writeFileSync(join(tmp, 'heartwood'), `#!/usr/bin/env node
const fs = require('fs');
const spec = JSON.parse(fs.readFileSync(process.env.FAKE_HW, 'utf8'));
fs.appendFileSync(process.env.FAKE_HW + '.log', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
const a = process.argv.slice(2);
let r;
if (a[0] === 'status') {
  // after a send, the status the test gives for that moment (if any)
  const sent = fs.readFileSync(process.env.FAKE_HW + '.log', 'utf8').includes('"wyslij"');
  r = sent && spec.statusPoWysylce ? spec.statusPoWysylce : spec.status;
}
else if (a[0] === 'skille' && a[1] === '--json') {
  // one answer per call, in order (the last one repeats)
  const k = fs.readFileSync(process.env.FAKE_HW + '.log', 'utf8').trim().split('\\n').filter((l) => /"skille","--json"/.test(l)).length - 1;
  const all = spec.lista ?? [{ code: 1, err: 'brak' }];
  r = all[Math.min(k, all.length - 1)];
} else if (a[0] === 'skille' && a[1] === 'aktualizuj') {
  r = spec.aktualizuj ?? { code: 0 };
  for (const [p, t] of Object.entries(r.pisz ?? {})) { fs.mkdirSync(require('path').dirname(p), { recursive: true }); fs.writeFileSync(p, t); }
} else if (a[0] === 'wyslij') r = spec.wyslij ?? { code: 0 };
else if (a[0] === 'zablokuj') r = spec.zablokuj ?? { code: 0 };
else r = spec.wydaj;
setTimeout(() => {
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exit(r.code);
}, r.sleep ?? 0);
`);
  chmodSync(join(tmp, 'heartwood'), 0o755);
});
afterEach(() => { api.s.close(); rmSync(tmp, { recursive: true, force: true }); });

const hwLog = () => (existsSync(join(tmp, 'hw.json.log')) ? readFileSync(join(tmp, 'hw.json.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

function cli(args, stdin, extraEnv = {}) {
  writeFileSync(join(tmp, 'hw.json'), JSON.stringify(hw));
  return new Promise((ok) => {
    const p = spawn(process.execPath, [built.cli, ...args], {
      cwd: join(firma),
      env: {
        PATH: process.env.PATH, COGNIFLY_KATALOG: kat, COGNIFLY_KONFIGURACJA: konf, COGNIFLY_ADRES_TOZSAMOSCI: api.url,
        COGNIFLY_COGNITO_ENDPOINT: 'http://127.0.0.1:9', COGNIFLY_ADRES_CDC: cdc.host, NODE_EXTRA_CA_CERTS: cert.certPath,
        COGNIFLY_HEARTWOOD: join(tmp, 'heartwood'), FAKE_HW: join(tmp, 'hw.json'), CLAUDE_CODE_SESSION_ID: SESSION, ...extraEnv,
      },
    });
    let out = '';
    p.stdout.on('data', (c) => (out += c));
    p.stdin.on('error', () => {});
    p.stdin.end(stdin);
    p.on('close', (code) => { let json; try { json = JSON.parse(out); } catch {} ok({ code, json, out }); });
  });
}

const rule = (over = {}) => ({ id: 7, scope: 'osoba', ownerSub: 'sub-ja', n: 1, versions: 1, text: 'Pisma zaczynaj od „Dzień dobry”.', createdBy: 'sub-ja', createdAt: 'x', updatedAt: 'x', ...over });
const proposal = (over = {}) => ({ id: 8, sub: 'sub-ja', level: 'osoba', text: 'Pliki faktur nazywaj RRRR-MM_<klient>_<nr>.pdf.', source: 'auto_memory', quote: '', sourceNote: { file: 'nazewnictwo-plikow-faktur.md', text: '…' }, status: 'nowa', createdAt: 'x', ...over });
const me = (over = {}) => ({ firma: [], osoba: [rule()], limits: { workRulesPerPerson: 10 }, ...over });

describe('firma z folderu sesji (klient Heartwood)', () => {
  it('poza folderem firmy: POZA_FOLDEREM_FIRMY, nic nie idzie do sieci', async () => {
    hw.status = { code: 1, err: 'Wskaż folder: uruchom polecenie w folderze Heartwood albo podaj --folder.' };
    const r = await cli(['nauka', 'lista']);
    expect(r.json.stan).toBe('POZA_FOLDEREM_FIRMY');
    expect(api.log).toHaveLength(0);
    expect(cdc.log).toHaveLength(0);
  });

  it('odpowiedź Heartwooda bez firmy: poza folderem', async () => {
    hw.status = { code: 0, out: '{"ok":true}' };
    expect((await cli(['nauka', 'zasady'])).json.stan).toBe('POZA_FOLDEREM_FIRMY');
  });

  it('brak klienta, brak odpowiedzi w czasie albo nieczytelna odpowiedź: HEARTWOOD_NIEDOSTEPNY, nie „poza folderem”', async () => {
    const brak = (await cli(['nauka', 'przyjmij', '3'], undefined, { COGNIFLY_HEARTWOOD: join(tmp, 'nie-ma') })).json;
    expect(brak).toMatchObject({ stan: 'HEARTWOOD_NIEDOSTEPNY', powod: 'BRAK' });
    hw.status = { code: 0, out: 'nie json' };
    expect((await cli(['nauka', 'lista'])).json).toMatchObject({ stan: 'HEARTWOOD_NIEDOSTEPNY', powod: 'NIECZYTELNE' });
    hw.status = { ...hw.status, out: JSON.stringify({ ok: true, folder: { path: firma, org: 'pilot', server: 'https://hw', files: firma } }), sleep: 1500 };
    const czas = (await cli(['nauka', 'zasady'])).json;
    expect(czas).toMatchObject({ stan: 'HEARTWOOD_NIEDOSTEPNY', powod: 'CZAS', komunikat: 'Heartwood nie odpowiedział w czasie, spróbuj ponownie.' });
    expect(cdc.log).toHaveLength(0);
  });

  it('polecenia inne niż zasady czekają na Heartwood dłużej niż hook (1,5 s pod obciążeniem przechodzi)', async () => {
    hw.status = { ...hw.status, sleep: 1500 };
    trasy[`GET ${ORG}/me/work-rules`] = () => ({ status: 200, body: me() });
    trasy[`GET ${ORG}/work-rule-proposals?status=nowa`] = () => ({ status: 200, body: [] });
    expect((await cli(['nauka', 'lista'])).json.stan).toBe('OK');
  });

  it('lista: firma folderu (nie firmaDomyslna), reguły i propozycje „nowa”', async () => {
    trasy[`GET ${ORG}/me/work-rules`] = () => ({ status: 200, body: me() });
    trasy[`GET ${ORG}/work-rule-proposals?status=nowa`] = () => ({ status: 200, body: [proposal()] });
    const r = await cli(['nauka', 'lista']);
    expect(r.json).toEqual({
      stan: 'OK', firma: 'pilot',
      // the shared client keeps the fields the plugin and the app use
      reguly: { firma: [], osoba: [{ id: 7, scope: 'osoba', n: 1, versions: 1, text: rule().text, updatedAt: 'x' }], limits: { workRulesPerPerson: 10 } },
      propozycje: [{ id: 8, poziom: 'osoba', tekst: proposal().text, stan: 'nowa', notatka: proposal().sourceNote }],
      notatki: [],
    });
    expect(hwLog()[0]).toEqual({ args: ['status', '--json'], cwd: expect.stringContaining('firma') });
    expect(cdc.log.every((x) => x.headers.authorization === 'Bearer ACC')).toBe(true);
  });

  it('lista: notatki pamięci, z których nie czeka żadna propozycja (do /cognifly:naucz-podsumuj)', async () => {
    const mem = join(firma, '.claude', 'memory');
    mkdirSync(join(mem, 'folder.md'), { recursive: true });
    writeFileSync(join(mem, 'MEMORY.md'), '- [Pisma](pisma.md)\n');
    writeFileSync(join(mem, 'pisma.md'), 'x');
    writeFileSync(join(mem, 'nazewnictwo-plikow-faktur.md'), 'x');
    writeFileSync(join(mem, 'a-notatka.md'), 'x');
    writeFileSync(join(mem, 'szkic.txt'), 'x');
    trasy[`GET ${ORG}/me/work-rules`] = () => ({ status: 200, body: me() });
    trasy[`GET ${ORG}/work-rule-proposals?status=nowa`] = () => ({ status: 200, body: [proposal()] });
    // the note of the waiting proposal 8 is not counted; the index, folders and other files neither
    expect((await cli(['nauka', 'lista'])).json.notatki).toEqual(['a-notatka.md', 'pisma.md']);
    // another status: no waiting list to compare with, so no field
    trasy[`GET ${ORG}/work-rule-proposals?status=przyjeta`] = () => ({ status: 200, body: [] });
    expect((await cli(['nauka', 'lista', '--stan', 'przyjeta'])).json).not.toHaveProperty('notatki');
  });
});

describe('zaproponuj --zrodlo auto_memory', () => {
  const lista = [
    { poziom: 'osoba', tekst: 'Faktury: RRRR-MM_<klient>_<nr>.pdf', notatka: { plik: 'nazewnictwo-plikow-faktur.md', tekst: 'NIP 1234567890' } },
    { poziom: 'skill', skill: 'skill:skl_1', tekst: 'Najpierw sprawdź NIP na białej liście.', notatka: { plik: 'b.md', tekst: 'y' }, zastepuje: undefined },
    { poziom: 'osoba', zastepuje: 7, tekst: 'Zawsze „Dzień dobry”.', notatka: { plik: 'c.md', tekst: 'z' } },
  ];

  it('przekazuje dane bez zmian (maskuje CDC), z sesją; odmowę jednej pokazuje obok pozostałych', async () => {
    let n = 20;
    trasy[`POST ${ORG}/work-rule-proposals`] = (r) => (r.body.text.startsWith('Najpierw')
      ? { status: 403, body: { code: 'PLAN_LIMIT', limit: 300, kind: 'workRuleChars' } }
      : { status: 201, body: proposal({ id: n++, text: r.body.text.replace(/\d{10}/, '<NIP>'), sourceNote: r.body.sourceNote }) });
    const r = await cli(['nauka', 'zaproponuj', '--zrodlo', 'auto_memory'], JSON.stringify(lista));
    const sent = cdc.log.filter((x) => x.method === 'POST').map((x) => x.body);
    expect(sent).toEqual([
      { level: 'osoba', source: 'auto_memory', text: lista[0].tekst, sourceNote: { file: 'nazewnictwo-plikow-faktur.md', text: 'NIP 1234567890' }, sessionId: SESSION },
      { level: 'skill', source: 'auto_memory', text: lista[1].tekst, sourceNote: { file: 'b.md', text: 'y' }, sessionId: SESSION, skill: { kind: 'skill', id: 'skl_1' } },
      { level: 'osoba', source: 'auto_memory', text: lista[2].tekst, sourceNote: { file: 'c.md', text: 'z' }, sessionId: SESSION, replaces: 7 },
    ]);
    expect(r.json.stan).toBe('NIE_WSZYSTKO');
    expect(r.json.propozycje.map((p) => p.id)).toEqual([20, 21]);
    expect(r.json.odmowy).toEqual([{ indeks: 2, stan: 'LIMIT', rodzaj: 'workRuleChars', limit: 300, komunikat: 'Osiągnięto limit firmy (workRuleChars: 300).' }]);
  });

  it('zła lista albo brak --zrodlo auto_memory: ZLE_PARAMETRY i nic nie wysłano', async () => {
    for (const [args, stdin] of [
      [['--zrodlo', 'auto_memory'], 'nie json'],
      [['--zrodlo', 'auto_memory'], JSON.stringify([{ poziom: 'osoba', tekst: 'x', notatka: { plik: '../MEMORY.md', tekst: '' } }])],
      [['--zrodlo', 'auto_memory'], JSON.stringify([{ poziom: 'skill', tekst: 'x', notatka: { plik: 'a.md', tekst: '' } }])],
      [['--zrodlo', 'wypowiedz'], JSON.stringify(lista)],
      [[], JSON.stringify(lista)],
    ]) {
      const r = await cli(['nauka', 'zaproponuj', ...args], stdin);
      expect(r.json.stan, stdin).toBe('ZLE_PARAMETRY');
    }
    expect(cdc.log).toHaveLength(0);
    expect(api.log).toHaveLength(0);
  });
});

describe('przyjmij i odrzuc', () => {
  it('poziom osoba: przyjęcie z regułą; już przyjęta i 409 DECIDED tak samo jak przyjęta to OK', async () => {
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [proposal(), proposal({ id: 9, status: 'przyjeta' }), proposal({ id: 10 })] });
    trasy[`POST ${ORG}/work-rule-proposals/8/accept`] = () => ({ status: 200, body: { proposal: proposal({ status: 'przyjeta' }), rule: rule({ id: 11 }) } });
    trasy[`POST ${ORG}/work-rule-proposals/10/accept`] = () => ({ status: 409, body: { code: 'CONFLICT', reason: 'DECIDED', status: 'przyjeta' } });
    const r = await cli(['nauka', 'przyjmij', '8', '9', '10', '99']);
    expect(r.json.stan).toBe('NIE_WSZYSTKO');
    const [a, b, c, d] = r.json.wyniki;
    expect(a).toMatchObject({ id: 8, stan: 'OK', regula: { id: 11 }, propozycja: { notatka: { file: 'nazewnictwo-plikow-faktur.md' } } });
    expect(b).toMatchObject({ id: 9, stan: 'OK', juz: true });
    expect(c).toMatchObject({ id: 10, stan: 'OK', juz: true });
    expect(d).toMatchObject({ id: 99, stan: 'NIE_ZNALEZIONO' });
    expect(cdc.log.filter((x) => x.method === 'POST').map((x) => x.body)).toEqual([{}, {}]);
  });

  it('odmowy CDC po polsku: limit, tylko admin, zastępowana reguła usunięta', async () => {
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [proposal({ id: 1 }), proposal({ id: 2, level: 'firma' }), proposal({ id: 3, replacesRuleId: 7 })] });
    trasy[`POST ${ORG}/work-rule-proposals/1/accept`] = () => ({ status: 403, body: { code: 'PLAN_LIMIT', limit: 3, kind: 'workRulesPerPerson' } });
    trasy[`POST ${ORG}/work-rule-proposals/2/accept`] = () => ({ status: 403, body: { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' } });
    trasy[`POST ${ORG}/work-rule-proposals/3/accept`] = () => ({ status: 409, body: { code: 'CONFLICT', reason: 'RULE_DELETED' } });
    const r = await cli(['nauka', 'przyjmij', '1', '2', '3']);
    expect(r.json.wyniki.map((w) => w.stan)).toEqual(['LIMIT', 'TYLKO_ADMIN', 'REGULA_USUNIETA']);
    expect(r.json.wyniki[0].komunikat).toBe('Osiągnięto limit firmy (workRulesPerPerson: 3).');
  });

  it('odrzucenie zwraca propozycję z notatką do sprzątnięcia', async () => {
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [proposal()] });
    trasy[`POST ${ORG}/work-rule-proposals/8/reject`] = () => ({ status: 200, body: proposal({ status: 'odrzucona' }) });
    const r = await cli(['nauka', 'odrzuc', '8']);
    expect(r.json).toMatchObject({ stan: 'OK', wyniki: [{ id: 8, stan: 'OK', propozycja: { stan: 'odrzucona', notatka: { file: 'nazewnictwo-plikow-faktur.md' } } }] });
  });

  it('notatka wspólna dla dwóch propozycji zostaje do decyzji o ostatniej (przypadek z pilota)', async () => {
    const mem = join(firma, '.claude', 'memory');
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, 'MEMORY.md'), '- [Korekty](korekty-nazwa-pliku.md) — x\n');
    writeFileSync(join(mem, 'korekty-nazwa-pliku.md'), 'treść');
    const note = { file: 'korekty-nazwa-pliku.md', text: 't' };
    let all = [proposal({ id: 7, level: 'firma', replacesRuleId: 1, sourceNote: note }), proposal({ id: 8, sourceNote: note })];
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: all });
    trasy[`POST ${ORG}/work-rule-proposals/7/accept`] = () => ({ status: 200, body: { proposal: { ...all[0], status: 'przyjeta' } } });
    trasy[`POST ${ORG}/work-rule-proposals/8/reject`] = () => ({ status: 200, body: { ...all[1], status: 'odrzucona' } });
    const first = await cli(['nauka', 'przyjmij', '7']);
    expect(first.json.wyniki[0].pamiec).toEqual({ plik: 'korekty-nazwa-pliku.md', zostaje: [8] });
    expect(existsSync(join(mem, 'korekty-nazwa-pliku.md'))).toBe(true);
    all = [{ ...all[0], status: 'przyjeta' }, all[1]];
    const last = await cli(['nauka', 'odrzuc', '8']);
    expect(last.json.wyniki[0].pamiec).toEqual({ plik: 'korekty-nazwa-pliku.md', usunieto: true, linia: true });
    expect(existsSync(join(mem, 'korekty-nazwa-pliku.md'))).toBe(false);
  });

  it('--zostaw-notatke: w przebiegu po jednej notatka zostaje dla dalszych pozycji szkicu (pilot: jpk-vat.md)', async () => {
    const mem = join(firma, '.claude', 'memory');
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, 'MEMORY.md'), '- [JPK](jpk-vat.md) — x\n');
    writeFileSync(join(mem, 'jpk-vat.md'), 'treść');
    const note = { file: 'jpk-vat.md', text: 't' };
    const all = [proposal({ id: 11, level: 'firma', sourceNote: note })];
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: all });
    trasy[`POST ${ORG}/work-rule-proposals/11/accept`] = () => ({ status: 200, body: { proposal: { ...all[0], status: 'przyjeta' } } });
    const r = await cli(['nauka', 'przyjmij', '11', '--zostaw-notatke']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'OK', pamiec: { plik: 'jpk-vat.md', zostawiona: true } });
    expect(existsSync(join(mem, 'jpk-vat.md'))).toBe(true);
    expect((await cli(['nauka', 'lista', '--zostaw-notatke'])).json).toMatchObject({ stan: 'ZLE_PARAMETRY' });
  });

  it('jedno wywołanie z obiema propozycjami: notatka znika przy drugiej', async () => {
    const mem = join(firma, '.claude', 'memory');
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, 'k.md'), 'treść');
    const note = { file: 'k.md', text: 't' };
    const all = [proposal({ id: 7, sourceNote: note }), proposal({ id: 8, sourceNote: note })];
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: all });
    trasy[`POST ${ORG}/work-rule-proposals/7/reject`] = () => ({ status: 200, body: { ...all[0], status: 'odrzucona' } });
    trasy[`POST ${ORG}/work-rule-proposals/8/reject`] = () => ({ status: 200, body: { ...all[1], status: 'odrzucona' } });
    const r = await cli(['nauka', 'odrzuc', '7', '8']);
    expect(r.json.wyniki.map((w) => w.pamiec)).toEqual([{ plik: 'k.md', zostaje: [8] }, { plik: 'k.md', usunieto: true, linia: false }]);
  });

  it('CLI usuwa notatkę i jej linię w MEMORY.md tylko po decyzji potwierdzonej przez CDC; reszty nie rusza', async () => {
    const mem = join(firma, '.claude', 'memory');
    mkdirSync(mem, { recursive: true });
    const index = '# Pamięć\n- [Faktury](nazewnictwo-plikow-faktur.md) — nazwy\n- [Pisma](pisma.md) — zwroty\n- [Inne](inne.md) — x\n';
    writeFileSync(join(mem, 'MEMORY.md'), index);
    for (const f of ['nazewnictwo-plikow-faktur.md', 'pisma.md', 'inne.md']) writeFileSync(join(mem, f), 'treść');
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [proposal(), proposal({ id: 9, sourceNote: { file: 'pisma.md', text: 't' } }), proposal({ id: 10, sourceNote: { file: '../MEMORY.md', text: 't' }, status: 'odrzucona' })] });
    trasy[`POST ${ORG}/work-rule-proposals/8/reject`] = () => ({ status: 200, body: proposal({ status: 'odrzucona' }) });
    trasy[`POST ${ORG}/work-rule-proposals/9/reject`] = () => ({ status: 503, body: { code: 'UNAVAILABLE' } });
    const r = await cli(['nauka', 'odrzuc', '8', '9', '10']);
    const [a, b, c] = r.json.wyniki;
    expect(a.pamiec).toEqual({ plik: 'nazewnictwo-plikow-faktur.md', usunieto: true, linia: true });
    expect(b.stan).not.toBe('OK');
    expect(b.pamiec).toBeUndefined();
    expect(c).toMatchObject({ stan: 'OK', juz: true, pamiec: { plik: '../MEMORY.md', blad: 'ZLA_NAZWA' } });
    expect(existsSync(join(mem, 'nazewnictwo-plikow-faktur.md'))).toBe(false);
    expect(existsSync(join(mem, 'pisma.md'))).toBe(true);
    expect(readFileSync(join(mem, 'MEMORY.md'), 'utf8')).toBe('# Pamięć\n- [Pisma](pisma.md) — zwroty\n- [Inne](inne.md) — x\n');
    // repeating the decision: the note is gone already, nothing else changes
    const again = await cli(['nauka', 'odrzuc', '8']);
    expect(again.json.wyniki[0].pamiec).toEqual({ plik: 'nazewnictwo-plikow-faktur.md', usunieto: false, linia: false });
  });

  it('złe numery: ZLE_PARAMETRY bez sieci', async () => {
    for (const a of [['przyjmij'], ['przyjmij', 'x'], ['odrzuc', '0'], ['usun', '1', '2'], ['cofnij', 'regula'], ['cofnij', 'skill', 'Zła Nazwa'], ['cofnij', 'skill', 'a', 'x'], ['cofnij', 'regula', '7', 'x'], ['cofnij', 'regula', '7', '2', '3'], ['nieznane']]) {
      expect((await cli(['nauka', ...a])).json.stan, a.join(' ')).toBe('ZLE_PARAMETRY');
    }
    expect(cdc.log).toHaveLength(0);
  });
});

describe('poziom skill: wydanie przez heartwood skille wydaj --json (N13)', () => {
  const TEXT = 'Najpierw sprawdź NIP na białej liście.';
  const skillProposal = () => proposal({ id: 8, level: 'skill', skill: { kind: 'skill', id: 'skl_1' }, text: TEXT });
  let accepts;
  beforeEach(() => {
    accepts = [];
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [skillProposal()] });
    trasy[`GET ${ORG}/me/items?all=1`] = () => ({ status: 200, body: [
      { kind: 'skill', id: 'skl_1', handle: 'sprawdz-fakture', scope: 'osoba', source: 'heartwood', n: 1 },
      { kind: 'skill', id: 'skl_f', handle: 'sprawdz-fakture', scope: 'firma', source: 'heartwood', n: 4 },
    ] });
    trasy[`POST ${ORG}/work-rule-proposals/8/accept`] = (r) => { accepts.push(r.body); return { status: 200, body: { proposal: skillProposal() } }; };
  });
  const released = (n, unchanged = false) => ({ code: 0, out: JSON.stringify({ handle: 'sprawdz-fakture', kind: 'skill', scope: 'osoba', n, id: 'skl_1', unchanged }) + '\n' });

  it('nowe wydanie: wydaj z tekstem propozycji jako notatką, w folderze firmy; przyjęcie z releaseN', async () => {
    hw.wydaj = released(2);
    const r = await cli(['nauka', 'przyjmij', '8']);
    expect(r.json).toMatchObject({ stan: 'OK', wyniki: [{ id: 8, stan: 'OK', wydanie: 2, uchwyt: 'sprawdz-fakture' }] });
    expect(hwLog()[1]).toEqual({ args: ['skille', 'wydaj', 'sprawdz-fakture', '--notatka', TEXT, '--json'], cwd: expect.stringContaining('firma') });
    expect(accepts).toEqual([{ releaseN: 2 }]);
  });

  it('wydanie zrobione, przyjęcie nieudane: komunikat z prośbą o powtórzenie komendy', async () => {
    hw.wydaj = released(2);
    trasy[`POST ${ORG}/work-rule-proposals/8/accept`] = () => ({ status: 500, body: {} });
    const r = await cli(['nauka', 'przyjmij', '8']);
    expect(r.json.wyniki[0]).toMatchObject({
      stan: 'WYDANO_BEZ_PRZYJECIA', wydanie: 2,
      komunikat: 'Wydano wersję 2, przyjęcie w CDC nie powiodło się, powtórz /cognifly:naucz-przyjmij 8.',
    });
  });

  it('powtórzenie: unchanged z tym samym n przyjmuje tylko, gdy nota wydania n to tekst propozycji', async () => {
    hw.wydaj = released(2, true);
    trasy[`GET ${ORG}/skills/skl_1/releases`] = () => ({ status: 200, body: [{ n: 2, note: TEXT, pinned: true }, { n: 1, pinned: false }] });
    expect((await cli(['nauka', 'przyjmij', '8'])).json.wyniki[0]).toMatchObject({ stan: 'OK', wydanie: 2 });
    expect(accepts).toEqual([{ releaseN: 2 }]);

    accepts.length = 0;
    trasy[`GET ${ORG}/skills/skl_1/releases`] = () => ({ status: 200, body: [{ n: 2, note: 'inna zmiana', pinned: true }] });
    const r = await cli(['nauka', 'przyjmij', '8']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'ZRODLO_BEZ_ZMIAN', komunikat: 'Źródło nie zmieniło się; popraw skill i powtórz.' });
    expect(accepts).toEqual([]);
  });

  it('powtórzenie po udanym przyjęciu w CDC (409 DECIDED przyjeta) to sukces', async () => {
    hw.wydaj = released(2, true);
    trasy[`GET ${ORG}/skills/skl_1/releases`] = () => ({ status: 200, body: [{ n: 2, note: TEXT, pinned: true }] });
    trasy[`POST ${ORG}/work-rule-proposals/8/accept`] = () => ({ status: 409, body: { code: 'CONFLICT', reason: 'DECIDED', status: 'przyjeta' } });
    expect((await cli(['nauka', 'przyjmij', '8'])).json.wyniki[0]).toMatchObject({ stan: 'OK', wydanie: 2 });
  });

  it('wydaj odmawia (kod 1: sprawdzenia, niewysłane zmiany): propozycja czeka, linie klienta w wyniku', async () => {
    hw.wydaj = { code: 1, err: 'Nie wydano skilla sprawdz-fakture:\n  niewysłane zmiany: skille/sprawdz-fakture/SKILL.md\n' };
    const r = await cli(['nauka', 'przyjmij', '8']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'NIE_WYDANO', linie: ['Nie wydano skilla sprawdz-fakture:', '  niewysłane zmiany: skille/sprawdz-fakture/SKILL.md'] });
    expect(accepts).toEqual([]);
  });

  it('wydanie innego skilla niż w propozycji nie jest przyjmowane', async () => {
    hw.wydaj = { code: 0, out: JSON.stringify({ n: 5, id: 'skl_inny', unchanged: false }) };
    expect((await cli(['nauka', 'przyjmij', '8'])).json.wyniki[0]).toMatchObject({ stan: 'BLAD', kod: 'INNY_SKILL' });
    expect(accepts).toEqual([]);
  });
});

describe('usun i cofnij', () => {
  it('usun: DELETE reguły', async () => {
    trasy[`DELETE ${ORG}/work-rules/7`] = () => ({ status: 204 });
    expect((await cli(['nauka', 'usun', '7'])).json).toEqual({ stan: 'OK', firma: 'pilot', regula: 7 });
    trasy[`DELETE ${ORG}/work-rules/8`] = () => ({ status: 403, body: { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' } });
    expect((await cli(['nauka', 'usun', '8'])).json.stan).toBe('TYLKO_ADMIN');
  });

  it('cofnij regula: przypina n-1; przy pierwszej wersji odmowa bez zmiany', async () => {
    trasy[`GET ${ORG}/me/work-rules`] = () => ({ status: 200, body: me({ osoba: [rule({ n: 3, versions: 3 }), rule({ id: 9 })] }) });
    trasy[`POST ${ORG}/work-rules/7/pin`] = (r) => ({ status: 200, body: rule({ n: r.body.n, versions: 3 }) });
    expect((await cli(['nauka', 'cofnij', 'regula', '7'])).json).toMatchObject({ stan: 'OK', regula: { id: 7, n: 2 } });
    expect((await cli(['nauka', 'cofnij', 'regula', '9'])).json).toMatchObject({ stan: 'NIE_MA_WCZESNIEJSZEJ', komunikat: 'Nie ma wcześniejszej wersji.' });
    // the way back: a given version, also a newer one; one that does not exist is refused without a change
    expect((await cli(['nauka', 'cofnij', 'regula', '7', '3'])).json).toMatchObject({ stan: 'OK', regula: { id: 7, n: 3 }, poprzednio: 3 });
    expect((await cli(['nauka', 'cofnij', 'regula', '7', '4'])).json).toMatchObject({ stan: 'NIE_MA_WERSJI', komunikat: 'Reguła 7 nie ma wersji 4 (są: 1–3).' });
    expect(cdc.log.filter((x) => x.method === 'POST').map((x) => x.body)).toEqual([{ n: 2 }, { n: 3 }]);
  });

  it('cofnij skill: przypina wydanie sprzed przypiętego (nazwa z moj- albo bez)', async () => {
    trasy[`GET ${ORG}/me/items?all=1`] = () => ({ status: 200, body: [{ kind: 'skill', id: 'skl_1', handle: 'sprawdz-fakture', scope: 'osoba', source: 'heartwood', n: 3 }] });
    trasy[`GET ${ORG}/skills/skl_1/releases`] = () => ({ status: 200, body: [{ n: 4, pinned: false }, { n: 3, pinned: true }, { n: 1, pinned: false }] });
    trasy[`POST ${ORG}/skills/skl_1/pin`] = () => ({ status: 200, body: {} });
    // the Heartwood client gives no item here: pinned in CDC, source left as it was
    expect((await cli(['nauka', 'cofnij', 'skill', 'moj-sprawdz-fakture'])).json).toMatchObject({ stan: 'OK', firma: 'pilot', uchwyt: 'sprawdz-fakture', n: 1, poprzednio: 3, zrodlo: { stan: 'NIE_PRZYWROCONO' } });
    trasy[`GET ${ORG}/skills/skl_1/releases`] = () => ({ status: 200, body: [{ n: 1, pinned: true }] });
    expect((await cli(['nauka', 'cofnij', 'skill', 'sprawdz-fakture'])).json.stan).toBe('NIE_MA_WCZESNIEJSZEJ');
    expect(cdc.log.filter((x) => x.method === 'POST').map((x) => x.body)).toEqual([{ n: 1 }]);
  });
});

describe('cofnij skill: źródło wraca do przypiętego wydania (przypadek z pilota)', () => {
  const head = (name) => `---\nname: ${name}\ndescription: Notatki dnia.\n---\n\nZbierz notatki z dzisiejszych zadań w krótką listę.\n`;
  const ZDANIE = '\nZaczynaj każdą notatkę dnia nagłówkiem z datą.\n';
  const R1 = head('notatki-dnia');
  const R2 = head('notatki-dnia') + ZDANIE;
  let src, inst;
  const lista = (installed, released) => ({ code: 0, out: JSON.stringify({ firms: [{ org: 'pilot', items: [{ id: 'skl_1', kind: 'skill', name: 'moj-notatki-dnia', source: 'prywatny', installed, released, state: 'aktualny' }] }] }) });
  const installs = (text) => ({ code: 0, pisz: { [inst]: text } });
  beforeEach(() => {
    src = join(firma, 'Prywatne', 'skille', 'notatki-dnia', 'SKILL.md');
    inst = join(firma, '.claude', 'skills', 'moj-notatki-dnia', 'SKILL.md');
    mkdirSync(dirname(src), { recursive: true });
    mkdirSync(dirname(inst), { recursive: true });
    trasy[`GET ${ORG}/me/items?all=1`] = () => ({ status: 200, body: [{ kind: 'skill', id: 'skl_1', handle: 'notatki-dnia', scope: 'osoba', source: 'heartwood', n: 2 }] });
    trasy[`POST ${ORG}/skills/skl_1/pin`] = () => ({ status: 200, body: {} });
  });
  const releases = (pinned) => () => ({ status: 200, body: [{ n: 2, pinned: pinned === 2 }, { n: 1, pinned: pinned === 1 }] });

  it('cofnięcie przypina 1 i przywraca źródło; powrót do wydania 2 przywraca je z powrotem', async () => {
    writeFileSync(src, R2);
    writeFileSync(inst, R2.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    trasy[`GET ${ORG}/skills/skl_1/releases`] = releases(2);
    hw.lista = [lista(2, 2), lista(1, 1)];
    hw.aktualizuj = installs(R1.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    const r = await cli(['nauka', 'cofnij', 'skill', 'moj-notatki-dnia']);
    expect(r.json).toMatchObject({ stan: 'OK', n: 1, poprzednio: 2, zrodlo: { stan: 'PRZYWROCONE', sciezka: join('Prywatne', 'skille', 'notatki-dnia') } });
    expect(readFileSync(src, 'utf8')).toBe(R1);
    expect(hwLog().map((l) => l.args.join(' '))).toEqual(['status --json', 'skille --json', 'skille aktualizuj', 'skille --json']);

    rmSync(join(tmp, 'hw.json.log'));
    trasy[`GET ${ORG}/skills/skl_1/releases`] = releases(1);
    hw.lista = [lista(1, 1), lista(2, 2)];
    hw.aktualizuj = installs(R2.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    const back = await cli(['nauka', 'cofnij', 'skill', 'notatki-dnia', '2']);
    expect(back.json).toMatchObject({ stan: 'OK', n: 2, poprzednio: 1, zrodlo: { stan: 'PRZYWROCONE' } });
    expect(readFileSync(src, 'utf8')).toBe(R2);
    expect(cdc.log.filter((x) => x.method === 'POST').map((x) => x.body)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('źródło z własnymi zmianami osoby zostaje; komunikat mówi, że następne wydanie by je zawierało', async () => {
    writeFileSync(src, R2 + 'moja zmiana\n');
    writeFileSync(inst, R2.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    trasy[`GET ${ORG}/skills/skl_1/releases`] = releases(2);
    hw.lista = [lista(2, 2), lista(1, 1)];
    hw.aktualizuj = installs(R1.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    const r = await cli(['nauka', 'cofnij', 'skill', 'notatki-dnia']);
    expect(r.json.zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringMatching(/ma zmiany spoza wydania 2.*Następne wydanie zawierałoby je/) });
    expect(readFileSync(src, 'utf8')).toBe(R2 + 'moja zmiana\n');
  });

  it('stan po pilocie (przypięte 1, źródło z wydania 2): powrót do 2 mówi ZGODNE i nic nie pisze', async () => {
    writeFileSync(src, R2);
    writeFileSync(inst, R1.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    trasy[`GET ${ORG}/skills/skl_1/releases`] = releases(1);
    hw.lista = [lista(1, 1), lista(2, 2)];
    hw.aktualizuj = installs(R2.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    expect((await cli(['nauka', 'cofnij', 'skill', 'notatki-dnia', '2'])).json.zrodlo).toEqual({ stan: 'ZGODNE', sciezka: join('Prywatne', 'skille', 'notatki-dnia') });
    expect(readFileSync(src, 'utf8')).toBe(R2);
  });

  it('wydanie nie dotarło na komputer: źródło bez zmian i komenda do powtórzenia z numerem; nieznane wydanie: odmowa bez zmian', async () => {
    writeFileSync(src, R2);
    writeFileSync(inst, R2.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    trasy[`GET ${ORG}/skills/skl_1/releases`] = releases(2);
    hw.lista = [lista(2, 2), lista(2, 1)];
    hw.aktualizuj = { code: 1, err: 'brak sieci' };
    const r = await cli(['nauka', 'cofnij', 'skill', 'notatki-dnia']);
    expect(r.json.zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO', komunikat: expect.stringContaining('Powtórz /cognifly:naucz-cofnij skill notatki-dnia 1.') });
    expect(readFileSync(src, 'utf8')).toBe(R2);
    // the repeat it names works: the pin is already in CDC, the source still holds the installed release
    hw.lista = [lista(2, 1), lista(1, 1)];
    hw.aktualizuj = installs(R1.replace('name: notatki-dnia', 'name: moj-notatki-dnia'));
    trasy[`GET ${ORG}/skills/skl_1/releases`] = releases(1);
    expect((await cli(['nauka', 'cofnij', 'skill', 'notatki-dnia', '1'])).json.zrodlo.stan).toBe('PRZYWROCONE');
    expect(readFileSync(src, 'utf8')).toBe(R1);
    const none = await cli(['nauka', 'cofnij', 'skill', 'notatki-dnia', '7']);
    expect(none.json).toMatchObject({ stan: 'NIE_MA_WYDANIA', komunikat: 'Nie ma wydania 7 (są: 1, 2).' });
    expect(cdc.log.filter((x) => x.method === 'POST').map((x) => x.body)).toEqual([{ n: 1 }, { n: 1 }]);
  });
});

describe('zasada-firmy (admin, etap 2)', () => {
  const TEKST = 'Kwoty w pismach podawaj netto i brutto, NIP 5250001009.';
  const MASKED = 'Kwoty w pismach podawaj netto i brutto, NIP <NIP>.';

  it('jedno wywołanie CDC ze source admin; wynik to tekst z CDC (zamaskowany)', async () => {
    let sent;
    trasy[`POST ${ORG}/work-rule-proposals`] = (r) => {
      sent = r.body;
      return { status: 201, body: { proposal: proposal({ id: 20, level: 'firma', source: 'admin', text: MASKED, status: 'przyjeta', sourceNote: undefined, decidedBy: 'sub-ja' }), rule: rule({ id: 3, scope: 'firma', n: 2, versions: 2, text: MASKED }) } };
    };
    const r = await cli(['nauka', 'zasada-firmy', TEKST, '--zastepuje', '3']);
    expect(sent).toEqual({ level: 'firma', source: 'admin', text: TEKST, replaces: 3, sessionId: SESSION });
    expect(r.json).toMatchObject({ stan: 'OK', firma: 'pilot', tekst: MASKED, regula: { id: 3, n: 2 }, propozycja: { id: 20, stan: 'przyjeta' } });
    expect(cdc.log.filter((x) => x.method === 'POST')).toHaveLength(1);
  });

  it('CDC odpowiada samą propozycją: tekst z niej', async () => {
    trasy[`POST ${ORG}/work-rule-proposals`] = () => ({ status: 201, body: proposal({ id: 21, level: 'firma', source: 'admin', text: MASKED, status: 'przyjeta', sourceNote: undefined }) });
    expect((await cli(['nauka', 'zasada-firmy', TEKST])).json).toMatchObject({ stan: 'OK', tekst: MASKED });
  });

  it('nie-admin: jasna odmowa, nic nie zapisano', async () => {
    trasy[`POST ${ORG}/work-rule-proposals`] = () => ({ status: 403, body: { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' } });
    const r = await cli(['nauka', 'zasada-firmy', TEKST]);
    expect(r.json.stan).toBe('TYLKO_ADMIN');
    expect(r.json.komunikat).toMatch(/^Zasadę firmy wpisuje tylko admin firmy; nic nie zapisano/);
  });

  it('złe argumenty: ZLE_PARAMETRY bez sieci', async () => {
    for (const a of [[], ['a', 'b'], ['dwie\nlinie'], ['  '], [TEKST, '--zastepuje', 'x'], [TEKST, '--firma']]) {
      expect((await cli(['nauka', 'zasada-firmy', ...a])).json.stan, JSON.stringify(a)).toBe('ZLE_PARAMETRY');
    }
    expect(cdc.log).toHaveLength(0);
  });
});

describe('sprzątanie notatek: tylko autor (etap 2, poprawka 6)', () => {
  let mem;
  beforeEach(() => {
    mem = join(firma, '.claude', 'memory');
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, 'MEMORY.md'), ['a', 'b', 'c', 'd', 'e'].map((x) => `- [${x}](${x}.md) — x\n`).join(''));
    for (const x of ['a', 'b', 'c', 'd', 'e']) writeFileSync(join(mem, `${x}.md`), 'treść');
  });
  const note = (x) => ({ file: `${x}.md`, text: 't' });

  it('admin decyduje o cudzej propozycji: jego notatka o tej samej nazwie zostaje', async () => {
    const cudza = proposal({ id: 30, sub: 'sub-malwina', level: 'firma', sourceNote: note('a') });
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [cudza] });
    trasy[`POST ${ORG}/work-rule-proposals/30/accept`] = () => ({ status: 200, body: { proposal: { ...cudza, status: 'przyjeta', decidedBy: 'sub-ja' }, rule: rule({ id: 4, scope: 'firma' }) } });
    const r = await cli(['nauka', 'przyjmij', '30']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'OK' });
    expect(r.json.wyniki[0].pamiec).toBeUndefined();
    expect(existsSync(join(mem, 'a.md'))).toBe(true);
  });

  it('sprzataj usuwa notatki własnych propozycji, o których zdecydował ktoś inny; resztę zostawia', async () => {
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [
      proposal({ id: 1, status: 'przyjeta', decidedBy: 'sub-admin', sourceNote: note('a') }), // own, decided by the admin: goes
      proposal({ id: 2, status: 'odrzucona', decidedBy: 'sub-admin', sourceNote: note('b') }), // own, rejected by the admin: goes
      proposal({ id: 3, status: 'przyjeta', decidedBy: 'sub-ja', sourceNote: note('c') }), // own, decided by me: not this cleanup
      proposal({ id: 4, sub: 'sub-malwina', status: 'przyjeta', decidedBy: 'sub-ja', sourceNote: note('d') }), // someone else's
      proposal({ id: 5, status: 'odrzucona', decidedBy: 'sub-admin', sourceNote: note('e') }),
      proposal({ id: 6, status: 'nowa', sourceNote: note('e') }), // the same note still waits
    ] });
    const r = await cli(['nauka', 'sprzataj']);
    expect(r.json).toEqual({ stan: 'OK', firma: 'pilot', pamiec: [
      { plik: 'a.md', usunieto: true, linia: true }, { plik: 'b.md', usunieto: true, linia: true }, { plik: 'e.md', zostaje: [6] },
    ] });
    for (const [x, there] of [['a', false], ['b', false], ['c', true], ['d', true], ['e', true]]) expect(existsSync(join(mem, `${x}.md`)), x).toBe(there);
    expect(readFileSync(join(mem, 'MEMORY.md'), 'utf8')).toBe(['c', 'd', 'e'].map((x) => `- [${x}](${x}.md) — x\n`).join(''));
    // the next summary does not report the same notes again
    expect((await cli(['nauka', 'sprzataj'])).json.pamiec).toEqual([{ plik: 'e.md', zostaje: [6] }]);
    expect(cdc.log.every((x) => x.method === 'GET')).toBe(true);
  });
});

describe('skill firmy: przyjęcie u admina i cofnięcie (etap 2)', () => {
  const TEXT = 'Przed wysłaniem faktury sprawdź NIP na białej liście.';
  const firmProposal = (over = {}) => proposal({ id: 40, sub: 'sub-malwina', level: 'skill', skill: { kind: 'skill', id: 'skl_f' }, itemScope: 'firma', text: TEXT, ...over });
  const items = [
    { kind: 'skill', id: 'skl_1', handle: 'faktury', scope: 'osoba', source: 'heartwood', n: 1 },
    { kind: 'skill', id: 'skl_f', handle: 'faktury', scope: 'firma', source: 'heartwood', n: 4, canRelease: true },
  ];
  let accepts, role, releases;
  beforeEach(() => {
    accepts = [];
    role = 'admin';
    releases = [{ n: 4, pinned: true, note: 'poprzednie' }];
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [firmProposal()] });
    trasy[`GET ${ORG}/me/items?all=1`] = () => ({ status: 200, body: items });
    trasy[`GET ${ORG}/me`] = () => ({ status: 200, body: { role } });
    trasy[`GET ${ORG}/skills/skl_f/releases`] = () => ({ status: 200, body: releases });
    trasy[`POST ${ORG}/work-rule-proposals/40/accept`] = (r) => { accepts.push(r.body); return { status: 200, body: { proposal: firmProposal({ status: 'przyjeta', decidedBy: 'sub-ja', releaseN: 5 }) } }; };
  });
  const released = (n, unchanged = false) => ({ code: 0, out: JSON.stringify({ handle: 'faktury', kind: 'skill', scope: 'firma', n, id: 'skl_f', unchanged }) + '\n' });
  const src = () => join(firma, 'claude', 'faktury', 'SKILL.md');

  it('kolejność: prawo w CDC, wyslij --release, wydaj --firma, przyjęcie z releaseN, aktualizuj', async () => {
    hw.wydaj = released(5);
    const r = await cli(['nauka', 'przyjmij', '40']);
    expect(r.json).toMatchObject({ stan: 'OK', wyniki: [{ id: 40, stan: 'OK', wydanie: 5, uchwyt: 'faktury', zakres: 'firma', aktualizacja: true }] });
    expect(hwLog().map((l) => l.args)).toEqual([
      ['status', '--json'],
      ['wyslij', src(), '--release'],
      ['status', '--json'],
      ['skille', 'wydaj', 'faktury', '--firma', '--notatka', TEXT, '--json'],
      ['skille', 'aktualizuj'],
    ]);
    expect(accepts).toEqual([{ releaseN: 5 }]);
    const order = cdc.log.map((x) => `${x.method} ${x.url}`);
    expect(order.indexOf(`GET ${ORG}/me`)).toBeLessThan(order.indexOf(`POST ${ORG}/work-rule-proposals/40/accept`));
  });

  it('nie-admin: nic nie wysłano ani nie wydano, komunikat mówi, jak cofnąć zmianę spod blokady', async () => {
    role = 'member';
    const r = await cli(['nauka', 'przyjmij', '40']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'TYLKO_ADMIN', lokalnie: 'claude/faktury/SKILL.md' });
    expect(r.json.wyniki[0].komunikat).toMatch(/heartwood zwolnij --odrzuc claude\/faktury\/SKILL\.md/);
    expect(hwLog().map((l) => l.args[0])).toEqual(['status']);
    expect(accepts).toEqual([]);
  });

  it('wysyłka „bez zmian” (kod 0, plik dalej niewysłany pod blokadą): NIE_WYSLANO, nic nie wydano', async () => {
    const st = JSON.parse(hw.status.out);
    hw.wyslij = { code: 0, out: 'Nie ma niewysłanych zmian.\n' };
    hw.statusPoWysylce = { code: 0, out: JSON.stringify({ ...st, spaces: [{ space: 'ws:claude', folder: join(firma, 'claude') }],
      unsent: [{ op: 'put', path: 'faktury/SKILL.md', space: 'ws:claude' }], editing: [{ path: 'faktury/SKILL.md', space: 'ws:claude' }] }) };
    const r = await cli(['nauka', 'przyjmij', '40']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'NIE_WYSLANO', linie: ['Nie ma niewysłanych zmian.', `Heartwood nie wysłał albo nie zwolnił: ${join('claude', 'faktury', 'SKILL.md')}.`] });
    expect(hwLog().some((l) => l.args[1] === 'wydaj')).toBe(false);
    expect(accepts).toEqual([]);
  });

  it('wysyłka odmówiona: nic nie wydano, propozycja czeka', async () => {
    hw.wyslij = { code: 1, err: 'Brak blokady z prawem zapisu na claude/faktury/SKILL.md.' };
    const r = await cli(['nauka', 'przyjmij', '40']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'NIE_WYSLANO', linie: ['Brak blokady z prawem zapisu na claude/faktury/SKILL.md.'] });
    expect(hwLog().some((l) => l.args[1] === 'wydaj')).toBe(false);
    expect(accepts).toEqual([]);
  });

  it('powtórka po nieudanym przyjęciu (N13): bez ponownej wysyłki, unchanged z notą równą tekstowi przyjmuje', async () => {
    releases = [{ n: 5, pinned: true, note: TEXT }, { n: 4, pinned: false, note: 'poprzednie' }];
    hw.wydaj = released(5, true);
    const r = await cli(['nauka', 'przyjmij', '40']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'OK', wydanie: 5 });
    expect(hwLog().some((l) => l.args[0] === 'wyslij')).toBe(false);
    expect(accepts).toEqual([{ releaseN: 5 }]);
  });

  it('autor (nie-admin) przyjmuje swoją propozycję skilla firmy: odmowa; wycofanie (odrzuć) działa i sprząta jego notatkę', async () => {
    role = 'member';
    trasy[`GET ${ORG}/work-rule-proposals`] = () => ({ status: 200, body: [firmProposal({ sub: 'sub-ja' })] });
    trasy[`POST ${ORG}/work-rule-proposals/40/reject`] = () => ({ status: 200, body: firmProposal({ sub: 'sub-ja', status: 'odrzucona', decidedBy: 'sub-ja' }) });
    const mem = join(firma, '.claude', 'memory');
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, 'nazewnictwo-plikow-faktur.md'), 'treść');
    expect((await cli(['nauka', 'przyjmij', '40'])).json.wyniki[0].stan).toBe('TYLKO_ADMIN');
    const r = await cli(['nauka', 'odrzuc', '40']);
    expect(r.json.wyniki[0]).toMatchObject({ stan: 'OK', pamiec: { plik: 'nazewnictwo-plikow-faktur.md', usunieto: true } });
  });

  it('cofnij skill --firma: przypina wydanie firmy i przywraca źródło w claude/<nazwa>/ pod blokadą, potem je wysyła', async () => {
    const R4 = '---\nname: faktury\n---\nStara treść.\n';
    const R5 = '---\nname: faktury\n---\nStara treść.\nSprawdź NIP.\n';
    const inst = join(firma, '.claude', 'skills', 'faktury', 'SKILL.md');
    mkdirSync(dirname(src()), { recursive: true });
    mkdirSync(dirname(inst), { recursive: true });
    writeFileSync(src(), R5);
    writeFileSync(inst, R5);
    // a file the same in both releases: neither locked nor sent (the client would keep its lock)
    const nota = join(firma, 'claude', 'faktury', 'notatka.md');
    writeFileSync(nota, 'bez zmian');
    writeFileSync(join(dirname(inst), 'notatka.md'), 'bez zmian');
    releases = [{ n: 5, pinned: true }, { n: 4, pinned: false }];
    let pinned;
    trasy[`POST ${ORG}/skills/skl_f/pin`] = (r) => { pinned = r.body; return { status: 200, body: {} }; };
    const lista = (n) => ({ code: 0, out: JSON.stringify({ firms: [{ org: 'pilot', items: [{ id: 'skl_f', kind: 'skill', name: 'faktury', source: 'firma', installed: n, released: n }] }] }) });
    hw.lista = [lista(5), lista(4)];
    hw.aktualizuj = { code: 0, pisz: { [inst]: R4 } };
    const r = await cli(['nauka', 'cofnij', 'skill', 'faktury', '--firma']);
    expect(r.json).toMatchObject({ stan: 'OK', n: 4, poprzednio: 5, zrodlo: { stan: 'PRZYWROCONE', sciezka: join('claude', 'faktury') } });
    expect(pinned).toEqual({ n: 4 });
    expect(readFileSync(src(), 'utf8')).toBe(R4);
    expect(hwLog().map((l) => l.args)).toEqual([
      ['status', '--json'], ['skille', '--json'], ['skille', 'aktualizuj'], ['skille', '--json'],
      ['zablokuj', src()], ['wyslij', src(), '--release'], ['status', '--json'],
    ]);
    expect(readFileSync(nota, 'utf8')).toBe('bez zmian');
  });

  it('cofnij skill --firma: Heartwood nic nie wysłał (kod 0): NIE_PRZYWROCONO z komendą do wysłania, nie sukces (przypadek z pilota)', async () => {
    const R4 = '---\nname: faktury\n---\nA\n';
    const R5 = '---\nname: faktury\n---\nB\n';
    const inst = join(firma, '.claude', 'skills', 'faktury', 'SKILL.md');
    mkdirSync(dirname(src()), { recursive: true });
    mkdirSync(dirname(inst), { recursive: true });
    writeFileSync(src(), R5);
    writeFileSync(inst, R5);
    releases = [{ n: 5, pinned: true }, { n: 4, pinned: false }];
    trasy[`POST ${ORG}/skills/skl_f/pin`] = () => ({ status: 200, body: {} });
    const lista = (n) => ({ code: 0, out: JSON.stringify({ firms: [{ org: 'pilot', items: [{ id: 'skl_f', kind: 'skill', name: 'faktury', source: 'firma', installed: n }] }] }) });
    hw.lista = [lista(5), lista(4)];
    hw.aktualizuj = { code: 0, pisz: { [inst]: R4 } };
    hw.wyslij = { code: 0, out: 'Nie ma niewysłanych zmian.\n' };
    const st = JSON.parse(hw.status.out);
    hw.statusPoWysylce = { code: 0, out: JSON.stringify({ ...st, spaces: [{ space: 'ws:claude', folder: join(firma, 'claude') }],
      unsent: [{ op: 'put', path: 'faktury/SKILL.md', space: 'ws:claude' }], editing: [{ path: 'faktury/SKILL.md', space: 'ws:claude' }] }) };
    const r = await cli(['nauka', 'cofnij', 'skill', 'faktury', '--firma']);
    expect(r.json.zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO' });
    expect(r.json.zrodlo.komunikat).toMatch(/nie wysłano: Nie ma niewysłanych zmian\. Heartwood nie wysłał albo nie zwolnił: claude\/faktury\/SKILL\.md\. Wyślij je: heartwood wyslij claude\/faktury --release\./);
  });

  it('cofnij skill --firma: blokadę trzyma ktoś inny, źródło bez zmian', async () => {
    const R4 = '---\nname: faktury\n---\nA\n';
    const R5 = '---\nname: faktury\n---\nB\n';
    const inst = join(firma, '.claude', 'skills', 'faktury', 'SKILL.md');
    mkdirSync(dirname(src()), { recursive: true });
    mkdirSync(dirname(inst), { recursive: true });
    writeFileSync(src(), R5);
    writeFileSync(inst, R5);
    releases = [{ n: 5, pinned: true }, { n: 4, pinned: false }];
    trasy[`POST ${ORG}/skills/skl_f/pin`] = () => ({ status: 200, body: {} });
    const lista = (n) => ({ code: 0, out: JSON.stringify({ firms: [{ org: 'pilot', items: [{ id: 'skl_f', kind: 'skill', name: 'faktury', source: 'firma', installed: n }] }] }) });
    hw.lista = [lista(5), lista(4)];
    hw.aktualizuj = { code: 0, pisz: { [inst]: R4 } };
    hw.zablokuj = { code: 1, err: 'Plik zablokowała Malwina.' };
    const r = await cli(['nauka', 'cofnij', 'skill', 'faktury', '--firma']);
    expect(r.json.zrodlo).toMatchObject({ stan: 'NIE_PRZYWROCONO' });
    expect(r.json.zrodlo.komunikat).toMatch(/Plik zablokowała Malwina\./);
    expect(readFileSync(src(), 'utf8')).toBe(R5);
    expect(hwLog().some((l) => l.args[0] === 'wyslij')).toBe(false);
  });

  it('cofnij --firma: tylko skill; nie-admin dostaje odmowę CDC', async () => {
    for (const a of [['agent', 'x', '--firma'], ['regula', '3', '--firma']]) {
      expect((await cli(['nauka', 'cofnij', ...a])).json.stan, a.join(' ')).toBe('ZLE_PARAMETRY');
    }
    trasy[`POST ${ORG}/skills/skl_f/pin`] = () => ({ status: 403, body: { code: 'FORBIDDEN', reason: 'ADMIN_ONLY' } });
    releases = [{ n: 5, pinned: true }, { n: 4, pinned: false }];
    hw.lista = [{ code: 1, err: 'x' }];
    expect((await cli(['nauka', 'cofnij', 'skill', 'faktury', '--firma'])).json.stan).toBe('TYLKO_ADMIN');
  });
});

describe('hook SessionStart zasady.mjs', () => {
  /** Runs the hook with the CLI of `root` and the hook input. */
  const hook = (root, input, env = {}) => new Promise((ok) => {
    const start = Date.now();
    const p = spawn(process.execPath, [HOOK], { env: { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: root, ...env } });
    let out = '', err = '';
    p.stdout.on('data', (c) => (out += c));
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => ok({ out, err, code, ms: Date.now() - start }));
    p.stdin.end(JSON.stringify(input));
  });

  it('tekst: najpierw zasady firmy, potem reguły osoby, na końcu zdanie o podsumowaniu', () => {
    const out = text({ stan: 'OK', firma: 'pilot', reguly: me({ firma: [rule({ id: 1, scope: 'firma', text: 'Zasada\nfirmy' })], osoba: [rule({ skill: { kind: 'skill', id: 's', handle: 'sprawdz-fakture' } })] }) });
    expect(out).toBe('Zasady firmy pilot (ustala admin firmy; mają pierwszeństwo):\n- [1] Zasada firmy\n\n'
      + 'Reguły tej osoby (przyjęte przez nią komendą; przy skillu podana jego nazwa):\n- [7] Pisma zaczynaj od „Dzień dobry”. (skill: sprawdz-fakture)\n\n'
      + `${REMINDER}\n`);
    expect(text({ stan: 'OK', firma: 'pilot', reguly: me({ osoba: [] }) })).toBe(`${REMINDER}\n`);
    expect(REMINDER).toBe('Gdy notatek o pracy jest dużo, zaproponuj osobie /cognifly:naucz-podsumuj.');
  });

  it('tekst: poza folderem nic; bez odpowiedzi CDC linia „reguły niedostępne”; za długi przycięty', () => {
    expect(text({ stan: 'POZA_FOLDEREM_FIRMY' })).toBe('');
    expect(text({ stan: 'HEARTWOOD_NIEDOSTEPNY', powod: 'BRAK' })).toBe('');
    for (const j of [null, { stan: 'BLAD_SIECI' }, { stan: 'HEARTWOOD_NIEDOSTEPNY', powod: 'CZAS', komunikat: 'Heartwood nie odpowiedział w czasie, spróbuj ponownie.' }, { stan: 'CDC_NIEDOSTEPNE', komunikat: 'CDC nie odpowiada.' }, { stan: 'OK', reguly: {} }]) {
      expect(text(j)).toMatch(/^CogniFly: reguły niedostępne \(.+\)\. Sesja działa bez reguł firmy i osoby\.\nGdy notatek/);
    }
    const many = Array.from({ length: 200 }, (_, i) => rule({ id: i + 1, text: 'x'.repeat(100) }));
    const long = text({ stan: 'OK', firma: 'pilot', reguly: me({ osoba: many }) });
    expect(long.length).toBeLessThanOrEqual(MAX_CHARS);
    expect(long).toMatch(/\[ucięto: reszta reguł w \/cognifly:naucz\]\nGdy notatek[^\n]*\n$/);
  });

  it('prawdziwe CLI, CDC nie odpowiada w czasie: „reguły niedostępne” w limicie hooka, kod 0, bez stderr; bez kopii w katalogu CLI', async () => {
    writeFileSync(join(tmp, 'hw.json'), JSON.stringify(hw));
    trasy[`GET ${ORG}/me/work-rules`] = () => ({ status: 200, body: me(), delay: 8000 });
    const env = {
      COGNIFLY_KATALOG: kat, COGNIFLY_KONFIGURACJA: konf, COGNIFLY_ADRES_TOZSAMOSCI: api.url, COGNIFLY_COGNITO_ENDPOINT: 'http://127.0.0.1:9',
      COGNIFLY_ADRES_CDC: cdc.host, NODE_EXTRA_CA_CERTS: cert.certPath, COGNIFLY_HEARTWOOD: join(tmp, 'heartwood'), FAKE_HW: join(tmp, 'hw.json'),
    };
    const r = await hook(built.root, { cwd: firma, hook_event_name: 'SessionStart' }, env);
    expect(r.out).toMatch(/^CogniFly: reguły niedostępne/);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.ms).toBeLessThan(6500);
    expect(hwLog()[0].cwd).toContain('firma'); // the CLI ran in the session folder from the hook input
    // the same with CDC answering after a cold start (~2-3 s): the rules; nothing is stored next to the session
    trasy[`GET ${ORG}/me/work-rules`] = () => ({ status: 200, body: me(), delay: 3000 });
    const ok = await hook(built.root, { cwd: firma }, env);
    expect(ok.out).toContain('Reguły tej osoby');
    expect(ok.out).toContain('- [7] Pisma zaczynaj od „Dzień dobry”.');
    expect(readFileSync(join(kat, 'sesja.json'), 'utf8')).toContain('ACC');
    expect(existsSync(join(kat, 'nauka'))).toBe(false);
  }, 25_000);

  it('poza folderem firmy hook milczy; zawieszone CLI nie przekracza limitu', async () => {
    const root = join(tmp, 'wt'); mkdirSync(join(root, 'cli', 'dist'), { recursive: true });
    writeFileSync(join(root, 'cli', 'dist', 'cognifly.mjs'), 'process.stdout.write(JSON.stringify({stan:"POZA_FOLDEREM_FIRMY"}));');
    expect(await hook(root, { cwd: tmp })).toMatchObject({ out: '', err: '', code: 0 });
    writeFileSync(join(root, 'cli', 'dist', 'cognifly.mjs'), 'setTimeout(() => {}, 10000);');
    const r = await hook(root, { cwd: tmp });
    expect(r.out).toMatch(/^CogniFly: reguły niedostępne \(brak odpowiedzi\)/);
    expect(r.ms).toBeLessThan(6500);
  }, 15_000);
});
