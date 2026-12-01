// Buttons of one task, built from `actionsFor` (spec §3.5), and their
// forms: a reason, a person, and "Oddaj do akceptacji" with an
// optional "Wynik" and, after `ZLY_AKCEPTUJACY`, the acceptor picker.
// Person text is shown with textContent only: it is data.
import type { Person, Task } from '@cognifly/wspolne/api';
import { actionLabel, actionsFor, needsAcceptorChoice, type Action } from '../../logic/actions.js';
import { RpcError } from '../../logic/rpc.js';
import { armed, button, messageFor, setStatus, type Call } from '../ui.js';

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

/** An open form of a task, kept across redraws of the list. */
interface Draft {
  form: 'reason' | 'person' | 'submit';
  action: Action;
  text: string;
  /** Chosen person(s) (`sub`s). */
  picked: string[];
  /** The acceptor picker is shown (after `ZLY_AKCEPTUJACY`). */
  askAcceptor: boolean;
}

/** Open forms by task id. */
const drafts = new Map<string, Draft>();

/** Confirmation questions of the final one-click actions. */
const CONFIRM: Partial<Record<Action, string>> = {
  zakoncz: 'Na pewno zakończyć?', zaakceptuj: 'Na pewno zaakceptować?', anuluj: 'Na pewno anulować zadanie?',
};

/**
 * Finds a control inside a task item.
 * Call: `part(li, '.reason-form')`. Expects: the task template markup.
 * Output: the element.
 */
function part<T extends HTMLElement>(li: HTMLElement, selector: string): T {
  return li.querySelector(selector) as T;
}

/**
 * Builds the buttons of a task and reopens its open form.
 *
 * Call: `wireActions(li, task, ctx)` for each list item.
 * Expects: the task template markup with `.buttons` and the forms.
 * Output: none; one button per action of `actionsFor` in table
 * order; "Pracuj w Claude" with a local thread gets a second button
 * "Nowy wątek". A form open before a redraw stays open with its text.
 */
export function wireActions(li: HTMLElement, task: Task, ctx: CardContext): void {
  const actions = actionsFor(task, ctx.sub, { hasThread: ctx.thread !== undefined, takenHere: ctx.takenHere });
  const box = part<HTMLElement>(li, '.buttons');
  box.replaceChildren(...actions.flatMap((a) => buttonsFor(li, task, a, ctx)));
  const draft = drafts.get(task.id);
  if (draft && actions.includes(draft.action)) openForm(li, task, draft, ctx);
  else drafts.delete(task.id);
}

/**
 * The button(s) of one action.
 *
 * Call: `buttonsFor(li, task, action, ctx)`.
 * Output: one button (two for "Pracuj w Claude" with a thread).
 */
