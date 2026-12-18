// "Skille i agenci": two panels, "Zainstalowane" (what the person gets,
// with the "U mnie" switch, downloads, releasing the sources they edit
// in Heartwood and, for an admin, removing a catalog item from the
// company) and "Dostępne" (the company's catalog in the
// Platforma: install or upgrade for the company, or ask MCS; under the
// filter "Do zamówienia" the skills MCS found but has not accepted yet,
// which the company's admin asks MCS to accept). Each panel
// is a list of compact rows with the details of the selected item next
// to it; below ~900 px the details replace the list. Search and a filter
// of the source work in both. All data comes from the background window
// (`skills.*`); nothing here talks to CDC or the Platforma directly.
// Every text written by people (descriptions, notes, previews, origins)
// goes into the page as `textContent` only.
import type { ReleasePreview } from '@cognifly/wspolne/cdc';
import { licencePath, originLink, shortCommit, type CatalogOrigin } from '../../logic/catalog.js';
import {
  FILTERS, FILTER_LABEL, UNCHECKED_LABEL, canRemoveFromFirm, filterFor, findingNote, findingState, panelFilters, SOURCE_LABEL, emptyText, fold, inFilter,
  installedGroups, keepSelection, lockedText, markRequested, moveSelection, offerNote, offerState, panelCounts, removeConfirmation, summary, visibleFindings, visibleOffers,
  type FindingItem, type GalleryItem, type OfferItem, type Panel, type RowState, type Source, type SourceFilter,
} from '../../logic/gallery.js';
import type { FirmInstallResult, ItemText, SkillsView, SourceView } from '../../logic/skills-service.js';
import { button, byId, el, messageFor, row, setStatus, startLoading, type Call } from '../ui.js';

/** Time limit of a download (the client may fetch packages). */
const UPDATE_WAIT_MS = 300_000;
/** Time limit of reading the screen (client list, CDC, daemon, Platforma). */
const LIST_WAIT_MS = 60_000;
/** Widths where the details replace the list (the same breakpoint as the rest of the window). */
const NARROW = '(max-width: 899px)';
/** Panels in their order on the screen. */
const PANELS: readonly Panel[] = ['zainstalowane', 'dostepne'];

/** Warning of an installed or offered item with scripts (the finding's says how many). */
const SCRIPTS_TEXT = 'Zawiera skrypty. Uruchamiają się z Twoimi uprawnieniami; przed użyciem przejrzyj treść.';

/** Words of the states of a row of "Zainstalowane". */
const STATE_TODO: ReadonlySet<RowState> = new Set(['do pobrania', 'aktualizacja', 'do usunięcia']);

/** The mounted screen. */
export interface SkillsScreen {
  /** Shows the screen and reads it. */
  show(): void;
  /** Leaves the screen. */
  hide(): void;
}

/**
 * Clears a list and fills it.
 *
 * Call: `fill('skills-rows', rows)`.
 * Output: none; the old items are replaced.
 */
function fill(id: string, rows: HTMLElement[]): void {
  byId(id).replaceChildren(...rows);
}

/**
 * Builds a small label.
 *
 * Call: `badge('skill')`, `badge('Firma', { source: 'firma' })`.
 * Expects: the text and data attributes for its colour.
 * Output: a `<span class="badge">`.
 */
function badge(text: string, data: Record<string, string> = {}): HTMLElement {
  const b = el('span', text, 'badge');
  Object.assign(b.dataset, data);
  return b;
}

/**
 * Badge of a source.
 *
 * Call: `sourceBadge('zewnetrzne', origin)`.
 * Output: `Firma`, `MCS`, `Moje` or `Zewnętrzny`, with ` · owner/repo`
 * when `withRepo` and the origin are given.
 */
function sourceBadge(source: Source, origin: CatalogOrigin | null = null, withRepo = false): HTMLElement {
  const text = withRepo && origin ? `${SOURCE_LABEL[source]} · ${origin.repo}` : SOURCE_LABEL[source];
  return badge(text, { source });
}

/**
 * Icon of a kind.
 *
 * Call: `kindIcon('agent')`.
 * Output: a decorative span (◈ skill, ◎ agent).
 */
function kindIcon(kind: 'skill' | 'agent'): HTMLElement {
  const s = el('span', kind === 'agent' ? '◎' : '◈', 'card-icon');
  s.dataset.kind = kind;
  s.setAttribute('aria-hidden', 'true');
  return s;
}

/**
 * Mounts the skills and agents screen.
 *
 * Call: `const skills = mountSkills(call)` once; `skills.show()` when the
 * screen opens.
 * Expects: main.html markup (`#screen-skills`, `#release-dialog`) and the
 * call to the background window.
 * Output: the screen handle.
 */
