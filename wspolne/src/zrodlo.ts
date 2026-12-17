// The source of a private skill or agent after its release was pinned
// ("Cofnij" in the app, `nauka cofnij skill|agent` in the CLI). The
// Heartwood client builds a release from the source in the company folder
// (`Prywatne/skille/<name>/`, `Prywatne/agenci/<name>.md`) and installs the
// pinned one as `.claude/skills/moj-<name>/` (`.claude/agents/moj-<name>.md`),
// the same files with `name: moj-<name>`. The client cannot show an old
// release by itself, so after `heartwood skille aktualizuj` the installed
// copy, checked against `installed` of `heartwood skille --json`, is the
// pinned release's content: it goes back to the source, so the next
// `heartwood skille wydaj` does not bring the undone change back.
// The source is overwritten only when it held exactly the release that was
// installed before (no edits of the person would be lost).
// A company skill (scope `firma`, released by the admin with `heartwood
// skille wydaj --firma`) has its source in the space `claude`
// (`claude/<name>/`) and is installed as `.claude/skills/<name>/` under the
// same name; writing its source (the CLI's port) takes the locks first.
//
// One logic for the CLI and the app; each gives only the ports (reading
// and writing the files, running the Heartwood client).

/** Files of a skill (relative path with `/` → bytes) or of an agent (`''` → bytes). */
export type Tree = Map<string, Uint8Array>;

export type ItemKind = 'skill' | 'agent';

/** Whose item: the person's private one or the company's. */
export type ItemScope = 'osoba' | 'firma';

/**
 * Where an item lives, relative to the company folder.
 *
 * Call: `places('skill', 'notatki-dnia')` or `places('skill', 'faktury', 'firma')`.
 * Output: `{name, installed, source}`: the installed name (`moj-<handle>`
 * for a private item, `<handle>` for a company skill) and the paths with
 * `/` (a folder for a skill, a file for an agent).
 * Throws: for a company agent (learning changes only company skills).
 */
export function places(kind: ItemKind, handle: string, scope: ItemScope = 'osoba'): { name: string; installed: string; source: string } {
  if (scope === 'firma') {
    if (kind !== 'skill') throw new Error('FIRM_AGENT');
    return { name: handle, installed: `.claude/skills/${handle}`, source: `claude/${handle}` };
  }
  const name = `moj-${handle}`;
  return kind === 'agent'
    ? { name, installed: `.claude/agents/${name}.md`, source: `Prywatne/agenci/${handle}.md` }
    : { name, installed: `.claude/skills/${name}`, source: `Prywatne/skille/${handle}` };
}

/** Regex-safe text. */
const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The installed copy as source: `name: moj-<handle>` back to
 * `name: <handle>` in the front matter of `SKILL.md` (agent: its file).
 *
 * Call: `asSource(tree, 'skill', 'notatki-dnia')`.
 * Output: a new tree; other files and the rest of the text stay byte for byte.
 */
export function asSource(tree: Tree, kind: ItemKind, handle: string): Tree {
  const main = kind === 'agent' ? '' : 'SKILL.md';
  const out = new Map(tree);
  const bytes = out.get(main);
  if (bytes !== undefined) {
    const text = new TextDecoder().decode(bytes);
    const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
    if (m) {
      const front = m[0].replace(new RegExp(`^name:[ \\t]*["']?moj-${literal(handle)}["']?[ \\t]*$`, 'm'), `name: ${handle}`);
      if (front !== m[0]) out.set(main, new TextEncoder().encode(front + text.slice(m[0].length)));
    }
  }
  return out;
}

/** Whether two byte arrays are equal. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Whether two trees hold the same files with the same bytes. */
export function sameTree(a: Tree, b: Tree): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (w === undefined || !sameBytes(v, w)) return false;
  }
  return true;
}

/**
 * The installed release of an item in `heartwood skille --json`.
 *
 * Call: `installedRelease(stdout, 'skill', 'moj-notatki-dnia')` or
 * `installedRelease(stdout, 'skill', 'faktury', 'firma')`.
 * Output: the whole number `installed`, or `null` (no answer, no such
 * item of that scope — `source` `prywatny` or `firma` —, nothing installed).
 */
export function installedRelease(stdout: string, kind: ItemKind, name: string, scope: ItemScope = 'osoba'): number | null {
  const source = scope === 'firma' ? 'firma' : 'prywatny';
  let j: unknown;
  try { j = JSON.parse(stdout); } catch { return null; }
  const firms = (j as { firms?: unknown })?.firms;
  const items = (Array.isArray(firms) ? firms : []).flatMap((f: { items?: unknown }) => (Array.isArray(f?.items) ? f.items : []));
  const item = items.find((x: Record<string, unknown> | null) => x?.kind === kind && x?.name === name && x?.source === source) as { installed?: unknown } | undefined;
  return typeof item?.installed === 'number' && Number.isInteger(item.installed) ? item.installed : null;
}

