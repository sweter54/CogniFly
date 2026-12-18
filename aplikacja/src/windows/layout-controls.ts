// Window layout controls: draggable dividers (three-pane mode), the ☰
// overlay of the sidebar (two-pane mode). The numbers come from
// `logic/layout.ts`; this file only moves them between the DOM and
// `localStorage` (wrapped in try/catch: storage can be blocked).
import { CHROME, clampPanes, COMPACT_SIDE, DEFAULT_PANES, DETAIL_MIN, layoutMode, LIST_MIN, parseLayout, serializeLayout, sideCompact, type Panes } from '../logic/layout.js';
import { byId } from './ui.js';

const STORAGE_KEY = 'cognifly.layout';
/** Step of a divider moved with the arrow keys. */
const KEY_STEP = 8;

/** Reads the stored widths (null when storage is unavailable or empty). */
function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Stores widths, or forgets them when `panes` is null. Failures are ignored. */
function writeStored(panes: Panes | null): void {
  try {
    if (panes) localStorage.setItem(STORAGE_KEY, serializeLayout(panes));
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage blocked: the layout just is not remembered */ }
}

/**
 * Wires the dividers and the sidebar overlay.
 *
 * Call: `mountLayout()` once at window start.
 * Expects: main.html with `#app`, `#sidebar`, `#menu-toggle`,
 * `#divider-side`, `#divider-list`.
 * Output: none. Widths are applied only in the three-pane mode (other
 * modes use the CSS values); the wanted widths are kept apart from the
 * applied ones, so a window that grows again gets the wanted widths
 * back. Widths are stored only after the person moves a divider.
 */
export function mountLayout(): void {
  const app = byId('app');
  const sidebar = byId('sidebar');
  const toggle = byId<HTMLButtonElement>('menu-toggle');
  let wanted: Panes = parseLayout(readStored());

  /** Puts the wanted widths (limited to the window) into the CSS variables. */
  const apply = (): void => {
    const compact = sideCompact(window.innerWidth);
    app.dataset.compact = String(compact);
    if (layoutMode(window.innerWidth) !== 'three') {
      app.style.removeProperty('--side');
      app.style.removeProperty('--list');
      return;
    }
    const p = clampPanes(wanted, window.innerWidth);
    if (compact) { // icon sidebar: the CSS sets its width, the list may use what is left
      app.style.removeProperty('--side');
      app.style.setProperty('--list', `${Math.max(LIST_MIN, Math.min(p.list, window.innerWidth - COMPACT_SIDE - CHROME - DETAIL_MIN))}px`);
      return;
    }
    app.style.setProperty('--side', `${p.side}px`);
    app.style.setProperty('--list', `${p.list}px`);
  };

  /** Moves a divider by `delta` px from the widths at `from`; `which` picks the pane. */
  const move = (which: 'side' | 'list', from: Panes, delta: number): void => {
    wanted = clampPanes({ ...from, [which]: from[which] + delta }, window.innerWidth);
    apply();
  };

  for (const [id, which] of [['divider-side', 'side'], ['divider-list', 'list']] as const) {
    const divider = byId(id);
    let start: { x: number; panes: Panes } | null = null;
    divider.addEventListener('pointerdown', (e) => {
      divider.setPointerCapture(e.pointerId);
      divider.dataset.dragging = 'true';
      start = { x: e.clientX, panes: clampPanes(wanted, window.innerWidth) };
    });
    divider.addEventListener('pointermove', (e) => {
      if (start) move(which, start.panes, e.clientX - start.x);
    });
    const end = (): void => {
      if (!start) return;
      start = null;
      delete divider.dataset.dragging;
      writeStored(wanted);
    };
    divider.addEventListener('pointerup', end);
    divider.addEventListener('pointercancel', end);
    divider.addEventListener('dblclick', () => {
      wanted = { ...DEFAULT_PANES };
      writeStored(null);
      apply();
    });
    divider.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      move(which, clampPanes(wanted, window.innerWidth), e.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP);
      writeStored(wanted);
    });
  }

  /** Opens or closes the full sidebar over the content (two-pane mode). */
  const setOverlay = (open: boolean): void => {
    sidebar.dataset.open = String(open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOverlay(sidebar.dataset.open !== 'true'));
  for (const item of Array.from(sidebar.querySelectorAll<HTMLElement>('.nav-item'))) {
    if (item !== toggle) item.addEventListener('click', () => setOverlay(false));
  }
  document.addEventListener('click', (e) => {
    if (sidebar.dataset.open === 'true' && !sidebar.contains(e.target as Node)) setOverlay(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sidebar.dataset.open === 'true') setOverlay(false);
  });

  mountSidebarKeys(sidebar);

  window.addEventListener('resize', () => {
    if (!sideCompact(window.innerWidth)) setOverlay(false); // the full sidebar is only an overlay while the sidebar is icon-only
    apply();
  });
  apply();
}

/**
 * Makes the sidebar one stop of the Tab key (the active item) and moves
 * inside it with the arrow keys, so the keyboard reaches the list in one
 * Tab instead of a dozen.
 *
 * Call: `mountSidebarKeys(sidebar)` once. Expects: `.nav-item` buttons, the
 * active one marked `data-active="true"`.
 * Output: none; the item with the tab stop follows `data-active` and
 * the sidebar being shown or hidden.
 */
function mountSidebarKeys(sidebar: HTMLElement): void {
  const all = (): HTMLElement[] => Array.from(sidebar.querySelectorAll<HTMLElement>('.nav-item'));
  const shown = (): HTMLElement[] => all().filter((i) => i.getClientRects().length > 0);
  const sync = (): void => {
    const items = shown();
    const stop = all().find((i) => i.dataset.active === 'true') ?? items[0] ?? all()[0];
    for (const i of all()) i.tabIndex = i === stop ? 0 : -1;
  };
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['data-screen'] }); // login hides the sidebar by CSS
  new MutationObserver(sync).observe(sidebar, { attributes: true, attributeFilter: ['data-active', 'hidden', 'data-open'], subtree: true });
  sidebar.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    const items = shown();
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || (step === 0 && e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, at + step));
    items[to]?.focus();
  });
  sync();
}
