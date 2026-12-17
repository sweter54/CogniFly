// Rows of the company list: for each company of the person whether it is
// ready for work in CogniFly, why not, and (for the active one) the state
// of the link. Pure rules, no DOM.
import { reasonText } from './access.js';
import type { Membership } from './api.js';

/** Result of the licence check of one company. */
export type Licence =
  | { state: 'pending' }
  | { state: 'unchecked' }
  | { state: 'active' }
  | { state: 'inactive'; reason: string };

/** State of the link to the tasks of the active company; `''` for the others. */
export type LinkStatus = 'sprawdzam' | 'ok' | 'brak' | 'odmowa' | '';

/** One line of the company list. */
export interface CompanyRow {
  firma: string;
  /** What the person reads: the company's display name, else its id. */
  nazwa: string;
  /** The person's id in this company (data, shown as text). */
  osoba: string;
  active: boolean;
  ready: boolean;
  /** Polish reason the company is not ready; `''` when ready. */
  reason: string;
  link: LinkStatus;
}

/** Reason shown while the licence of a company is being checked. */
export const PENDING_REASON = 'sprawdzam…';

/** Panel text when no company can be used. */
export const NONE_READY_TEXT = 'Żadna firma nie jest gotowa.';

/** Why a company whose tasks are not in CDC yet cannot be used. */
const MODE_REASONS: Record<string, string> = {
  stare: 'zadania tej firmy jeszcze nie działają w CogniFly',
  przerwa: 'przełączanie zadań w toku',
};

/**
 * Reason of a licence result that is not `active`.
 *
 * Call: `licenceReason(licence)`. Output: Polish text.
 */
function licenceReason(licence: Licence): string {
  switch (licence.state) {
    case 'active': return '';
    case 'inactive': return reasonText(licence.reason);
    case 'unchecked': return 'nie sprawdzono';
    case 'pending': return PENDING_REASON;
  }
}

/**
 * Rows of the company list.
 *
 * Call: `companyRows(me.companies, view.company, view.licences, linkStatus(view))`.
 * Expects: the person's companies, the active company, licence
 * results by company (a missing one counts as pending) and the link
 * state of the active company.
 * Output: one row per company, sorted by name. A company is ready
 * when its licence is active and its task mode is `cdc`; the reason
 * is the licence's first, then the mode's. Only the active row has a
 * link state.
 */
export function companyRows(
  companies: readonly Membership[], active: string, licences: Readonly<Record<string, Licence>>, link: LinkStatus,
): CompanyRow[] {
  return [...companies]
    .sort((a, b) => a.firma.localeCompare(b.firma))
    .map((m) => {
      const licence = licences[m.firma] ?? { state: 'pending' as const };
      const reason = licence.state !== 'active' ? licenceReason(licence) : MODE_REASONS[m.tryb] ?? '';
      const isActive = m.firma === active;
      return { firma: m.firma, nazwa: m.nazwa ?? m.firma, osoba: m.osoba, active: isActive, ready: reason === '', reason, link: isActive ? link : '' };
    });
}

/** Polish text of the state of the link. */
const LINK_TEXTS: Record<Exclude<LinkStatus, ''>, string> = {
  sprawdzam: 'sprawdzam połączenie…', ok: 'połączona', brak: 'brak połączenia', odmowa: 'odmowa',
};

/**
 * Status text of a row.
 *
 * Call: `statusText(row)`.
 * Expects: a row of `companyRows`.
 * Output: the active company: `aktywna · <link>`, with ` — <reason>` when it
 * is not ready; another company: `dostępna`, or `niedostępna — <reason>`.
 */
export function statusText(row: CompanyRow): string {
  if (!row.active) return row.ready ? 'dostępna' : `niedostępna — ${row.reason}`;
  const link = row.link === '' ? '' : ` · ${LINK_TEXTS[row.link]}`;
  return `aktywna${link}${row.ready ? '' : ` — ${row.reason}`}`;
}

/**
 * Tells whether the licences must be asked for now.
 *
 * Call: `needsLicenceCheck(listVisible, view.companies, view.licences)` after every redraw.
 * Expects: whether the company list is on screen, the companies and the results so far.
 * Output: true when the list is visible and a company has no result yet
 * (a `pending` one counts as asked, so the check is not repeated).
 */
export function needsLicenceCheck(
  visible: boolean, companies: readonly Membership[], licences: Readonly<Record<string, Licence>>,
): boolean {
  return visible && companies.some((m) => licences[m.firma] === undefined);
}

/**
 * Tells whether the person has no company to work in.
 *
 * Call: `noCompanyReady(rows)`.
 * Expects: rows of `companyRows`.
 * Output: true when there are rows, none is ready and none is still
 * being checked.
 */
export function noCompanyReady(rows: readonly CompanyRow[]): boolean {
  return rows.length > 0 && rows.every((r) => !r.ready && r.reason !== PENDING_REASON);
}

/**
 * The name to show for a company id.
 *
 * Call: `companyLabel(view.companies, view.company)`.
 * Expects: the person's companies and an id.
 * Output: the display name when known, else the id.
 */
export function companyLabel(companies: readonly Membership[], firma: string): string {
  return companies.find((m) => m.firma === firma)?.nazwa ?? firma;
}
