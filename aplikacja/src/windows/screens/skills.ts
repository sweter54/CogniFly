// "Skille i agenci": a gallery of what the person gets (Firma, MCS,
// Moje), with search, cards, the "U mnie" switch, the details of one item
// (how to use it, what is new, a preview of its text) and releasing the
// sources the person edits in Heartwood. All data comes from the
// background window (`skills.*`); nothing here talks to CDC directly.
// Every text written by people (descriptions, notes, previews) goes into
// the page as `textContent` only.
import type { ReleasePreview } from '@cognifly/wspolne/cdc';
import {
  TABS, emptyText, firstTab, fold, lockedText, summary, tabCounts, visible, type GalleryItem, type GalleryTab,
} from '../../logic/gallery.js';
import type { ItemText, SkillsView, SourceView } from '../../logic/skills-service.js';
import { button, byId, el, messageFor, row, setStatus, type Call } from '../ui.js';

/** Time limit of a download (the client may fetch packages). */
const UPDATE_WAIT_MS = 300_000;
/** Time limit of reading the screen (client list, CDC, daemon). */
const LIST_WAIT_MS = 60_000;

/** Words of the tabs and badges. */
const TAB_LABEL: Record<GalleryTab, string> = { firma: 'Firma', mcs: 'MCS', moje: 'Moje' };
const TAB_HINT: Record<GalleryTab, string> = {
  firma: 'Skille i agenci, które firma daje Tobie. „U mnie” wyłącza pozycję tylko u Ciebie.',
  mcs: 'Skille i agenci od MCS, zainstalowane w firmie. „U mnie” wyłącza pozycję tylko u Ciebie.',
  moje: 'Twoje prywatne skille i agenci. Widzisz je tylko Ty.',
};
const SOURCES_HINT: Partial<Record<GalleryTab, string>> = {
  firma: 'Źródła firmy w Heartwood, które możesz wydać. Wydaną wersję każdy dostaje po „Pobierz”.',
  moje: 'Twoje źródła w Heartwood (Prywatne). Po wydaniu wersji kliknij „Pobierz”.',
};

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
 * Call: `fill('skills-grid', cards)`.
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
 * Badges of a card and of the details: source, kind, version, disk.
 *
 * Call: `badges(item)`.
 * Output: the nodes in that order.
 */
function badges(i: GalleryItem): HTMLElement[] {
  return [
    badge(TAB_LABEL[i.tab], { source: i.tab }),
    badge(i.kind),
    el('span', i.version === null ? 'wersja —' : `wersja ${i.version}`, 'version'),
    badge(i.disk, { disk: i.disk }),
  ];
}

/**
 * Icon of a card.
 *
 * Call: `kindIcon(item)`.
 * Output: a decorative span (◈ skill, ◎ agent).
 */
