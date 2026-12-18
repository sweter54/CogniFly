// The skills screen as two panels with a list and the details of one
// item: "Zainstalowane" (what the person gets or turned off for
// themselves, from the Heartwood client's list and CDC) and "Dostępne"
// (the company's catalog in the Platforma, without what the company
// already has, and under the filter "Do zamówienia" the skills MCS found
// in its sources but has not accepted yet). Pure functions; every text
// from people stays data (the window shows it as plain text).
import type { CdcAgent, CdcMeItem, ReleaseTarget } from '@cognifly/wspolne/cdc';
import { entryOf, type CatalogEntry, type CatalogOrigin, type OrgFinding } from './catalog.js';
import { DESCRIPTION_CHARS, SKILL_REF, diskName, isOff, needsPull, prose, type SkillRow } from './skills.js';
import { clip } from './text.js';

/** Where an item comes from: the company, MCS, an external repository accepted by MCS, the person. */
export type Source = 'firma' | 'mcs' | 'zewnetrzne' | 'moje';

/** The two panels of the screen. */
export type Panel = 'zainstalowane' | 'dostepne';

/**
 * Filter of the source. `do-zamowienia` is not a source: it shows only the
 * findings MCS has not accepted yet, and no other filter shows them.
 */
export type SourceFilter = 'wszystkie' | Source | 'do-zamowienia';

/** Order of the filters on the screen. */
export const FILTERS: readonly SourceFilter[] = ['wszystkie', 'firma', 'mcs', 'zewnetrzne', 'moje', 'do-zamowienia'];

/**
 * Filters a panel shows: "Dostępne" holds only MCS and external items and,
 * when the Platforma lists findings, "Do zamówienia"; "Zainstalowane" never
 * has "Do zamówienia".
 *
 * Call: `panelFilters('dostepne', view.findings !== null)`.
 * Output: the filters in screen order.
 */
export function panelFilters(panel: Panel, findings = false): readonly SourceFilter[] {
  if (panel === 'zainstalowane') return FILTERS.filter((f) => f !== 'do-zamowienia');
  return FILTERS.filter((f) => f !== 'firma' && f !== 'moje' && (f !== 'do-zamowienia' || findings));
}

/**
 * The filter to keep when the panel changes (or the findings go away).
 *
 * Call: `filterFor('dostepne', 'firma')`, `filterFor('dostepne', filter, view.findings !== null)`.
 * Output: the same filter when the panel has it, otherwise "wszystkie".
 */
export function filterFor(panel: Panel, filter: SourceFilter, findings = false): SourceFilter {
  return panelFilters(panel, findings).includes(filter) ? filter : 'wszystkie';
}

/** What is on disk compared with what the person gets. */
export type DiskState = 'aktualny' | 'do pobrania' | 'do usunięcia' | 'wyłączony';

/** State shown in a row of "Zainstalowane". */
export type RowState = 'aktualny' | 'do pobrania' | 'aktualizacja' | 'do usunięcia' | 'wyłączony';

/** Longest one-sentence summary of a row. */
const SUMMARY_CHARS = 140;
/** Longest note and name of who released kept from CDC. */
const NOTE_CHARS = 500;
const NAME_CHARS = 120;

