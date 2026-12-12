import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TASK_ID_PATTERN } from '../../wspolne/src/api.ts';
import { wywolaj, NARZEDZIA } from '../mcp/narzedzia.mjs';
import { utworzSerwer } from '../mcp/zadania.mjs';
import { ID_ZADANIA } from '../cli/lib/api.mjs';
import { PLIK_WYJSCIOWY } from '../mcp/zbuduj.mjs';
import { moduleSpecifiers, task } from './helpers/fakes.mjs';

const WTYCZKA = join(dirname(fileURLToPath(import.meta.url)), '..');
const Z1 = 'zad_aaaaaaaaaaaa', Z2 = 'zad_bbbbbbbbbbbb', Z3 = 'zad_cccccccccccc';
const CDC_URL = 'https://cdc.test';

/**
 * Starts a fake HTTP API answering with `handler(request)`.
 *
 * Call: `await serwer((r) => ({ status, body }))`.
 * Output: `{ s, log, url }`; `log` collects every request.
 */
function serwer(handler) {
  const log = [];
  const s = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const wpis = { method: req.method, url: req.url, headers: req.headers, body: b ? JSON.parse(b) : undefined };
      log.push(wpis);
      const r = handler(wpis) ?? { status: 404, body: {} };
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok({ s, log, url: `http://127.0.0.1:${s.address().port}` })));
}

let tmp, kat, konf, api, cog, cdc, env, trasy, cdcTrasy, fetchFn;

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cog-mcp-'));
  kat = join(tmp, 'kat');
  konf = join(tmp, 'konf.json');
  writeFileSync(konf, JSON.stringify({ adresApi: 'http://x', region: 'eu-central-1', klientCognito: 'KLIENT1', firmaDomyslna: 'firma1' }));
  trasy = {};
  cdcTrasy = {};
  api = await serwer((r) => trasy[r.url]?.(r));
  cog = await serwer(() => ({ status: 400, body: { __type: 'NotAuthorizedException' } }));
  cdc = await serwer((r) => cdcTrasy[r.url]?.(r));
  // The CDC client only talks https to the configured host; in-process
  // tests route that host to the plain fake server instead.
  fetchFn = (url, init) => fetch(url.replace(CDC_URL, cdc.url), init);
  env = { COGNIFLY_KATALOG: kat, COGNIFLY_KONFIGURACJA: konf, COGNIFLY_ADRES_API: api.url, COGNIFLY_COGNITO_ENDPOINT: cog.url, COGNIFLY_ADRES_CDC: 'cdc.test' };
});
afterEach(() => { api.s.close(); cog.s.close(); cdc.s.close(); rmSync(tmp, { recursive: true, force: true }); });

/** Calls a tool with the CDC fake routed in. */
const wyw = (nazwa, args, e = env) => wywolaj(nazwa, args, e, { fetchFn });

/** Writes a valid session (expires in an hour). */
function zalogowany() {
  mkdirSync(kat, { recursive: true, mode: 0o700 });
  writeFileSync(join(kat, 'sesja.json'), JSON.stringify({ accessToken: 'A', refreshToken: 'R', wygasa: Date.now() + 3_600_000, klient: 'KLIENT1' }), { mode: 0o600 });
}

const tekst = (w) => w.content.map((c) => c.text).join('\n');
const dane = (w) => JSON.parse(tekst(w));

/** `/ja` of a person `sub-ja` in two companies, both in mode `cdc`. */
function ja(over = {}) {
  trasy['/ja'] = () => ({ status: 200, body: { sub: 'sub-ja', cdcUrl: CDC_URL, firmy: [{ firma: 'firma0', osoba: 'obca', tryb: 'cdc' }, { firma: 'firma1', osoba: 'ja', tryb: 'cdc' }], ...over } });
}

/** Fake CDC tasks: Z1 mine in progress, Z2 to accept by me, Z3 free. */
function skrzynka(zadania) {
  ja();
  cdcTrasy['/orgs/firma1/tasks?mine=1'] = () => ({ status: 200, body: { items: zadania ?? [
    task({ id: Z1, title: 'Raport', state: 'w_trakcie', ownerSub: 'sub-ja' }),
    task({ id: Z2, title: 'Umowa', state: 'do_akceptacji', ownerSub: 'sub-oli', acceptorSub: 'sub-ja' }),
    task({ id: Z3, title: 'Nowe', state: 'wolne', ownerSub: undefined, candidates: ['sub-ja', 'sub-oli'] }),
  ] } });
}

