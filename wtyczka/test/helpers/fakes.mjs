// Test fakes: HTTP(S) servers that log requests, a throwaway TLS
// certificate for a fake CDC on 127.0.0.1, and a fresh CLI bundle.
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCli, buildHook } from '../../mcp/zbuduj.mjs';

/**
 * Creates a self-signed certificate for 127.0.0.1 with openssl.
 *
 * Call: `makeCert(dir)`.
 * Expects: an existing directory; `openssl` on PATH.
 * Output: `{key, cert, certPath}`; pass `certPath` as
 * `NODE_EXTRA_CA_CERTS` to a child process that must trust it.
 */
export function makeCert(dir) {
  const keyPath = join(dir, 'cdc-key.pem'), certPath = join(dir, 'cdc-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
  { stdio: 'ignore' });
  return { key: readFileSync(keyPath), cert: readFileSync(certPath), certPath };
}

/**
 * Starts a fake server answering with `handler(request)`.
 *
 * Call: `await fakeServer((r) => ({ status, body, delay }), tls?)`.
 * Expects: a handler returning `{status, body}` (undefined → 404);
 * `tls` = `{key, cert}` for HTTPS.
 * Output: `{s, log, url, host}`; `log` collects `{method, url,
 * headers, body}` of every request.
 */
export function fakeServer(handler, tls) {
  const log = [];
  const onRequest = (req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      let body;
      try { body = b ? JSON.parse(b) : undefined; } catch { body = b; }
      const entry = { method: req.method, url: req.url, headers: req.headers, body };
      log.push(entry);
      const r = handler(entry) ?? { status: 404, body: {} };
      setTimeout(() => {
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(r.status === 204 ? undefined : r.raw ?? JSON.stringify(r.body));
      }, r.delay ?? 0);
    });
  };
  const s = tls ? createHttps(tls, onRequest) : createHttp(onRequest);
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => {
    const host = `127.0.0.1:${s.address().port}`;
    ok({ s, log, host, url: `${tls ? 'https' : 'http'}://${host}` });
  }));
}

/**
 * Builds the current CLI and autosave hook sources into a plugin-like
 * folder.
 *
 * Call: `await freshCli(tmpRoot)`.
 * Expects: a temporary directory.
 * Output: `{root, cli, hook}`: the folder (as `CLAUDE_PLUGIN_ROOT`) and
 * the paths of `cli/dist/cognifly.mjs` and `hooks/dist/autozapis.mjs`.
 */
export async function freshCli(tmpRoot) {
  const root = join(tmpRoot, 'wtyczka');
  mkdirSync(join(root, 'cli', 'dist'), { recursive: true });
  mkdirSync(join(root, 'hooks', 'dist'), { recursive: true });
  const cli = await buildCli(join(root, 'cli', 'dist', 'cognifly.mjs'));
  const hook = await buildHook(join(root, 'hooks', 'dist', 'autozapis.mjs'));
  return { root, cli, hook };
}

/**
 * A CDC v2 task with defaults.
 *
 * Call: `task({ id: 'zad_…', state: 'wolne' })`.
 * Output: a full `Task` object as CDC returns it.
 */
export function task(over = {}) {
  return {
    id: 'zad_0123456789ab', org: 'firma1', title: 'Zadanie', description: '', state: 'w_trakcie', version: 1,
    candidates: ['sub-ja'], ownerSub: 'sub-ja', createdAt: '2026-12-01T08:00:00Z', updatedAt: '2026-12-01T08:00:00Z',
    ...over,
  };
}

/**
 * Lists module specifiers the bundle loads at run time.
 *
 * Call: `moduleSpecifiers(code)`.
 * Expects: the bundle source.
 * Output: specifiers of static/dynamic imports, re-exports and real
 * `require(...)` calls (ajv's code strings like `'require("x")'`
 * are skipped: a quote or backtick before `require`).
 */
export function moduleSpecifiers(kod) {
  const wzory = [
    /^\s*import\s[^'"]*?from\s*["']([^"']+)["']/gm,
    /^\s*import\s*["']([^"']+)["']/gm,
    /^\s*export\s[^'"]*?from\s*["']([^"']+)["']/gm,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    /(?<![\w$.'"`])require\(\s*["']([^"']+)["']\s*\)/g,
    /__require\(\s*["']([^"']+)["']\s*\)/g,
  ];
  return wzory.flatMap((w) => [...kod.matchAll(w)].map((m) => m[1]));
}
