// Autosave: the `autozapis` CLI command, the hook (`hooks/autozapis.mjs`
// bundled as installed) and the pure helpers `redactSecrets` and
// `buildSnapshot`, run against a fake CogniFly API and a fake HTTPS CDC.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync, mkdirSync, readdirSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSnapshot, redactSecrets } from '../cli/lib/snapshot.mjs';
import { fakeServer, freshCli, makeCert } from './helpers/fakes.mjs';

const HOST_ID = 'local_0a1b2c3d-1111-2222-3333-444455556666';
const OTHER_ID = 'local_99999999-1111-2222-3333-444455556666';
const CLI_ID = '5e6f7a8b-1111-2222-3333-444455556666';
const T1 = 'zad_aaaaaaaaaaaa';
const T2 = 'zad_bbbbbbbbbbbb';
const CWD = '/work/projekt';

let CLI, HOOK, baseTmp, cert;
beforeAll(async () => {
  baseTmp = mkdtempSync(join(tmpdir(), 'cog-autozapis-'));
  ({ cli: CLI, hook: HOOK } = await freshCli(baseTmp));
  cert = makeCert(baseTmp);
}, 30_000);
afterAll(() => rmSync(baseTmp, { recursive: true, force: true }));

let tmp, kat, api, cdc, cdcHandler, transcript;
beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cog-az-'));
  kat = join(tmp, 'kat');
  mkdirSync(kat, { mode: 0o700 });
  transcript = join(tmp, 'sesja.jsonl');
  writeFileSync(join(kat, 'sesja.json'), JSON.stringify({ accessToken: 'A', idToken: 'I', refreshToken: 'R', wygasa: Date.now() + 3_600_000, klient: 'k' }), { mode: 0o600 });
  writeFileSync(join(tmp, 'konf.json'), JSON.stringify({ klientCognito: 'k', region: 'eu-central-1', firmaDomyslna: 'f' }));
  cdcHandler = (r) => (r.method === 'PUT' ? { status: 204 } : { status: 404, body: {} });
  api = await fakeServer((r) => (r.url === '/me'
    ? { status: 200, body: { sub: 'sub-ja', email: 'a@b.pl', orgs: [{ org: 'f', status: 'active', endpoints: { cdc: cdc.url } }] } }
    : { status: 404, body: {} }));
  cdc = await fakeServer((r) => cdcHandler(r), cert);
});
afterEach(() => { api.s.close(); cdc.s.close(); rmSync(tmp, { recursive: true, force: true }); });

const env = (extra = {}) => ({
  PATH: process.env.PATH, COGNIFLY_KATALOG: kat, COGNIFLY_KONFIGURACJA: join(tmp, 'konf.json'),
  COGNIFLY_ADRES_TOZSAMOSCI: api.url, COGNIFLY_ADRES_CDC: cdc.host, NODE_EXTRA_CA_CERTS: cert.certPath, ...extra,
});

/** Spawns a script, feeds stdin and collects the result. */
function run(script, args, stdin, extraEnv = {}) {
  return new Promise((ok) => {
    const start = Date.now();
    const p = spawn(process.execPath, [script, ...args], { env: env(extraEnv) });
    let out = '', err = '';
    p.stdout.on('data', (c) => (out += c));
    p.stderr.on('data', (c) => (err += c));
    p.stdin.on('error', () => {});
    p.stdin.end(stdin);
    p.on('close', (code) => {
      let json; try { json = JSON.parse(out); } catch {}
      ok({ out, err, code, json, ms: Date.now() - start });
    });
  });
}
const cli = (args, extraEnv) => run(CLI, args, undefined, extraEnv);
const hook = (input, extraEnv) => run(HOOK, [], typeof input === 'string' ? input : JSON.stringify(input), extraEnv);
const hookInput = (over = {}) => ({ session_id: HOST_ID, transcript_path: transcript, hook_event_name: 'Stop', cwd: CWD, ...over });

// --- fixtures -----------------------------------------------------------
const settingsFile = () => join(kat, 'ustawienia.json');
const threadsFile = () => join(kat, 'watki.json');
const stateFile = (id = HOST_ID) => join(kat, 'autozapis', `${id}.json`);
const turnOn = (value = true) => writeFileSync(settingsFile(), JSON.stringify({ autozapis: value }), { mode: 0o600 });
const bind = (map = { f: { [T1]: { sesja: HOST_ID, czas: '2026-12-01T10:00:00.000Z' } } }) => writeFileSync(threadsFile(), JSON.stringify(map), { mode: 0o600 });
const readState = (id = HOST_ID) => JSON.parse(readFileSync(stateFile(id), 'utf8'));
const writeState = (state, id = HOST_ID) => { mkdirSync(join(kat, 'autozapis'), { recursive: true, mode: 0o700 }); writeFileSync(stateFile(id), JSON.stringify(state), { mode: 0o600 }); };
const puts = () => cdc.log.filter((x) => x.method === 'PUT');

const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const assistant = (text, id = `msg_${Math.random()}`) => ({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
const toolUse = (name, input, id = `msg_${Math.random()}`) => ({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input }] } });
const toolResult = (text) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } });
const writeTranscript = (records) => writeFileSync(transcript, records.map((r) => JSON.stringify(r)).join('\n') + '\n');

/** Everything ready for a successful save. */
function ready(records = [user('Cześć'), assistant('Dzień dobry')]) {
  turnOn(); bind(); writeTranscript(records);
}