/** Fake `GET /zadania/{id}/pliki` answer. */
function pliki(id, { blokady = [], zmiany = [], pisze = null } = {}) {
  trasy[`/zadania/${id}/pliki`] = () => ({ status: 200, body: { zadanie: id, pisze, zamkniete: false, blokady, zmiany } });
}

describe('lista narzędzi', () => {
  it('cztery narzędzia tylko do odczytu, opisy po polsku', () => {
    expect(NARZEDZIA.map((n) => n.nazwa)).toEqual(['moje_zadania', 'pliki_zadania', 'zadania_dla_pliku', 'blokada_pliku']);
    for (const n of NARZEDZIA) {
      expect(n.opis).toMatch(/[ąćęłńóśźż]|zadani/i);
      expect(n.tylkoOdczyt).toBe(true);
    }
  });

  it('identyfikator zadania jak TASK_ID_PATTERN', () => {
    for (const id of [Z1, 'zad_' + 'a'.repeat(24), 'zad_AAAAAAAAAAAA', 'zad_aaa', 'zad_' + 'a'.repeat(13), '', 'x']) {
      expect(ID_ZADANIA.test(id)).toBe(TASK_ID_PATTERN.test(id));
    }
  });
});

describe('brak sesji (Review Focus 3)', () => {
  it.each([
    ['moje_zadania', {}],
    ['pliki_zadania', { zadanie: Z1 }],
    ['zadania_dla_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }],
    ['blokada_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }],
  ])('%s: isError z „Zaloguj się: cognifly zaloguj”, bez wywołania API', async (nazwa, args) => {
    const w = await wyw(nazwa, args, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toBe('Zaloguj się: cognifly zaloguj');
    expect(api.log).toHaveLength(0);
  });

  it('pusty katalog sesji i odrzucone odświeżenie też kończą się prośbą o logowanie', async () => {
    mkdirSync(kat, { recursive: true, mode: 0o700 });
    writeFileSync(join(kat, 'sesja.json'), JSON.stringify({ accessToken: 'A', refreshToken: 'R', wygasa: 0, klient: 'KLIENT1' }), { mode: 0o600 });
    const w = await wyw('moje_zadania', {}, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toBe('Zaloguj się: cognifly zaloguj');
  });

  it('brak konfiguracji: czytelny błąd', async () => {
    writeFileSync(konf, JSON.stringify({}));
    const w = await wyw('moje_zadania', {}, { ...env, COGNIFLY_ADRES_API: '' });
    expect(w.isError).toBe(true);
    expect(tekst(w)).toMatch(/cognifly konfiguruj/);
  });
});

describe('moje_zadania', () => {
  it('zadania z CDC (mine=1) z moge_blokowac (właściciel w trakcie, akceptujący); nazwy pól CDC', async () => {
    zalogowany();
    skrzynka();
    const w = await wyw('moje_zadania', {}, env);
    expect(w.isError).toBeFalsy();
    expect(dane(w)).toEqual({ zadania: [
      { id: Z1, title: 'Raport', state: 'w_trakcie', ownerSub: 'sub-ja', acceptorSub: null, moge_blokowac: true },
      { id: Z2, title: 'Umowa', state: 'do_akceptacji', ownerSub: 'sub-oli', acceptorSub: 'sub-ja', moge_blokowac: true },
      { id: Z3, title: 'Nowe', state: 'wolne', ownerSub: null, acceptorSub: null, moge_blokowac: false },
    ] });
    expect(api.log.map((r) => r.url)).toEqual(['/ja']);
    expect(api.log[0].headers['x-cognifly-firma']).toBe('firma1');
    expect(cdc.log.map((r) => r.url)).toEqual(['/orgs/firma1/tasks?mine=1']);
    expect(cdc.log[0].headers.authorization).toBe('Bearer A');
  });

  it('tryb inny niż cdc: komunikat o przełączaniu, CDC nie wołane; obcy adres CDC odrzucony', async () => {
    zalogowany();
    skrzynka();
    trasy['/ja'] = () => ({ status: 200, body: { sub: 'sub-ja', cdcUrl: CDC_URL, firmy: [{ firma: 'firma1', osoba: 'ja', tryb: 'przerwa' }] } });
    const w = await wyw('moje_zadania', {}, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toMatch(/przenoszenie zadań do CDC/);
    ja({ cdcUrl: 'https://obcy.example.com' });
    const o = await wyw('moje_zadania', {}, env);
    expect(o.isError).toBe(true);
    expect(tekst(o)).toMatch(/Adres CDC/);
    expect(cdc.log).toHaveLength(0);
  });

  it('403 BRAK_LICENCJI z API i nieaktywny dostęp: tekst powodu z Tożsamości', async () => {
    zalogowany();
    skrzynka();
    trasy['/ja'] = () => ({ status: 403, body: { kod: 'BRAK_LICENCJI' } });
    trasy['/access?product=cognifly&org=firma1'] = () => ({ status: 200, body: { active: false, reason: 'NO_LICENCE' } });
    const w = await wyw('moje_zadania', {}, { ...env, COGNIFLY_ADRES_TOZSAMOSCI: api.url });
    expect(w.isError).toBe(true);
    expect(tekst(w)).toBe('Brak dostępu do CogniFly: firma nie ma licencji na CogniFly.');
  });

  it('nieznana osoba (bez sub w /ja): nikt nie może blokować', async () => {
    zalogowany();
    skrzynka();
    ja({ sub: '' });
    const w = await wyw('moje_zadania', {}, env);
    expect(dane(w).zadania.map((z) => z.moge_blokowac)).toEqual([false, false, false]);
  });

  it('CDC niezgodne (stan spoza pięciu): czytelny błąd', async () => {
    zalogowany();
    skrzynka([{ ...task({ id: Z1 }), state: 'nowe' }]);
    const w = await wyw('moje_zadania', {}, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toBe('Serwer CDC jeszcze nie na v2.');
  });
});

describe('pliki_zadania', () => {
  it('zwraca wynik GET /zadania/{id}/pliki', async () => {
    zalogowany();
    const blokady = [{ przestrzen: 'team:a', sciezka: 'Zadania/R', folder: true, kto: 'ja', kiedy: '2026-11-19T10:00:00Z' }];
    pliki(Z1, { blokady, pisze: 'ja' });
    const w = await wyw('pliki_zadania', { zadanie: Z1 }, env);
    expect(dane(w)).toEqual({ zadanie: Z1, pisze: 'ja', zamkniete: false, blokady, zmiany: [] });
  });

  it('tryb cdc: odwolania, pisze null i zamkniete false przechodzą bez zmian', async () => {
    zalogowany();
    const odwolania = [{ przestrzen: 'team:a', sciezka: 'x.txt', seq: 2, usuniete: false, kiedy: 't' }];
    trasy[`/zadania/${Z1}/pliki`] = () => ({ status: 200, body: { zadanie: Z1, pisze: null, zamkniete: false, blokady: [], zmiany: [], odwolania } });
    const w = await wyw('pliki_zadania', { zadanie: Z1 }, env);
    expect(dane(w)).toEqual({ zadanie: Z1, pisze: null, zamkniete: false, blokady: [], zmiany: [], odwolania });
    expect(cdc.log).toHaveLength(0);
  });

  it.each([[undefined], [''], ['zad_123'], ['../ja'], [42]])('zły identyfikator %s: isError, bez API', async (zadanie) => {
    zalogowany();
    const w = await wyw('pliki_zadania', { zadanie }, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toMatch(/identyfikator zadania/i);
    expect(api.log).toHaveLength(0);
  });

  it.each([
    [403, { kod: 'BRAK_DOSTEPU' }, /Brak dostępu/],
    [404, { kod: 'NIE_ZNALEZIONO' }, /Nie ma takiego zadania/],
    [503, { kod: 'PLIKI_WYLACZONE' }, /Heartwood/],
    [503, { kod: 'PLIKI_NIEDOSTEPNE' }, /chwilowo niedostępne/],
    [503, { kod: 'PLIKI_NIEDOSTEPNE', komunikat: 'Tekst serwera o plikach.' }, /^Tekst serwera o plikach\.$/],
    [500, { kod: 'X' }, /kod: X/],
  ])('HTTP %i: isError z czytelnym tekstem', async (status, body, wzor) => {
    zalogowany();
    trasy[`/zadania/${Z1}/pliki`] = () => ({ status, body });
    const w = await wyw('pliki_zadania', { zadanie: Z1 }, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toMatch(wzor);
  });
});

describe('zadanie bez pracy na plikach, firma, dostęp, odświeżanie', () => {
  it('404 BRAK_PRACY to pusty wynik, nie „Nie ma takiego zadania”; zadania_dla_pliku je pomija', async () => {
    zalogowany();
    skrzynka();
    trasy[`/zadania/${Z1}/pliki`] = () => ({ status: 404, body: { kod: 'BRAK_PRACY', komunikat: 'To zadanie nie ma jeszcze pracy na plikach.' } });
    const w = await wyw('pliki_zadania', { zadanie: Z1 }, env);
    expect(w.isError).toBeUndefined();
    expect(dane(w)).toMatchObject({ blokady: [], zmiany: [], odwolania: [], brakPracy: true });
    trasy[`/zadania/${Z2}/pliki`] = () => ({ status: 404, body: { kod: 'BRAK_PRACY' } });
    pliki(Z3);
    const d = await wyw('zadania_dla_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(d.isError).toBeUndefined();
    expect(dane(d).blokujace).toEqual([]);
  });

  it('kilka firm bez wyboru: komunikat o --firma, nie „brak dostępu”; argument firma wybiera firmę', async () => {
    zalogowany();
    writeFileSync(konf, JSON.stringify({ adresApi: 'http://x', region: 'eu-central-1', klientCognito: 'KLIENT1' }));
    skrzynka();
    const bez = await wyw('moje_zadania', {}, env);
    expect(bez.isError).toBe(true);
    expect(tekst(bez)).toMatch(/argument `firma`/);
    expect(tekst(bez)).not.toMatch(/Nie masz dostępu/);
    const z = await wyw('moje_zadania', { firma: 'firma1' }, env);
    expect(z.isError).toBeUndefined();
    expect(api.log.at(-1).headers['x-cognifly-firma']).toBe('firma1');
    const zla = await wyw('moje_zadania', { firma: '../x' }, env);
    expect(zla.isError).toBe(true);
    expect(tekst(zla)).toMatch(/identyfikator firmy/);
  });

  it('serwer MCP: każde narzędzie przyjmuje opcjonalny argument firma', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const serwerMcp = utworzSerwer(env);
    await serwerMcp.connect(a);
    const klient = new Client({ name: 't', version: '1' });
    await klient.connect(b);
    const { tools } = await klient.listTools();
    for (const t of tools) {
      expect(Object.keys(t.inputSchema.properties)).toContain('firma');
      expect(t.inputSchema.required ?? []).not.toContain('firma');
    }
    await klient.close();
  });

  it('sprawdza dostęp w Tożsamości jak CLI: nieaktywny dostęp blokuje, bez wołania /ja', async () => {
    zalogowany();
    skrzynka();
    trasy['/access?product=cognifly&org=firma1'] = () => ({ status: 200, body: { active: false, reason: 'ORG_SUSPENDED' } });
    const w = await wyw('moje_zadania', {}, { ...env, COGNIFLY_ADRES_TOZSAMOSCI: api.url });
    expect(w.isError).toBe(true);
    expect(tekst(w)).toBe('Brak dostępu do CogniFly: firma jest zawieszona.');
    expect(api.log.map((r) => r.url)).not.toContain('/ja');
  });

  it('równoległe 401: jedno odświeżenie tokenu wspólne dla wszystkich wywołań', async () => {
    zalogowany();
    skrzynka();
    let odswiezen = 0;
    cog.s.close();
    cog = await serwer(() => { odswiezen++; return { status: 200, body: { AuthenticationResult: { AccessToken: 'A2', ExpiresIn: 3600 } } }; });
    env.COGNIFLY_COGNITO_ENDPOINT = cog.url;
    for (const id of [Z1, Z2, Z3]) {
      trasy[`/zadania/${id}/pliki`] = (r) => (r.headers.authorization === 'Bearer A2'
        ? { status: 200, body: { zadanie: id, pisze: null, zamkniete: false, blokady: [], zmiany: [] } } : { status: 401, body: {} });
    }
    const w = await wyw('zadania_dla_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(w.isError).toBeUndefined();
    expect(odswiezen).toBe(1);
  });
});

describe('zadania_dla_pliku', () => {
  it('blokujące (także blokadą folderu) i zmieniające; dołączyć nie można do zablokowanego', async () => {
    zalogowany();
    skrzynka();
    pliki(Z1, { blokady: [{ przestrzen: 'team:a', sciezka: 'Zadania/R', folder: true, kto: 'ja', kiedy: 't' }] });
    pliki(Z2, { zmiany: [{ przestrzen: 'team:a', sciezka: 'Zadania/R/x.txt', seq: 3, rodzaj: 'put', autor: 'ola', kiedy: 't' }] });
    pliki(Z3, { blokady: [{ przestrzen: 'team:b', sciezka: 'Zadania/R/x.txt', folder: false, kto: 'ola', kiedy: 't' }] });
    const w = await wyw('zadania_dla_pliku', { przestrzen: 'team:a', sciezka: '/Zadania/R/x.txt' }, env);
    expect(dane(w)).toEqual({
      blokujace: [{ id: Z1, title: 'Raport', state: 'w_trakcie' }],
      zmieniajace: [{ id: Z2, title: 'Umowa', state: 'do_akceptacji' }],
      moge_dolaczyc: [],
    });
  });

  it('wolny plik: można dołączyć do zadań, które mogę blokować; pomija zadania bez dostępu', async () => {
    zalogowany();
    skrzynka();
    pliki(Z1);
    trasy[`/zadania/${Z2}/pliki`] = () => ({ status: 403, body: { kod: 'BRAK_DOSTEPU' } });
    pliki(Z3);
    const w = await wyw('zadania_dla_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(dane(w)).toEqual({ blokujace: [], zmieniajace: [], moge_dolaczyc: [{ id: Z1, title: 'Raport', state: 'w_trakcie' }] });
  });

  it('najwyżej 30 zadań; reszta policzona jako pominięte', async () => {
    zalogowany();
    const lista = Array.from({ length: 32 }, (_, i) => task({ id: `zad_${String(i).padStart(12, '0')}`, title: `Z${i}`, state: 'wolne', ownerSub: undefined }));
    skrzynka(lista);
    for (const z of lista) pliki(z.id);
    const w = await wyw('zadania_dla_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(dane(w).pominiete).toBe(2);
    expect(api.log.filter((r) => r.url.endsWith('/pliki'))).toHaveLength(30);
  });

  it('pliki wyłączone na serwerze: isError', async () => {
    zalogowany();
    skrzynka();
    for (const id of [Z1, Z2, Z3]) trasy[`/zadania/${id}/pliki`] = () => ({ status: 503, body: { kod: 'PLIKI_WYLACZONE' } });
    const w = await wyw('zadania_dla_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(w.isError).toBe(true);
    expect(tekst(w)).toMatch(/Heartwood/);
  });

  it.each([
    [{ przestrzen: '', sciezka: 'x' }],
    [{ przestrzen: 'team:a', sciezka: '' }],
    [{ przestrzen: 'team:a', sciezka: 'a/../b' }],
    [{ przestrzen: 'team:a\n', sciezka: 'x' }],
    [{ przestrzen: 'team:a' }],
  ])('złe argumenty %j: isError, bez API', async (args) => {
    zalogowany();
    const w = await wyw('zadania_dla_pliku', args, env);
    expect(w.isError).toBe(true);
    expect(api.log).toHaveLength(0);
  });
});

describe('blokada_pliku', () => {
  it('zablokowany w moim zadaniu: zadanie i kto pisze', async () => {
    zalogowany();
    skrzynka();
    pliki(Z1);
    pliki(Z2, { pisze: 'ola', blokady: [{ przestrzen: 'team:a', sciezka: 'x.txt', folder: false, kto: 'ola', kiedy: 't' }] });
    pliki(Z3);
    const w = await wyw('blokada_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(dane(w)).toEqual({ stan: 'zablokowany', zadanie: Z2, title: 'Umowa', pisze: 'ola' });
  });

  it('pisze null (zadania CDC) jest tolerowane', async () => {
    zalogowany();
    skrzynka();
    pliki(Z1, { blokady: [{ przestrzen: 'team:a', sciezka: 'x.txt', folder: false, kto: 'ja', kiedy: 't' }] });
    pliki(Z2);
    pliki(Z3);
    const w = await wyw('blokada_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(dane(w)).toEqual({ stan: 'zablokowany', zadanie: Z1, title: 'Raport', pisze: null });
  });

  it('poza moimi zadaniami: nieznane', async () => {
    zalogowany();
    skrzynka();
    for (const id of [Z1, Z2, Z3]) pliki(id);
    const w = await wyw('blokada_pliku', { przestrzen: 'team:a', sciezka: 'x.txt' }, env);
    expect(w.isError).toBeFalsy();
    expect(dane(w).stan).toBe('nieznane');
  });
});

describe('serwer MCP', () => {
  it('rejestruje narzędzia i odpowiada bez sesji błędem narzędzia', async () => {
    const serwerMcp = utworzSerwer(env);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const klient = new Client({ name: 'test', version: '0' });
    await Promise.all([serwerMcp.connect(a), klient.connect(b)]);
    const { tools } = await klient.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['blokada_pliku', 'moje_zadania', 'pliki_zadania', 'zadania_dla_pliku']);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    const w = await klient.callTool({ name: 'moje_zadania', arguments: {} });
    expect(w.isError).toBe(true);
    expect(w.content[0].text).toBe('Zaloguj się: cognifly zaloguj');
    await klient.close();
  });

  it('.mcp.json uruchamia serwer z katalogu wtyczki; wersja 0.9.0', () => {
    const mcp = JSON.parse(readFileSync(join(WTYCZKA, '.mcp.json'), 'utf8'));
    expect(mcp.mcpServers['cognifly-zadania']).toEqual({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/mcp/dist/zadania.mjs'] });
    expect(JSON.parse(readFileSync(join(WTYCZKA, '.claude-plugin', 'plugin.json'), 'utf8')).version).toBe('0.9.0');
  });
});

describe('pakiet mcp/dist/zadania.mjs (wtyczka bez node_modules)', () => {
  const wbudowany = (s) => s.startsWith('node:') || builtinModules.includes(s);

  it('istnieje i ładuje tylko moduły wbudowane Node', () => {
    expect(existsSync(PLIK_WYJSCIOWY)).toBe(true);
    const kod = readFileSync(PLIK_WYJSCIOWY, 'utf8');
    const obce = moduleSpecifiers(kod).filter((s) => !wbudowany(s));
    expect(obce).toEqual([]);
    expect(moduleSpecifiers(kod).length).toBeGreaterThan(0);
  });

  it('wykrywanie obcych importów działa', () => {
    expect(moduleSpecifiers('import { z } from "zod";\nconst a = require("ajv");\nx = \'require("ajv/y")\';'))
      .toEqual(['zod', 'ajv']);
  });

  it('działa przez stdio: wersja wtyczki i błąd bez sesji', async () => {
    const wiadomosci = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'moje_zadania', arguments: {} } },
    ];
    const odpowiedzi = await new Promise((ok, zle) => {
      const p = spawn(process.execPath, [PLIK_WYJSCIOWY], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
      let out = '';
      p.stdout.on('data', (c) => {
        out += c;
        const linie = out.split('\n').filter(Boolean);
        if (linie.length >= 2) { p.kill(); ok(linie.map((l) => JSON.parse(l))); }
      });
      p.on('error', zle);
      p.stdin.write(wiadomosci.map((m) => JSON.stringify(m)).join('\n') + '\n');
    });
    expect(odpowiedzi[0].result.serverInfo).toEqual({ name: 'cognifly-zadania', version: '0.9.0' });
    expect(odpowiedzi[1].result).toEqual({ content: [{ type: 'text', text: 'Zaloguj się: cognifly zaloguj' }], isError: true });
  }, 15_000);
});
