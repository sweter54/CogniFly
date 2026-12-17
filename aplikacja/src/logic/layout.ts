// Window layout rules (pure, no DOM): how many panes fit a window width
// and how stored pane widths are read and limited.

/** Panes shown at once: sidebar + list + detail, list + detail, or one. */
export type LayoutMode = 'three' | 'two' | 'one';

/** Widths of the two panes the person may resize; the detail pane takes the rest. */
export interface Panes { side: number; list: number }

/** Widths used until the person drags a divider. */
export const DEFAULT_PANES: Panes = { side: 220, list: 320 };
/** Allowed width of the sidebar. */
export const SIDE_RANGE = { min: 200, max: 240 } as const;
/** Smallest list pane in the three-pane mode. */
export const LIST_MIN = 260;
/** Smallest detail pane. */
export const DETAIL_MIN = 340;
/** Width taken by the padding of the content area (2 × 20 px) and the two dividers (2 × 9 px). */
export const CHROME = 58;

/** Windows narrower than this show the sidebar as icons only (the labels take room from the panes). */
export const COMPACT_SIDE_BELOW = 1100;
/** Width of the icon-only sidebar. */
export const COMPACT_SIDE = 56;

/**
 * Whether the sidebar is icon-only for a window width.
 *
 * Call: `sideCompact(window.innerWidth)`.
 * Output: true below `COMPACT_SIDE_BELOW` px (also for zero, negative and NaN widths).
 */
export function sideCompact(width: number): boolean {
  return !(width >= COMPACT_SIDE_BELOW);
}

/**
 * Mode for a window width.
 *
 * Call: `layoutMode(window.innerWidth)`.
 * Output: `three` from 900 px, `two` from 640 px, else `one`
 * (also for zero, negative and NaN widths).
 */
export function layoutMode(width: number): LayoutMode {
  if (width >= 900) return 'three';
  return width >= 640 ? 'two' : 'one';
}

/**
 * Limits pane widths to what the window allows.
 *
 * Call: `clampPanes(panes, window.innerWidth)`.
 * Output: sidebar within `SIDE_RANGE`; the list at least `LIST_MIN`
 * and at most what leaves `DETAIL_MIN` for the detail pane after the
 * padding and dividers (`CHROME`); the minimum wins in a window too
 * small for both.
 */
export function clampPanes(p: Panes, windowWidth: number): Panes {
  const side = Math.min(SIDE_RANGE.max, Math.max(SIDE_RANGE.min, p.side));
  const list = Math.max(LIST_MIN, Math.min(p.list, windowWidth - side - CHROME - DETAIL_MIN));
  return { side, list };
}

/**
 * Reads stored pane widths.
 *
 * Call: `parseLayout(localStorage.getItem('cognifly.layout'))`.
 * Output: the stored numbers, or `DEFAULT_PANES` for missing, broken
 * or non-finite data. The caller limits them with `clampPanes`.
 */
export function parseLayout(raw: string | null): Panes {
  try {
    const v: unknown = JSON.parse(raw ?? '');
    if (typeof v === 'object' && v !== null) {
      const { side, list } = v as Record<string, unknown>;
      if (typeof side === 'number' && typeof list === 'number' && Number.isFinite(side) && Number.isFinite(list)) return { side, list };
    }
  } catch { /* broken storage: defaults */ }
  return { ...DEFAULT_PANES };
}

/**
 * Text to store for pane widths.
 *
 * Call: `localStorage.setItem('cognifly.layout', serializeLayout(p))`.
 * Output: JSON `{"side":n,"list":n}`.
 */
export function serializeLayout(p: Panes): string {
  return JSON.stringify({ side: p.side, list: p.list });
}
