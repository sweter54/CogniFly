// The source of a private skill or agent after its release was pinned
// (`nauka cofnij skill|agent`). The Heartwood client builds a release from
// the source in the company folder (`Prywatne/skille/<name>/`,
// `Prywatne/agenci/<name>.md`) and installs the pinned one as
// `.claude/skills/moj-<name>/` (`.claude/agents/moj-<name>.md`), the same
// files with `name: moj-<name>`. The client cannot show an old release
// by itself, so after `heartwood skille aktualizuj` the installed copy,
// checked against `installed` of `heartwood skille --json`, is the pinned
// release's content: it goes back to the source, so the next
// `heartwood skille wydaj` does not bring the undone change back.
// The source is overwritten only when it held exactly the release that was
// installed before (no edits of the person would be lost).
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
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
  const name = `moj-${handle}`;
  return kind === 'agent'
    ? { name, installed: join(files, '.claude', 'agents', `${name}.md`), source: join(files, 'Prywatne', 'agenci', `${handle}.md`) }
    : { name, installed: join(files, '.claude', 'skills', name), source: join(files, 'Prywatne', 'skille', handle) };
}

/**
 * Reads the regular files of a folder (recursively) or one file.
 *
 * Call: `readTree(path)`.
 * Output: Map of relative path ('' for a single file) → Buffer; empty
 * when the path is missing. Symlinks and other entries are skipped.
 */
export function readTree(path) {
  const out = new Map();
  const walk = (p) => {
    let st;
    try { st = lstatSync(p); } catch { return; }
    if (st.isFile()) out.set(relative(path, p), readFileSync(p));
    else if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e));
  };
  walk(path);
  return out;
}

/**
 * The installed copy as source: `name: moj-<handle>` back to
 * `name: <handle>` in the front matter of `SKILL.md` (agent: its file).
 *
 * Call: `asSource(tree, 'skill', 'notatki-dnia')`.
 */
export function asSource(tree, kind, handle) {
  const main = kind === 'agent' ? '' : 'SKILL.md';
  const out = new Map(tree);
  const text = out.get(main)?.toString('utf8');
  if (text !== undefined) {
    const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
    if (m) {
      const front = m[0].replace(new RegExp(`^name:[ \\t]*["']?moj-${handle}["']?[ \\t]*$`, 'm'), `name: ${handle}`);
      out.set(main, Buffer.from(front + text.slice(m[0].length), 'utf8'));
    }
  }
  return out;
}

/** Whether two trees hold the same files with the same bytes. */
export function sameTree(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (!b.get(k)?.equals(v)) return false;
  return true;
}

/**
 * Makes the source hold exactly a tree: writes its files, removes the
 * source's files that are not in it.
 *
 * Call: `writeTree(source, tree, current)`.
 */
function writeTree(source, tree, current) {
  const at = (rel) => (rel === '' ? source : join(source, rel));
  for (const rel of current.keys()) if (!tree.has(rel)) rmSync(at(rel));
  for (const [rel, data] of tree) {
    mkdirSync(dirname(at(rel)), { recursive: true });
    writeFileSync(at(rel), data);
  }
}

/**
 * Release numbers of a private item as the Heartwood client sees them.
 *
 * Call: `await installedOf(files, env, 'skill', 'moj-notatki-dnia')`.
 * Output: `{installed, released}` or null (no answer, no such item).
 */
async function installedOf(files, env, kind, name) {
  const r = await run(['skille', '--json'], { cwd: files, env, timeoutMs: CZAS });
  let j;
  try { j = JSON.parse(r.out); } catch { return null; }
  const items = (Array.isArray(j?.firms) ? j.firms : []).flatMap((f) => (Array.isArray(f?.items) ? f.items : []));
  const item = items.find((x) => x?.kind === kind && x?.name === name && x?.source === 'prywatny');
  return item ? { installed: item.installed, released: item.released } : null;
}

/**
 * Pins a release of a private item, then brings its source in the
 * company folder to that release.
 *
 * Call: `await pinWithSource({files, env, kind, handle, pin})`.
 * Expects: the company folder (`folder.files`), the item and `pin()`
 * that pins in CDC and returns `{stan, n, …}`.
 * Output: what `pin()` returned; when it is `OK`, with `zrodlo`:
 * `{stan: 'PRZYWROCONE' | 'ZGODNE' | 'NIE_PRZYWROCONO', sciezka, komunikat?}`.
 * `NIE_PRZYWROCONO` leaves the source as it was: the release could not
 * be installed on this computer, or the source had edits beyond the
 * release installed before.
 */
export async function pinWithSource({ files, env, kind, handle, pin }) {
  const p = places(files, kind, handle);
  // before the pin: did the source hold exactly the installed release (any;
  // after a failed download the new pin is already in CDC)?
  const before = await installedOf(files, env, kind, p.name);
  const sourceBefore = readTree(p.source);
  const clean = Number.isInteger(before?.installed) && sourceBefore.size > 0
    && sameTree(asSource(readTree(p.installed), kind, handle), sourceBefore);
  const out = await pin();
  if (out?.stan !== 'OK') return out;
  const sciezka = relative(files, p.source);
  const again = `/cognifly:naucz-cofnij ${kind} ${handle} ${out.n}`;
  await run(['skille', 'aktualizuj'], { cwd: files, env, timeoutMs: CZAS });
  const after = await installedOf(files, env, kind, p.name);
  if (after?.installed !== out.n) {
    return { ...out, zrodlo: { stan: 'NIE_PRZYWROCONO', sciezka, komunikat: `Wydanie ${out.n} jest przypięte, ale nie udało się go pobrać na ten komputer, więc źródło (${sciezka}) zostało bez zmian. Powtórz ${again}.` } };
  }
  const target = asSource(readTree(p.installed), kind, handle);
  const current = readTree(p.source);
  if (sameTree(target, current)) return { ...out, zrodlo: { stan: 'ZGODNE', sciezka } };
  const compare = `porównaj je z wydaniem ${out.n} (${relative(files, p.installed)}) i zdecyduj, co zostawić`;
  if (!clean || !sameTree(current, sourceBefore)) {
    const why = sourceBefore.size === 0 ? `Nie ma źródła (${sciezka}), więc niczego w nim nie zmieniono.`
      : !Number.isInteger(before?.installed) ? `Heartwood nie pokazał tej pozycji przed przypięciem, więc źródło (${sciezka}) zostało bez zmian; ${compare}.`
        : `Źródło (${sciezka}) ma zmiany spoza wydania ${before.installed}, więc zostało bez zmian. Następne wydanie zawierałoby je razem z cofniętą zmianą: ${compare}.`;
    return { ...out, zrodlo: { stan: 'NIE_PRZYWROCONO', sciezka, komunikat: why } };
  }
  try {
    writeTree(p.source, target, current);
  } catch {
    return { ...out, zrodlo: { stan: 'NIE_PRZYWROCONO', sciezka, komunikat: `Nie udało się zapisać źródła (${sciezka}), może być zmienione tylko w części: ${compare}.` } };
  }
  return { ...out, zrodlo: { stan: 'PRZYWROCONE', sciezka } };
}