/** One installed item and what its details show. */
export interface GalleryItem {
  /** `<kind>:<name>`, unique on the screen. */
  key: string;
  /** Name on disk (`moj-<handle>` for a private item). */
  name: string;
  /** Name shown: the handle (without `moj-`). */
  title: string;
  kind: 'skill' | 'agent';
  source: Source;
  /** CDC id, `null` from an older client. */
  id: string | null;
  /** Scope CDC gives the item in `/me/items`, `null` when CDC did not list it. */
  scope: 'firma' | 'osoba' | null;
  description: string | null;
  /** Note of the pinned release ("Co nowego"). */
  note: string | null;
  releasedBy: string | null;
  /** Release given to the person, else the one on disk. */
  version: number | null;
  disk: DiskState;
  state: RowState;
  /** "Pobierz" has something to do for this item. */
  pending: boolean;
  /** Its files are on disk and in use (so the preview can read them). */
  onDisk: boolean;
  /** "U mnie" switch (company and MCS items of a current client); `lockedBy` names the agents that need it. */
  toggle: { on: boolean; lockedBy: string[] } | null;
  /** Agent only: names on disk of its skills. */
  skills: string[];
  /** The source the person may release a new version of, `null` when none. */
  release: ReleaseTarget | null;
  /** Agent only: its status in CDC (for the whole company, or the person's own agent); `canEdit` false when CDC says no. */
  status: { id: string; on: boolean; scope: 'firma' | 'osoba'; canEdit: boolean } | null;
  /** MCS item: its catalog key (from CDC), `null` otherwise or when unknown. */
  catalogKey: string | null;
  /** External item: where MCS copied it from. */
  origin: CatalogOrigin | null;
}

/** What the person can do with a catalog item in "Dostępne". */
export type OfferAction =
  /** Admin: install for the company. */
  | 'install'
  /** Admin: the company has an older version. */
  | 'upgrade'
  /** Admin: the item is listed on request; ask MCS in the panel. */
  | 'request'
  /** Not an admin: only the company's admin installs. */
  | 'admin-only'
  /** Not an admin, item on request: only the admin asks MCS. */
  | 'request-admin-only';

/** One item of "Dostępne". */
export interface OfferItem {
  /** `oferta:<catalogKey>`, unique on the screen. */
  key: string;
  catalogKey: string;
  kind: 'skill' | 'agent';
  title: string;
  handle: string;
  description: string | null;
  /** Latest version in the catalog. */
  version: number;
  source: 'mcs' | 'zewnetrzne';
  origin: CatalogOrigin | null;
  availableTo: 'yes' | 'on-request';
  /** Version the company has (admin only; `null` when not installed or unknown). */
  firmVersion: number | null;
  action: OfferAction;
}

/** What the person can do with a finding of "Do zamówienia". */
export type FindingAction =
  /** Admin: ask MCS to accept it for the company. */
  | 'request'
  /** The company asked already (`requestedAt`). */
  | 'requested'
  /** Not an admin: only the company's admin asks. */
  | 'admin-only';

/** One skill MCS found and has not accepted yet ("Do zamówienia"): nothing to install, no key, no version. */
export interface FindingItem {
  /** `znalezisko:<source>:<path>`, unique on the screen. */
  key: string;
  /** Always a skill (sources hold skill folders). */
  kind: 'skill';
  /** Id of the MCS source (Platforma). */
  sourceId: string;
  /** Folder of the skill in the repository (`''` = root). */
  path: string;
  /** `owner/name` on github.com. */
  repo: string;
  /** The name from its `SKILL.md`. */
  title: string;
  description: string | null;
  licence: string | null;
  files: number;
  scripts: number;
  /** Checked GitHub tree link of the folder, `null` when there is none. */
  url: string | null;
  requestedAt: string | null;
  action: FindingAction;
}

/** Badge of every finding: MCS has not checked it. */
export const UNCHECKED_LABEL = 'Niesprawdzony przez MCS';

/**
 * Builds "Do zamówienia" from the Platforma's findings.
 *
 * Call: `findingItems(findings, view.admin)`.
 * Expects: the findings (`listFindings`) and whether the person is the
 * company's admin (as for "Zainstaluj dla firmy").
 * Output: one item per finding, sorted by name: `requested` when the
 * company asked already, else `request` for an admin and `admin-only`
 * for anyone else.
 */
export function findingItems(findings: readonly OrgFinding[], admin: boolean): FindingItem[] {
  return findings.map((f): FindingItem => ({
    key: `znalezisko:${f.source}:${f.path}`, kind: 'skill', sourceId: f.source, path: f.path, repo: f.repo, title: f.name,
    description: f.description, licence: f.licence, files: f.files, scripts: f.scripts, url: f.url, requestedAt: f.requestedAt,
    action: f.requestedAt !== null ? 'requested' : admin ? 'request' : 'admin-only',
  })).sort(byTitle);
}

