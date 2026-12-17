// The company list: one row per company (name, the person's id there,
// status) with "Wybierz" for a ready company that is not active. Shared by
// the settings screen and the panel shown when the tasks are out of reach.
// Names and ids come from the network: only `textContent`.
import { statusText, type CompanyRow } from '../../logic/company-rows.js';
import { button, el, pathEl } from '../ui.js';

/** Folder of one company's files as the daemon knows it, and what can be done with it. */
export interface FolderRow {
  folder: string;
  /** The person chose this folder (it is not the default one). */
  custom: boolean;
  /** The folder exists on this computer. */
  exists: boolean;
}

/** Folders of the companies and the two actions on them (settings only). */
export interface FolderControls {
  rows: ReadonlyMap<string, FolderRow>;
  /** Picks another folder for a company. */
  change(firma: string): void;
  /** Goes back to the default folder of a company. */
  reset(firma: string): void;
}

/**
 * Draws the rows into a container.
 *
 * Call: `renderCompanyList(root, rows, (firma) => pick(firma), email, folders)`; the
 * person line is left out when it is just the account's e-mail; `folders`
 * (settings only) adds each company's folder with "Zmień folder…" and, for a
 * chosen one, "Domyślny".
 * Expects: a container element and the rows of `companyRows`.
 * Output: none; the container's content is replaced. Only a ready,
 * not active company gets "Wybierz".
 */
export function renderCompanyList(root: HTMLElement, rows: CompanyRow[], pick: (firma: string) => void, accountEmail: string | null = null, folders: FolderControls | null = null): void {
  const list = el('ul', '', 'companies');
  for (const row of rows) {
    const item = document.createElement('li');
    item.dataset.active = String(row.active);
    item.dataset.ready = String(row.ready);
    if (!row.ready && !row.active) item.title = row.reason; // the reason is also the tooltip of a grayed-out row
    item.append(el('strong', row.active ? `✓ ${row.firma}` : row.firma, 'company-name'), ...(row.osoba === accountEmail ? [] : [el('span', row.osoba, 'company-person')]), el('span', statusText(row), 'company-status'));
    const own = folders?.rows.get(row.firma);
    if (own) {
      const line = el('span', '', 'company-folder');
      if (own.exists) line.append(pathEl('code', own.folder), ...(own.custom ? [el('span', ' · wybrany', 'muted')] : []));
      else line.append(el('span', 'brak folderu', 'muted'));
      item.append(line);
    }
    const actions = el('span', '', 'company-actions');
    if (row.ready && !row.active) {
      const choose = button('Wybierz', 'secondary');
      choose.addEventListener('click', () => pick(row.firma));
      actions.append(choose);
    }
    if (folders && own) {
      const change = button('Zmień folder…', 'secondary');
      change.addEventListener('click', () => folders.change(row.firma));
      actions.append(change);
      if (own.custom) {
        const reset = button('Domyślny', 'secondary');
        reset.addEventListener('click', () => folders.reset(row.firma));
        actions.append(reset);
      }
    }
    if (actions.childElementCount > 0) item.append(actions);
    list.append(item);
  }
  root.replaceChildren(list);
}
