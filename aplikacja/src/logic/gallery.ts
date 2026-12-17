// The skills gallery: one card per item the person gets (or turned off
// for themselves), built from the Heartwood client's list and, when CDC
// answers, the descriptions, notes and rights CDC gives. Pure functions;
// every text from people stays data (the window shows it as plain text).
import type { CdcAgent, CdcMeItem, ReleaseTarget } from '@cognifly/wspolne/cdc';
import { DESCRIPTION_CHARS, SKILL_REF, diskName, isOff, needsPull, prose, type SkillRow } from './skills.js';
import { clip } from './text.js';

/** Tab of the gallery: the company's items, MCS's, the person's own. */
export type GalleryTab = 'firma' | 'mcs' | 'moje';

/** Order of the tabs on the screen. */
export const TABS: readonly GalleryTab[] = ['firma', 'mcs', 'moje'];

/** What is on disk compared with what the person gets. */
export type DiskState = 'aktualny' | 'do pobrania' | 'do usunięcia' | 'wyłączony';

/** Longest one-sentence summary on a card. */
const SUMMARY_CHARS = 140;
/** Longest note and name of who released kept from CDC. */
const NOTE_CHARS = 500;
const NAME_CHARS = 120;

/** One card of the gallery and what its details show. */
export interface GalleryItem {
  /** `<kind>:<name>`, unique on the screen. */
  key: string;
  /** Name on disk (`moj-<handle>` for a private item). */
  name: string;
  /** Name shown: the handle (without `moj-`). */
  title: string;
  kind: 'skill' | 'agent';
  tab: GalleryTab;
  /** CDC id, `null` from an older client. */
  id: string | null;
  description: string | null;
  /** Note of the pinned release ("Co nowego"). */
  note: string | null;
  releasedBy: string | null;
  /** Release given to the person, else the one on disk. */
  version: number | null;
  disk: DiskState;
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
}

/** An agent turned off for everyone: not in the gallery, but the admin may turn it on. */
export interface DisabledAgent { id: string; title: string; tab: GalleryTab }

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
 * Tab of a row of the client's list.
 *
 * Call: `tabOf(row)`.
 * Output: `firma`, `mcs` or `moje` from the row's source.
 */
function tabOf(r: Pick<SkillRow, 'source'>): GalleryTab {
  return r.source === 'firma' ? 'firma' : r.source === 'MCS' ? 'mcs' : 'moje';
}

/**
 * State on disk shown on a card.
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
 * Builds the cards of the gallery.
 *
 * Call: `galleryItems(list.rows, meItems, agents, sources)`.
 * Expects: the client's rows (the one source of what is shown), CDC's
 * `/me/items?all=1`, CDC's agents and the sources found in Heartwood
 * (each may be empty when CDC or the daemon does not answer).
 * Output: one card per row, sorted by tab and name. CDC's item is found
 * by id (or, from an older client, by kind and name on disk) and fills
 * what the client does not give; a source is offered for release only
 * with the right to release it. The "U mnie" switch needs an id and
 * `off` from the client, and is left out when CDC's item has no `off`
 * (an older CDC without the routes; the client then says `off: false`).
 */
export function galleryItems(
  rows: readonly SkillRow[], me: readonly CdcMeItem[], agents: readonly CdcAgent[], sources: readonly ReleasableSource[],
): GalleryItem[] {
  const out = rows.map((r): GalleryItem => {
    const tab = tabOf(r);
    const m = me.find((x) => x.kind === r.kind && (r.id !== null ? x.id === r.id : meDiskName(x) === r.name));
    const title = tab === 'moje' ? r.name.replace(/^moj-/, '') : r.name;
    const scope = tab === 'moje' ? 'osoba' : 'firma';
    const source = tab === 'mcs' || m?.canRelease === false
      ? undefined
      : sources.find((s) => s.kind === r.kind && s.scope === scope && s.handle === title && s.canRelease);
    const agent = r.kind === 'agent'
      ? agents.find((a) => (r.id !== null ? a.id === r.id : diskName(a) === r.name))
      : undefined;
    return {
      key: `${r.kind}:${r.name}`, name: r.name, title, kind: r.kind, tab, id: r.id,
      description: r.description ?? prose(m?.description, DESCRIPTION_CHARS),
      note: r.note ?? prose(m?.note, NOTE_CHARS),
      releasedBy: r.releasedBy ?? prose(m?.releasedBy, NAME_CHARS)?.replace(/\n/g, ' ') ?? null,
      version: r.released ?? r.installed,
      disk: diskState(r),
      pending: needsPull(r),
      onDisk: r.installed !== null && !isOff(r),
      toggle: tab !== 'moje' && r.id !== null && r.off !== null && (m === undefined || m.off !== undefined)
        ? { on: !isOff(r), lockedBy: r.requiredBy }
        : null,
      skills: r.kind === 'agent' ? (m?.skills ?? []).filter((s) => SKILL_REF.test(s)).map(skillFolder) : [],
      release: source ? { kind: source.kind, scope: source.scope, handle: source.handle } : null,
      status: agent ? { id: agent.id, on: agent.status === 'aktywny', scope: agent.scope, canEdit: agent.canEdit !== false } : null,
    };
  });
  return out.sort((a, b) => TABS.indexOf(a.tab) - TABS.indexOf(b.tab) || a.title.localeCompare(b.title, 'pl'));
}