/**
 * Marks one finding as asked for, right after the Platforma took the request.
 *
 * Call: `markRequested(view.findings, finding.key, new Date().toISOString())`.
 * Expects: the findings of the screen (or `null` when the filter is hidden).
 * Output: a new list where that finding is `requested` with `at`; the rest
 * unchanged. The next read of the list replaces it with the Platforma's state.
 */
export function markRequested(findings: readonly FindingItem[] | null, key: string, at: string): FindingItem[] | null {
  if (findings === null) return null;
  return findings.map((f) => (f.key === key ? { ...f, requestedAt: at, action: 'requested' } : f));
}

/**
 * Day and month of a request, for the screen.
 *
 * Call: `requestedDay('2026-12-17T10:00:00Z')` gives `17.12`.
 * Output: `DD.MM` in local time; `''` for a value that is not a date.
 */
export function requestedDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * What a finding's request stands at, in words.
 *
 * Call: `requestedText(finding)`.
 * Output: `Prośba wysłana DD.MM` once the company asked, else `null`.
 */
export function requestedText(f: Pick<FindingItem, 'requestedAt'>): string | null {
  if (f.requestedAt === null) return null;
  const day = requestedDay(f.requestedAt);
  return day ? `Prośba wysłana ${day}` : 'Prośba wysłana';
}

/**
 * State shown in a row of "Do zamówienia".
 *
 * Call: `findingState(finding)`.
 * Output: `prośba wysłana` once the company asked, else `do zamówienia`.
 */
export function findingState(f: FindingItem): string {
  return f.action === 'requested' ? 'prośba wysłana' : 'do zamówienia';
}

/**
 * What the details of a finding say about getting it.
 *
 * Call: `findingNote(finding)`.
 * Output: one sentence for the person's case: the date of the request,
 * that the admin asks, or what asking does.
 */
export function findingNote(f: FindingItem): string {
  switch (f.action) {
    case 'requested': return `${requestedText(f)}. Gdy MCS go przyjmie, będzie w „Dostępne” do instalacji.`;
    case 'admin-only': return 'Poproś admina firmy.';
    case 'request': return 'MCS jeszcze nie sprawdził tego skilla. Po przyjęciu przez MCS zainstalujesz go dla firmy w „Dostępne”.';
  }
}

/** A skill or agent of the company's lists in CDC (what an admin sees), with its kind. */
export type FirmItem = CdcAgent & { kind: 'skill' | 'agent' };

/** An agent turned off for everyone: not in the list, but the admin may turn it on. */
export interface DisabledAgent { id: string; title: string; source: Source }

/** A source of an item with the right to release it. */
export interface ReleasableSource extends ReleaseTarget { canRelease: boolean }

/**
 * Name on disk of a skill an agent refers to.
 *
 * Call: `skillFolder('mcs/faktury')` gives `faktury`, `skillFolder('moj/x')`
 * gives `moj-x`.
 * Expects: a reference of `SKILL_REF`.
 * Output: the folder name (the rule the Heartwood client installs by).
 */
export function skillFolder(ref: string): string {
  if (ref.startsWith('mcs/')) return ref.slice(4);
  if (ref.startsWith('moj/')) return `moj-${ref.slice(4)}`;
  return ref;
}

/**
 * Name on disk of an item of `/me/items`.
 *
 * Call: `meDiskName(item)`.
 * Output: `moj-<handle>` for a private item, else the handle (for MCS
 * CDC already gives the folder name).
 */
function meDiskName(m: Pick<CdcMeItem, 'scope' | 'handle'>): string {
  return m.scope === 'osoba' ? `moj-${m.handle}` : m.handle;
}

/**
 * Source of a row of the client's list.
 *
 * Call: `sourceOf(row, origin)`.
 * Output: `firma`, `moje`, and for an MCS row `zewnetrzne` when the
 * catalog gives it an origin, else `mcs`.
 */