function buttonsFor(li: HTMLElement, task: Task, action: Action, ctx: CardContext): HTMLButtonElement[] {
  const b = button(actionLabel(action, ctx.thread !== undefined), action === 'biore' || action === 'zaakceptuj' ? '' : 'secondary');
  const question = CONFIRM[action];
  if (question) armed(b, question, () => ctx.act(() => runFinal(task, action, ctx.call)));
  else b.addEventListener('click', () => start(li, task, action, ctx));
  if (action !== 'pracuj_w_claude' || ctx.thread === undefined) return [b];
  const fresh = button('Nowy wątek', 'secondary');
  fresh.addEventListener('click', () => void openClaude(task, true, ctx));
  return [b, fresh];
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
 * Call: `start(li, task, action, ctx)`.
 * Output: none; "Biorę" and the Claude buttons run at once, the
 * others open their form.
 */
function start(li: HTMLElement, task: Task, action: Action, ctx: CardContext): void {
  if (action === 'biore') {
    void ctx.act(async () => {
      await ctx.call('inbox.take', { id: task.id });
      return { text: 'Zadanie jest Twoje.', kind: 'ok' };
    });
    return;
  }
  if (action === 'pracuj_w_claude' || action === 'kontynuuj_tutaj') {
    void openClaude(task, action === 'kontynuuj_tutaj' || ctx.thread === undefined, ctx);
    return;
  }
  const form: Draft['form'] = action === 'oddaj_do_akceptacji' ? 'submit' : action === 'przekaz' || action === 'zmien_kandydatow' ? 'person' : 'reason';
  const draft: Draft = { form, action, text: '', picked: action === 'zmien_kandydatow' ? [...task.candidates] : [], askAcceptor: false };
  drafts.set(task.id, draft);
  openForm(li, task, draft, ctx);
}

/**
 * Opens Claude for the task.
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
 * Shows the form of a draft and wires it.
 *
 * Call: `openForm(li, task, draft, ctx)`.
 * Output: none; the other forms of the task are hidden.
 */
function openForm(li: HTMLElement, task: Task, draft: Draft, ctx: CardContext): void {
  for (const f of ['.reason-form', '.person-form', '.submit-form']) part<HTMLFormElement>(li, f).hidden = true;
  const close = () => {
    drafts.delete(task.id);
    part<HTMLFormElement>(li, `.${draft.form}-form`).hidden = true;
  };
  if (draft.form === 'reason') reasonForm(li, task, draft, ctx, close);
  else if (draft.form === 'person') personForm(li, task, draft, ctx, close);
  else submitForm(li, task, draft, ctx, close);
}

/**
 * Wires the reason form ("Nie mogę", "Do poprawy").
 *
 * Call: `reasonForm(li, task, draft, ctx, close)`.
 * Output: none; the reason is required (CDC also refuses without
 * one: `WYMAGA_POWODU`).
 */
function reasonForm(li: HTMLElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const form = part<HTMLFormElement>(li, '.reason-form');
  const input = part<HTMLInputElement>(form, '.reason');
  const fix = draft.action === 'do_poprawy';
  input.placeholder = fix ? 'Co poprawić' : 'Dlaczego nie możesz (powód)';
  input.setAttribute('aria-label', input.placeholder);
  part<HTMLButtonElement>(form, '.send').textContent = fix ? 'Odeślij do poprawy' : 'Oddaj zadanie';
  input.value = draft.text;
  input.oninput = () => (draft.text = input.value);
  part<HTMLButtonElement>(form, '.cancel').onclick = close;
  form.onsubmit = (e) => {
    e.preventDefault();
    const reason = input.value;
    void ctx.act(async () => {
      if (fix) await ctx.call('task.sendBack', { id: task.id, reason });
      else await ctx.call('task.release', { id: task.id, note: reason });
      close();
      return { text: fix ? 'Odesłano do poprawy.' : 'Zadanie oddane.', kind: 'ok' };
    });
  };
  form.hidden = false;
  if (!document.activeElement?.matches('input, textarea, select')) input.focus();
}

/**
 * Wires the person form ("Przekaż…", "Zmień kandydatów…").
 *
 * Call: `personForm(li, task, draft, ctx, close)`.
 * Output: none; people come from `people.list` (only those with a
 * `sub`: CDC knows people by it); candidates are a multiple choice.
 */
function personForm(li: HTMLElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const form = part<HTMLFormElement>(li, '.person-form');
  const select = part<HTMLSelectElement>(form, '.person');
  const many = draft.action === 'zmien_kandydatow';
  select.multiple = many;
  part<HTMLElement>(form, '.person-label').textContent = many ? 'Kandydaci:' : 'Komu:';
  part<HTMLButtonElement>(form, '.send').textContent = many ? 'Zapisz kandydatów' : 'Przekaż';
  fillPeople(select, ctx, draft.picked, many ? null : ctx.sub);
  select.onchange = () => (draft.picked = Array.from(select.selectedOptions).map((o) => o.value).filter(Boolean));
  part<HTMLButtonElement>(form, '.cancel').onclick = close;
  form.onsubmit = (e) => {
    e.preventDefault();
    const picked = [...draft.picked];
    if (!picked.length) return setStatus('Wybierz osobę z listy.', 'error');
    void ctx.act(async () => {
      if (many) await ctx.call('task.setCandidates', { id: task.id, candidates: picked });
      else await ctx.call('task.release', { id: task.id, to: picked[0]! });
      close();
      return { text: many ? 'Zmieniono kandydatów.' : 'Przekazano.', kind: 'ok' };
    });
  };
  form.hidden = false;
}

/**
 * Fills a select with company people that have a `sub`.
 *
 * Call: `fillPeople(select, ctx, picked, skip)`.
 * Expects: `skip` = a `sub` to leave out (me), or null.
 * Output: none; options are text (names are data), `picked` stays
 * selected.
 */
function fillPeople(select: HTMLSelectElement, ctx: CardContext, picked: string[], skip: string | null): void {
  void ctx.people().then((list) => {
    const options = list.filter((p) => p.sub && p.sub !== skip).map((p) => new Option(p.osoba, p.sub, false, picked.includes(p.sub!)));
    select.replaceChildren(...(select.multiple ? [] : [new Option('Wybierz osobę…', '')]), ...options);
  }).catch(() => undefined);
}

/**
 * Wires "Oddaj do akceptacji": optional "Wynik", then the acceptor.
 *
 * Call: `submitForm(li, task, draft, ctx, close)`.
 * Output: none; the first send goes without an acceptor (CDC picks
 * the default); on `ZLY_AKCEPTUJACY` the person picker appears and
 * the next send names the chosen person (the controller does not
 * send the same result twice).
 */
function submitForm(li: HTMLElement, task: Task, draft: Draft, ctx: CardContext, close: () => void): void {
  const form = part<HTMLFormElement>(li, '.submit-form');
  const result = part<HTMLTextAreaElement>(form, '.result');
  const row = part<HTMLElement>(form, '.acceptor-row');
  const select = part<HTMLSelectElement>(form, '.acceptor');
  result.value = draft.text;
  result.oninput = () => (draft.text = result.value);
  row.hidden = !draft.askAcceptor;
  if (draft.askAcceptor) fillPeople(select, ctx, draft.picked, ctx.sub);
  select.onchange = () => (draft.picked = select.value ? [select.value] : []);
  part<HTMLButtonElement>(form, '.cancel').onclick = close;
  form.onsubmit = (e) => {
    e.preventDefault();
    const acceptor = draft.askAcceptor ? draft.picked[0] : undefined;
    if (draft.askAcceptor && !acceptor) return setStatus('Wybierz, kto ma zaakceptować.', 'error');
    void sendSubmit(li, task, draft, ctx, close, acceptor);
  };
  form.hidden = false;
}

/**
 * Sends "Oddaj do akceptacji" and handles the acceptor refusal.
 *
 * Call: `await sendSubmit(li, task, draft, ctx, close, acceptor)`.
 * Output: none; success closes the form and reloads the list;
 * `ZLY_AKCEPTUJACY` shows the picker with the refusal text; other
 * errors show their text.
 */
function sendSubmit(li: HTMLElement, task: Task, draft: Draft, ctx: CardContext, close: () => void, acceptor?: string): Promise<void> {
  return ctx.act(async () => {
    await ctx.call('task.submit', { id: task.id, result: draft.text, ...(acceptor ? { acceptor } : {}) });
    close();
    return { text: 'Oddano do akceptacji.', kind: 'ok' };
  }, (e) => {
    if (!(e instanceof RpcError && needsAcceptorChoice(e.code))) return false;
    draft.askAcceptor = true;
    openForm(li, task, draft, ctx);
    setStatus(messageFor(e), 'error');
    return true;
  });
}
