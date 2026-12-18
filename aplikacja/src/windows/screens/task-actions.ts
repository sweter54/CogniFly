// Actions of one task, built from `actionsFor` (spec §3.5): a list of
// rows (label + what it does), and one dialog for the forms: a reason,
// a person, and "Oddaj do akceptacji" with an optional "Wynik" and,
// after `ZLY_AKCEPTUJACY`, the acceptor picker. The dialog is outside
// the redrawn list, so a refresh never clears what is typed.
// Person text is shown with textContent only: it is data.
import type { Person, Task } from '@cognifly/wspolne/api';
import { ACTION_HINTS, acceptorFirst, dialogStillValid, NEW_THREAD_HINT } from '../../logic/action-info.js';
import { actionLabel, actionsFor, mainAction, needsAcceptorChoice, type Action } from '../../logic/actions.js';
import { type IconName } from '../../logic/action-icons.js';
import { cleanSessionTitle } from '../../logic/claude-link.js';
import { agentOptions, type AgentOption } from '../../logic/skills.js';
import { RpcError } from '../../logic/rpc.js';
import { armed, button, byId, el, icon, messageFor, setStatus, type Call } from '../ui.js';

/** Outcome message of a user action. */
export type Outcome = { text: string; kind: 'ok' | 'error' };
/**
 * Runs an action that changes tasks (reloads the list); `onError`
 * may handle a failure itself (returns true) instead of the message.
 */
export type Act = (action: () => Promise<Outcome>, onError?: (e: unknown) => boolean) => Promise<void>;
/** Runs an action that only shows its outcome. */
export type Report = (action: () => Promise<Outcome>) => Promise<void>;

/** What the buttons of one task need. */
export interface CardContext {
  /** The person's `sub` (null when unknown). */
  sub: string | null;
  /** Claude session id of the task on this computer, if any. */
  thread: string | undefined;
  /** The task was taken with "Biorę" in this app run. */
  takenHere: boolean;
  call: Call;
  act: Act;
  report: Report;
  /** Company people (with `sub`), fetched once per window. */
  people: () => Promise<Person[]>;
}

/** The open form of a task (shown in the dialog). */
interface Draft {
  form: 'reason' | 'person' | 'submit' | 'session';
  action: Action;
  /** Session form: open a new session (not the remembered thread). */
  newThread?: boolean;
  /** Session form: dialog heading when it differs from the action's label. */
  heading?: string;
  text: string;
  /** Chosen person(s) (`sub`s). */
  picked: string[];
  /** The acceptor picker is shown (after `ZLY_AKCEPTUJACY`). */
  askAcceptor: boolean;
}

/** Open forms by task id. */
const drafts = new Map<string, Draft>();
/** Task whose form the dialog shows now. */
let dialogTask: string | null = null;

/** Confirmation questions of the final one-click actions. */
const CONFIRM: Partial<Record<Action, string>> = {
  zakoncz: 'Na pewno zakończyć?', zaakceptuj: 'Na pewno zaakceptować?', anuluj: 'Na pewno anulować zadanie?',
};

/**
 * Finds a control inside a task item.
 * Call: `part(li, '.action-list')`. Expects: the task template markup.
 * Output: the element.
 */
function part<T extends HTMLElement>(li: HTMLElement, selector: string): T {
  return li.querySelector(selector) as T;
}

/**
 * Closes the action dialog when it belongs to a task that is no longer shown.
 *
 * Call: `closeActionDialogUnless(shownTaskId)` after every redraw of the detail pane.
 * Output: none.
 */
export function closeActionDialogUnless(shownTaskId: string | null): void {
  if (dialogStillValid(dialogTask, shownTaskId)) return;
  if (dialogTask) drafts.delete(dialogTask);
  byId<HTMLDialogElement>('action-dialog').close();
}

/**
 * Shows a message inside the dialog (the status line is behind the backdrop).
 *
 * Call: `dialogError(text)`; `dialogError('')` clears it. Output: none.
 */
function dialogError(text: string): void {
  const p = byId('dlg-error');
  p.textContent = text;
  p.hidden = text === '';
}