function sourceOf(r: Pick<SkillRow, 'source'>, origin: CatalogOrigin | null): Source {
  if (r.source === 'firma') return 'firma';
  if (r.source === 'MCS') return origin ? 'zewnetrzne' : 'mcs';
  return 'moje';
}

/**
 * State on disk of an item.
 *
 * Call: `diskState(row)`.
 * Output: `wyłączony` for an item the person turned off that is no
 * longer on disk, `do usunięcia` while it still is; else `aktualny`,
 * `do pobrania` (new or newer version) or `do usunięcia`.
 */
export function diskState(r: SkillRow): DiskState {
  if (isOff(r) || r.state === 'wyłączony u mnie') return r.installed === null ? 'wyłączony' : 'do usunięcia';
  if (r.state === 'aktualny') return 'aktualny';
  return r.state === 'do usunięcia' ? 'do usunięcia' : 'do pobrania';
}

/**
 * State shown in a row.
 *
 * Call: `rowState(row)`.
 * Output: like `diskState`, with a newer version of an installed item
 * as `aktualizacja`.
 */
export function rowState(r: SkillRow): RowState {
  const disk = diskState(r);
  return disk === 'do pobrania' && r.installed !== null ? 'aktualizacja' : disk;
}

/**
 * Builds the installed items.
 *
 * Call: `galleryItems(list.rows, meItems, agents, sources, catalog)`.
 * Expects: the client's rows (the one source of what is shown), CDC's
 * `/me/items?all=1`, CDC's agents, the sources found in Heartwood and the
 * company's catalog (each may be empty when CDC, the daemon or the
 * Platforma does not answer).
 * Output: one item per row, sorted by name. CDC's item is found by id
 * (or, from an older client, by kind and name on disk) and fills what
 * the client does not give; its `catalogKey` finds the origin in the
 * catalog (an MCS item with an origin is `zewnetrzne`). A source is
 * offered for release only with the right to release it. The "U mnie"
 * switch needs an id and `off` from the client, and is left out when
 * CDC's item has no `off` (an older CDC without the routes).
 */
export function galleryItems(
  rows: readonly SkillRow[], me: readonly CdcMeItem[], agents: readonly CdcAgent[], sources: readonly ReleasableSource[],
  catalog: readonly CatalogEntry[] = [],
): GalleryItem[] {
  const out = rows.map((r): GalleryItem => {
    const m = me.find((x) => x.kind === r.kind && (r.id !== null ? x.id === r.id : meDiskName(x) === r.name));
    const catalogKey = r.source === 'MCS' ? m?.catalogKey ?? null : null;
    const origin = entryOf(catalog, catalogKey)?.origin ?? null;
    const source = sourceOf(r, origin);
    const mine = source === 'moje';
    const title = mine ? r.name.replace(/^moj-/, '') : r.name;
    const scope = mine ? 'osoba' : 'firma';
    const releasable = r.source === 'MCS' || m?.canRelease === false
      ? undefined
      : sources.find((s) => s.kind === r.kind && s.scope === scope && s.handle === title && s.canRelease);
    const agent = r.kind === 'agent'
      ? agents.find((a) => (r.id !== null ? a.id === r.id : diskName(a) === r.name))
      : undefined;
    return {
      key: `${r.kind}:${r.name}`, name: r.name, title, kind: r.kind, source, id: r.id, scope: m?.scope ?? null,
      description: r.description ?? prose(m?.description, DESCRIPTION_CHARS),
      note: r.note ?? prose(m?.note, NOTE_CHARS),
      releasedBy: r.releasedBy ?? prose(m?.releasedBy, NAME_CHARS)?.replace(/\n/g, ' ') ?? null,
      version: r.released ?? r.installed,
      disk: diskState(r),
      state: rowState(r),
      pending: needsPull(r),
      onDisk: r.installed !== null && !isOff(r),
      toggle: !mine && r.id !== null && r.off !== null && (m === undefined || m.off !== undefined)
        ? { on: !isOff(r), lockedBy: r.requiredBy }
        : null,
      skills: r.kind === 'agent' ? (m?.skills ?? []).filter((s) => SKILL_REF.test(s)).map(skillFolder) : [],
      release: releasable ? { kind: releasable.kind, scope: releasable.scope, handle: releasable.handle } : null,
      status: agent ? { id: agent.id, on: agent.status === 'aktywny', scope: agent.scope, canEdit: agent.canEdit !== false } : null,
      catalogKey,
      origin,
    };
  });
  return out.sort(byTitle);
}

