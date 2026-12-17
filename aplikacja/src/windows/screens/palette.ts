// Command palette (⌘K / Ctrl+K): type to jump to a section, a screen or a
// task. The `<dialog>` is modal, so the browser keeps the focus inside it.
// Labels are task titles from CDC: they go into the page via textContent only.
import { filterEntries, paletteEntries, type PaletteEntry } from '../../logic/palette.js';
import type { Task } from '@cognifly/wspolne/api';
import { byId, el } from '../ui.js';

/** What choosing an entry does (the window owns navigation). */
export interface PaletteActions {
  /** The person's tasks now. */
  tasks(): Task[];
  /** Runs the chosen entry. */
  choose(entry: PaletteEntry): void;
}

/** Handle of the mounted palette. */
export interface Palette {
  /** Opens it with an empty text. */
  open(): void;
}

/**
 * Wires the palette dialog.
 *
 * Call: `mountPalette({ tasks, choose })` once at window start.
 * Expects: the `#palette-dialog` markup of main.html.
 * Output: a handle; ↑/↓ move, Enter chooses, Esc closes (native), a click chooses.
 */
export function mountPalette(actions: PaletteActions): Palette {
  const dialog = byId<HTMLDialogElement>('palette-dialog');
  const input = byId<HTMLInputElement>('palette-input');
  const list = byId('palette-list');
  let shown: PaletteEntry[] = [];
  let at = 0;

  /** Marks the selected line for the eye and for screen readers. */
  const mark = (): void => {
    Array.from(list.children).forEach((li, i) => li.setAttribute('aria-selected', String(i === at)));
    const active = list.children[at];
    input.setAttribute('aria-activedescendant', active?.id ?? '');
    active?.scrollIntoView({ block: 'nearest' });
  };

  /** Draws the entries that match the text. */
  const draw = (): void => {
    shown = filterEntries(paletteEntries(actions.tasks()), input.value);
    at = Math.min(at, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((e, i) => {
      const li = el('li', '');
      li.id = `palette-${i}`;
      li.setAttribute('role', 'option');
      li.append(el('span', e.label), el('span', e.hint, 'hint'));
      li.addEventListener('click', () => pick(e));
      return li;
    }));
    mark();
  };

  /** Closes the palette and runs an entry. */
  const pick = (e: PaletteEntry): void => {
    dialog.close();
    actions.choose(e);
  };

  input.addEventListener('input', () => { at = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length > 0) at = (at + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = shown[at];
      if (chosen) pick(chosen);
    }
  });
  return {
    open() {
      if (dialog.open) return;
      input.value = '';
      at = 0;
      draw();
      dialog.showModal();
      input.focus();
    },
  };
}