/**
 * Sends from the dialog with the send button locked until the answer
 * (a double click must not send twice); errors stay inside the dialog.
 *
 * Call: `send(ctx, work)` where `work` returns the outcome. Output: none.
 */
function sendFromDialog(ctx: CardContext, work: () => Promise<Outcome>, onError?: (e: unknown) => boolean): Promise<void> {
  const btn = byId<HTMLButtonElement>('dlg-send');
  btn.disabled = true;
  dialogError('');
  return ctx.act(work, (e) => {
    if (onError?.(e)) return true;
    dialogError(messageFor(e));
    return true;
  }).finally(() => { btn.disabled = false; });
}

/** Actions that are rare or final: with two or more of them they sit under "Więcej". */
const RARE: ReadonlySet<Action> = new Set<Action>(['przekaz', 'zmien_kandydatow', 'nie_moge', 'zakoncz', 'anuluj']);

/** Ids of cards whose "Więcej" is open (the card is redrawn on every refresh). */
const moreOpen = new Set<string>();

/**
 * The "Więcej" row: the rare actions folded into one disclosure.
 *
 * Call: `moreRow(rows, li)`. Expects: the rows of the rare actions.
 * Output: the `<li>` spanning the whole grid; it stays open across redraws of the card.
 */
function moreRow(rows: HTMLLIElement[], li: HTMLElement): HTMLLIElement {
  const key = li.dataset.id ?? '';
  const item = document.createElement('li');
  item.className = 'action-item more';
  const d = document.createElement('details');
  d.open = moreOpen.has(key);
  d.addEventListener('toggle', () => { if (d.open) moreOpen.add(key); else moreOpen.delete(key); });
  const sum = document.createElement('summary');
  sum.textContent = 'Więcej';
  const list = document.createElement('ul');
  list.className = 'action-list more-list';
  list.append(...rows);
  d.append(sum, list);
  item.append(d);
  return item;
}

/**
 * Builds the action rows of a task.
 *
 * Call: `wireActions(li, task, ctx)` for the card of the selected task.
 * Expects: the task template markup with `.action-list`.
 * Output: none; one row per action of `actionsFor` in table order;
 * "Pracuj w Claude" with a local thread gets a second row "Nowy
 * wątek". An open dialog stays open (and is closed when its action is
 * no longer allowed for the task).
 */
export function wireActions(li: HTMLElement, task: Task, ctx: CardContext): void {
  const actions = actionsFor(task, ctx.sub, { hasThread: ctx.thread !== undefined, takenHere: ctx.takenHere });
  const main = mainAction(actions);
  const ordered = main ? [main, ...actions.filter((a) => a !== main)] : actions; // the main button leads, whatever the order of the roles
  const shown = ordered.filter((a) => !RARE.has(a)).flatMap((a) => rowsFor(task, a, ctx, a === main));
  const rare = actions.filter((a) => RARE.has(a)).flatMap((a) => rowsFor(task, a, ctx));
  part<HTMLElement>(li, '.action-list').replaceChildren(...shown, ...(rare.length > 1 ? [moreRow(rare, li)] : rare));
  const draft = drafts.get(task.id);
  if (draft && !actions.includes(draft.action)) {
    drafts.delete(task.id);
    if (dialogTask === task.id) byId<HTMLDialogElement>('action-dialog').close();
  }
}

/**
 * One row of the action list: the button (label only: a final action
 * swaps it for its question) and what it does under it.
 *
 * Call: `actionRow(b, hint)`. Output: the `<li>`.
 */
function actionRow(b: HTMLButtonElement, hint: string): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'action-item';
  b.title = hint; // what the action does: in the tooltip, not under the button
  li.append(b);
  return li;
}

/**
 * An action button: icon and label (the label is its own element, so the
 * "are you sure?" question can replace it without losing the icon).
 *
 * Call: `actionButton('przekaz', 'Przekaż…', true)`. Output: the button.
 */