function kindIcon(i: GalleryItem): HTMLElement {
  const s = el('span', i.kind === 'agent' ? '◎' : '◈', 'card-icon');
  s.dataset.kind = i.kind;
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
  let tab: GalleryTab | null = null;
  let query = '';
  /** Key of the item whose details are open, `null` for the gallery. */
  let open: string | null = null;
  /** Counter of preview reads: an older answer is dropped. */
  let reads = 0;

  /**
   * Runs one action with the controls of the screen off.
   *
   * Call: `await run(async () => {...})`.
   * Expects: an action that may throw (its text goes to the status line).
   * Output: none; the screen is read again afterwards, also after a failure.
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
    try {
      view = await call('skills.list', {}, LIST_WAIT_MS) as SkillsView;
      draw(view);
    } catch (e) {
      setStatus(messageFor(e), 'error');
    } finally {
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
   * Expects: a card with an id.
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
   * Builds the "U mnie" switch of an item.
   *
   * Call: `toggle(item)`.
   * Output: the switch with its note, or `[]` when the item has none.
   */
  function toggle(i: GalleryItem): HTMLElement[] {
    if (!i.toggle) return [];
    const label = document.createElement('label');
    label.className = 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = i.toggle.on;
    const locked = i.toggle.lockedBy.length > 0;
    if (locked) input.dataset.locked = 'true';
    input.disabled = locked || busy;
    input.addEventListener('change', () => void setOff(i, !input.checked));
    label.append(input, el('span', 'U mnie'));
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
    if (!v.ready || v.list === null) {
      byId('skills-gallery').hidden = true;
      byId('skills-detail').hidden = true;
      return;
    }
    tab ??= firstTab(v.items);
    const item = open === null ? undefined : v.items.find((i) => i.key === open);
    if (open !== null && !item) open = null;
    byId('skills-gallery').hidden = open !== null;
    byId('skills-detail').hidden = open === null;
    if (item) drawDetail(v, item);
    else drawGallery(v);
  }

  /**
   * Draws the gallery: tabs with counters, cards and the tab's extras.
   *
   * Call: `drawGallery(view)`.
   * Output: none.
   */
  function drawGallery(v: SkillsView): void {
    const t = tab ?? 'firma';
    const counts = tabCounts(v.items, query);
    for (const x of TABS) {
      const b = byId(`skills-tab-${x}`);
      b.setAttribute('aria-selected', String(x === t));
      b.querySelector('.count')!.textContent = String(counts[x]);
    }
    byId('skills-tab-hint').textContent = TAB_HINT[t];
    const cards = visible(v.items, t, query);
    fill('skills-grid', cards.map(card));
    const empty = byId('skills-empty');
    empty.textContent = emptyText(t, query);
    empty.hidden = cards.length > 0;
    drawDisabled(v, t);
    drawSources(v, t);
    const elsewhere = t === 'moje' ? [...v.list!.foreign, ...v.list!.elsewhere] : [];
    byId('skills-elsewhere').hidden = elsewhere.length === 0;
    byId('skills-elsewhere-title').textContent = `Na tym komputerze, nie z Heartwood (${elsewhere.length})`;
    fill('skills-foreign', elsewhere.map((f) => row(el('span', f.name, 'name'), badge(f.kind), badge(f.origin))));
  }

  /**
   * Builds one card.
   *
   * Call: `card(item)`.
   * Output: the `<li>`; a click on it opens the details.
   */
  function card(i: GalleryItem): HTMLElement {
    const li = el('li', '', 'gallery-card');
    const openBtn = button('', 'card-open');
    openBtn.setAttribute('aria-label', `Szczegóły: ${i.title}`);
    const text = summary(i.description);
    const top = el('div', '', 'card-top');
    top.append(kindIcon(i), el('span', i.title, 'card-name'));
    const marks = el('div', '', 'card-badges');
    marks.append(...badges(i));
    openBtn.append(
      top,
      el('p', text ?? 'brak opisu', text === null ? 'card-summary muted' : 'card-summary'),
      marks,
      el('p', i.kind === 'skill' ? 'Działa sam, gdy pasuje do zadania' : 'Wybierz przy „Pracuj w Claude”', 'card-how'),
    );
    openBtn.addEventListener('click', () => showDetail(i.key));
    const foot = el('div', '', 'card-foot');
    foot.append(...toggle(i));
    li.append(openBtn);
    if (foot.children.length > 0) li.append(foot);
    return li;
  }

  /**
   * Draws the agents turned off for everyone in this tab.
   *
   * Call: `drawDisabled(view, tab)`.
   * Output: none; only those whose name matches the search; the
   * section is hidden when there are none.
   */
  function drawDisabled(v: SkillsView, t: GalleryTab): void {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const list = v.disabled.filter((d) => d.tab === t && words.every((w) => fold(d.title).includes(w)));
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
   * Draws "Źródła": private ones in "Moje", the company's in "Firma" for
   * a person who may release them.
   *
   * Call: `drawSources(view, tab)`.
   * Output: none.
   */
  function drawSources(v: SkillsView, t: GalleryTab): void {
    const list = t === 'moje' ? v.sources.filter((s) => s.scope === 'osoba') : t === 'firma' ? v.sources.filter((s) => s.scope === 'firma' && s.canRelease) : [];
    byId('skills-sources').hidden = list.length === 0;
    byId('sources-hint').textContent = SOURCES_HINT[t] ?? '';
    fill('sources-list', list.map((s) => {
      const go = button('Wydaj…', 'secondary act');
      go.addEventListener('click', () => void openRelease(s));
      return row(
        el('span', s.handle, 'name'), badge(s.kind), ...(s.unsent ? [badge('niewysłane zmiany', { disk: 'do pobrania' })] : []),
        el('span', '', 'spacer'), ...(s.canRelease ? [go] : [badge('tylko admin')]),
      );
    }));
  }

  /**
   * Opens the details of an item.
   *
   * Call: `showDetail('skill:faktury')`.
   * Output: none; the gallery is hidden, the details drawn.
   */
  function showDetail(key: string): void {
    open = key;
    if (view) draw(view);
    byId('screen-skills').scrollIntoView?.({ block: 'start' });
  }

  /**
   * Draws the details of one item.
   *
   * Call: `drawDetail(view, item)`.
   * Output: none; the preview is read from disk in the background.
   */
  function drawDetail(v: SkillsView, i: GalleryItem): void {
    const icon = byId('skill-detail-icon');
    icon.textContent = i.kind === 'agent' ? '◎' : '◈';
    icon.dataset.kind = i.kind;
    byId('skill-detail-title').textContent = i.title;
    byId('skill-detail-badges').replaceChildren(...badges(i));
    byId('skill-detail-toggle').replaceChildren(...toggle(i));
    const desc = byId('skill-detail-description');
    desc.textContent = i.description ?? 'brak opisu';
    desc.className = i.description === null ? 'detail-description muted' : 'detail-description';
    drawUsage(v, i);
    const skillsBox = byId('skill-detail-skills-box');
    skillsBox.hidden = i.kind !== 'agent';
    fill('skill-detail-skills', i.skills.map((name) => {
      const target = v.items.find((x) => x.kind === 'skill' && x.name === name);
      const li = document.createElement('li');
      if (target) {
        const b = button(target.title);
        b.addEventListener('click', () => showDetail(target.key));
        li.append(b);
      } else li.append(el('span', name));
      return li;
    }));
    if (i.kind === 'agent' && i.skills.length === 0) fill('skill-detail-skills', [el('li', 'Bez skilli albo nieznane (starsze CDC).', 'muted')]);
    byId('skill-detail-news-title').textContent = i.version === null ? 'Co nowego' : `Co nowego w wersji ${i.version}`;
    const note = byId('skill-detail-note');
    note.textContent = i.note ?? 'Brak notatki do tego wydania.';
    note.className = i.note === null ? 'detail-note muted' : 'detail-note';
    byId('skill-detail-by').textContent = `Wydał(a): ${i.releasedBy ?? '—'}`;
    drawActions(v, i);
    drawAdmin(i);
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
      const rel = button('Wydaj nową wersję…', 'secondary act');
      rel.addEventListener('click', () => void openRelease(source));
      out.push(rel);
    }
    byId('skill-detail-actions').replaceChildren(...out);
  }

  /**
   * Draws the switch of an agent for everyone (admin) or of the person's
   * own agent, apart from "U mnie".
   *
   * Call: `drawAdmin(item)`.
   * Output: none; hidden without a CDC status or the right to change it.
   */
  function drawAdmin(i: GalleryItem): void {
    const box = byId('skill-detail-admin');
    const s = i.status;
    box.hidden = !s || !s.canEdit;
    if (!s || !s.canEdit) return;
    const firm = s.scope === 'firma';
    byId('skill-detail-admin-title').textContent = firm ? 'Dla całej firmy (admin)' : 'Twój agent';
    byId('skill-detail-admin-state').textContent = firm
      ? (s.on ? 'Agent jest włączony dla wszystkich, którzy go dostają.' : 'Agent jest wyłączony dla wszystkich.')
      : (s.on ? 'Agent jest włączony.' : 'Agent jest wyłączony.');
    const b = button(firm ? (s.on ? 'Wyłącz dla całej firmy' : 'Włącz dla całej firmy') : (s.on ? 'Wyłącz agenta' : 'Włącz agenta'), 'secondary act');
    b.addEventListener('click', () => void run(async () => {
      await call('skills.agentStatus', { id: s.id, status: s.on ? 'wylaczony' : 'aktywny' });
      return s.on ? 'Agent wyłączony.' : 'Agent włączony.';
    }));
    byId('skill-detail-admin-actions').replaceChildren(b);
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
      note.textContent = i.toggle && !i.toggle.on ? 'Włącz „U mnie” i pobierz, żeby zobaczyć treść.' : 'Pobierz, żeby zobaczyć treść.';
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
    byId('rel-title').textContent = `Wydaj ${s.kind === 'agent' ? 'agenta' : 'skill'} „${s.handle}”`;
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

  byId('skills-refresh').addEventListener('click', () => void run(async () => undefined));
  byId('skills-update-all').addEventListener('click', () => void download(''));
  byId<HTMLInputElement>('skills-search').addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value;
    if (view && open === null) drawGallery(view);
  });
  for (const t of TABS) {
    byId(`skills-tab-${t}`).addEventListener('click', () => {
      tab = t;
      if (view) drawGallery(view);
    });
  }
  byId('skill-detail-back').addEventListener('click', () => {
    open = null;
    reads += 1;
    if (view) draw(view);
  });

  return {
    show: () => {
      setStatus('');
      void load();
    },
    hide: () => {
      view = null;
      open = null;
    },
  };
}
