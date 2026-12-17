// The source of a private skill or agent after its release was pinned
// (`nauka cofnij skill|agent`): the CLI's ports of the shared flow
// (`@cognifly/wspolne/zrodlo`, the same as the app's "Cofnij"). The
// installed copy of the pinned release goes back to
// `Prywatne/skille/<name>/` (`Prywatne/agenci/<name>.md`), only when the
// source held exactly the release installed before.
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { installedRelease, pinWithSource as shared, places as relPlaces } from '@cognifly/wspolne/zrodlo';
import { run } from './heartwood.mjs';

/** Time for `heartwood skille --json` and `heartwood skille aktualizuj`. */
const CZAS = 60_000;

/**
 * Where a private item lives.
 *
 * Call: `places(files, 'skill', 'notatki-dnia')`.
 * Output: `{installed, source, name}`: absolute paths (a folder for a
 * skill, a file for an agent) and the installed name `moj-<handle>`.
 */
export function places(files, kind, handle) {
  const p = relPlaces(kind, handle);
  return { name: p.name, installed: join(files, ...p.installed.split('/')), source: join(files, ...p.source.split('/')) };
}

/**
 * Reads the regular files of a folder (recursively) or one file.
 *
 * Call: `readTree(path)`.
 * Output: Map of relative path with `/` ('' for a single file) → Buffer;
 * empty when the path is missing. Symlinks and other entries are skipped.
 */
export function readTree(path) {
  const out = new Map();
  const walk = (p) => {
    let st;
    try { st = lstatSync(p); } catch { return; }
    if (st.isFile()) out.set(relative(path, p).split(sep).join('/'), readFileSync(p));
    else if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e));
  };
  walk(path);
  return out;
}

/**
 * Makes the source hold exactly a tree: writes its files, removes the
 * source's files that are not in it.
 *
 * Call: `writeTree(source, tree, current)`.
 */
function writeTree(source, tree, current) {
  const at = (rel) => (rel === '' ? source : join(source, ...rel.split('/')));
  for (const rel of current.keys()) if (!tree.has(rel)) rmSync(at(rel));
  for (const [rel, data] of tree) {
    mkdirSync(dirname(at(rel)), { recursive: true });
    writeFileSync(at(rel), data);
  }
}

/**
 * Pins a release of a private item, then brings its source in the
 * company folder to that release (see `@cognifly/wspolne/zrodlo`).
 *
 * Call: `await pinWithSource({files, env, kind, handle, pin})`.
 * Expects: the company folder (`folder.files`), the item and `pin()`
 * that pins in CDC and returns `{stan, n, …}`.
 * Output: what `pin()` returned; when it is `OK`, with `zrodlo`:
 * `{stan: 'PRZYWROCONE' | 'ZGODNE' | 'NIE_PRZYWROCONO', sciezka, komunikat?}`.
 */
export async function pinWithSource({ files, env, kind, handle, pin }) {
  const p = places(files, kind, handle);
  const ports = {
    installed: async () => installedRelease((await run(['skille', '--json'], { cwd: files, env, timeoutMs: CZAS })).out, kind, p.name),
    read: async () => ({ source: readTree(p.source), installed: readTree(p.installed) }),
    update: () => run(['skille', 'aktualizuj'], { cwd: files, env, timeoutMs: CZAS }),
    write: async (target, current) => writeTree(p.source, target, current),
  };
  const out = await shared(ports, { kind, handle, retry: (n) => `Powtórz /cognifly:naucz-cofnij ${kind} ${handle} ${n}.` }, pin);
  return out.zrodlo ? { ...out, zrodlo: { ...out.zrodlo, sciezka: relative(files, p.source) } } : out;
}