function actionButton(name: IconName, label: string, primary: boolean): HTMLButtonElement {
  const b = button('', primary ? 'action-btn' : 'action-btn secondary');
  b.append(icon(name), el('span', label, 'label'));
  if (name === 'anuluj') b.dataset.kind = 'danger';
  return b;
}

/**
 * The row(s) of one action.
 *
 * Call: `rowsFor(task, action, ctx, primary)`; `primary` fills the button (the card's main action).
 * Output: one row (two for "Pracuj w Claude" with a thread).
 */
function rowsFor(task: Task, action: Action, ctx: CardContext, primary = false): HTMLLIElement[] {
  const b = actionButton(action, actionLabel(action, ctx.thread !== undefined), primary);
  const question = CONFIRM[action];
  if (question) armed(b, question, () => ctx.act(() => runFinal(task, action, ctx.call)));
  else b.addEventListener('click', () => start(task, action, ctx));
  const rows = [actionRow(b, ACTION_HINTS[action])];
  if (action === 'pracuj_w_claude' && ctx.thread !== undefined) {
    const fresh = actionButton('nowy_watek', 'Nowy wątek', false);
    fresh.addEventListener('click', () => openSessionForm(task, 'pracuj_w_claude', 'Nowy wątek', ctx));
    rows.push(actionRow(fresh, NEW_THREAD_HINT));
  }
  return rows;
}

/**
 * Runs a final one-click action (after its confirmation).
 *
 * Call: `await runFinal(task, 'zakoncz', call)`.
 * Output: the message to show.
 */
async function runFinal(task: Task, action: Action, call: Call): Promise<Outcome> {
  if (action === 'zakoncz') await call('task.finish', { id: task.id });
  else if (action === 'zaakceptuj') await call('task.accept', { id: task.id });
  else await call('task.cancel', { id: task.id });
  const texts: Partial<Record<Action, string>> = { zakoncz: 'Zadanie zakończone.', zaakceptuj: 'Zaakceptowano — zadanie zrobione.' };
  return { text: texts[action] ?? 'Zadanie anulowane.', kind: 'ok' };
}

/**
 * Handles a click on a button without confirmation.
 *
 * Call: `start(task, action, ctx)`.
 * Output: none; "Biorę" and the Claude buttons run at once, the
 * others open their form in the dialog.
 */
function start(task: Task, action: Action, ctx: CardContext): void {
  if (action === 'biore') {
    void ctx.act(async () => {
      await ctx.call('inbox.take', { id: task.id });
      return { text: 'Zadanie jest Twoje.', kind: 'ok' };
    });
    return;
  }
  if (action === 'pracuj_w_claude' || action === 'kontynuuj_tutaj') {
    if (action === 'pracuj_w_claude' && ctx.thread !== undefined) void openClaude(task, false, ctx); // back to the thread: nothing to name
    else openSessionForm(task, action, undefined, ctx);
    return;
  }
  const form: Draft['form'] = action === 'oddaj_do_akceptacji' ? 'submit' : action === 'przekaz' || action === 'zmien_kandydatow' ? 'person' : 'reason';
  const draft: Draft = { form, action, text: '', picked: action === 'zmien_kandydatow' ? [...task.candidates] : [], askAcceptor: action === 'oddaj_do_akceptacji' && acceptorFirst(task, ctx.sub) };
  drafts.set(task.id, draft);
  openForm(task, draft, ctx);
}

/**
 * Asks for a session title before a new Claude session is opened.
 *
 * Call: `openSessionForm(task, action, heading, ctx)`.
 * Output: none; the dialog opens with the task's title as the proposed
 * name (the person may change or clear it).
 */
function openSessionForm(task: Task, action: Action, heading: string | undefined, ctx: CardContext): void {
  const draft: Draft = { form: 'session', action, text: cleanSessionTitle(task.title), picked: [], askAcceptor: false, newThread: true, ...(heading ? { heading } : {}) };
  drafts.set(task.id, draft);
  openForm(task, draft, ctx);
}

