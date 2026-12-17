// "Nauka z poprawek": shows what CDC holds about the person's learning
// (proposals waiting for them and the rules in force) and opens Claude
// with `/cognifly:naucz` to review them. Read only: nothing here changes
// a proposal or a rule, and nothing reads Claude's memory files. All
// data comes from the background window (`learning.*`); every text
// written by people or by Claude goes into the page as `textContent`.
import { LEVEL_LABEL, SOURCE_LABEL, type LearningView, type ProposalRow, type RuleRow } from '../../logic/learning.js';
import { button, byId, copyText, el, messageFor, setStatus, type Call } from '../ui.js';

/** The mounted screen. */
export interface LearningScreen {
  /** Shows the screen and reads it (again: the company may have changed). */
  show(): void;
}

/**
 * Builds the row of a proposal.
 *
 * Call: `proposalItem(row)`.
 * Output: the `<li>`: its text, level, source, date and the command
 * to accept it; the person's words or Claude's note it came from.
 */
function proposalItem(p: ProposalRow): HTMLLIElement {
  const li = document.createElement('li');
  li.append(el('p', p.text, 'learn-text'));
  const meta = el('div', '', 'learn-meta');
  const level = el('span', LEVEL_LABEL[p.level], 'badge');
  meta.append(el('strong', `Propozycja ${p.id}`), level, el('span', SOURCE_LABEL[p.source]));
  if (p.date) meta.append(el('span', p.date));
  if (p.skill) meta.append(el('span', `skill: ${p.skill}`));
  if (p.replaces !== undefined) meta.append(el('span', `zastępuje regułę ${p.replaces}`));
  li.append(meta);
  if (p.quote) li.append(el('blockquote', p.quote));
  if (p.note) {
    const details = document.createElement('details');
    details.append(el('summary', `Notatka źródłowa: ${p.note.file}`), el('pre', p.note.text));
    li.append(details);
  }
  const how = el('div', 'Przyjmij w Claude: ', 'learn-meta');
  const copy = button('Kopiuj', 'link');
  copy.addEventListener('click', () => copyText(p.command, 'polecenie'));
  how.append(el('code', p.command, 'command'), copy);
  li.append(how);
  return li;
}

/**
 * Builds the row of a rule.
 *
 * Call: `ruleItem(rule)`.
 * Output: the `<li>`: its text, number, skill and version.
 */
function ruleItem(r: RuleRow): HTMLLIElement {
  const li = document.createElement('li');
  li.append(el('p', r.text, 'learn-text'));
  const meta = el('div', '', 'learn-meta');
  meta.append(el('span', `Reguła ${r.id}`));
  if (r.skill) meta.append(el('span', `skill: ${r.skill}`, 'badge'));
  if (r.version) meta.append(el('span', r.version));
  li.append(meta);
  return li;
}

/**
 * Fills one list, or says it is empty or unread.
 *
 * Call: `fill('learning-mine', rows, ruleItem, 'Nie masz jeszcze reguł.')`.
 * Output: none; `null` rows leave the list empty (the note says why).
 */
function fill<T>(id: string, rows: T[] | null, item: (row: T) => HTMLLIElement, empty: string): void {
  const list = byId(id);
  if (rows === null) list.replaceChildren();
  else if (rows.length === 0) list.replaceChildren(el('li', empty, 'muted'));
  else list.replaceChildren(...rows.map(item));
}

/**
 * Draws the view.
 *
 * Call: `render(view)`.
 * Output: none.
 */
function render(v: LearningView): void {
  const note = byId('learning-note');
  note.textContent = v.note ?? '';
  note.hidden = v.note === null;
  const waiting = v.proposals === null ? '' : String(v.proposals.length);
  byId('learning-proposals-count').textContent = waiting;
  byId('learning-proposals-count').hidden = waiting === '';
  byId('learning-count').textContent = v.proposals && v.proposals.length > 0 ? waiting : '';
  fill('learning-proposals', v.proposals, proposalItem, 'Brak propozycji. Podsumuj notatki w Claude: /cognifly:naucz-podsumuj.');
  fill('learning-firm', v.firm, ruleItem, 'Firma nie ma jeszcze zasad.');
  fill('learning-mine', v.mine, ruleItem, 'Nie masz jeszcze reguł.');
  byId('learning-firm-count').textContent = v.firmCount ? `(${v.firmCount})` : '';
  byId('learning-mine-count').textContent = v.mineCount ? `(${v.mineCount})` : '';
  const chars = byId('learning-chars');
  chars.textContent = v.charLimit === null ? '' : `Reguła może mieć najwyżej ${v.charLimit} znaków (limit firmy).`;
  chars.hidden = v.charLimit === null;
}

/**
 * Mounts the screen.
 *
 * Call: `mountLearning(call)` once.
 * Expects: main.html markup of `#screen-learning`.
 * Output: the screen; reading starts on `show()`.
 */
export function mountLearning(call: Call): LearningScreen {
  /** Number of the latest read; an older answer (another company, an earlier click) is not drawn. */
  let latest = 0;

  /** Reads the view and draws it; a failed read clears the lists and says why. */
  async function load(): Promise<void> {
    const mine = ++latest;
    const refresh = byId<HTMLButtonElement>('learning-refresh');
    refresh.disabled = true;
    try {
      const view = await call('learning.list', {}) as LearningView;
      if (mine === latest) render(view);
    } catch (e) {
      if (mine === latest) render({ proposals: null, firm: null, mine: null, mineCount: '', firmCount: '', charLimit: null, note: messageFor(e) });
    } finally {
      if (mine === latest) refresh.disabled = false;
    }
  }

  byId('learning-refresh').addEventListener('click', () => void load());
  byId('learning-review').addEventListener('click', () => {
    call('learning.review', {})
      .then(() => setStatus('Otwieram Claude z komendą /cognifly:naucz. Wyślij ją, żeby przejrzeć propozycje.', 'ok'))
      .catch((e) => setStatus(messageFor(e), 'error'));
  });
  return { show: () => void load() };
}
