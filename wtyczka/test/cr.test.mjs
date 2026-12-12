import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { fakeServer, freshCli } from './helpers/fakes.mjs';
import { wystawZgode } from '../cli/lib/zgoda.mjs';

const SKRYPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'github', 'skrypty', 'cr.mjs');
const R = 'org/repo';
const SHA = 'a'.repeat(40);

// cr.mjs runs the bundled CLI; tests point it to the current source, bundled.
let CLI, bazaTmp;
beforeAll(async () => {
  bazaTmp = mkdtempSync(join(tmpdir(), 'cog-cr-cli-'));
  CLI = (await freshCli(bazaTmp)).cli;
}, 30_000);
afterAll(() => rmSync(bazaTmp, { recursive: true, force: true }));

let tmp, gh, dziennik, kat, envCr;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cog-cr-'));
  gh = join(tmp, 'gh.mjs');
  dziennik = join(tmp, 'gh.log');
  kat = join(tmp, 'cognifly');
  envCr = { COGNIFLY_KONFIGURACJA: join(tmp, 'brak.json') };
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// Fake gh: answers by API path, logs argv and the stdin body of POSTs.
function fakeGh(odp) {
  writeFileSync(gh, `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2);
const post = a.includes('--method') && a[a.indexOf('--method') + 1] === 'POST';
const body = post ? readFileSync(0, 'utf8') : null;
appendFileSync(${JSON.stringify(dziennik)}, JSON.stringify({ a, body }) + '\\n');
const odp = ${JSON.stringify(odp)};
const sciezka = a.find((x) => x.startsWith('repos/') || x === 'user') ?? '';
const klucz = (post ? 'POST ' : '') + sciezka;
if (!(klucz in odp)) { process.stderr.write('HTTP 404 ' + klucz); process.exit(1); }
process.stdout.write(JSON.stringify(odp[klucz]));
`, { mode: 0o755 });
}
const wywolania = () => (existsSync(dziennik) ? readFileSync(dziennik, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

function cr(...args) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, [SKRYPT, ...args], {
      env: { PATH: process.env.PATH, COGNIFLY_GH: gh, COGNIFLY_KATALOG: kat, COGNIFLY_CLI: CLI, ...envCr },
    });
    let out = '';
    p.stdout.on('data', (c) => (out += c));
    p.on('close', () => ok(out.trim() ? JSON.parse(out) : null));
  });
}

/** Sends the review the way the human's command does: consent first (as the UserPromptSubmit hook leaves it). */
function wyslij(zgoda = true) {
  if (zgoda) wystawZgode(kat);
  return cr('wyslij', '--repo', R, '--pr', '7');
}

const PATCH = '@@ -1,3 +1,4 @@\n linia1\n-stara\n+nowa\n+druga\n linia3';
const odpowiedzi = (over = {}) => ({
  [`repos/${R}/pulls/7`]: { user: { login: 'ania' }, title: 'Tytuł', base: { ref: 'main' }, head: { sha: SHA, ref: 'feat' }, mergeable_state: 'clean', state: 'open' },
  [`repos/${R}/pulls/7/files`]: [[{ filename: 'a.js', status: 'modified', patch: PATCH }]],
  [`repos/${R}/commits/${SHA}/check-runs`]: { check_runs: [{ status: 'completed', conclusion: 'success' }] },
  [`repos/${R}/commits/${SHA}/status`]: { state: 'success', total_count: 0 },
  [`repos/${R}/commits/main/check-runs`]: { check_runs: [{ status: 'completed', conclusion: 'failure' }] },
  [`repos/${R}/commits/main/status`]: { state: 'success', total_count: 0 },
  user: { login: 'michal' },
  [`POST repos/${R}/pulls/7/reviews`]: { id: 1, state: 'CHANGES_REQUESTED' },
  ...over,
});