// === CLI: autozapis wlacz|wylacz|stan|wyczysc ===========================
describe('autozapis CLI', () => {
  it('autozapis_is_off_by_default_and_toggles_in_settings_file', async () => {
    const bezKonfiguracji = { COGNIFLY_ADRES_TOZSAMOSCI: '', COGNIFLY_KONFIGURACJA: join(tmp, 'brak.json') };
    expect((await cli(['autozapis', 'stan'], bezKonfiguracji)).json).toEqual({ stan: 'OK', wlaczony: false });
    expect(existsSync(settingsFile())).toBe(false);
    writeFileSync(settingsFile(), JSON.stringify({ inne: 1 }), { mode: 0o600 });
    expect((await cli(['autozapis', 'wlacz'], bezKonfiguracji)).json).toEqual({ stan: 'OK', wlaczony: true });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ inne: 1, autozapis: true });
    expect(statSync(settingsFile()).mode & 0o777).toBe(0o600);
    expect((await cli(['autozapis', 'stan'], bezKonfiguracji)).json.wlaczony).toBe(true);
    expect((await cli(['autozapis', 'wylacz'], bezKonfiguracji)).json).toEqual({ stan: 'OK', wlaczony: false });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ inne: 1, autozapis: false });
    // a broken file reads as off; only an exact `true` switches on
    writeFileSync(settingsFile(), '{nie json', { mode: 0o600 });
    expect((await cli(['autozapis', 'stan'], bezKonfiguracji)).json.wlaczony).toBe(false);
    writeFileSync(settingsFile(), JSON.stringify({ autozapis: 'true' }), { mode: 0o600 });
    expect((await cli(['autozapis', 'stan'], bezKonfiguracji)).json.wlaczony).toBe(false);
    expect((await cli(['autozapis', 'cos'], bezKonfiguracji)).json).toMatchObject({ stan: 'ZLE_PARAMETRY' });
    expect((await cli(['autozapis'], bezKonfiguracji)).json).toMatchObject({ stan: 'ZLE_PARAMETRY' });
  });

  it('autozapis_stan_prints_last_success_and_error', async () => {
    turnOn();
    expect((await cli(['autozapis', 'stan'])).json).toEqual({ stan: 'OK', wlaczony: true });
    writeState({ proba: '2026-12-01T10:05:00.000Z', ostatniSukces: '2026-12-01T10:00:00.000Z' }, HOST_ID);
    writeState({ proba: '2026-12-01T11:00:00.000Z', ostatniSukces: '2026-12-01T09:00:00.000Z', ostatniBlad: 'BRAK_MAGAZYNU' }, OTHER_ID);
    const r = (await cli(['autozapis', 'stan'])).json;
    expect(r).toEqual({ stan: 'OK', wlaczony: true, ostatniSukces: '2026-12-01T10:00:00.000Z', ostatniBlad: 'BRAK_MAGAZYNU' });
    // the error belongs to the newest attempt: a newer success hides an older error
    writeState({ proba: '2026-12-01T12:00:00.000Z', ostatniSukces: '2026-12-01T12:00:00.000Z' }, HOST_ID);
    const r2 = (await cli(['autozapis', 'stan'])).json;
    expect(r2.ostatniSukces).toBe('2026-12-01T12:00:00.000Z');
    expect(r2.ostatniBlad).toBeUndefined();
  });

  it('autozapis_wyczysc_deletes_all_snapshots', async () => {
    cdcHandler = (r) => {
      if (r.method === 'GET' && r.url === '/orgs/f/me/context') {
        return { status: 200, body: { items: [
          { zadanie: T1, slot: 'snapshot', zapisano: 't', maszyna: 'm' },
          { zadanie: T1, slot: 'package', zapisano: 't', maszyna: 'm' },
          { zadanie: T2, slot: 'snapshot', zapisano: 't', maszyna: 'm' },
        ] } };
      }
      return r.method === 'DELETE' ? { status: 204 } : { status: 404, body: {} };
    };
    const r = await cli(['autozapis', 'wyczysc']);
    expect(r.json).toEqual({ stan: 'OK', usunieto: 2 });
    expect(cdc.log.filter((x) => x.method === 'DELETE').map((x) => x.url).sort())
      .toEqual([`/orgs/f/me/context/${T1}/snapshot`, `/orgs/f/me/context/${T2}/snapshot`]);
    // nothing stored (or CDC without the store): zero, no error
    cdcHandler = () => ({ status: 404, body: {} });
    expect((await cli(['autozapis', 'wyczysc'])).json).toEqual({ stan: 'OK', usunieto: 0 });
  });

  it('settings_and_state_files_refuse_symlinks', async () => {
    const cel = join(tmp, 'cel.json');
    writeFileSync(cel, JSON.stringify({ autozapis: true }));
    symlinkSync(cel, settingsFile());
    expect((await cli(['autozapis', 'wlacz'])).json.stan).toBe('ODMOWA');
    expect((await cli(['autozapis', 'stan'])).json.stan).toBe('ODMOWA');
    expect(JSON.parse(readFileSync(cel, 'utf8'))).toEqual({ autozapis: true });
    // the hook sees a symlinked settings file as "do nothing"
    bind(); writeTranscript([user('a'), assistant('b')]);
    expect(await hook(hookInput())).toMatchObject({ out: '', err: '', code: 0 });
    expect(puts()).toHaveLength(0);
    rmSync(settingsFile());
    // symlinked state file: nothing is written through it, nothing is sent
    turnOn();
    const stan = join(tmp, 'stan-cel.json');
    writeFileSync(stan, '{}');
    mkdirSync(join(kat, 'autozapis'), { mode: 0o700 });
    symlinkSync(stan, stateFile());
    expect(await hook(hookInput())).toMatchObject({ out: '', err: '', code: 0 });
    expect(readFileSync(stan, 'utf8')).toBe('{}');
    expect(puts()).toHaveLength(0);
    rmSync(stateFile());
    // symlinked state directory
    rmSync(join(kat, 'autozapis'), { recursive: true });
    const dirCel = join(tmp, 'katalog-cel'); mkdirSync(dirCel);
    symlinkSync(dirCel, join(kat, 'autozapis'));
    expect(await hook(hookInput())).toMatchObject({ out: '', err: '', code: 0 });
    expect(readdirSync(dirCel)).toEqual([]);
    expect(puts()).toHaveLength(0);
    expect((await cli(['autozapis', 'stan'])).json.stan).toBe('ODMOWA');
  });
});