/** What one side (CLI, app) gives the shared flow. */
export interface SourcePorts {
  /** `installed` of the item from `heartwood skille --json`; `null` when unknown. */
  installed(): Promise<number | null>;
  /** The source and the installed copy (empty trees when missing); throws when they cannot be read. */
  read(): Promise<{ source: Tree; installed: Tree }>;
  /** `heartwood skille aktualizuj`; its outcome is checked through `installed()`. */
  update(): Promise<unknown>;
  /**
   * Makes the source hold exactly `target` (`current` is what it holds
   * now); throws on failure: an `Error` with `komunikat` is told as it is
   * (e.g. a lock someone else holds, nothing written).
   */
  write(target: Tree, current: Tree): Promise<void>;
}

/** What happened to the source. */
export interface SourceResult { stan: 'PRZYWROCONE' | 'ZGODNE' | 'NIE_PRZYWROCONO'; sciezka: string; komunikat?: string }

/** Result of a pin (`undoItem`): `n` is the pinned release when `stan` is `OK`. */
export type Pinned = { stan: string; n?: unknown; [k: string]: unknown };

/**
 * Pins a release of a private item, then brings its source in the
 * company folder to that release.
 *
 * Call: `await pinWithSource(ports, {kind, handle, retry}, pin)`.
 * Expects: the ports of the company folder, `pin()` that pins in CDC and
 * returns `{stan, n, …}`, and `retry(n)`: the sentence saying how to
 * repeat the undo with release `n` (the CLI and the app say it in their
 * own words).
 * Output: what `pin()` returned; when it is `OK`, with `zrodlo`
 * (`SourceResult`). `NIE_PRZYWROCONO` leaves the source as it was: the
 * release could not be installed on this computer, the files could not
 * be read, or the source had edits beyond the release installed before.
 */
export async function pinWithSource<T extends Pinned>(
  ports: SourcePorts,
  item: { kind: ItemKind; handle: string; scope?: ItemScope; retry: (n: number) => string },
  pin: () => Promise<T>,
): Promise<T & { zrodlo?: SourceResult }> {
  const { kind, handle } = item;
  const p = places(kind, handle, item.scope);
  // before the pin: did the source hold exactly the installed release (any;
  // after a failed download the new pin is already in CDC)?
  let before: number | null = null;
  let sourceBefore: Tree | null = null;
  let clean = false;
  try {
    before = await ports.installed();
    const t = await ports.read();
    sourceBefore = t.source;
    clean = before !== null && t.source.size > 0 && sameTree(asSource(t.installed, kind, handle), t.source);
  } catch {
    // unknown: the source is left alone below
  }
  const out = await pin();
  if (out?.stan !== 'OK' || typeof out.n !== 'number') return out;
  const n = out.n;
  const sciezka = p.source;
  const no = (komunikat: string): T & { zrodlo: SourceResult } => ({ ...out, zrodlo: { stan: 'NIE_PRZYWROCONO', sciezka, komunikat } });
  try { await ports.update(); } catch { /* checked below */ }
  let after: number | null = null;
  try { after = await ports.installed(); } catch { /* not downloaded */ }
  let now: { source: Tree; installed: Tree } | null = null;
  if (after === n) {
    try { now = await ports.read(); } catch { /* below */ }
  }
  if (after !== n || (now !== null && now.installed.size === 0)) {
    return no(`Wydanie ${n} jest przypięte, ale nie udało się go pobrać na ten komputer, więc źródło (${sciezka}) zostało bez zmian. ${item.retry(n)}`);
  }
  const compare = `porównaj je z wydaniem ${n} (${p.installed}) i zdecyduj, co zostawić`;
  if (now === null) return no(`Nie udało się odczytać źródła (${sciezka}), więc zostało bez zmian; ${compare}.`);
  const target = asSource(now.installed, kind, handle);
  const current = now.source;
  if (sameTree(target, current)) return { ...out, zrodlo: { stan: 'ZGODNE', sciezka } };
  if (!clean || sourceBefore === null || !sameTree(current, sourceBefore)) {
    const why = sourceBefore === null ? `Nie udało się odczytać źródła (${sciezka}) przed przypięciem, więc zostało bez zmian; ${compare}.`
      : sourceBefore.size === 0 ? `Nie ma źródła (${sciezka}), więc niczego w nim nie zmieniono.`
        : before === null ? `Heartwood nie pokazał tej pozycji przed przypięciem, więc źródło (${sciezka}) zostało bez zmian; ${compare}.`
          : `Źródło (${sciezka}) ma zmiany spoza wydania ${before}, więc zostało bez zmian. Następne wydanie zawierałoby je razem z cofniętą zmianą: ${compare}.`;
    return no(why);
  }
  try {
    await ports.write(target, current);
  } catch (e) {
    const told = e instanceof Error ? (e as Error & { komunikat?: unknown }).komunikat : undefined;
    return no(typeof told === 'string' ? told :`Nie udało się zapisać źródła (${sciezka}), może być zmienione tylko w części: ${compare}.`);
  }
  return { ...out, zrodlo: { stan: 'PRZYWROCONE', sciezka } };
}