/**
 * Wires the session form ("Kontynuuj w Edytorze", "Pracuj w Claude", "Nowy wątek").
 *
 * Call: `sessionForm(form, task, draft, ctx, close)`.
 * Output: none; an empty title opens the session without a name request.
 */
function sessionForm(form: HTMLFormElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const text = byId<HTMLTextAreaElement>('dlg-text');
  byId('dlg-text-row').hidden = false;
  byId('dlg-text-label').textContent = 'Tytuł sesji (Claude zostanie poproszony o nazwanie sesji)';
  byId('dlg-title').textContent = draft.heading ?? actionLabel(draft.action, false);
  text.maxLength = 80;
  text.required = false;
  text.rows = 2;
  text.value = draft.text;
  text.oninput = () => (draft.text = text.value);
  byId<HTMLButtonElement>('dlg-send').textContent = 'Otwórz w Edytorze';
  const agents = mountAgentChoice(ctx);
  form.onsubmit = (e) => {
    e.preventDefault();
    const title = text.value;
    void sendFromDialog(ctx, async () => {
      const agent = agents.selected();
      if (agent?.download) await ctx.call('skills.update', { name: agent.value }, 300_000);
      if (agent) await ctx.call('skills.setDefaultAgent', { name: agent.value || null });
      await ctx.call('task.openInClaude', { id: task.id, newThread: true, title, ...(agent && agent.value ? { agent: agent.value } : {}) });
      close();
      return { text: 'Otwieram nowy wątek w Edytorze — wyślij polecenie.', kind: 'ok' };
    });
  };
}

/**
 * Fills the agent selector of the session form.
 *
 * Call: `const agents = mountAgentChoice(ctx)` when the session form opens.
 * Expects: the dialog markup (`#dlg-agent-row`, `#dlg-agent`).
 * Output: `selected()` gives the chosen option, `undefined` while the
 * selector is hidden (no agents, the company's folder does not run, or
 * the list was not read yet). The row appears when the choices arrive;
 * the agent last chosen for the company is preselected.
 */
function mountAgentChoice(ctx: CardContext): { selected: () => AgentOption | undefined } {
  const row = byId('dlg-agent-row');
  const select = byId<HTMLSelectElement>('dlg-agent');
  let options: AgentOption[] = [];
  row.hidden = true;
  select.replaceChildren();
  void ctx.call('skills.choices', {}).then((choices) => {
    if (!choices.ready || choices.choices.length === 0) return;
    options = agentOptions(choices.choices);
    for (const o of options) select.append(new Option(o.label, o.value));
    select.value = choices.defaultAgent ?? '';
    row.hidden = false;
  }).catch(() => undefined);
  return { selected: () => (row.hidden ? undefined : options.find((o) => o.value === select.value)) };
}

/**
 * Opens Claude for the task (the remembered thread).
 *
 * Call: `await openClaude(task, newThread, ctx)`.
 * Output: none; the outcome goes to the status line.
 */
function openClaude(task: Task, newThread: boolean, ctx: CardContext): Promise<void> {
  return ctx.report(async () => {
    await ctx.call('task.openInClaude', { id: task.id, newThread });
    return { text: newThread ? 'Otwieram nowy wątek w Claude — wyślij polecenie.' : 'Wracam do wątku w Claude.', kind: 'ok' };
  });
}

/**
 * Shows the form of a draft in the dialog and wires it.
 *
 * Call: `openForm(task, draft, ctx)`.
 * Output: none; the dialog opens (or is reconfigured when open).
 */