// === pure helpers =======================================================
describe('redactSecrets', () => {
  it('hook_masks_aws_key_bearer_private_key_jwt_and_password_assignments', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA7\nabcdef\n-----END RSA PRIVATE KEY-----';
    const src = [
      'klucz AKIAIOSFODNN7EXAMPLE tutaj', 'Authorization: Bearer abc123.def-456_xyz', pem, `jwt ${jwt} koniec`,
      'password=hunter2xyz', 'DB_PASSWORD: "tajne hasło 1"', "token = 'abcdef123456'", 'my_secret=zzz999', 'api_key: qwerty',
    ].join('\n');
    const out = redactSecrets(src);
    for (const s of ['AKIAIOSFODNN7EXAMPLE', 'abc123.def-456_xyz', 'MIIEowIBAAKCAQEA7', 'abcdef\n', jwt, 'hunter2xyz', 'tajne hasło', 'abcdef123456', 'zzz999', 'qwerty']) {
      expect(out, s).not.toContain(s);
    }
    expect(out).toContain('[ukryte]');
    expect(out).toContain('klucz [ukryte] tutaj');
    expect(out).toContain('koniec');
    // normal text stays
    expect(redactSecrets('Zwykły tekst o kluczu głównym i tokenizacji.')).toBe('Zwykły tekst o kluczu głównym i tokenizacji.');
  });

  it('hook_masks_github_slack_stripe_tokens_url_passwords_and_json_fields', () => {
    const tokens = ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz', 'xoxb-1234567890-abcdefghijkl',
      'sk_live_51HabcdefghijKLMNOP', 'sk-ant-api03-abcdefghijklmnopqrstuvwx'];
    const out = redactSecrets(`${tokens.join(' | ')} | postgres://admin:s3cr3tPass@db.example.com:5432/x | {"password":"abc d","token": "t0k","note":"ok","api_key":"k1"}`);
    for (const s of [...tokens, 's3cr3tPass', 'abc d', 't0k', '"k1"']) expect(out, s).not.toContain(s);
    expect(out).toContain('postgres://[ukryte]@db.example.com:5432/x');
    expect(out).toContain('"note":"ok"');
    expect(() => JSON.parse(out.slice(out.indexOf('{')))).not.toThrow();
  });

  it('masks Basic credentials, cookies, PGP blocks, npm, GitLab, Google tokens and OAuth codes', () => {
    const pgp = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF9abc\n-----END PGP PRIVATE KEY BLOCK-----';
    const secrets = ['dXNlcjpwYXNzd29yZDEyMw==', 'sesja=abc123def', 'lQOYBF9abc', `npm_${'a1B2'.repeat(9)}`, 'glpat-abcdefghij0123456789',
      `AIza${'Sy-_'.repeat(8)}abc`, 'KOD-OAUTH-123'];
    const src = ['Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==', 'Cookie: sesja=abc123def; inne=1', 'Set-Cookie: sid=zzz', pgp, secrets[3], secrets[4], secrets[5],
      'https://x.example/cb?state=1&code=KOD-OAUTH-123&x=2'].join('\n');
    const out = redactSecrets(src);
    for (const s of [...secrets, 'sid=zzz', 'inne=1']) expect(out, s).not.toContain(s);
    expect(out).toContain('cb?state=1&code=[ukryte]&x=2');
    expect(redactSecrets('Basic functionality and exit code=1')).toBe('Basic functionality and exit code=1');
  });

  it('redacts a private key block that has no end marker', () => {
    expect(redactSecrets('a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\nreszta')).toBe('a\n[ukryte]');
  });
});

