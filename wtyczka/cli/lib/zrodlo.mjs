// The source of a private skill or agent, or of a company skill (the
// admin, `--firma`: `claude/<name>/`, written under the person's own locks
// and sent), after its release was pinned (`nauka cofnij skill|agent`):
// the CLI's ports of the shared flow
// (`@cognifly/wspolne/zrodlo`, the same as the app's "Cofnij"). The
// installed copy of the pinned release goes back to
// `Prywatne/skille/<name>/` (`Prywatne/agenci/<name>.md`), only when the
// source held exactly the release installed before.
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { installedRelease, pinWithSource as shared, places as relPlaces } from '@cognifly/wspolne/zrodlo';
import { lock, push, run } from './heartwood.mjs';

/** Time for `heartwood skille --json` and `heartwood skille aktualizuj`. */
const CZAS = 60_000;

/**
 * Where an item lives.
 *
 * Call: `places(files, 'skill', 'notatki-dnia')` or `places(files, 'skill', 'faktury', 'firma')`.
 * Output: `{installed, source, name}`: absolute paths (a folder for a
 * skill, a file for an agent) and the installed name (`moj-<handle>`,
 * a company skill's `<handle>`).
 */
export function places(files, kind, handle, scope = 'osoba') {
  const p = relPlaces(kind, handle, scope);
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
 * Writes a company skill's source under the person's own locks and sends
 * it: locks every file it writes or removes (nothing written when a lock
 * is refused, e.g. someone else holds it), writes, then
 * `heartwood wyslij … --release`.
 *
 * Call: `await writeFirm(files, source, target, current, env)`.
 * Throws: an `Error` with `komunikat` (told as it is by the shared flow).
 */
async function writeFirm(files, source, target, current, env) {
  const rel = relative(files, source);
  const at = (k) => join(source, ...k.split('/'));
  // only the files that change: an unchanged file would stay locked, as the client sends nothing for it
  const paths = [...new Set([...current.keys(), ...target.keys()])]
    .filter((k) => !target.has(k) || !current.has(k) || Buffer.compare(target.get(k), current.get(k)) !== 0).sort();
  if (!paths.length) return;
  const only = (tree) => new Map([...tree].filter(([k]) => paths.includes(k)));
  const told = (komunikat) => Object.assign(new Error('ZRODLO_FIRMY'), { komunikat });
  const locked = await lock(files, paths.map(at), env);
  if (!locked.ok) throw told(`Nie udało się zablokować źródła (${rel}), więc zostało bez zmian: ${locked.linie.join(' ')}`);
  try {
    writeTree(source, only(target), only(current));
  } catch {
    throw told(`Nie udało się zapisać źródła (${rel}), może być zmienione tylko w części; jest pod Twoją blokadą. Sprawdź je i wyślij (heartwood wyslij … --release) albo cofnij (heartwood zwolnij --odrzuc …).`);
  }
  const sent = await push(files, paths.map(at), env);
  if (!sent.ok) throw told(`Źródło (${rel}) przywrócono na tym komputerze, ale nie wysłano: ${sent.linie.join(' ')} Wyślij je: heartwood wyslij ${rel} --release.`);
}

/**
 * Pins a release of a private item or a company skill, then brings its
 * source in the company folder to that release (see `@cognifly/wspolne/zrodlo`).
 *
 * Call: `await pinWithSource({files, env, kind, handle, scope?, pin})`.
 * Expects: the company folder (`folder.files`), the item and `pin()`
 * that pins in CDC and returns `{stan, n, …}`.
 * Output: what `pin()` returned; when it is `OK`, with `zrodlo`:
 * `{stan: 'PRZYWROCONE' | 'ZGODNE' | 'NIE_PRZYWROCONO', sciezka, komunikat?}`.
 */
export async function pinWithSource({ files, env, kind, handle, scope = 'osoba', pin }) {
  const p = places(files, kind, handle, scope);
  const ports = {
    installed: async () => installedRelease((await run(['skille', '--json'], { cwd: files, env, timeoutMs: CZAS })).out, kind, p.name, scope),
    read: async () => ({ source: readTree(p.source), installed: readTree(p.installed) }),
    update: () => run(['skille', 'aktualizuj'], { cwd: files, env, timeoutMs: CZAS }),
    write: async (target, current) => (scope === 'firma' ? writeFirm(files, p.source, target, current, env) : writeTree(p.source, target, current)),
  };
  const retry = (n) => `Powtórz /cognifly:naucz-cofnij ${kind} ${handle} ${n}${scope === 'firma' ? ' --firma' : ''}.`;
  const out = await shared(ports, { kind, handle, scope, retry }, pin);
  return out.zrodlo ? { ...out, zrodlo: { ...out.zrodlo, sciezka: relative(files, p.source) } } : out;
}