/**
 * Order of the lists: by name (Polish), then skills before agents.
 *
 * Call: `items.sort(byTitle)`.
 */
function byTitle(a: { title: string; kind: string }, b: { title: string; kind: string }): number {
  return a.title.localeCompare(b.title, 'pl') || b.kind.localeCompare(a.kind);
}

/**
 * Agents turned off for everyone that the person may turn on again.
 *
 * Call: `disabledAgents(agents, items)`.
 * Output: CDC's agents with status `wylaczony`, without `canEdit: false`
 * and without a row in the list; the source follows their scope and
 * origin.
 */
export function disabledAgents(agents: readonly CdcAgent[], items: readonly GalleryItem[]): DisabledAgent[] {
  const shown = new Set(items.filter((i) => i.kind === 'agent').flatMap((i) => [i.id, i.name]));
  return agents
    .filter((a) => a.status === 'wylaczony' && a.canEdit !== false && !shown.has(a.id) && !shown.has(diskName(a)))
    .map((a) => ({ id: a.id, title: a.title, source: a.scope === 'osoba' ? 'moje' as const : a.source === 'katalog' ? 'mcs' as const : 'firma' as const }));
}

/**
 * Builds "Dostępne" from the company's catalog.
 *
 * Call: `offers(catalog, { admin, firm, mine })`.
 * Expects: the catalog; whether the person is the company's admin; for an
 * admin, CDC's lists of the company's skills and agents (`firm`); the
 * person's `/me/items` (`mine`).
 * Output: one item per catalog entry the company does not have yet,
 * sorted by name:
 * - admin: an entry installed in the company (same kind, key with or
 *   without `-v<n>`) is left out when its version is the catalog's or
 *   newer; an older one is `upgrade` (`on-request` ones are left out:
 *   the company lost access to newer versions); not installed is
 *   `install` or `request`;
 * - not an admin (no company list): an entry the person already gets is
 *   left out; any other is `admin-only` or `request-admin-only`.
 */
export function offers(
  catalog: readonly CatalogEntry[],
  o: { admin: boolean; firm: readonly FirmItem[]; mine: readonly CdcMeItem[] },
): OfferItem[] {
  const out: OfferItem[] = [];
  for (const e of catalog) {
    const base = {
      key: `oferta:${e.key}`, catalogKey: e.key, kind: e.kind, title: e.title, handle: e.handle, description: e.description,
      version: e.version, source: e.origin ? 'zewnetrzne' as const : 'mcs' as const, origin: e.origin, availableTo: e.availableTo,
    };
    const sameKey = (key: string | undefined) => entryOf([e], key) !== undefined;
    if (o.admin) {
      const installed = o.firm.filter((f) => f.kind === e.kind && f.source === 'katalog' && sameKey(f.catalogKey));
      if (installed.length > 0) {
        const versions = installed.map((f) => f.catalogVersion ?? Number.POSITIVE_INFINITY);
        const firmVersion = Math.max(...versions);
        if (firmVersion >= e.version || e.availableTo !== 'yes') continue;
        out.push({ ...base, firmVersion, action: 'upgrade' });
        continue;
      }
      out.push({ ...base, firmVersion: null, action: e.availableTo === 'yes' ? 'install' : 'request' });
      continue;
    }
    if (o.mine.some((m) => m.kind === e.kind && m.source === 'katalog' && sameKey(m.catalogKey))) continue;
    out.push({ ...base, firmVersion: null, action: e.availableTo === 'yes' ? 'admin-only' : 'request-admin-only' });
  }
  return out.sort(byTitle);
}

