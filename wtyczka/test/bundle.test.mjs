// The installed plugin has no node_modules: the MCP server and the CLI
// run from committed esbuild bundles, which must match the sources.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_OUTPUT, HOOK_OUTPUT, PLIK_WYJSCIOWY, buildCli, buildHook, zbuduj } from '../mcp/zbuduj.mjs';
import { moduleSpecifiers } from './helpers/fakes.mjs';

let tmp;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'cog-bundle-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('pakiety esbuild', () => {
  it('bundle_is_up_to_date (MCP, CLI and autosave hook rebuilt to a temp path equal the committed files)', async () => {
    const mcp = await zbuduj(join(tmp, 'zadania.mjs'));
    const cli = await buildCli(join(tmp, 'cognifly.mjs'));
    const hook = await buildHook(join(tmp, 'autozapis.mjs'));
    const hint = 'Pakiet nieaktualny: npm run build -w wtyczka';
    expect(readFileSync(mcp, 'utf8') === readFileSync(PLIK_WYJSCIOWY, 'utf8'), hint).toBe(true);
    expect(readFileSync(cli, 'utf8') === readFileSync(CLI_OUTPUT, 'utf8'), hint).toBe(true);
    expect(readFileSync(hook, 'utf8') === readFileSync(HOOK_OUTPUT, 'utf8'), hint).toBe(true);
  }, 30_000);

  it('CLI bundle loads only Node built-ins and carries the shared CDC client', () => {
    const code = readFileSync(CLI_OUTPUT, 'utf8');
    const wbudowany = (s) => s.startsWith('node:') || builtinModules.includes(s);
    expect(moduleSpecifiers(code).filter((s) => !wbudowany(s))).toEqual([]);
    expect(code).toContain('function cdcClient(');
    expect(code).toContain('function summaryLine(');
  });

  it('autosave hook bundle loads only Node built-ins and carries the hook logic', () => {
    const code = readFileSync(HOOK_OUTPUT, 'utf8');
    const wbudowany = (s) => s.startsWith('node:') || builtinModules.includes(s);
    expect(moduleSpecifiers(code).filter((s) => !wbudowany(s))).toEqual([]);
    expect(code).toContain('function runAutosave(');
    expect(code).toContain('function redactSecrets(');
  });
});
