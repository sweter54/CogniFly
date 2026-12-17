// The company list: one row per company (name, the person's id there,
// status) with "Wybierz" for a ready company that is not active. Shared by
// the settings screen and the panel shown when the tasks are out of reach.
// Names and ids come from the network: only `textContent`.
import { statusText, type CompanyRow } from '../../logic/company-rows.js';
import { button, el } from '../ui.js';

/**
 * Draws the rows into a container.
 *
 * Call: `renderCompanyList(root, rows, (firma) => pick(firma), email)`; the
 * person line is left out when it is just the account's e-mail.
 * Expects: a container element and the rows of `companyRows`.
 * Output: none; the container's content is replaced. Only a ready,
 * not active company gets a button.
 */
export function renderCompanyList(root: HTMLElement, rows: CompanyRow[], pick: (firma: string) => void, accountEmail: string | null = null): void {
  const list = el('ul', '', 'companies');
  for (const row of rows) {
    const item = document.createElement('li');
    item.dataset.active = String(row.active);
    item.dataset.ready = String(row.ready);
    if (!row.ready && !row.active) item.title = row.reason; // the reason is also the tooltip of a grayed-out row
    item.append(el('strong', row.active ? `✓ ${row.firma}` : row.firma, 'company-name'), ...(row.osoba === accountEmail ? [] : [el('span', row.osoba, 'company-person')]), el('span', statusText(row), 'company-status'));
    if (row.ready && !row.active) {
      const choose = button('Wybierz', 'secondary');
      choose.addEventListener('click', () => pick(row.firma));
      item.append(choose);
    }
    list.append(item);
  }
  root.replaceChildren(list);
}