describe('redactSecrets runs in linear time (ReDoS)', () => {
  const SIZE = 200_000;
  /** Runs the masker and fails when it takes 200 ms or more. */
  const fast = (input) => {
    const start = performance.now();
    const out = redactSecrets(input);
    const ms = performance.now() - start;
    expect(ms, `${ms.toFixed(0)} ms for ${input.slice(0, 30)}`).toBeLessThan(200);
    return out;
  };

  it('long runs of dotted and dashed keywords', () => {
    for (const unit of ['xtokenx.', 'key', 'token-', 'password.', 'a.key-b', 'secret_', 'klucz.hasło-']) fast(unit.repeat(Math.ceil(SIZE / unit.length)));
    fast('key' + ' '.repeat(SIZE) + 'x');
    fast('key=\"'.repeat(SIZE / 5));
    fast("token='".repeat(SIZE / 7));
    expect(fast('DB_PASSWORD=hunter2 ' + 'x'.repeat(SIZE))).not.toContain('hunter2');
  });

  it('repeated key block starts, with and without end markers', () => {
    fast('-----BEGIN PRIVATE KEY-----'.repeat(SIZE / 26));
    fast('-----BEGIN PRIVATE KEY-----\n-----END PRIVATE KEY-----\n'.repeat(SIZE / 56));
    fast('-----BEGIN '.repeat(SIZE / 11) + 'KEY-----');
    fast('-----END '.repeat(SIZE / 9));
    expect(fast('a -----BEGIN PGP PRIVATE KEY BLOCK-----\n' + 'x'.repeat(SIZE))).toBe('a [ukryte]');
  });

  it('repeated url credentials, JWT, Bearer, Basic and cookie starts', () => {
    fast('://a:'.repeat(SIZE / 5));
    fast('://' + 'a'.repeat(SIZE));
    fast('://a:' + 'b:'.repeat(SIZE / 2));
    fast('eyJ'.repeat(SIZE / 3));
    fast('eyJaaaa-'.repeat(SIZE / 8));
    fast('eyJaaaa.eyJaaaa.'.repeat(SIZE / 16));
    fast('Bearer'.repeat(SIZE / 6));
    fast('Bearer' + ' '.repeat(SIZE) + 'x');
    fast('Bearer abcdefgh'.repeat(SIZE / 15));
    fast('Authorization: Basic'.repeat(SIZE / 20));
    fast('Cookie:'.repeat(SIZE / 7));
  });

  it('long base64 and token-like runs', () => {
    for (const unit of ['A'.repeat(SIZE), 'AKIA'.repeat(SIZE / 4), 'ghp_'.repeat(SIZE / 4), 'github_pat_'.repeat(SIZE / 11), 'xoxb-'.repeat(SIZE / 5), 'sk-'.repeat(SIZE / 3),
      'sk_'.repeat(SIZE / 3), 'npm_'.repeat(SIZE / 4), 'glpat-'.repeat(SIZE / 6), 'AIza'.repeat(SIZE / 4), 'QUJD'.repeat(SIZE / 4) + '=', '?code='.repeat(SIZE / 6)]) fast(unit);
  });

  it('a 200 kB message goes through buildSnapshot quickly', () => {
    const start = performance.now();
    const out = buildSnapshot(JSON.stringify(assistant('xtokenx.'.repeat(SIZE / 8))), { now: new Date(), machine: 'M', cwd: CWD });
    expect(performance.now() - start).toBeLessThan(500);
    expect(out.length).toBeLessThanOrEqual(8000);
  });
});