describe('cr.mjs', () => {
  it('kontekst: PR, CI of head and target branch, numbered diff', async () => {
    fakeGh(odpowiedzi());
    const r = await cr('kontekst', '--repo', R, '--pr', '7');
    expect(r).toMatchObject({ stan: 'OK', pr: { autor: 'ania', galazDocelowa: 'main', glowa: SHA }, ci: { glowa: 'success', galazDocelowa: 'failure' } });
    expect(r.diff).toContain('R2 + nowa');
    expect(r.diff).toContain('L2 - stara');
    expect(r.diff).toContain('R1   linia1');
    expect(r.dostarczenie.stan).toBe('BRAK_KONFIGURACJI');
  });

  it('dodaj: only lines that are in the diff; numbering', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7');
    expect(await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '9', '--tresc', 'x')).toEqual({ stan: 'LINIA_POZA_DIFFEM' });
    expect(await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '2', '--strona', 'LEFT', '--tresc', 'czemu usunięte?')).toMatchObject({ stan: 'DODANO', nr: 1 });
    expect(await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '3', '--tresc', 'nazwa')).toMatchObject({ stan: 'DODANO', nr: 2 });
  });

  it('werdykt and wyslij refuse until every comment is discussed', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7');
    await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '2', '--tresc', 'jeden');
    await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '3', '--tresc', 'dwa');
    await cr('omow', '--repo', R, '--pr', '7', '--nr', '1', '--decyzja', 'zostaw');
    expect(await cr('werdykt', '--repo', R, '--pr', '7', '--zmiany', '--podsumowanie', 'Popraw')).toEqual({ stan: 'NIEOMOWIONE', nieomowione: [2] });
    expect(await wyslij()).toMatchObject({ stan: 'NIEOMOWIONE' });
    expect(wywolania().some((w) => w.a.includes('POST'))).toBe(false);
  });

  it('wyslij: one review with kept/changed comments on their lines; removed ones dropped; only once', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7');
    await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '2', '--tresc', 'jeden');
    await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '3', '--tresc', 'dwa');
    await cr('dodaj', '--repo', R, '--pr', '7', '--plik', 'a.js', '--linia', '2', '--strona', 'LEFT', '--tresc', 'trzy');
    await cr('omow', '--repo', R, '--pr', '7', '--nr', '1', '--decyzja', 'zostaw');
    await cr('omow', '--repo', R, '--pr', '7', '--nr', '2', '--decyzja', 'zmien', '--tresc', 'dwa poprawione');
    await cr('omow', '--repo', R, '--pr', '7', '--nr', '3', '--decyzja', 'usun');
    expect(await cr('werdykt', '--repo', R, '--pr', '7', '--zmiany', '--podsumowanie', 'Popraw dwie rzeczy')).toMatchObject({ stan: 'WERDYKT' });
    const r = await wyslij();
    expect(r).toMatchObject({ stan: 'WYSLANO', zdarzenie: 'REQUEST_CHANGES', komentarze: 2 });
    const post = wywolania().find((w) => w.a.includes('POST'));
    expect(JSON.parse(post.body)).toEqual({
      commit_id: SHA, event: 'REQUEST_CHANGES', body: 'Popraw dwie rzeczy',
      comments: [{ path: 'a.js', line: 2, side: 'RIGHT', body: 'jeden' }, { path: 'a.js', line: 3, side: 'RIGHT', body: 'dwa poprawione' }],
    });
    expect(await wyslij()).toEqual({ stan: 'JUZ_WYSLANO' });
  });

  it('wyslij needs the human consent: none, expired or already used means BRAK_ZGODY and nothing is posted', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7');
    await cr('werdykt', '--repo', R, '--pr', '7', '--zmiany', '--podsumowanie', 'Popraw');
    expect(await wyslij(false)).toEqual({ stan: 'BRAK_ZGODY' });
    wystawZgode(kat, Date.now() - 301_000);
    expect(await wyslij(false)).toEqual({ stan: 'BRAK_ZGODY' });
    expect(wywolania().some((w) => w.a.includes('POST'))).toBe(false);
    expect(await wyslij()).toMatchObject({ stan: 'WYSLANO' });
    expect(await wyslij(false)).toEqual({ stan: 'BRAK_ZGODY' }); // consumed: a second send needs a new command
  });

  it('wyslij refuses when a new commit arrived after kontekst; own PR falls back to COMMENT', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7');
    await cr('werdykt', '--repo', R, '--pr', '7', '--akceptuj', '--podsumowanie', 'OK');
    fakeGh(odpowiedzi({ [`repos/${R}/pulls/7`]: { user: { login: 'ania' }, base: { ref: 'main' }, head: { sha: 'b'.repeat(40) }, state: 'open' } }));
    expect(await wyslij()).toEqual({ stan: 'NOWY_COMMIT' });
    fakeGh(odpowiedzi({ user: { login: 'ania' } }));
    expect(await wyslij()).toMatchObject({ stan: 'WYSLANO', zdarzenie: 'COMMENT', wlasnyPr: true });
  });

  it('accepting: a failed watch does not close the CR task', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7', '--zadanie', 'zad_0123456789ab');
    await cr('werdykt', '--repo', R, '--pr', '7', '--akceptuj', '--podsumowanie', 'OK');
    const r = await wyslij();
    expect(r).toMatchObject({ stan: 'WYSLANO', zdarzenie: 'APPROVE' });
    expect(r.cognifly).toEqual({ dostarczenie: { stan: 'BRAK_KONFIGURACJI' }, zadanieOtwarte: true });
  });

  it('accepting: a watch refused with ZLE_ZADANIE still offers the hand-back step', async () => {
    const api = await fakeServer((r) => {
      if (r.url === '/osoby') return { status: 200, body: { osoby: [{ osoba: 'ania', github: 'ania', sub: 'sub-ani' }] } };
      if (r.method === 'POST' && r.url === '/dostarczenia') return { status: 400, body: { kod: 'ZLE_ZADANIE' } };
      return { status: 404, body: {} };
    });
    mkdirSync(kat, { recursive: true, mode: 0o700 });
    writeFileSync(join(kat, 'sesja.json'), JSON.stringify({ accessToken: 'A', refreshToken: 'R', wygasa: Date.now() + 3_600_000, klient: 'K' }), { mode: 0o600 });
    writeFileSync(join(tmp, 'konf.json'), JSON.stringify({ adresApi: api.url, klientCognito: 'K', firmaDomyslna: 'f' }));
    envCr = { COGNIFLY_KONFIGURACJA: join(tmp, 'konf.json') };
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7', '--zadanie', 'zad_0123456789ab');
    await cr('werdykt', '--repo', R, '--pr', '7', '--akceptuj', '--podsumowanie', 'OK');
    const r = await wyslij();
    api.s.close();
    expect(r.cognifly).toMatchObject({ zadanieOtwarte: true, stan: 'OK',
      nastepnyKrok: { zwolnij: { zadanie: 'zad_0123456789ab', osoba: 'ania', sub: 'sub-ani' } } });
  });

  it('werdykt needs exactly one of --akceptuj / --zmiany', async () => {
    fakeGh(odpowiedzi());
    await cr('kontekst', '--repo', R, '--pr', '7');
    expect(await cr('werdykt', '--repo', R, '--pr', '7', '--podsumowanie', 'x')).toEqual({ stan: 'ZLY_WERDYKT' });
    expect(await cr('werdykt', '--repo', R, '--pr', '7', '--akceptuj', '--zmiany', '--podsumowanie', 'x')).toEqual({ stan: 'ZLY_WERDYKT' });
  });

  describe('po wysłaniu: krok dla bramy zamiast zmiany zadania', () => {
    let api, osoby;
    beforeEach(async () => {
      osoby = [{ osoba: 'ania', github: 'Ania', sub: 'sub-ani' }, { osoba: 'ola', github: 'ola-gh', sub: 'sub-oli' }];
      api = await fakeServer((r) => {
        if (r.url === '/osoby') return { status: 200, body: { osoby } };
        if (r.method === 'POST' && r.url === '/dostarczenia') return { status: 200, body: { ocena: { ready: false } } };
        return { status: 404, body: {} };
      });
      mkdirSync(kat, { recursive: true, mode: 0o700 });
      writeFileSync(join(kat, 'sesja.json'), JSON.stringify({ accessToken: 'A', refreshToken: 'R', wygasa: Date.now() + 3_600_000, klient: 'K' }), { mode: 0o600 });
      writeFileSync(join(tmp, 'konf.json'), JSON.stringify({ adresApi: api.url, klientCognito: 'K', firmaDomyslna: 'f' }));
      envCr = { COGNIFLY_KONFIGURACJA: join(tmp, 'konf.json') };
    });
    afterEach(() => api.s.close());

    /** Runs kontekst → werdykt → wyslij for a CR task. */
    async function review(verdict) {
      fakeGh(odpowiedzi());
      await cr('kontekst', '--repo', R, '--pr', '7', '--zadanie', 'zad_0123456789ab');
      await cr('werdykt', '--repo', R, '--pr', '7', verdict, '--podsumowanie', 'OK');
      return wyslij();
    }

    it('cr_hands_back_zwolnij_step_with_sub', async () => {
      const zmiany = await review('--zmiany');
      expect(zmiany.cognifly).toEqual({ stan: 'OK', nastepnyKrok: { zwolnij: { zadanie: 'zad_0123456789ab', osoba: 'ania', sub: 'sub-ani' } } });
      expect(api.log.map((x) => `${x.method} ${x.url}`)).not.toContainEqual(expect.stringMatching(/przekaz|stan|biore/));
    });

    it('accepting: delivery watch first, then the hand-back step; no task change', async () => {
      const r = await review('--akceptuj');
      expect(r.cognifly).toEqual({
        dostarczenie: { stan: 'NASLUCH', ocena: { ready: false } }, stan: 'OK',
        nastepnyKrok: { zwolnij: { zadanie: 'zad_0123456789ab', osoba: 'ania', sub: 'sub-ani' } },
      });
      expect(api.log.map((x) => `${x.method} ${x.url}`).filter((x) => !x.startsWith('GET /dostarczenia/ocena'))).toEqual(['POST /dostarczenia', 'GET /osoby']);
    });

    it('cr_without_matching_person_returns_brak_osoby', async () => {
      osoby = [{ osoba: 'ola', github: 'ola-gh', sub: 'sub-oli' }, { osoba: 'ania', github: 'ania' }];
      expect((await review('--zmiany')).cognifly).toEqual({ stan: 'BRAK_OSOBY' });
    });

    it('cr_ambiguous_github_login_returns_brak_osoby', async () => {
      osoby = [{ osoba: 'ania', github: 'ania', sub: 'sub-ani' }, { osoba: 'ania2', github: 'ANIA', sub: 'sub-ani2' }];
      expect((await review('--zmiany')).cognifly).toEqual({ stan: 'BRAK_OSOBY' });
    });
  });
});