/**
 * The company's skills and agents in one list, each with its kind.
 *
 * Call: `firmItems(skills, agents)`.
 * Output: both lists, every item marked with `kind`.
 */
export function firmItems(skills: readonly CdcAgent[], agents: readonly CdcAgent[]): FirmItem[] {
  return [...skills.map((s) => ({ ...s, kind: 'skill' as const })), ...agents.map((a) => ({ ...a, kind: 'agent' as const }))];
}

/**
 * Text folded for search: lower case, no Polish (or other) diacritics.
 *
 * Call: `fold('Łódź Faktura')` gives `lodz faktura`.
 * Output: the folded text.
 */
export function fold(text: string): string {
  return text.toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/\p{M}/gu, '');
}

/**
 * Tells whether texts match the search.
 *
 * Call: `textMatches(['faktury', 'Opis'], 'faktury')`.
 * Output: true when every word of the query is found (ignoring case and
 * diacritics) in the texts; an empty query matches everything.
 */
function textMatches(texts: readonly string[], query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold(texts.join('\n'));
  return words.every((w) => hay.includes(w));
}

/**
 * Tells whether an installed item matches the search.
 *
 * Call: `matches(item, 'faktury')`.
 * Output: true when every word is in the name, the description or, for
 * an agent, the names of its skills.
 */
export function matches(item: GalleryItem, query: string): boolean {
  return textMatches([item.title, item.name, item.description ?? '', ...item.skills, item.origin?.repo ?? ''], query);
}

/**
 * Tells whether an item of "Dostępne" matches the search.
 *
 * Call: `offerMatches(offer, 'pdf')`.
 * Output: true when every word is in the title, the handle, the
 * description or the repository of its origin.
 */
export function offerMatches(o: OfferItem, query: string): boolean {
  return textMatches([o.title, o.handle, o.description ?? '', o.origin?.repo ?? ''], query);
}

/**
 * Tells whether a finding matches the search.
 *
 * Call: `findingMatches(finding, 'xlsx')`.
 * Output: true when every word is in the name, the description, the
 * repository or the folder.
 */
export function findingMatches(f: FindingItem, query: string): boolean {
  return textMatches([f.title, f.description ?? '', f.repo, f.path], query);
}

/**
 * Tells whether a source passes the filter.
 *
 * Call: `inFilter('mcs', 'wszystkie')`.
 */
export function inFilter(source: Source, filter: SourceFilter): boolean {
  return filter === 'wszystkie' || filter === source;
}

/**
 * Rows of "Zainstalowane": what needs doing first, then the rest.
 *
 * Call: `installedGroups(items, 'wszystkie', query)`.
 * Output: `todo` (an update, a download or a removal waits), then `rest`,
 * both by name; only items of the filter that match the search.
 */
export function installedGroups(items: readonly GalleryItem[], filter: SourceFilter, query: string): { todo: GalleryItem[]; rest: GalleryItem[] } {
  const shown = items.filter((i) => inFilter(i.source, filter) && matches(i, query)).sort(byTitle);
  return { todo: shown.filter((i) => i.pending), rest: shown.filter((i) => !i.pending) };
}

/**
 * Rows of "Dostępne".
 *
 * Call: `visibleOffers(offers, 'zewnetrzne', query)`.
 * Output: the items of the filter that match the search, by name.
 */
export function visibleOffers(list: readonly OfferItem[], filter: SourceFilter, query: string): OfferItem[] {
  return list.filter((o) => inFilter(o.source, filter) && offerMatches(o, query)).sort(byTitle);
}

/**
 * Rows of "Do zamówienia".
 *
 * Call: `visibleFindings(findings, filter, query)`.
 * Output: only under the filter "Do zamówienia": the findings that match
 * the search, by name; none under any other filter.
 */
export function visibleFindings(list: readonly FindingItem[] | null, filter: SourceFilter, query: string): FindingItem[] {
  if (filter !== 'do-zamowienia' || list === null) return [];
  return list.filter((f) => findingMatches(f, query)).sort(byTitle);
}