function openForm(task: Task, draft: Draft, ctx: CardContext): void {
  const dlg = byId<HTMLDialogElement>('action-dialog');
  const form = byId<HTMLFormElement>('dlg-form');
  const close = () => dlg.close();
  dlg.onclose = () => {
    drafts.delete(task.id);
    if (dialogTask === task.id) dialogTask = null;
  };
  dialogError('');
  byId<HTMLButtonElement>('dlg-send').disabled = false;
  byId('dlg-title').textContent = actionLabel(draft.action, false);
  byId<HTMLButtonElement>('dlg-cancel').onclick = close;
  for (const id of ['dlg-text-row', 'dlg-person-row', 'dlg-acceptor-row', 'dlg-agent-row']) byId(id).hidden = true;
  byId<HTMLTextAreaElement>('dlg-text').required = false; // a hidden required field would block the submit
  byId<HTMLTextAreaElement>('dlg-text').rows = 3;
  if (draft.form === 'reason') reasonForm(form, task, draft, ctx, close);
  else if (draft.form === 'person') personForm(form, task, draft, ctx, close);
  else if (draft.form === 'session') sessionForm(form, task, draft, ctx, close);
  else submitForm(form, task, draft, ctx, close);
  dialogTask = task.id;
  if (!dlg.open) dlg.showModal();
  const first = form.querySelector<HTMLElement>('label:not([hidden]) textarea, label:not([hidden]) select');
  if (first && !dlg.contains(document.activeElement?.closest('label') ?? null)) first.focus();
}

/**
 * Wires the reason form ("Nie mogę", "Do poprawy").
 *
 * Call: `reasonForm(form, task, draft, ctx, close)`.
 * Output: none; the reason is required (CDC also refuses without
 * one: `WYMAGA_POWODU`).
 */
function reasonForm(form: HTMLFormElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const fix = draft.action === 'do_poprawy';
  const text = byId<HTMLTextAreaElement>('dlg-text');
  byId('dlg-text-row').hidden = false;
  byId('dlg-text-label').textContent = fix ? 'Co poprawić' : 'Dlaczego nie możesz (powód)';
  text.maxLength = 500;
  text.required = true;
  text.value = draft.text;
  text.oninput = () => (draft.text = text.value);
  byId<HTMLButtonElement>('dlg-send').textContent = fix ? 'Odeślij do poprawy' : 'Zwróć jako wolne';
  form.onsubmit = (e) => {
    e.preventDefault();
    const reason = text.value;
    void sendFromDialog(ctx, async () => {
      if (fix) await ctx.call('task.sendBack', { id: task.id, reason });
      else await ctx.call('task.release', { id: task.id, note: reason });
      close();
      return { text: fix ? 'Odesłano do poprawy.' : 'Zwrócono jako wolne.', kind: 'ok' };
    });
  };
}

/**
 * Wires the person form ("Przekaż…", "Zmień kandydatów…").
 *
 * Call: `personForm(form, task, draft, ctx, close)`.
 * Output: none; people come from `people.list` (only those with a
 * `sub`: CDC knows people by it); candidates are a multiple choice.
 */
function personForm(form: HTMLFormElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const select = byId<HTMLSelectElement>('dlg-person');
  const many = draft.action === 'zmien_kandydatow';
  byId('dlg-person-row').hidden = false;
  select.multiple = many;
  byId('dlg-person-label').textContent = many ? 'Kandydaci' : 'Komu';
  byId<HTMLButtonElement>('dlg-send').textContent = many ? 'Zapisz kandydatów' : 'Przekaż';
  fillPeople(select, ctx, draft.picked, many ? null : ctx.sub, 'Wybierz osobę…', { id: task.id, purpose: 'candidates' });
  select.onchange = () => (draft.picked = Array.from(select.selectedOptions).map((o) => o.value).filter(Boolean));
  form.onsubmit = (e) => {
    e.preventDefault();
    const picked = [...draft.picked];
    if (!picked.length) return dialogError('Wybierz osobę z listy.');
    const who = Array.from(select.selectedOptions).map((o) => o.textContent ?? '').filter(Boolean).join(', '); // names for the confirmation
    void sendFromDialog(ctx, async () => {
      if (many) await ctx.call('task.setCandidates', { id: task.id, candidates: picked });
      else await ctx.call('task.release', { id: task.id, to: picked[0]! });
      close();
      return { text: many ? `Zmieniono kandydatów: ${who}.` : `Przekazano: ${who}.`, kind: 'ok' };
    });
  };
}