describe('buildSnapshot', () => {
  const NOW = new Date('2026-12-01T10:20:30.000Z');
  const jsonl = (records) => records.map((r) => JSON.stringify(r)).join('\n');

  it('snapshot_format_has_header_files_and_turns_and_drops_oldest_turns_first', () => {
    const records = [user('pierwsze pytanie'), toolUse('Edit', { file_path: `${CWD}/src/a.ts`, new_string: 'TRESC-PLIKU' }),
      toolResult('WYNIK-NARZEDZIA'), assistant('pierwsza odpowiedź'), user('drugie pytanie'), assistant('druga odpowiedź')];
    const out = buildSnapshot(jsonl(records), { now: NOW, machine: 'Komputer', cwd: CWD });
    expect(out).toBe([
      'Autozapis 2026-12-01T10:20:30.000Z Komputer', '', 'Pliki:', 'src/a.ts', '',
      'Ostatnie tury:', 'Użytkownik: pierwsze pytanie', 'Claude: pierwsza odpowiedź', 'Użytkownik: drugie pytanie', 'Claude: druga odpowiedź',
    ].join('\n'));
    // a long history: oldest turns drop first, the header and `Pliki` stay
    const many = [toolUse('Write', { file_path: `${CWD}/src/b.ts` })];
    for (let i = 0; i < 40; i++) many.push(i % 2 ? assistant(`odp ${i} ${'x'.repeat(600)}`) : user(`pyt ${i} ${'x'.repeat(600)}`));
    const big = buildSnapshot(jsonl(many), { now: NOW, machine: 'Komputer', cwd: CWD });
    expect(big.length).toBeLessThanOrEqual(8000);
    expect(big.startsWith('Autozapis 2026-12-01T10:20:30.000Z Komputer\n\nPliki:\nsrc/b.ts\n\nOstatnie tury:\n')).toBe(true);
    expect(big).toContain('Claude: odp 39 ');
    expect(big).not.toContain('pyt 0 ');
    const kept = [...big.matchAll(/(?:Użytkownik|Claude): (?:odp|pyt) (\d+) /g)].map((m) => Number(m[1]));
    expect(kept).toEqual([...kept].sort((a, b) => a - b));
    expect(kept.at(-1)).toBe(39);
    expect(kept.length).toBeLessThanOrEqual(12);
  });

  it('keeps the newest files within 1000 chars and uses relative paths', () => {
    const records = [];
    for (let i = 0; i < 80; i++) records.push(toolUse(i % 3 ? 'Edit' : 'NotebookEdit', i % 3 ? { file_path: `${CWD}/katalog/podkatalog/plik-${i}.ts` } : { notebook_path: `${CWD}/nb-${i}.ipynb` }));
    records.push(toolUse('Edit', { file_path: '/Users/ktos/inny/poza/projektem.ts' }), toolUse('Edit', { file_path: '/home/jan/dom/notatki.md' }), toolUse('Bash', { command: 'ls' }), toolUse('Read', { file_path: `${CWD}/czytany.ts` }));
    records.push(user('x'));
    const out = buildSnapshot(jsonl(records), { now: NOW, machine: 'M', cwd: CWD, home: '/home/jan' });
    const files = out.split('\nPliki:\n')[1].split('\n\nOstatnie tury:')[0];
    expect(files.length).toBeLessThanOrEqual(1000);
    // outside cwd: `~/…` under the home directory, otherwise only the file name
    expect(files).toContain('~/dom/notatki.md');
    expect(files).toContain('projektem.ts');
    expect(files).not.toMatch(/\/Users\/|\/home\/|ktos/);
    expect(files).not.toContain(CWD);
    expect(files).not.toContain('czytany.ts');
    expect(files).toContain('plik-79.ts');
    expect(files).not.toContain('plik-1.ts\n');
  });

  it('windows paths: relative to cwd, ~\\ under home, else the file name; never C:\\Users\\<name>', () => {
    const records = [
      toolUse('Edit', { file_path: 'C:\\work\\projekt\\src\\a.ts' }),
      toolUse('Edit', { file_path: 'C:\\Users\\jan\\dom\\notatki.md' }),
      toolUse('Write', { file_path: 'D:\\Users\\ktos\\inny\\projektem.ts' }),
      user('x'),
    ];
    const out = buildSnapshot(jsonl(records), { now: NOW, machine: 'M', cwd: 'C:\\work\\projekt\\', home: 'C:\\Users\\jan' });
    const files = out.split('\nPliki:\n')[1].split('\n\nOstatnie tury:')[0];
    expect(files.split('\n')).toEqual(['src\\a.ts', '~\\dom\\notatki.md', 'projektem.ts']);
    expect(files).not.toMatch(/Users|jan|ktos|C:/);
  });

  it('one message is one turn: split assistant records of one message merge, sidechains and meta are skipped', () => {
    const records = [
      { ...user('meta'), isMeta: true }, { ...assistant('z pod-agenta'), isSidechain: true },
      user('pytanie'), assistant('część 1', 'msg_1'), toolUse('Bash', { command: 'ls' }, 'msg_1'), assistant('część 2', 'msg_1'),
      { type: 'summary', summary: 'x' }, { type: 'system', content: 'y' },
    ];
    const out = buildSnapshot(jsonl(records), { now: NOW, machine: 'M', cwd: CWD });
    expect(out.split('Ostatnie tury:\n')[1]).toBe('Użytkownik: pytanie\nClaude: część 1\nczęść 2');
  });

  it('skips shell command output of the human, compact summaries and meta records', () => {
    const records = [
      user('<bash-stdout>WYJSCIE-POLECENIA</bash-stdout><bash-stderr></bash-stderr>'), user('<local-command-stdout>LOKALNE</local-command-stdout>'),
      { ...user('PODSUMOWANIE-KOMPAKTOWE'), isCompactSummary: true }, { ...user('META'), isMeta: true },
      user('prawdziwe pytanie'), assistant('odpowiedź'),
    ];
    const out = buildSnapshot(jsonl(records), { now: NOW, machine: 'M', cwd: CWD });
    expect(out.split('Ostatnie tury:\n')[1]).toBe('Użytkownik: prawdziwe pytanie\nClaude: odpowiedź');
  });

  it('a key block straddling the 20 000 cap leaves no key body (masked before the cap)', () => {
    const body = (n) => Array.from({ length: n }, (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC${String(i).padStart(4, '0')}abcdefghij`).join('\n');
    const pem = `-----BEGIN PRIVATE KEY-----\n${body(60)}\n-----END PRIVATE KEY-----`; // about 3 kB
    const junk = `-----BEGIN RSA PRIVATE KEY-----\n${body(300)}`; // unterminated, about 18 kB
    const text = `${'x'.repeat(19_000)} ${pem} ${junk} KONIEC-WIADOMOSCI`;
    expect(text.length).toBeGreaterThan(20_000);
    const out = buildSnapshot(JSON.stringify(assistant(text)), { now: NOW, machine: 'M', cwd: CWD });
    expect(out).not.toMatch(/MIIEvQIB|abcdefghij|BEGIN/);
    // key block first, then a long masked part that shrinks the message by more than the cap
    const shrinking = `${pem}\n${'-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n'.repeat(600)}${'y'.repeat(15_000)} KONIEC`;
    const out2 = buildSnapshot(JSON.stringify(assistant(shrinking)), { now: NOW, machine: 'M', cwd: CWD });
    expect(out2).not.toMatch(/MIIEvQIB|abcdefghij|BEGIN/);
    expect(out2).toContain('KONIEC');
  });

  it('uses only the last 20 000 characters of one message', () => {
    const out = buildSnapshot(JSON.stringify(user('POCZATEK ' + 'a'.repeat(30_000) + ' KONIEC')), { now: NOW, machine: 'M', cwd: CWD });
    expect(out).toContain('KONIEC');
    expect(out).not.toContain('POCZATEK');
  });

  it('ignores a broken first line (the tail starts mid-line) and bad JSON lines', () => {
    const out = buildSnapshot(`ciety-fragment","x":1}\n${JSON.stringify(user('ok'))}\nnie json\n`, { now: NOW, machine: 'M', cwd: CWD });
    expect(out.split('Ostatnie tury:\n')[1]).toBe('Użytkownik: ok');
  });
});

// === the hook ===========================================================
describe('autosave hook', () => {
  it('hook_does_nothing_when_off_or_session_not_linked_to_task', async () => {
    writeTranscript([user('a'), assistant('b')]);
    // off (default), linked
    bind();
    expect(await hook(hookInput())).toMatchObject({ out: '', err: '', code: 0 });
    // on, not linked (no file / other session / other id)
    turnOn(); rmSync(threadsFile());
    expect(await hook(hookInput())).toMatchObject({ out: '', err: '', code: 0 });
    bind({ f: { [T1]: { sesja: OTHER_ID, czas: '2026-12-01T10:00:00.000Z' } } });
    expect(await hook(hookInput())).toMatchObject({ out: '', err: '', code: 0 });
    expect(await hook(hookInput({ session_id: 'nie-id' }))).toMatchObject({ out: '', err: '', code: 0 });
    expect(await hook('')).toMatchObject({ out: '', err: '', code: 0 });
    expect(await hook('[1,2')).toMatchObject({ out: '', err: '', code: 0 });
    expect(cdc.log).toHaveLength(0);
    expect(api.log).toHaveLength(0);
    expect(existsSync(join(kat, 'autozapis'))).toBe(false);
  });

  it('hook_writes_snapshot_with_last_12_turns_and_file_names_only', async () => {
    const records = [toolUse('Edit', { file_path: `${CWD}/src/a.ts`, old_string: 'STARA-TRESC', new_string: 'NOWA-TRESC' })];
    for (let i = 1; i <= 15; i++) records.push(user(`pytanie ${i}`), assistant(`odpowiedź ${i}`));
    ready(records);
    const r = await hook(hookInput());
    expect(r).toMatchObject({ out: '', err: '', code: 0 });
    expect(puts()).toHaveLength(1);
    expect(puts()[0].url).toBe(`/orgs/f/me/context/${T1}/snapshot`);
    expect(puts()[0].headers.authorization).toBe('Bearer A');
    const { tekst, maszyna } = puts()[0].body;
    expect(maszyna).toBe(hostname().slice(0, 60));
    expect(tekst).toMatch(new RegExp(`^Autozapis \\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z ${hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60)}\\n`));
    expect(tekst).toContain('Pliki:\nsrc/a.ts\n');
    expect(tekst).not.toMatch(/STARA-TRESC|NOWA-TRESC/);
    const turns = tekst.split('Ostatnie tury:\n')[1].split('\n');
    expect(turns).toHaveLength(12);
    expect(turns[0]).toBe('Użytkownik: pytanie 10');
    expect(turns.at(-1)).toBe('Claude: odpowiedź 15');
    expect(tekst).not.toContain('pytanie 9\n');
    expect(tekst.length).toBeLessThanOrEqual(8000);
  });

  it('hook_excludes_tool_results', async () => {
    ready([user('uruchom'), toolUse('Bash', { command: 'cat tajne.txt' }), toolResult('ZAWARTOSC-PLIKU-TAJNEGO'), assistant('gotowe')]);
    await hook(hookInput());
    const { tekst } = puts()[0].body;
    expect(tekst).not.toMatch(/ZAWARTOSC-PLIKU-TAJNEGO|cat tajne/);
    expect(tekst).toContain('Użytkownik: uruchom\nClaude: gotowe');
  });

  it('hook end to end masks secrets in turns and file names', async () => {
    ready([user('użyj AKIAIOSFODNN7EXAMPLE i password=hunter2xyz'), toolUse('Write', { file_path: `${CWD}/ghp_abcdefghijklmnopqrstuvwxyz0123456789.txt` }), assistant('ok')]);
    await hook(hookInput());
    const { tekst } = puts()[0].body;
    expect(tekst).not.toMatch(/AKIAIOSFODNN7EXAMPLE|hunter2xyz|ghp_abcdefgh/);
    expect(tekst).toContain('[ukryte]');
  });

  it('hook_masks_before_truncating_so_no_partial_secret_remains', async () => {
    // a long newest turn with a secret around the 8000th character
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const pem = '-----BEGIN PRIVATE KEY-----\n' + 'MIIBVgIBADANBgkqhkiG9w0BAQEFAASC'.repeat(60) + '\n-----END PRIVATE KEY-----';
    for (const pad of [7900, 7960, 7975, 7985, 7990]) {
      const text = `${'x'.repeat(pad)} ${secret} ${pem} ${'y'.repeat(300)}`;
      const out = buildSnapshot(JSON.stringify(assistant(text)), { now: new Date(), machine: 'M', cwd: CWD });
      expect(out.length).toBeLessThanOrEqual(8000);
      expect(out, `pad ${pad}`).not.toMatch(/AKIAIOS|NDN7EX|MIIBVgIB|BEGIN PRIVATE/);
    }
    ready([user('x'.repeat(7000) + ' sk_live_51HabcdefghijKLMNOP ' + 'z'.repeat(1500)), assistant('k')]);
    await hook(hookInput());
    expect(puts()[0].body.tekst).not.toContain('sk_live');
  });

  it('hook_truncates_to_8000_chars', async () => {
    ready([user('stare ' + 'a'.repeat(20_000)), assistant('środek ' + 'b'.repeat(20_000)), user('najnowsze ' + 'c'.repeat(20_000))]);
    await hook(hookInput());
    const { tekst } = puts()[0].body;
    expect(tekst.length).toBeLessThanOrEqual(8000);
    expect(tekst.length).toBeGreaterThan(7000);
    expect(tekst).toContain('c'.repeat(100));
    expect(tekst).not.toContain('stare ');
    expect(tekst.startsWith('Autozapis ')).toBe(true);
  });

  it('hook_throttles_to_once_per_60s_per_session_except_session_end', async () => {
    ready();
    await hook(hookInput());
    expect(puts()).toHaveLength(1);
    const first = readState();
    expect(Number.isNaN(Date.parse(first.proba))).toBe(false);
    await hook(hookInput());
    await hook(hookInput({ hook_event_name: 'PreCompact' }));
    expect(puts()).toHaveLength(1);
    expect(readState().proba).toBe(first.proba);
    await hook(hookInput({ hook_event_name: 'SessionEnd' }));
    expect(puts()).toHaveLength(2);
    // after 60 s the next Stop writes again
    writeState({ ...readState(), proba: new Date(Date.now() - 61_000).toISOString() });
    await hook(hookInput());
    expect(puts()).toHaveLength(3);
    // an attempt that failed counts too
    cdcHandler = () => ({ status: 500, body: {} });
    writeState({ ...readState(), proba: new Date(Date.now() - 61_000).toISOString() });
    await hook(hookInput());
    await hook(hookInput());
    expect(puts()).toHaveLength(4);
  });

  it('hook_reads_only_tail_of_transcript_and_checks_optin_binding_throttle_first', async () => {
    // not read when off, not linked or throttled: a missing transcript causes no error record
    writeFileSync(transcript, '');
    rmSync(transcript);
    bind();
    await hook(hookInput());
    turnOn(); rmSync(threadsFile());
    await hook(hookInput());
    expect(existsSync(join(kat, 'autozapis'))).toBe(false);
    bind();
    writeState({ proba: new Date().toISOString() });
    await hook(hookInput());
    expect(readState()).toEqual({ proba: readState().proba });
    expect(cdc.log).toHaveLength(0);
    // it is read only after the checks: now the missing file is an error
    writeState({ proba: new Date(Date.now() - 120_000).toISOString() });
    await hook(hookInput());
    expect(readState().ostatniBlad).toMatch(/^[A-Z_]+/);
    expect(puts()).toHaveLength(0);
    // only the last ~200 kB are read: an early file name and turn are absent
    const records = [user('NAJWCZESNIEJSZA-TURA'), toolUse('Write', { file_path: `${CWD}/najwczesniejszy.ts` })];
    for (let i = 0; i < 700; i++) records.push(i % 2 ? assistant(`o${i} ${'w'.repeat(400)}`) : user(`p${i} ${'w'.repeat(400)}`));
    records.push(toolUse('Write', { file_path: `${CWD}/pozny.ts` }), assistant('KONIEC'));
    writeTranscript(records);
    expect(statSync(transcript).size).toBeGreaterThan(300_000);
    writeState({ proba: new Date(Date.now() - 120_000).toISOString() });
    await hook(hookInput());
    const { tekst } = puts()[0].body;
    expect(tekst).toContain('pozny.ts');
    expect(tekst).toContain('Claude: KONIEC');
    expect(tekst).not.toMatch(/najwczesniejszy|NAJWCZESNIEJSZA/);
    expect(readState().ostatniBlad).toBeUndefined();
  });

  it('hook_picks_newest_task_when_session_linked_twice', async () => {
    ready();
    bind({
      f: { [T1]: { sesja: HOST_ID, czas: '2026-12-01T10:00:00.000Z' }, [T2]: { sesja: HOST_ID, czas: '2026-12-01T11:00:00.000Z' } },
      g: { zad_cccccccccccc: { sesja: HOST_ID, czas: '2026-11-30T11:00:00.000Z' } },
    });
    await hook(hookInput());
    expect(puts().map((x) => x.url)).toEqual([`/orgs/f/me/context/${T2}/snapshot`]);
    expect(readdirSync(join(kat, 'autozapis'))).toEqual([`${HOST_ID}.json`]);
  });

  it('hook_records_last_success_and_last_error_in_its_state_file', async () => {
    ready();
    cdcHandler = () => ({ status: 404, body: {} });
    await hook(hookInput({ hook_event_name: 'SessionEnd' }));
    let st = readState();
    expect(st.ostatniBlad).toBe('BRAK_MAGAZYNU');
    expect(st.ostatniSukces).toBeUndefined();
    cdcHandler = () => ({ status: 409, body: { powod: 'ZA_DUZO' } });
    await hook(hookInput({ hook_event_name: 'SessionEnd' }));
    expect(readState().ostatniBlad).toBe('ZA_DUZO');
    cdcHandler = (r) => (r.method === 'PUT' ? { status: 204 } : { status: 404, body: {} });
    await hook(hookInput({ hook_event_name: 'SessionEnd' }));
    st = readState();
    expect(st.ostatniBlad).toBeUndefined();
    expect(Number.isNaN(Date.parse(st.ostatniSukces))).toBe(false);
    expect(st.ostatniSukces).toMatch(/Z$/);
    // an error after a success keeps the success time
    const sukces = st.ostatniSukces;
    cdcHandler = () => ({ status: 404, body: {} });
    await hook(hookInput({ hook_event_name: 'SessionEnd' }));
    expect(readState()).toMatchObject({ ostatniSukces: sukces, ostatniBlad: 'BRAK_MAGAZYNU' });
    // inactive company and CDC down are recorded, silently
    api.s.close();
    api = await fakeServer(() => ({ status: 200, body: { sub: 's', email: 'a@b.pl', orgs: [{ org: 'f', status: 'suspended', endpoints: { cdc: cdc.url } }] } }));
    const r = await hook(hookInput({ hook_event_name: 'SessionEnd' }), { COGNIFLY_ADRES_TOZSAMOSCI: api.url });
    expect(r).toMatchObject({ out: '', err: '', code: 0 });
    expect(readState().ostatniBlad).toBe('BRAK_DOSTEPU_FIRMY');
    // an error text never carries a token or snapshot text
    expect(JSON.stringify(readState())).not.toMatch(/Bearer|Dzień dobry/);
  });

  it('per_session_state_files_do_not_collide', async () => {
    ready();
    bind({ f: { [T1]: { sesja: HOST_ID, czas: '2026-12-01T10:00:00.000Z' }, [T2]: { sesja: OTHER_ID, czas: '2026-12-01T10:00:00.000Z' } } });
    cdcHandler = (r) => (r.url.includes(T2) ? { status: 404, body: {} } : { status: 204 });
    await Promise.all([hook(hookInput()), hook(hookInput({ session_id: OTHER_ID }))]);
    expect(readdirSync(join(kat, 'autozapis')).sort()).toEqual([`${HOST_ID}.json`, `${OTHER_ID}.json`]);
    expect(readState(HOST_ID).ostatniBlad).toBeUndefined();
    expect(readState(HOST_ID).ostatniSukces).toBeDefined();
    expect(readState(OTHER_ID).ostatniBlad).toBe('BRAK_MAGAZYNU');
    expect(readState(OTHER_ID).ostatniSukces).toBeUndefined();
  });

  it('throttle_state_written_atomically', async () => {
    ready();
    const runs = await Promise.all([1, 2, 3, 4].map(() => hook(hookInput({ hook_event_name: 'SessionEnd' }))));
    expect(runs.every((r) => r.code === 0 && r.out === '' && r.err === '')).toBe(true);
    const files = readdirSync(join(kat, 'autozapis'));
    expect(files).toEqual([`${HOST_ID}.json`]); // no temp leftovers
    expect(() => readState()).not.toThrow();
    expect(statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect(Object.keys(readState()).sort()).toEqual(['ostatniSukces', 'proba']);
    expect(statSync(join(kat, 'autozapis')).mode & 0o777).toBe(0o700);
  });

  it('hook_exits_zero_silently_on_error_and_after_3s', async () => {
    ready();
    cdcHandler = () => ({ status: 204, delay: 8000 });
    const slow = await hook(hookInput());
    expect(slow).toMatchObject({ out: '', err: '', code: 0 });
    expect(slow.ms).toBeLessThan(3500);
    expect(readState().ostatniBlad).toMatch(/^[A-Z_]+/);
    cdcHandler = () => ({ status: 500, body: {} });
    expect(await hook(hookInput({ hook_event_name: 'SessionEnd' }))).toMatchObject({ out: '', err: '', code: 0 });
    cdc.s.close();
    expect(await hook(hookInput({ hook_event_name: 'SessionEnd' }))).toMatchObject({ out: '', err: '', code: 0 });
    // no session or config
    rmSync(join(kat, 'sesja.json'));
    expect(await hook(hookInput({ hook_event_name: 'SessionEnd' }))).toMatchObject({ out: '', err: '', code: 0 });
    expect(readState().ostatniBlad).toBe('WYMAGA_LOGOWANIA');
    expect(await hook(hookInput(), { COGNIFLY_ADRES_TOZSAMOSCI: '', COGNIFLY_KONFIGURACJA: join(tmp, 'brak.json') })).toMatchObject({ out: '', err: '', code: 0 });
  }, 20_000);

  it('session_id_in_hook_input_equals_env_id (either one binds the session)', async () => {
    ready();
    // 1. the hook input carries the host id
    await hook(hookInput({ session_id: HOST_ID }));
    expect(puts()).toHaveLength(1);
    // 2. the input carries the CLI id, the env carries the host id (Claude Desktop)
    rmSync(join(kat, 'autozapis'), { recursive: true });
    await hook(hookInput({ session_id: CLI_ID }), { CLAUDE_CODE_HOST_SESSION_ID: HOST_ID });
    expect(puts()).toHaveLength(2);
    expect(existsSync(stateFile())).toBe(true);
    // 3. no env: the thread entry also stores the CLI id, matched against the input
    rmSync(join(kat, 'autozapis'), { recursive: true });
    bind({ f: { [T1]: { sesja: HOST_ID, cli: CLI_ID, czas: '2026-12-01T10:00:00.000Z' } } });
    await hook(hookInput({ session_id: CLI_ID }));
    expect(puts()).toHaveLength(3);
    // 4. an unrelated session binds nothing
    await hook(hookInput({ session_id: '11111111-1111-2222-3333-444455556666' }));
    expect(puts()).toHaveLength(3);
  });

  it('state files older than 90 days are pruned by stan and after a successful run (at most 50 at once)', async () => {
    turnOn();
    const old = new Date(Date.now() - 91 * 86_400_000).toISOString();
    const idOf = (i) => `local_00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
    for (let i = 0; i < 60; i++) writeState({ proba: old }, idOf(i));
    writeState({ proba: new Date().toISOString(), ostatniSukces: new Date().toISOString() }, OTHER_ID);
    writeState({ proba: 'nie czas' }, HOST_ID);
    const stan = (await cli(['autozapis', 'stan'])).json;
    expect(stan).toMatchObject({ stan: 'OK', wlaczony: true });
    expect(readdirSync(join(kat, 'autozapis')).length).toBe(60 + 2 - 50);
    await cli(['autozapis', 'stan']);
    expect(readdirSync(join(kat, 'autozapis')).sort()).toEqual([`${HOST_ID}.json`, `${OTHER_ID}.json`].sort());
    // the hook prunes after a success; a symlink is never followed
    for (let i = 0; i < 3; i++) writeState({ proba: old }, idOf(i));
    const cel = join(tmp, 'cel-stan.json'); writeFileSync(cel, JSON.stringify({ proba: old }));
    symlinkSync(cel, stateFile(idOf(9)));
    bind(); writeTranscript([user('a'), assistant('b')]);
    rmSync(stateFile(HOST_ID));
    await hook(hookInput());
    expect(puts()).toHaveLength(1);
    const left = readdirSync(join(kat, 'autozapis'));
    expect(left).toContain(`${HOST_ID}.json`);
    expect(left).toContain(`${OTHER_ID}.json`);
    expect(left).toContain(`${idOf(9)}.json`);
    expect(left.some((f) => [0, 1, 2].some((i) => f === `${idOf(i)}.json`))).toBe(false);
    expect(existsSync(cel)).toBe(true);
  });

  it('zadanie stores the CLI session id next to the host id (for the hook)', async () => {
    const { rememberThread } = await import('../cli/lib/threads.mjs');
    expect(rememberThread(kat, 'f', T1, { CLAUDE_CODE_HOST_SESSION_ID: HOST_ID, CLAUDE_CODE_SESSION_ID: CLI_ID })).toBe('ZAPISANO');
    expect(JSON.parse(readFileSync(threadsFile(), 'utf8')).f[T1]).toMatchObject({ sesja: HOST_ID, cli: CLI_ID });
    expect(rememberThread(kat, 'f', T2, { CLAUDE_CODE_HOST_SESSION_ID: HOST_ID, CLAUDE_CODE_SESSION_ID: 'zly id' })).toBe('ZAPISANO');
    expect(JSON.parse(readFileSync(threadsFile(), 'utf8')).f[T2].cli).toBeUndefined();
  });
});