/**
 * Counters of the panels.
 *
 * Call: `panelCounts(items, offers, filter, query, findings)`.
 * Expects: the findings, `null` when the Platforma lists none (no filter).
 * Output: how many rows each panel shows with this search and the filter
 * it would have after switching to it (`filterFor`).
 */
export function panelCounts(
  items: readonly GalleryItem[], list: readonly OfferItem[], filter: SourceFilter, query: string, findings: readonly FindingItem[] | null = null,
): Record<Panel, number> {
  const g = installedGroups(items, filterFor('zainstalowane', filter), query);
  const f = filterFor('dostepne', filter, findings !== null);
  return { zainstalowane: g.todo.length + g.rest.length, dostepne: visibleOffers(list, f, query).length + visibleFindings(findings, f, query).length };
}

/**
 * Key of the row to select after a redraw.
 *
 * Call: `keepSelection(keys, selected)`.
 * Output: the selected key when it is still shown, else the first key,
 * `null` for an empty list.
 */
export function keepSelection(keys: readonly string[], selected: string | null): string | null {
  return selected !== null && keys.includes(selected) ? selected : keys[0] ?? null;
}

/**
 * Key of the row an arrow key moves to.
 *
 * Call: `moveSelection(keys, current, +1)`.
 * Output: the next (or previous) key, staying at the ends; the first key
 * when nothing is selected.
 */
export function moveSelection(keys: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (keys.length === 0) return null;
  const at = current === null ? -1 : keys.indexOf(current);
  if (at === -1) return keys[0]!;
  return keys[Math.min(keys.length - 1, Math.max(0, at + step))]!;
}

/**
 * The first sentence of a description, for a row.
 *
 * Call: `summary('Sprawdza faktury. Potem...')` gives `Sprawdza faktury.`.
 * Output: the text up to the end of the first sentence or line, cut to
 * 140 characters; `null` without a description.
 */
export function summary(description: string | null): string | null {
  if (description === null) return null;
  const first = description.split('\n')[0]!;
  const end = first.search(/[.!?](\s|$)/);
  return clip(end === -1 ? first : first.slice(0, end + 1), SUMMARY_CHARS);
}

/**
 * Text under a locked "U mnie" switch.
 *
 * Call: `lockedText(['ksiegowa'])`.
 * Output: `potrzebny agentowi ksiegowa`, or `potrzebny agentom a, b`.
 */
export function lockedText(agents: readonly string[]): string {
  return agents.length === 1 ? `potrzebny agentowi ${agents[0]}` : `potrzebny agentom ${agents.join(', ')}`;
}

/**
 * Tells whether the details offer "Usuń z firmy" for an installed item.
 *
 * Call: `canRemoveFromFirm(item, view.admin)`.
 * Expects: the item and whether the person is the company's admin.
 * Output: true only for an admin and a catalog item (MCS or external)
 * that CDC lists for the whole company with an id; a company item from
 * Heartwood and a private one are never removed here.
 */
export function canRemoveFromFirm(i: Pick<GalleryItem, 'source' | 'scope' | 'id'>, admin: boolean): boolean {
  return admin && (i.source === 'mcs' || i.source === 'zewnetrzne') && i.scope === 'firma' && i.id !== null;
}

/** Texts of a confirmation window. */
export interface Confirmation { title: string; lines: string[]; button: string }

/**
 * What the window asks before an item is removed from the company.
 *
 * Call: `removeConfirmation(item, view.items)`.
 * Expects: the item and all installed items (to find the company's
 * agents that use a skill).
 * Output: the title, the lines (gone for everyone; for a skill, which
 * of the company's agents lose it; it can be installed again from
 * "Dostępne") and the button.
 */
