// The company list: one row per company (name, the person's id there,
// status) with "Wybierz" for a ready company that is not active. Shared by
// the settings screen and the panel shown when the tasks are out of reach.
// Names and ids come from the network: only `textContent`.
import { statusText, type CompanyRow } from '../../logic/company-rows.js';
import { button, el, pathEl } from '../ui.js';

/** Folder of one company's files as Heartwood reports it. */
export interface FolderRow {
  folder: string;
  /** The folder exists on this computer. */
  exists: boolean;
}

/** Folders of the companies by company id (settings only). */
export type CompanyFolders = ReadonlyMap<string, FolderRow>;

/**
 * Draws the rows into a container.
 *
 * Call: `renderCompanyList(root, rows, (firma) => pick(firma), email, folders)`; the
 * person line is left out when it is just the account's e-mail; `folders`
 * (settings only) adds each company's folder, or "brak folderu".
 * Expects: a container element and the rows of `companyRows`.
 * Output: none; the container's content is replaced. Only a ready,
 * not active company gets "Wybierz".
 */
export function renderCompanyList(root: HTMLElement, rows: CompanyRow[], pick: (firma: string) => void, accountEmail: string | null = null, folders: CompanyFolders | null = null): void {
  const list = el('ul', '', 'companies');
  const onePerson = new Set(rows.map((r) => r.osoba)).size === 1 && rows.length > 1; // the same person on every card is said once, not on each
  for (const row of rows) {
    const item = document.createElement('li');
    item.dataset.active = String(row.active);
    item.dataset.ready = String(row.ready);
    if (!row.ready && !row.active) item.title = row.reason; // the reason is also the tooltip of a grayed-out row
    item.append(el('strong', row.active ? `✓ ${row.nazwa}` : row.nazwa, 'company-name'), ...(row.osoba === accountEmail || onePerson ? [] : [el('span', row.osoba, 'company-person')]), el('span', statusText(row), 'company-status'));
    const own = folders?.get(row.firma);
    if (own) {
      const line = el('span', '', 'company-folder');
      if (own.exists) line.append(pathEl('code', own.folder));
      else {
        const none = el('span', 'Brak folderu plików. Poproś administratora firmy o jego założenie.', 'muted');
        none.title = `Dla administratora: heartwood init --org ${row.firma}`;
        line.append(none);
      }
      item.append(line);
    }
    const actions = el('span', '', 'company-actions');
    if (row.ready && !row.active) {
      const choose = button('Wybierz', 'secondary');
      choose.addEventListener('click', () => pick(row.firma));
      actions.append(choose);
    }
    if (actions.childElementCount > 0) item.append(actions);
    list.append(item);
  }
  root.replaceChildren(list);
}