/**
 * Fills a select with company people that have a `sub`.
 *
 * Call: `fillPeople(select, ctx, picked, skip, empty?, narrow?)`.
 * Expects: `skip` = a `sub` to leave out (me), or null; `narrow` names
 * the task and what the choice is for.
 * Output: none; options are text (names are data), `picked` stays
 * selected. When CDC names the allowed people (`people.allowed`) only
 * they are listed (plus the ones already picked); when it does not
 * answer or narrows nothing, the whole company list is shown.
 */
function fillPeople(select: HTMLSelectElement, ctx: CardContext, picked: string[], skip: string | null, empty = 'Wybierz osobę…', narrow?: { id: string; purpose: 'acceptors' | 'candidates' }): void {
  const allowed = narrow ? ctx.call('people.allowed', narrow).then((r) => r.subs, () => null) : Promise.resolve(null);
  void Promise.all([ctx.people(), allowed]).then(([list, subs]) => {
    const keep = (sub: string) => subs === null || subs.includes(sub) || picked.includes(sub);
    const options = list.filter((p) => p.sub && p.sub !== skip && keep(p.sub)).map((p) => new Option(p.osoba, p.sub, false, picked.includes(p.sub!)));
    select.replaceChildren(...(select.multiple ? [] : [new Option(empty, '')]), ...options);
  }).catch(() => dialogError('Nie udało się pobrać listy osób. Zamknij okno i spróbuj ponownie.'));
}

/**
 * Wires "Oddaj do akceptacji": optional "Wynik", then the acceptor.
 *
 * Call: `submitForm(form, task, draft, ctx, close)`.
 * Output: none; the person list is always shown. Without a choice the
 * send goes without an acceptor (CDC picks the requester); when that
 * cannot work (no requester, or the person is the requester) a choice is
 * required, and so after `ZLY_AKCEPTUJACY` (the controller does not send
 * the same result twice).
 */
function submitForm(form: HTMLFormElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const text = byId<HTMLTextAreaElement>('dlg-text');
  const row = byId('dlg-acceptor-row');
  const select = byId<HTMLSelectElement>('dlg-acceptor');
  byId('dlg-text-row').hidden = false;
  byId('dlg-text-label').textContent = 'Wynik (opcjonalnie)';
  text.maxLength = 4000;
  text.required = false;
  text.value = draft.text;
  text.oninput = () => (draft.text = text.value);
  row.hidden = false; // the list is always there: the default (the requester) is only the first entry when it can accept
  fillPeople(select, ctx, draft.picked, ctx.sub, draft.askAcceptor ? 'Wybierz osobę…' : 'Domyślnie: osoba, która zleciła zadanie', { id: task.id, purpose: 'acceptors' });
  select.onchange = () => (draft.picked = select.value ? [select.value] : []);
  byId<HTMLButtonElement>('dlg-send').textContent = 'Oddaj do akceptacji';
  form.onsubmit = (e) => {
    e.preventDefault();
    const acceptor = draft.picked[0];
    if (draft.askAcceptor && !acceptor) return dialogError('Wybierz, kto ma zaakceptować.');
    void sendSubmit(task, draft, ctx, close, acceptor);
  };
}

/**
 * Sends "Oddaj do akceptacji" and handles the acceptor refusal.
 *
 * Call: `await sendSubmit(task, draft, ctx, close, acceptor)`.
 * Output: none; success closes the dialog and reloads the list;
 * `ZLY_AKCEPTUJACY` shows the picker with the refusal text; other
 * errors show their text.
 */
function sendSubmit(task: Task, draft: Draft, ctx: CardContext, close: () => void, acceptor?: string): Promise<void> {
  return sendFromDialog(ctx, async () => {
    await ctx.call('task.submit', { id: task.id, result: draft.text, ...(acceptor ? { acceptor } : {}) });
    close();
    return { text: 'Oddano do akceptacji.', kind: 'ok' };
  }, (e) => {
    if (!(e instanceof RpcError && needsAcceptorChoice(e.code))) return false;
    draft.askAcceptor = true;
    openForm(task, draft, ctx);
    dialogError(messageFor(e));
    return true;
  });
}