export function removeConfirmation(i: GalleryItem, items: readonly GalleryItem[]): Confirmation {
  const skill = i.kind === 'skill';
  const lines = [`${skill ? 'Skill' : 'Agent'} zniknie u wszystkich w firmie. CDC usuwa go na stałe razem z wydaniami; z komputerów zniknie przy najbliższym pobieraniu.`];
  if (skill) {
    const users = items.filter((a) => a.kind === 'agent' && a.source !== 'moje' && a.skills.includes(i.name)).map((a) => a.title);
    lines.push(users.length > 0
      ? `Agenci firmy, którzy go używają, przestaną go mieć: ${users.join(', ')}.`
      : 'Jeśli używają go agenci firmy, przestaną go mieć.');
  }
  lines.push('Możesz go potem zainstalować ponownie z „Dostępne”.');
  return { title: `Usunąć „${i.title}” z firmy?`, lines, button: 'Usuń z firmy' };
}

/** Words of the sources (badges and filters). */
export const SOURCE_LABEL: Record<Source, string> = { firma: 'Firma', mcs: 'MCS', zewnetrzne: 'Zewnętrzny', moje: 'Moje' };
export const FILTER_LABEL: Record<SourceFilter, string> = { wszystkie: 'Wszystkie', firma: 'Firma', mcs: 'MCS', zewnetrzne: 'Zewnętrzne', moje: 'Moje', 'do-zamowienia': 'Do zamówienia' };

/**
 * State shown in a row of "Dostępne".
 *
 * Call: `offerState(offer)`.
 * Output: `aktualizacja` for an older version in the company, `na prośbę`
 * for an item MCS gives on request, else `wersja N`.
 */
export function offerState(o: OfferItem): string {
  if (o.action === 'upgrade') return 'aktualizacja';
  if (o.availableTo === 'on-request') return 'na prośbę';
  return `wersja ${o.version}`;
}

/**
 * What the details of an item of "Dostępne" say about installing it.
 *
 * Call: `offerNote(offer)`.
 * Output: one sentence for the person's case.
 */
export function offerNote(o: OfferItem): string {
  switch (o.action) {
    case 'install': return 'Po instalacji dostanie go każdy w firmie. Dostęp możesz potem zawęzić w panelu firmy.';
    case 'upgrade': return `W katalogu jest wersja ${o.version}. Firma ma wersję ${o.firmVersion}.`;
    case 'request': return 'MCS udostępnia tę pozycję na prośbę firmy. Prośbę wysyłasz w panelu firmy w Platformie.';
    case 'admin-only': return 'Zainstalować może admin firmy.';
    case 'request-admin-only': return 'MCS udostępnia tę pozycję na prośbę. Poprosić może admin firmy.';
  }
}

/**
 * Hint of an empty list.
 *
 * Call: `emptyText('zainstalowane', 'moje', '')`.
 * Output: with a query, that nothing matches; else what the panel holds
 * with this filter and, for "Moje", how to create a skill from a
 * conversation.
 */
export function emptyText(panel: Panel, filter: SourceFilter, query: string): string {
  if (fold(query).trim() !== '') return 'Nic nie pasuje do wyszukiwania.';
  if (panel === 'dostepne') {
    if (filter === 'do-zamowienia') return 'MCS nie ma teraz w źródłach skilli, o które firma mogłaby poprosić.';
    if (filter === 'firma' || filter === 'moje') return 'W Dostępnych są pozycje z katalogu MCS: od MCS i zewnętrzne.';
    if (filter === 'zewnetrzne') return 'MCS nie udostępnił firmie skilli z repozytoriów zewnętrznych, których firma jeszcze nie ma.';
    return 'Firma ma już wszystko, co MCS jej udostępnia.';
  }
  if (filter === 'moje') return 'Nie masz jeszcze własnych skilli ani agentów. Powiedz Claude «zapisz to jako skill», gdy dopracujecie sposób pracy.';
  if (filter === 'mcs') return 'Nie masz skilli ani agentów od MCS.';
  if (filter === 'zewnetrzne') return 'Nie masz skilli z repozytoriów zewnętrznych.';
  if (filter === 'firma') return 'Firma nie daje Ci jeszcze skilli ani agentów.';
  return 'Nie masz jeszcze skilli ani agentów. Zajrzyj do „Dostępne”.';
}
