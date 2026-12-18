// "Nauka z poprawek": shows what CDC holds about the person's learning
// (proposals waiting for them, the rules in force, their private skills
// and agents), opens Claude with `/cognifly:naucz`, and lets the person
// decide: accept or reject a proposal, delete or undo a rule, undo a
// private skill or bring a newer release of it back. Every change waits for the person's confirmation in a
// window that says what happens to which item; the background window
// does it (`learning.*`) the same way the `/cognifly:naucz-…` commands
// do. Every text written by people or by Claude goes into the page as
// `textContent`.
import {
  confirmation, itemButtons, LEVEL_LABEL, siblingIds, SOURCE_LABEL, type ActionResult, type ItemRow, type LearningAction, type LearningView, type ProposalRow, type RuleRow,
} from '../../logic/learning.js';
import { button, byId, copyText, el, messageFor, setStatus, startLoading, type Call } from '../ui.js';

/** Time limit of a change (a skill's release and download may take a while). */
const CHANGE_WAIT_MS = 300_000;

/** Asks for a change; the screen confirms it first. */
type Ask = (action: LearningAction) => void;

/**
 * Row of buttons.
 *
 * Call: `actions([['Przyjmij', () => …]])`.
 * Output: a `<div class="learn-actions">`; the first button is filled, the others outlined.
 */
function actions(list: [string, () => void][], quiet = false): HTMLElement {
  const row = el('div', '', 'learn-actions');
  list.forEach(([label, run], i) => {
    const danger = label === 'Usuń';
    const b = button(label, danger ? 'secondary danger' : i === 0 && !quiet ? undefined : 'secondary');
    b.addEventListener('click', run);
    row.append(b);
  });
  return row;
}

/** The mounted screen. */
export interface LearningScreen {
  /** Shows the screen and reads it (again: the company may have changed). */
  show(): void;
  /** The window came back to the front: reads again without a spinner, so proposals sent from Claude show up. */
  refreshQuietly(): void;
}

/**
 * Builds the text paragraph of a proposal or rule: `code` spans in the text
 * (the way Claude writes file formats) become code elements, not raw backticks.
 *
 * Call: `learnText(text)`. Expects: any text (it is foreign data: only text nodes are made).
 * Output: the `<p class="learn-text">`; an unpaired backtick stays as it is.
 */
