// Bundles the CLI and the autosave hook into one file
// each: the installed plugin has no node_modules. Run: `npm run build -w wtyczka`.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

/** Plugin directory; paths in the bundle are relative to it. */
const WTYCZKA = fileURLToPath(new URL('.', import.meta.url));

/** Default CLI output, called by the hooks and the skills. */
export const CLI_OUTPUT = fileURLToPath(new URL('./cli/dist/cognifly.mjs', import.meta.url));

/** Default autosave hook output, called by `hooks/hooks.json`. */
export const HOOK_OUTPUT = fileURLToPath(new URL('./hooks/dist/autozapis.mjs', import.meta.url));

/**
 * Bundles one entry point with all packages into one ESM file.
 *
 * Call: `await bundle('cli/cognifly.mjs', '/tmp/x.mjs')`.
 * Expects: esbuild and the dependencies (incl. `@cognifly/wspolne`)
 * installed; the entry path relative to the plugin root.
 * Output: the written file; only `node:` built-ins stay external.
 */
async function bundle(entry, file) {
  await build({
    absWorkingDir: WTYCZKA,
    entryPoints: [entry],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    legalComments: 'none',
    logLevel: 'error',
    banner: { js: `// Generated from ${entry} by \`npm run build -w wtyczka\`. Do not edit.` },
  });
  return file;
}

/**
 * Builds the CLI `cli/cognifly.mjs` into one file.
 *
 * Call: `await buildCli()` or `await buildCli('/tmp/w/cli/dist/c.mjs')`.
 * Output: the written file; like the source it must sit two levels
 * below the plugin root (`cli/dist/`) to find `konfiguracja.json`.
 */
export function buildCli(file = CLI_OUTPUT) {
  return bundle('cli/cognifly.mjs', file);
}

/**
 * Builds the autosave hook `hooks/autozapis.mjs` into one file.
 *
 * Call: `await buildHook()` or `await buildHook('/tmp/w/hooks/dist/a.mjs')`.
 * Output: the written file; like the source it must sit two levels
 * below the plugin root (`hooks/dist/`) to find `konfiguracja.json`.
 */
export function buildHook(file = HOOK_OUTPUT) {
  return bundle('hooks/autozapis.mjs', file);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildCli();
  await buildHook();
}