export function mountSkills(call: Call): SkillsScreen {
  let busy = false;
  let view: SkillsView | null = null;
  let panel: Panel = 'zainstalowane';
  let filter: SourceFilter = 'wszystkie';
  let query = '';
  /** Key of the selected row (its details are shown). */
  let selected: string | null = null;
  /** Narrow window: the details replace the list. */
  let opened = false;
  /** Counter of preview reads: an older answer is dropped. */
  let reads = 0;
  /** Counter of list reads: an older answer is dropped. */
  let loads = 0;
  /** The next read skips the background window's short cache (set by Odśwież). */
  let forceNext = false;
  /** Ends the spinner of the read in flight. */
  let stopLoading: (() => void) | null = null;
  /** The item the open removal window asks about. */
  let removing: GalleryItem | null = null;
  const narrow = window.matchMedia?.(NARROW);

  /**
   * Runs one action with the controls of the screen off.
   *
   * Call: `await run(async () => {...})`.
   * Expects: an action that may throw (its text goes to the status line).
   * Output: none; the screen is read again afterwards, also after a failure.
   * The controls come back as soon as the action ends, not after that read:
   * a slow read (a CDC call that hangs until its timeout) must not leave the
   * screen greyed out.
   */
  async function run(action: () => Promise<string | void>): Promise<void> {
    if (busy) return;
    busy = true;
    setBusy(true);
    try {
      const said = await action();
      if (said) setStatus(said, 'ok');
    } catch (e) {
      setStatus(messageFor(e), 'error');
    } finally {
      busy = false;
      setBusy(false);
      await load();
    }
  }

  /**
   * Switches the action controls of the screen.
   *
   * Call: `setBusy(true)` while something runs.
   * Output: none; controls marked `data-locked` stay off.
   */
  function setBusy(on: boolean): void {
    const controls = document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('#screen-skills button.act, #screen-skills input[type="checkbox"], #skills-update-all, #skills-refresh');
    for (const b of Array.from(controls)) b.disabled = on || b.dataset.locked === 'true';
  }

  /**
   * Reads the screen from the background window and draws it.
   *
   * Call: `await load()`.
   * Output: none; a failure goes to the status line.
   */
  async function load(): Promise<void> {
    const force = forceNext; // Odśwież asks the background window to skip its short cache
    forceNext = false;
    const mine = ++loads;
    stopLoading?.(); // a newer read takes over the spinner
    stopLoading = startLoading(byId('screen-skills'), force ? 'Odświeżam skille i agenty…' : 'Wczytuję skille i agentów…', force); // CDC can take seconds; the screen is blocked until it answers
    try {
      const next = await call('skills.list', { force }, LIST_WAIT_MS) as SkillsView;
      if (mine !== loads) return; // a newer read (Odśwież, another action) answers instead
      view = next;
      draw(view);
      setStatus('', 'info');
    } catch (e) {
      if (mine === loads) setStatus(messageFor(e), 'error');
    } finally {
      if (mine === loads) { stopLoading?.(); stopLoading = null; }
      setBusy(busy);
    }
  }

  /**
   * Downloads one item or all with the Heartwood client.
   *
   * Call: `download('')` for everything, `download('ksiegowa')` for one.
   * Output: none; the client's report lines are shown under the bar.
   */
  function download(name: string): Promise<void> {
    return run(async () => {
      byId('skills-update-all').textContent = 'Pobieranie…';
      const out = await call('skills.update', { name }, UPDATE_WAIT_MS) as { ok: boolean; report: string[] };
      fill('skills-report', out.report.map((l) => el('li', l)));
      if (!out.ok) throw new Error('UPDATE_FAILED');
      return 'Pobrano zmiany.';
    });
  }

  /**
   * Turns an item off or on for the person ("U mnie").
   *
   * Call: `setOff(item, true)`.
   * Expects: an item with an id.
   * Output: none; CDC is asked, then the disk follows at once.
   */
  function setOff(i: GalleryItem, off: boolean): Promise<void> {
    return run(async () => {
      const out = await call('skills.setOff', { kind: i.kind, id: i.id!, name: i.name, off }, UPDATE_WAIT_MS) as { ok: boolean; report: string[] };
      fill('skills-report', out.ok ? [] : out.report.map((l) => el('li', l)));
      return off ? `„${i.title}” wyłączony u Ciebie.` : `„${i.title}” włączony u Ciebie.`;
    });
  }

  /**
   * Installs or upgrades a catalog item for the company, then shows it.
   *
   * Call: `forFirm(offer, 'skills.install')`.
   * Output: none; on success "Zainstalowane" opens with the item selected
   * (when the person gets it), and the client's report is shown when the
   * download failed.
   */
  function forFirm(o: Pick<OfferItem, 'kind' | 'catalogKey' | 'handle'>, method: 'skills.install' | 'skills.upgrade'): Promise<void> {
    return run(async () => {
      const out = await call(method, { kind: o.kind, key: o.catalogKey }, UPDATE_WAIT_MS) as FirmInstallResult;
      fill('skills-report', out.ok ? [] : out.report.map((l) => el('li', l)));
      panel = 'zainstalowane';
      selected = `${o.kind}:${o.handle}`;
      const what = method === 'skills.install' ? 'Zainstalowano' : 'Zaktualizowano';
      return out.ok ? `${what} „${out.title}” dla firmy i pobrano zmiany.` : `${what} „${out.title}” dla firmy. Pobieranie się nie udało; kliknij „Pobierz”.`;
    });
  }

  /**
   * Opens the window that asks before removing an item from the company.
   *
   * Call: `askRemove(item)` from "Usuń z firmy".
   * Output: none; "Usuń z firmy" in the window starts `removeFromFirm`.
   */
  function askRemove(i: GalleryItem): void {
    if (busy || !view) return;
    const c = removeConfirmation(i, view.items);
    removing = i;
    byId('remove-title').textContent = c.title;
    byId('remove-lines').replaceChildren(...c.lines.map((line) => el('p', line)));
    byId('remove-confirm').textContent = c.button;
    byId<HTMLDialogElement>('remove-dialog').showModal();
  }

  /**
   * Removes a catalog item from the company, then shows the list.
   *
   * Call: `await removeFromFirm(item)` after the window was confirmed.
   * Output: none; on success the removed item leaves the list and the
   * details at once (the details show the newly selected row, or nothing),
   * then the list of "Zainstalowane" is read again and shown with its
   * first row focused, and the client's report when the download failed.
   */
  async function removeFromFirm(i: GalleryItem): Promise<void> {
    let done = false;
    await run(async () => {
      const out = await call('skills.uninstall', { kind: i.kind, id: i.id!, name: i.name }, UPDATE_WAIT_MS) as { ok: boolean; report: string[] };
      fill('skills-report', out.ok ? [] : out.report.map((l) => el('li', l)));
      done = true;
      selected = null;
      opened = false;
      // the list is read again only after this; until then the removed item must not stay in the details
      if (view) {
        view = { ...view, items: view.items.filter((x) => x.key !== i.key) };
        draw(view);
        setBusy(true);
      }
      return out.ok ? `Usunięto „${i.title}” z firmy i pobrano zmiany.` : `Usunięto „${i.title}” z firmy. Pobieranie się nie udało; kliknij „Pobierz”.`;
    });
    if (done) byId('skills-rows').querySelector<HTMLButtonElement>('.row-open[tabindex="0"]')?.focus();
  }

  /**
   * Builds the "U mnie" switch of an item.
   *
   * Call: `toggle(item, 'row')` in a row, `toggle(item, 'detail')` in the details.
   * Output: the switch (with the note of a locked one in the details), or
   * `[]` when the item has none.
   */
  function toggle(i: GalleryItem, where: 'row' | 'detail'): HTMLElement[] {
    if (!i.toggle) return [];
    const label = document.createElement('label');
    label.className = where === 'row' ? 'row-switch' : 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = i.toggle.on;
    const locked = i.toggle.lockedBy.length > 0;
    if (locked) input.dataset.locked = 'true';
    input.disabled = locked || busy;
    input.addEventListener('change', () => void setOff(i, !input.checked));
    if (where === 'row') {
      input.setAttribute('aria-label', `Włączony u mnie: ${i.title}`);
      label.title = locked ? `Włączony u mnie: ${lockedText(i.toggle.lockedBy)}` : 'Włączony u mnie: włącz albo wyłącz tylko u siebie';
      const wrap = el('span', '', 'switch');
      wrap.append(input);
      label.append(wrap, el('span', 'Włączony u mnie'));
      return [label];
    }
    label.append(input, el('span', 'Włączony u mnie'));
    return locked ? [label, el('span', lockedText(i.toggle.lockedBy), 'locked')] : [label];
  }

  /**
   * Draws the whole screen.
   *
   * Call: `draw(view)`.
   * Output: none; without a running company folder only the note.
   */
  function draw(v: SkillsView): void {
    const note = byId('skills-note');
    note.textContent = v.note ?? '';
    note.hidden = v.note === null;
    byId('skills-go-files').hidden = v.ready;
    const pending = v.items.filter((i) => i.pending).length;
    const all = byId<HTMLButtonElement>('skills-update-all');
    all.hidden = !v.ready || pending === 0;
    all.textContent = `Pobierz (${pending})`;
    const lines = v.list ? [v.list.error, v.list.notice, ...v.list.warnings].filter((t): t is string => t !== null) : [];
    if (lines.length > 0 || byId('skills-report').children.length === 0) fill('skills-report', lines.map((l) => el('li', l)));
    const cdc = byId('skills-cdc-note');
    cdc.textContent = v.cdcNote ?? '';
    cdc.hidden = v.cdcNote === null;
    byId('skills-gallery').hidden = !v.ready || v.list === null;
    if (!v.ready || v.list === null) return;
    drawList(v);
  }

  /**
   * Keys of the rows of the open panel, in their order.
   *
   * Call: `rowKeys(view)`.
   * Output: the keys of what the list shows with the filter and search.
   */
  function rowKeys(v: SkillsView): string[] {
    if (panel === 'dostepne') return [...visibleOffers(v.offers, filter, query), ...visibleFindings(v.findings, filter, query)].map((o) => o.key);
    const g = installedGroups(v.items, filter, query);
    return [...g.todo, ...g.rest].map((i) => i.key);
  }

  /**
   * Draws the top (panels with counters, filter), the list of the open
   * panel and the details of the selected row.
   *
   * Call: `drawList(view)`.
   * Output: none.
   */
  function drawList(v: SkillsView): void {
    filter = filterFor(panel, filter, v.findings !== null); // the Platforma may stop listing findings between reads
    const counts = panelCounts(v.items, v.offers, filter, query, v.findings);
    for (const p of PANELS) {
      const b = byId(`skills-panel-${p}`);
      b.setAttribute('aria-selected', String(p === panel));
      b.querySelector('.count')!.textContent = String(counts[p]);
    }
    const shown = panelFilters(panel, v.findings !== null);
    for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#skills-filter button'))) {
      b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
      b.hidden = !shown.includes(b.dataset.filter as SourceFilter);
    }
    drawPanelNote(v);
    selected = keepSelection(rowKeys(v), selected);
    const rows: HTMLElement[] = [];
    if (panel === 'dostepne') {
      rows.push(...visibleOffers(v.offers, filter, query).map(offerRow), ...visibleFindings(v.findings, filter, query).map(findingRow));
    } else {
      const g = installedGroups(v.items, filter, query);
      if (g.todo.length > 0) {
        rows.push(group(`Do zrobienia (${g.todo.length})`), ...g.todo.map(itemRow));
        if (g.rest.length > 0) rows.push(group(`Pozostałe (${g.rest.length})`));
      }
      rows.push(...g.rest.map(itemRow));
    }
    fill('skills-rows', rows);
    const empty = byId('skills-empty');
    empty.textContent = emptyText(panel, filter, query);
    empty.hidden = rows.length > 0;
    byId('skills-rows').hidden = rows.length === 0;
    drawDisabled(v);
    drawSources(v);
    const elsewhere = panel === 'zainstalowane' && inFilter('moje', filter) ? [...v.list!.foreign, ...v.list!.elsewhere] : [];
    byId('skills-elsewhere').hidden = elsewhere.length === 0;
    byId('skills-elsewhere-title').textContent = `Na tym komputerze, nie z Heartwood (${elsewhere.length})`;
    fill('skills-foreign', elsewhere.map((f) => row(el('span', f.name, 'name'), badge(f.kind), badge(f.origin))));
    if (selected === null) opened = false;
    byId('skills-body').dataset.detail = String(opened);
    drawDetail(v);
  }

  /**
   * Draws the note over the list of the open panel.
   *
   * Call: `drawPanelNote(view)`.
   * Output: none; "Dostępne" says why the catalog is missing, or for a
   * person without the admin role who installs.
   */
  function drawPanelNote(v: SkillsView): void {
    const note = byId('skills-panel-note');
    const text = panel !== 'dostepne' ? null
      : filter === 'do-zamowienia' ? 'Skille, które MCS znalazł w repozytoriach zewnętrznych, ale jeszcze ich nie sprawdził. Zainstalować można je dopiero po przyjęciu przez MCS; o przyjęcie prosi admin firmy.'
      : v.catalogNote ?? (v.admin ? null : 'Instaluje dla firmy admin firmy. Tu widzisz, co firma może dostać z katalogu MCS.');
    note.textContent = text ?? '';
    note.hidden = text === null;
    note.dataset.tone = v.catalogNote !== null && panel === 'dostepne' && filter !== 'do-zamowienia' ? 'warn' : 'info';
  }

  /**
   * Builds a group header of the list.
   *
   * Call: `group('Do zrobienia (2)')`.
   * Output: an `<li role="presentation">`.
   */
  function group(text: string): HTMLElement {
    const li = el('li', text, 'market-group');
    li.setAttribute('role', 'presentation');
    return li;
  }

  /**
   * Builds the common part of a row: the button that selects it.
   *
   * Call: `rowShell(key, kind, title, description, marks)`.
   * Expects: the row's key and texts; the marks shown on the right.
   * Output: the `<li role="option">` with its button; a click selects and
   * opens, Enter opens (and in a wide window moves to the details).
   */
  function rowShell(key: string, kind: 'skill' | 'agent', title: string, description: string | null, marks: HTMLElement[]): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'market-row';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(key === selected));
    li.dataset.key = key;
    const open = button('', 'row-open');
    open.tabIndex = key === selected ? 0 : -1;
    const text = el('span', '', 'row-text');
    const line = summary(description);
    text.append(el('span', title, 'row-name'), el('span', line ?? '', line === null ? 'row-summary empty' : 'row-summary'));
    const right = el('span', '', 'row-marks');
    right.append(...marks);
    open.append(kindIcon(kind), text, right);
    open.title = title;
    open.addEventListener('click', () => select(key, true, false));
    open.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      select(key, true, true);
    });
    li.append(open);
    return li;
  }

  /**
   * Builds one row of "Zainstalowane".
   *
   * Call: `itemRow(item)`.
   * Output: the row with its source, state and "U mnie" switch.
   */
  function itemRow(i: GalleryItem): HTMLElement {
    const state = el('span', i.state, 'row-state');
    if (STATE_TODO.has(i.state)) state.dataset.tone = 'todo';
    const li = rowShell(i.key, i.kind, i.title, i.description, [sourceBadge(i.source), state]);
    li.append(...toggle(i, 'row'));
    return li;
  }

  /**
   * Builds one row of "Dostępne".
   *
   * Call: `offerRow(offer)`.
   * Output: the row with its source and what can be done.
   */
  function offerRow(o: OfferItem): HTMLElement {
    const state = el('span', offerState(o), 'row-state');
    if (o.action === 'upgrade') state.dataset.tone = 'todo';
    return rowShell(o.key, o.kind, o.title, o.description, [sourceBadge(o.source), state]);
  }

  /**
   * Builds one row of "Do zamówienia".
   *
   * Call: `findingRow(finding)`.
   * Output: the row with the "Niesprawdzony przez MCS" badge and whether
   * the company asked already.
   */
  function findingRow(f: FindingItem): HTMLElement {
    const state = el('span', findingState(f), 'row-state');
    return rowShell(f.key, f.kind, f.title, f.description, [badge(UNCHECKED_LABEL, { tone: 'todo' }), state]);
  }

  /**
   * Selects a row and shows its details.
   *
   * Call: `select(key, open, focusDetail)`.
   * Expects: a key of the list; `open` switches a narrow window to the
   * details; `focusDetail` moves the focus to the details' title.
   * Output: none.
   */
  function select(key: string, open: boolean, focusDetail: boolean): void {
    if (!view) return;
    selected = key;
    if (open) opened = true;
    for (const li of Array.from(document.querySelectorAll<HTMLLIElement>('#skills-rows .market-row'))) {
      const on = li.dataset.key === key;
      li.setAttribute('aria-selected', String(on));
      li.querySelector<HTMLButtonElement>('.row-open')!.tabIndex = on ? 0 : -1;
    }
    byId('skills-body').dataset.detail = String(opened);
    drawDetail(view);
    if (focusDetail || (open && narrow?.matches)) byId('skill-detail-title').focus();
  }

  /**
   * Moves the selection with the arrow keys.
   *
   * Call: as the keydown handler of the list.
   * Output: none; up and down select the previous or next row (and move
   * the focus to it), Home and End the first and last; Enter on the list
   * opens the selected row.
   */
  function onListKey(e: KeyboardEvent): void {
    if (!view) return;
    const keys = rowKeys(view);
    let next: string | null = null;
    if (e.key === 'ArrowDown') next = moveSelection(keys, selected, 1);
    else if (e.key === 'ArrowUp') next = moveSelection(keys, selected, -1);
    else if (e.key === 'Home') next = keys[0] ?? null;
    else if (e.key === 'End') next = keys.at(-1) ?? null;
    else if (e.key === 'Enter' && e.target === e.currentTarget && selected !== null) {
      e.preventDefault();
      select(selected, true, true);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    select(next, false, false);
    const li = Array.from(document.querySelectorAll<HTMLLIElement>('#skills-rows .market-row')).find((x) => x.dataset.key === next);
    li?.querySelector<HTMLButtonElement>('.row-open')?.focus();
    li?.scrollIntoView?.({ block: 'nearest' });
  }

  /**
   * Draws the agents turned off for everyone (in "Zainstalowane").
   *
   * Call: `drawDisabled(view)`.
   * Output: none; only those of the filter whose name matches the search;
   * the section is hidden when there are none.
   */
  function drawDisabled(v: SkillsView): void {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const list = panel !== 'zainstalowane' ? [] : v.disabled.filter((d) => inFilter(d.source, filter) && words.every((w) => fold(d.title).includes(w)));
    byId('skills-disabled').hidden = list.length === 0;
    fill('skills-disabled-list', list.map((d) => {
      const on = button('Włącz', 'secondary act');
      on.addEventListener('click', () => void run(async () => {
        await call('skills.agentStatus', { id: d.id, status: 'aktywny' });
        return `Agent „${d.title}” włączony. Kliknij „Pobierz”, gdy się pojawi.`;
      }));
      return row(el('span', d.title, 'name'), badge('agent'), el('span', '', 'spacer'), on);
    }));
  }

  /**
   * Draws "Do opublikowania" (in "Zainstalowane"): private ones for "Moje", the
   * company's for "Firma" to a person who may release them, both for
   * "Wszystkie".
   *
   * Call: `drawSources(view)`.
   * Output: none.
   */
  function drawSources(v: SkillsView): void {
    const list = panel !== 'zainstalowane' ? [] : v.sources.filter((s) => (s.scope === 'osoba' ? inFilter('moje', filter) : s.canRelease && inFilter('firma', filter)));
    byId('skills-sources').hidden = list.length === 0;
    byId('sources-hint').textContent = 'Skille i agenci, które możesz opublikować: Twoje prywatne i firmy (jeśli masz prawo).';
    fill('sources-list', list.map((s) => {
      const go = button('Opublikuj…', 'secondary act');
      go.addEventListener('click', () => void openRelease(s));
      return row(
        el('span', s.handle, 'name'), badge(s.kind), badge(s.scope === 'osoba' ? 'Moje' : 'Firma', { source: s.scope === 'osoba' ? 'moje' : 'firma' }),
        ...(s.unsent ? [badge('niewysłane zmiany', { tone: 'todo' })] : []),
        el('span', '', 'spacer'), ...(s.canRelease ? [go] : [badge('tylko admin')]),
      );
    }));
  }

  /**
   * Draws the details of the selected row.
   *
   * Call: `drawDetail(view)`.
   * Output: none; without a selection the hint to pick a row.
   */
  function drawDetail(v: SkillsView): void {
    const item = panel === 'zainstalowane' ? v.items.find((i) => i.key === selected) : undefined;
    const offer = panel === 'dostepne' ? v.offers.find((o) => o.key === selected) : undefined;
    const finding = panel === 'dostepne' ? v.findings?.find((f) => f.key === selected) : undefined;
    const none = item === undefined && offer === undefined && finding === undefined;
    byId('skill-detail-none').hidden = !none;
    byId('skill-detail-body').hidden = none;
    if (item) drawItemDetail(v, item);
    else if (offer) drawOfferDetail(offer);
    else if (finding) drawFindingDetail(finding);
    else reads += 1;
  }

  /**
   * Draws the head of the details: icon, name, badges, description.
   *
   * Call: `drawHead(kind, title, badges, description)`.
   * Output: none.
   */
  function drawHead(kind: 'skill' | 'agent', title: string, badges: HTMLElement[], description: string | null): void {
    const icon = byId('skill-detail-icon');
    icon.textContent = kind === 'agent' ? '◎' : '◈';
    icon.dataset.kind = kind;
    byId('skill-detail-title').textContent = title;
    byId('skill-detail-badges').replaceChildren(...badges);
    const desc = byId('skill-detail-description');
    desc.textContent = description ?? 'brak opisu';
    desc.className = description === null ? 'detail-description muted' : 'detail-description';
  }

  /**
   * Draws "Pochodzenie" and "Zawiera skrypty" of an external item.
   *
   * Call: `drawOrigin(origin)`.
   * Output: none; both are hidden for an item without an origin.
   */
  function drawOrigin(o: CatalogOrigin | null): void {
    byId('skill-detail-origin').hidden = o === null;
    const scripts = byId('skill-detail-scripts');
    scripts.textContent = SCRIPTS_TEXT;
    scripts.hidden = o === null || !o.scripts;
    if (!o) return;
    const facts: HTMLElement[] = [];
    const fact = (term: string, ...value: Node[]): void => {
      const dd = document.createElement('dd');
      dd.append(...value);
      facts.push(el('dt', term), dd);
    };
    fact('Repozytorium', el('span', `github.com/${o.repo}`));
    fact('Ścieżka', o.path === '' ? el('span', '(główny folder repozytorium)', 'muted') : el('code', o.path));
    const link = button('Otwórz w GitHubie', 'link');
    link.addEventListener('click', () => {
      call('skills.openOrigin', { url: originLink(o) })
        .then(() => setStatus('Otwieram GitHuba w przeglądarce.', 'ok'))
        .catch((e: unknown) => setStatus(messageFor(e), 'error'));
    });
    const commit = el('code', shortCommit(o.commit));
    commit.title = o.commit;
    fact('Commit', commit, document.createTextNode(' '), link);
    fact('Licencja', el('span', o.licence ?? 'brak licencji w repozytorium'));
    const file = licencePath(o);
    if (file) fact('Plik licencji', el('code', file));
    fill('skill-detail-origin-facts', facts);
  }

  /**
   * Draws the box of an action for the company (install, upgrade, ask MCS).
   *
   * Call: `drawOfferBox(offer)`; `drawOfferBox(null)` hides it.
   * Output: none.
   */
  function drawOfferBox(o: OfferItem | null): void {
    const box = byId('skill-detail-offer');
    box.hidden = o === null;
    if (!o) return;
    byId('skill-detail-offer-note').textContent = offerNote(o);
    const out: HTMLElement[] = [];
    if (o.action === 'install' || o.action === 'upgrade') {
      const go = button(o.action === 'install' ? 'Zainstaluj dla firmy' : 'Aktualizuj dla firmy', 'act');
      go.addEventListener('click', () => void forFirm(o, o.action === 'install' ? 'skills.install' : 'skills.upgrade'));
      out.push(go);
    } else if (o.action === 'request') {
      const ask = button('Poproś MCS o udostępnienie', 'secondary act');
      ask.addEventListener('click', () => void run(async () => {
        await call('skills.requestAccess', { key: o.catalogKey });
        return 'Otwieram panel firmy w przeglądarce. Prośbę wyślesz przy tej pozycji w „Z katalogu MCS”.';
      }));
      out.push(ask);
    }
    box.dataset.tone = out.length > 0 ? 'act' : 'info';
    byId('skill-detail-offer-actions').replaceChildren(...out);
  }

  /**
   * Draws the details of an item of "Dostępne".
   *
   * Call: `drawOfferDetail(offer)`.
   * Output: none; no preview (the catalog lists no content).
   */
  function drawOfferDetail(o: OfferItem): void {
    reads += 1;
    const avail = o.availableTo === 'on-request' ? [badge('na prośbę', { tone: 'todo' })] : [];
    drawHead(o.kind, o.title, [sourceBadge(o.source, o.origin, true), badge(o.kind), el('span', `wersja ${o.version}`, 'version'), ...avail], o.description);
    byId('skill-detail-toggle').replaceChildren();
    drawOfferBox(o);
    drawOrigin(o.origin);
    const usage = o.kind === 'skill'
      ? `Po instalacji działa sam, gdy pasuje do zadania, albo wpisz w Claude /${o.handle}.`
      : `Po instalacji wybierzesz go przy „Pracuj w Claude” albo wpiszesz @agent-${o.handle}.`;
    byId('skill-detail-usage').replaceChildren(el('p', usage));
    byId('skill-detail-skills-box').hidden = true;
    byId('skill-detail-news').hidden = true;
    byId('skill-detail-preview-note').textContent = 'Treść zobaczysz po instalacji w firmie.';
    byId('skill-detail-preview').hidden = true;
    byId('skill-detail-files-box').hidden = true;
    byId('skill-detail-actions').replaceChildren();
    byId('skill-detail-admin').hidden = true;
  }

  /**
   * Draws "Pochodzenie" of a finding: repository, folder, link to GitHub,
   * licence and number of files; and "Zawiera skrypty (N)".
   *
   * Call: `drawFindingOrigin(finding)`.
   * Output: none; every text from the repository goes in as text.
   */
  function drawFindingOrigin(f: FindingItem): void {
    byId('skill-detail-origin').hidden = false;
    const scripts = byId('skill-detail-scripts');
    scripts.textContent = `Zawiera skrypty (${f.scripts}). Uruchamiają się z uprawnieniami osoby, która użyje skilla; MCS ich jeszcze nie sprawdził.`;
    scripts.hidden = f.scripts === 0;
    const facts: HTMLElement[] = [];
    const fact = (term: string, ...value: Node[]): void => {
      const dd = document.createElement('dd');
      dd.append(...value);
      facts.push(el('dt', term), dd);
    };
    const url = f.url;
    const repo: Node[] = [el('span', `github.com/${f.repo}`)];
    if (url !== null) {
      const link = button('Otwórz w GitHubie', 'link');
      link.addEventListener('click', () => {
        call('skills.openOrigin', { url })
          .then(() => setStatus('Otwieram GitHuba w przeglądarce.', 'ok'))
          .catch((e: unknown) => setStatus(messageFor(e), 'error'));
      });
      repo.push(document.createTextNode(' '), link);
    }
    fact('Repozytorium', ...repo);
    fact('Ścieżka', f.path === '' ? el('span', '(główny folder repozytorium)', 'muted') : el('code', f.path));
    fact('Licencja', el('span', f.licence ?? 'brak licencji w repozytorium'));
    fact('Pliki', el('span', String(f.files)));
    fill('skill-detail-origin-facts', facts);
  }

  /**
   * Asks MCS to accept a finding for the company.
   *
   * Call: `requestFinding(finding)` from "Poproś MCS o przyjęcie".
   * Output: none; the list is read again after every answer, so a refusal
   * for a request already sent or a skill already accepted shows the
   * current state.
   */
  function requestFinding(f: FindingItem): Promise<void> {
    return run(async () => {
      await call('skills.requestFinding', { source: f.sourceId, path: f.path });
      if (view) { // shown at once; the read that follows may take a while
        view = { ...view, findings: markRequested(view.findings, f.key, new Date().toISOString()) };
        draw(view);
      }
      return `Prośba o „${f.title}” wysłana do MCS.`;
    });
  }

  /**
   * Draws the details of a finding of "Do zamówienia".
   *
   * Call: `drawFindingDetail(finding)`.
   * Output: none; no preview and nothing to install: the admin asks MCS,
   * anyone else is told to ask the admin.
   */
  function drawFindingDetail(f: FindingItem): void {
    reads += 1;
    drawHead(f.kind, f.title, [badge(UNCHECKED_LABEL, { tone: 'todo' }), sourceBadge('zewnetrzne'), badge(f.kind)], f.description);
    byId('skill-detail-toggle').replaceChildren();
    const box = byId('skill-detail-offer');
    box.hidden = false;
    byId('skill-detail-offer-note').textContent = findingNote(f);
    const out: HTMLElement[] = [];
    if (f.action === 'request') {
      const ask = button('Poproś MCS o przyjęcie', 'act');
      ask.addEventListener('click', () => void requestFinding(f));
      out.push(ask);
    }
    box.dataset.tone = out.length > 0 ? 'act' : 'info';
    byId('skill-detail-offer-actions').replaceChildren(...out);
    drawFindingOrigin(f);
    byId('skill-detail-usage').replaceChildren(el('p', 'Po przyjęciu przez MCS i instalacji w firmie działa sam, gdy pasuje do zadania.'));
    byId('skill-detail-skills-box').hidden = true;
    byId('skill-detail-news').hidden = true;
    byId('skill-detail-preview-note').textContent = 'Treść zobaczysz w GitHubie albo po przyjęciu przez MCS i instalacji w firmie.';
    byId('skill-detail-preview').hidden = true;
    byId('skill-detail-files-box').hidden = true;
    byId('skill-detail-actions').replaceChildren();
    byId('skill-detail-admin').hidden = true;
  }

  /**
   * Draws the details of an installed item.
   *
   * Call: `drawItemDetail(view, item)`.
   * Output: none; the preview is read from disk in the background.
   */
  function drawItemDetail(v: SkillsView, i: GalleryItem): void {
    const state = badge(i.state, STATE_TODO.has(i.state) ? { tone: 'todo' } : {});
    drawHead(i.kind, i.title, [sourceBadge(i.source, i.origin, true), badge(i.kind), el('span', i.version === null ? 'wersja —' : `wersja ${i.version}`, 'version'), state], i.description);
    byId('skill-detail-toggle').replaceChildren(...toggle(i, 'detail'));
    const upgrade = i.catalogKey === null ? undefined : v.offers.find((o) => o.action === 'upgrade' && o.kind === i.kind && o.catalogKey === i.catalogKey);
    drawOfferBox(upgrade ?? null);
    drawOrigin(i.origin);
    drawUsage(v, i);
    const skillsBox = byId('skill-detail-skills-box');
    skillsBox.hidden = i.kind !== 'agent';
    fill('skill-detail-skills', i.skills.map((name) => {
      const target = v.items.find((x) => x.kind === 'skill' && x.name === name);
      const li = document.createElement('li');
      if (target) {
        const b = button(target.title);
        b.addEventListener('click', () => {
          if (!inFilter(target.source, filter) || !rowKeys(v).includes(target.key)) {
            filter = 'wszystkie';
            query = '';
            byId<HTMLInputElement>('skills-search').value = '';
          }
          selected = target.key;
          drawList(v);
          select(target.key, true, true);
        });
        li.append(b);
      } else li.append(el('span', name));
      return li;
    }));
    if (i.kind === 'agent' && i.skills.length === 0) fill('skill-detail-skills', [el('li', 'Bez skilli albo nieznane (starsze CDC).', 'muted')]);
    byId('skill-detail-news').hidden = false;
    byId('skill-detail-news-title').textContent = i.version === null ? 'Co nowego' : `Co nowego w wersji ${i.version}`;
    const note = byId('skill-detail-note');
    note.textContent = i.note ?? 'Brak notatki do tej wersji.';
    note.className = i.note === null ? 'detail-note muted' : 'detail-note';
    byId('skill-detail-by').textContent = `Opublikował(a): ${i.releasedBy ?? '—'}`;
    drawActions(v, i);
    drawAdmin(v, i);
    void readPreview(i);
  }

  /**
   * Draws "Jak użyć".
   *
   * Call: `drawUsage(view, item)`.
   * Output: none; a skill gets its `/name` to copy, an agent the button
   * that opens Claude with it and the default choice at tasks.
   */
  function drawUsage(v: SkillsView, i: GalleryItem): void {
    const box = byId('skill-detail-usage');
    if (i.kind === 'skill') {
      const command = `/${i.name}`;
      const copy = button('Kopiuj', 'secondary');
      copy.addEventListener('click', () => {
        navigator.clipboard.writeText(command)
          .then(() => setStatus(`Skopiowano ${command}.`, 'ok'))
          .catch(() => setStatus('Nie udało się skopiować. Zaznacz polecenie i skopiuj ręcznie.', 'error'));
      });
      box.replaceChildren(el('p', 'Działa sam, gdy pasuje do zadania, albo wpisz w Claude:'), el('code', command), copy);
      return;
    }
    if (!i.onDisk) {
      box.replaceChildren(el('p', 'Pobierz agenta, żeby pracować z nim w Claude.'));
      return;
    }
    const go = button('Pracuj w Claude z tym agentem', 'act');
    go.addEventListener('click', () => void run(async () => {
      await call('skills.openAgent', { name: i.name });
      return 'Otwieram Claude.';
    }));
    const parts: HTMLElement[] = [el('p', `W Claude agent działa po wpisaniu @agent-${i.name}. Przy zadaniu wybierzesz go w „Pracuj w Claude”.`), go];
    if (v.defaultAgent === i.name) parts.push(badge('domyślny przy zadaniach'));
    else {
      const def = button('Ustaw jako domyślnego przy zadaniach', 'secondary act');
      def.addEventListener('click', () => void run(async () => {
        await call('skills.setDefaultAgent', { name: i.name });
        return `Domyślny agent: ${i.title}.`;
      }));
      parts.push(def);
    }
    box.replaceChildren(...parts);
  }

  /**
   * Draws the actions under the preview: download, release.
   *
   * Call: `drawActions(view, item)`.
   * Output: none.
   */
  function drawActions(v: SkillsView, i: GalleryItem): void {
    const out: HTMLElement[] = [];
    if (i.pending) {
      const pull = button(i.disk === 'do usunięcia' ? 'Usuń z komputera' : 'Pobierz', 'act');
      pull.addEventListener('click', () => void download(i.name));
      out.push(pull);
    }
    const source = i.release && v.sources.find((s) => s.kind === i.release!.kind && s.scope === i.release!.scope && s.handle === i.release!.handle);
    if (source) {
      const rel = button('Opublikuj nową wersję…', 'secondary act');
      rel.addEventListener('click', () => void openRelease(source));
      out.push(rel);
    }
    byId('skill-detail-actions').replaceChildren(...out);
  }

  /**
   * Draws what is done for everyone (admin) or to the person's own agent,
   * apart from "U mnie": the switch of an agent and "Usuń z firmy" of a
   * catalog item.
   *
   * Call: `drawAdmin(view, item)`.
   * Output: none; hidden when the person may do neither.
   */
  function drawAdmin(v: SkillsView, i: GalleryItem): void {
    const box = byId('skill-detail-admin');
    const s = i.status?.canEdit ? i.status : null;
    const removable = canRemoveFromFirm(i, v.admin);
    box.hidden = !s && !removable;
    if (!s && !removable) return;
    const firm = s === null || s.scope === 'firma';
    const what = i.kind === 'agent' ? 'Agent' : 'Skill';
    byId('skill-detail-admin-title').textContent = firm ? 'Dla całej firmy (admin)' : 'Twój agent';
    byId('skill-detail-admin-state').textContent = s === null ? `${what} jest zainstalowany dla całej firmy z katalogu MCS.`
      : firm ? (s.on ? 'Agent jest włączony dla wszystkich, którzy go dostają.' : 'Agent jest wyłączony dla wszystkich.')
      : (s.on ? 'Agent jest włączony.' : 'Agent jest wyłączony.');
    const out: HTMLElement[] = [];
    if (s) {
      const b = button(firm ? (s.on ? 'Wyłącz dla całej firmy' : 'Włącz dla całej firmy') : (s.on ? 'Wyłącz agenta' : 'Włącz agenta'), 'secondary act');
      b.addEventListener('click', () => void run(async () => {
        await call('skills.agentStatus', { id: s.id, status: s.on ? 'wylaczony' : 'aktywny' });
        return s.on ? 'Agent wyłączony.' : 'Agent włączony.';
      }));
      out.push(b);
    }
    if (removable) {
      const remove = button('Usuń z firmy', 'secondary danger act');
      remove.addEventListener('click', () => askRemove(i));
      out.push(remove);
    }
    byId('skill-detail-admin-actions').replaceChildren(...out);
  }

  /**
   * Reads and shows the preview of an item.
   *
   * Call: `await readPreview(item)`.
   * Output: none; an item not on disk shows why instead of a text.
   */
  async function readPreview(i: GalleryItem): Promise<void> {
    const mine = ++reads;
    const note = byId('skill-detail-preview-note');
    const pre = byId('skill-detail-preview');
    const filesBox = byId<HTMLDetailsElement>('skill-detail-files-box');
    pre.hidden = true;
    filesBox.hidden = true;
    if (!i.onDisk) {
      note.textContent = i.toggle && !i.toggle.on ? 'Włącz „Włączony u mnie” i pobierz, żeby zobaczyć treść.' : 'Pobierz, żeby zobaczyć treść.';
      return;
    }
    note.textContent = 'Czytam z dysku…';
    try {
      const out = await call('skills.text', { kind: i.kind, name: i.name }) as ItemText;
      if (mine !== reads) return;
      pre.textContent = out.text === '' ? '(pusty plik)' : out.text;
      pre.hidden = false;
      note.textContent = out.truncated
        ? 'Treść z dysku, przycięta do 20 000 znaków. Całość jest w folderze firmy, .claude.'
        : `Treść z dysku (${i.kind === 'skill' ? 'SKILL.md' : 'plik agenta'}, bez nagłówka).`;
      filesBox.hidden = i.kind !== 'skill';
      byId('skill-detail-files-title').textContent = `Pliki skilla (${out.files.length}${out.more ? '+' : ''})`;
      fill('skill-detail-files', out.files.map((f) => el('li', f)));
    } catch (e) {
      if (mine === reads) note.textContent = messageFor(e);
    }
  }

  /**
   * Opens the release window of a source: preview, sending, release.
   *
   * Call: `await openRelease(source)`.
   * Expects: a source of the screen.
   * Output: none; the window shows CDC's preview and releases exactly
   * its files, only when no check rejects.
   */
  async function openRelease(s: SourceView): Promise<void> {
    const dlg = byId<HTMLDialogElement>('release-dialog');
    const target = { kind: s.kind, scope: s.scope, handle: s.handle };
    const send = byId<HTMLButtonElement>('rel-send');
    const release = byId<HTMLButtonElement>('rel-release');
    byId('rel-title').textContent = `Opublikuj ${s.kind === 'agent' ? 'agenta' : 'skill'} „${s.handle}”`;
    byId<HTMLInputElement>('rel-note').value = '';
    let preview: ReleasePreview | null = null;

    /** Shows an error in the window. */
    const fail = (e: unknown): void => {
      const box = byId('rel-error');
      box.textContent = messageFor(e);
      box.hidden = false;
    };

    /** Reads the preview and draws it. */
    const refresh = async (): Promise<void> => {
      byId('rel-error').hidden = true;
      send.disabled = release.disabled = true;
      try {
        const out = await call('skills.preview', target, LIST_WAIT_MS) as { preview: ReleasePreview; unsent: boolean };
        preview = out.preview;
        drawPreview(out.preview, out.unsent);
      } catch (e) {
        preview = null;
        fail(e);
      }
    };

    /** Draws the preview: files, differences, checks and who edits. */
    const drawPreview = (p: ReleasePreview, unsent: boolean): void => {
      byId('rel-pinned').textContent = p.pinned
        ? `Obecnie wydana wersja ${p.pinned.n}. Od niej: ${p.diff.added.length} nowych, ${p.diff.changed.length} zmienionych, ${p.diff.removed.length} usuniętych plików.`
        : 'To będzie pierwsza wersja.';
      const added = new Set(p.diff.added.map((f) => f.path));
      const changed = new Set(p.diff.changed.map((f) => f.path));
      fill('rel-files', p.files.map((f) => row(
        el('span', f.path, 'name'),
        el('span', added.has(f.path) ? 'nowy' : changed.has(f.path) ? 'zmieniony' : 'bez zmian', 'meta'),
      )));
      const blocks = p.pending.map((x) => `Niewysłane zmiany: ${x.path}${x.by ? ` (${x.by}${x.since ? `, od ${x.since}` : ''})` : ''}`);
      fill('rel-checks', [...p.checks.map((c) => el('li', `${c.message}${c.path ? ` — ${c.path}` : ''}`)), ...blocks.map((t) => el('li', t))]);
      const using = byId('rel-extra');
      using.textContent = p.agentsUsing.length ? `Używają go agenci: ${p.agentsUsing.map((a) => a.handle).join(', ')}.` : '';
      using.hidden = p.agentsUsing.length === 0;
      send.hidden = !unsent;
      send.disabled = false;
      release.disabled = p.checks.length > 0 || p.files.length === 0 || unsent;
    };

    send.onclick = async () => {
      send.disabled = true;
      try {
        await call('skills.sendChanges', target, LIST_WAIT_MS);
      } catch (e) {
        fail(e);
      }
      await refresh();
    };
    byId('rel-cancel').onclick = () => dlg.close();
    byId<HTMLFormElement>('rel-form').onsubmit = (e) => {
      e.preventDefault();
      const p = preview;
      if (!p) return;
      release.disabled = true;
      const note = byId<HTMLInputElement>('rel-note').value.trim();
      void (async () => {
        try {
          const out = await call('skills.release', { target, files: p.files, ...(note ? { note } : {}) }, LIST_WAIT_MS) as { n: number };
          dlg.close();
          setStatus(`Wydano wersję ${out.n}. Kliknij „Pobierz”, żeby mieć ją u siebie; inni pobiorą ją sami.`, 'ok');
          await load();
        } catch (err) {
          fail(err);
          await refresh();
        }
      })();
    };
    dlg.showModal();
    await refresh();
  }

  byId('skills-refresh').addEventListener('click', () => { forceNext = true; void run(async () => undefined); });
  byId('skills-update-all').addEventListener('click', () => void download(''));
  byId<HTMLInputElement>('skills-search').addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value;
    if (view) drawList(view);
  });
  for (const p of PANELS) {
    byId(`skills-panel-${p}`).addEventListener('click', () => {
      if (panel === p) return;
      panel = p;
      filter = filterFor(panel, filter, view !== null && view.findings !== null);
      selected = null;
      opened = false;
      if (view) drawList(view);
    });
  }
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#skills-filter button'))) {
    const f = b.dataset.filter as SourceFilter;
    if (!FILTERS.includes(f)) continue;
    b.title = `Pokaż: ${FILTER_LABEL[f]}`;
    b.addEventListener('click', () => {
      filter = f;
      if (view) drawList(view);
    });
  }
  byId('skills-rows').addEventListener('keydown', onListKey);
  /** Back from the details to the list in a narrow window. */
  const back = (): void => {
    opened = false;
    byId('skills-body').dataset.detail = 'false';
    const li = Array.from(document.querySelectorAll<HTMLLIElement>('#skills-rows .market-row')).find((x) => x.dataset.key === selected);
    li?.querySelector<HTMLButtonElement>('.row-open')?.focus();
  };
  byId('skill-detail-back').addEventListener('click', back);
  byId('remove-cancel').addEventListener('click', () => {
    removing = null;
    byId<HTMLDialogElement>('remove-dialog').close();
  });
  byId<HTMLFormElement>('remove-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const i = removing;
    removing = null;
    byId<HTMLDialogElement>('remove-dialog').close();
    if (i) void removeFromFirm(i);
  });
  byId('skills-detail').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow?.matches && opened) back();
  });

  return {
    show: () => {
      setStatus('');
      void load();
    },
    hide: () => {
      view = null;
      opened = false;
      reads += 1;
    },
  };
}