function learnText(text: string): HTMLParagraphElement {
  const p = el('p', '', 'learn-text') as HTMLParagraphElement;
  text.split(/(`[^`\n]+`)/).forEach((part) => {
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) p.append(el('code', part.slice(1, -1)));
    else if (part !== '') p.append(document.createTextNode(part));
  });
  return p;
}

/**
 * Builds the row of a proposal.
 *
 * Call: `proposalItem(row, ask, admin, review)`.
 * Output: the `<li>`: its text, level, source, date and the command
 * to accept it; the person's words or Claude's note it came from. A
 * change of a company skill is accepted only in Claude (the app does not
 * edit its source): the admin gets "Przyjmij w Claude" (`review` opens
 * Claude with `/cognifly:naucz`), the author sees it goes to the admin.
 */
function proposalItem(p: ProposalRow, ask: Ask, admin: boolean, review: () => void, all: ProposalRow[] | null): HTMLLIElement {
  const li = document.createElement('li');
  li.append(learnText(p.text));
  const meta = el('div', '', 'learn-meta');
  const level = el('span', p.firmSkill ? 'Skill firmy' : LEVEL_LABEL[p.level], 'badge');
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
  const reject: [string, () => void] = ['Odrzuć', () => ask({ kind: 'decide', decision: 'odrzuc', proposal: p, others: siblingIds(p, all) })];
  if (!p.firmSkill) li.append(actions([['Przyjmij', () => ask({ kind: 'decide', decision: 'przyjmij', proposal: p, others: siblingIds(p, all) })], reject]));
  else if (admin) {
    li.append(el('p', 'Zmiana skilla firmy: przyjmujesz ją w Claude, który zmieni źródło skilla pod blokadą i wyda jego nową wersję.', 'muted'));
    li.append(actions([['Przyjmij w Claude', review], reject]));
  } else {
    li.append(el('p', 'Trafi do admina firmy: to on przyjmie zmianę skilla firmy. Możesz ją wycofać.', 'muted'));
    li.append(actions([reject]));
  }
  const how = el('div', 'Albo w Claude: ', 'learn-meta');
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
function ruleItem(r: RuleRow, ask: Ask | null, firm: boolean): HTMLLIElement {
  const li = document.createElement('li');
  li.append(learnText(r.text));
  const meta = el('div', '', 'learn-meta');
  meta.append(el('span', `Reguła ${r.id}`));
  if (r.skill) meta.append(el('span', `skill: ${r.skill}`, 'badge'));
  if (r.version) meta.append(el('span', r.version));
  li.append(meta);
  if (ask) {
    const list: [string, () => void][] = [['Usuń', () => ask({ kind: 'deleteRule', rule: r, firm })]];
    if (r.n < r.versions) list.unshift([`Przywróć wersję ${r.n + 1}`, () => ask({ kind: 'redoRule', rule: r, firm })]);
    if (r.n > 1) list.unshift(['Cofnij', () => ask({ kind: 'undoRule', rule: r, firm })]);
    meta.append(actions(list, true)); // a rule's buttons sit on its meta line, all outlined: none of them is the next step
  }
  return li;
}

/**
 * Builds the row of a private skill or agent.
 *
 * Call: `itemRow(item, ask)`.
 * Output: the `<li>`: its name, kind and pinned release; the buttons of `itemButtons`.
 */
function itemRow(i: ItemRow, ask: Ask): HTMLLIElement {
  const li = document.createElement('li');
  const meta = el('div', '', 'learn-meta');
  meta.append(el('strong', i.handle), el('span', i.kind === 'agent' ? 'agent' : 'skill', 'badge'));
  if (i.n !== null) meta.append(el('span', `wydanie ${i.n}`));
  li.append(meta);
  const list = itemButtons(i);
  if (list.length) li.append(actions(list.map(([label, action]) => [label, () => ask(action)])));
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
function render(v: LearningView, ask: Ask, review: () => void): void {
  const note = byId('learning-note');
  note.textContent = v.note ?? '';
  note.hidden = v.note === null;
  const waiting = v.proposals === null ? '' : String(v.proposals.length);
  byId('learning-proposals-count').textContent = waiting;
  byId('learning-proposals-count').hidden = waiting === '';
  byId('learning-count').textContent = v.proposals && v.proposals.length > 0 ? waiting : '';
  fill('learning-proposals', v.proposals, (p) => proposalItem(p, ask, v.admin, review, v.proposals), 'Brak propozycji. Podsumuj notatki w Claude: /cognifly:naucz-podsumuj.');
  fill('learning-firm', v.firm, (r) => ruleItem(r, v.admin ? ask : null, true), 'Firma nie ma jeszcze zasad.');
  fill('learning-mine', v.mine, (r) => ruleItem(r, ask, false), 'Nie masz jeszcze reguł.');
  fill('learning-items', v.items, (i) => itemRow(i, ask), 'Nie masz prywatnych skilli ani agentów.');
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
  /** A change is being done: no second one until it ends. */
  let busy = false;
  /** The change the open window asks about. */
  let pending: LearningAction | null = null;

  /** Opens Claude with `/cognifly:naucz` in the company folder ("Przejrzyj w Claude", "Przyjmij w Claude"). */
  const review = (): void => {
    call('learning.review', {})
      .then(() => setStatus('Otwieram Claude z komendą /cognifly:naucz. Wyślij ją, żeby przejrzeć propozycje.', 'ok'))
      .catch((e) => setStatus(messageFor(e), 'error'));
  };
  const dlg = byId<HTMLDialogElement>('learn-dialog');

  /** Opens the confirmation window of a change. */
  const ask: Ask = (action) => {
    if (busy) return;
    const c = confirmation(action);
    pending = action;
    byId('learn-title').textContent = c.title;
    byId('learn-lines').replaceChildren(...c.lines.map((line) => el('p', line)));
    byId('learn-confirm').textContent = c.button;
    byId('learn-confirm').classList.toggle('danger', action.kind === 'deleteRule');
    dlg.showModal();
  };

  /** Does the confirmed change, says how it went and reads the screen again. */
  async function run(action: LearningAction): Promise<void> {
    busy = true;
    setStatus('Chwileczkę…');
    try {
      const out: ActionResult = action.kind === 'decide'
        ? await call('learning.decide', { id: action.proposal.id, decision: action.decision }, CHANGE_WAIT_MS)
        : action.kind === 'deleteRule'
          ? await call('learning.deleteRule', { id: action.rule.id }, CHANGE_WAIT_MS)
          : action.kind === 'undoRule'
            ? await call('learning.undoRule', { id: action.rule.id }, CHANGE_WAIT_MS)
            : action.kind === 'redoRule'
              ? await call('learning.undoRule', { id: action.rule.id, n: action.rule.n + 1 }, CHANGE_WAIT_MS)
            : action.kind === 'redoItem'
              ? await call('learning.undoItem', { kind: action.item.kind, handle: action.item.handle, n: action.n }, CHANGE_WAIT_MS)
            : await call('learning.undoItem', { kind: action.item.kind, handle: action.item.handle }, CHANGE_WAIT_MS);
      setStatus(out.text, out.ok ? 'ok' : 'error');
    } catch (e) {
      setStatus(messageFor(e), 'error');
    } finally {
      busy = false;
    }
    await load();
  }

  /** Ends the spinner of the read in flight. */
  let stopLoading: (() => void) | null = null;

  /** Reads the view and draws it; a failed read clears the lists and says why. */
  async function load(force = false, quiet = false): Promise<void> {
    const mine = ++latest;
    const refresh = byId<HTMLButtonElement>('learning-refresh');
    refresh.disabled = true;
    stopLoading?.(); // a newer read takes over the spinner
    stopLoading = quiet ? null : startLoading(byId('screen-learning'), force ? 'Odświeżam naukę z poprawek…' : 'Wczytuję naukę z poprawek…', force);
    try {
      const view = await call('learning.list', { force }) as LearningView;
      if (mine === latest) render(view, ask, review);
    } catch (e) {
      if (mine === latest) render({ proposals: null, firm: null, mine: null, mineCount: '', firmCount: '', charLimit: null, items: null, admin: false, note: messageFor(e) }, ask, review);
    } finally {
      if (mine === latest) { refresh.disabled = false; stopLoading?.(); stopLoading = null; }
    }
  }

  byId('learn-cancel').addEventListener('click', () => { pending = null; dlg.close(); });
  byId<HTMLFormElement>('learn-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const action = pending;
    pending = null;
    dlg.close();
    if (action) void run(action);
  });
  byId('learning-refresh').addEventListener('click', () => void load(true));
  byId('learning-review').addEventListener('click', review);
  return { show: () => void load(), refreshQuietly: () => { if (!busy && !dlg.open) void load(true, true); } };
}