/**
 * Agents turned off for everyone that the person may turn on again.
 *
 * Call: `disabledAgents(agents, items)`.
 * Output: CDC's agents with status `wylaczony`, without `canEdit: false`
 * and without a card in the gallery; the tab follows their scope and
 * source.
 */
export function disabledAgents(agents: readonly CdcAgent[], items: readonly GalleryItem[]): DisabledAgent[] {
  const shown = new Set(items.filter((i) => i.kind === 'agent').flatMap((i) => [i.id, i.name]));
  return agents
    .filter((a) => a.status === 'wylaczony' && a.canEdit !== false && !shown.has(a.id) && !shown.has(diskName(a)))
    .map((a) => ({ id: a.id, title: a.title, tab: a.scope === 'osoba' ? 'moje' as const : a.source === 'katalog' ? 'mcs' as const : 'firma' as const }));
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
 * Tells whether a card matches the search.
 *
 * Call: `matches(item, 'faktury')`.
 * Expects: what the person typed.
 * Output: true when every word of the query is found (ignoring case and
 * diacritics) in the name, the description or, for an agent, the names
 * of its skills; an empty query matches everything.
 */
export function matches(item: GalleryItem, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold([item.title, item.name, item.description ?? '', ...item.skills].join('\n'));
  return words.every((w) => hay.includes(w));
}

/**
 * Cards of one tab that match the search.
 *
 * Call: `visible(items, 'firma', query)`.
 * Output: the cards in their order.
 */
export function visible(items: readonly GalleryItem[], tab: GalleryTab, query: string): GalleryItem[] {
  return items.filter((i) => i.tab === tab && matches(i, query));
}

/**
 * Counters of the tabs.
 *
 * Call: `tabCounts(items, query)`.
 * Output: per tab, how many cards match the search.
 */
export function tabCounts(items: readonly GalleryItem[], query: string): Record<GalleryTab, number> {
  const out: Record<GalleryTab, number> = { firma: 0, mcs: 0, moje: 0 };
  for (const i of items) if (matches(i, query)) out[i.tab] += 1;
  return out;
}

/**
 * Tab opened first.
 *
 * Call: `firstTab(items)`.
 * Output: the first tab (Firma, MCS, Moje) that has cards; Firma when
 * none has.
 */
export function firstTab(items: readonly GalleryItem[]): GalleryTab {
  return TABS.find((t) => items.some((i) => i.tab === t)) ?? 'firma';
}

/**
 * The first sentence of a description, for a card.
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
 * Hint of an empty tab.
 *
 * Call: `emptyText('moje', '')`.
 * Output: with a query, that nothing matches; else what the tab holds
 * and, for "Moje", how to create a skill from a conversation.
 */
export function emptyText(tab: GalleryTab, query: string): string {
  if (fold(query).trim() !== '') return 'Nic nie pasuje do wyszukiwania.';
  if (tab === 'moje') return 'Nie masz jeszcze własnych skilli ani agentów. Powiedz Claude «zapisz to jako skill», gdy dopracujecie sposób pracy.';
  if (tab === 'mcs') return 'Firma nie ma jeszcze skilli ani agentów od MCS.';
  return 'Firma nie ma jeszcze skilli ani agentów dla Ciebie.';
}
