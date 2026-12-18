// Guided login screen: start → e-mail → code → (folder) → done. Tokens never reach this
// window; the background window keeps them.
import { byId, formValues, messageFor, pickFolder, setBusy, setPath, setStatus, type Call } from '../ui.js';

/** Steps of the guided setup. */
export type LoginStep = 'start' | 'email' | 'code' | 'folder' | 'done';

/** Handle returned by `mountLogin`. */
export interface LoginScreen {
  /** Back to the e-mail step (logged out). */
  reset(): void;
  /** Jump to the work-folder step (logged in, folder missing). */
  showFolder(): void;
  /** The step shown now. */
  step(): LoginStep;
  /** Shows the e-mail on "Gotowe" (also for a restored session; `null`/empty is ignored). */
  setEmail(value: string | null): void;
}

/**
 * Tells whether a session that appeared while the login screen was
 * idle should lead out of it (the app starts on the login screen
 * until the background window answers, then the session is restored).
 *
 * Call: `leavesLogin(false, true, true, 'start')`.
 * Expects: whether the person was logged in before and is now, whether
 * a work folder is set, and the step shown.
 * Output: `true` only for "not logged in -> logged in, folder set" on
 * the start step; a person in the middle of the e-mail, code or folder
 * steps (or on "Gotowe") is never moved.
 */
export function leavesLogin(wasLoggedIn: boolean, isLoggedIn: boolean, hasFolder: boolean, step: LoginStep): boolean {
  return !wasLoggedIn && isLoggedIn && hasFolder && step === 'start';
}

/** The step shown now; kept by `showStep`. */
let shownStep: LoginStep = 'start';

/**
 * Lists the steps this person will really see.
 *
 * Call: `stepsToShow(true)`.
 * Expects: whether the work folder is already set.
 * Output: the steps in order; the folder step is left out when the
 * folder is set (it would be skipped anyway), so the progress bar
 * only shows steps that need an action.
 */
export function stepsToShow(hasFolder: boolean): LoginStep[] {
  return hasFolder ? ['start', 'email', 'code', 'done'] : ['start', 'email', 'code', 'folder', 'done'];
}

/** Tells whether the work folder is set; replaced by `mountLogin`. */
let folderSet: () => boolean = () => false;

/**
 * Shows one step and marks progress.
 *
 * Call: `showStep('code')`.
 * Expects: main.html login markup (`data-pane`, `data-step`).
 * Output: none; the track slides to the step (carousel), the dots mark
 * progress and the step's first input gets focus. Steps that will not be
 * shown are left out; steps off screen are inert (no Tab, no screen reader).
 */
function showStep(step: LoginStep): void {
  const root = byId('screen-login');
  const order = stepsToShow(folderSet());
  root.dataset.step = step;
  shownStep = step;
  root.querySelector<HTMLElement>('.login-track')?.style.setProperty('--i', String(Math.max(0, order.indexOf(step))));
  for (const pane of Array.from(root.querySelectorAll<HTMLElement>('[data-pane]'))) {
    const at = order.indexOf(pane.dataset.pane as LoginStep);
    pane.hidden = at < 0;
    pane.inert = pane.dataset.pane !== step;
  }
  for (const li of Array.from(root.querySelectorAll<HTMLElement>('[data-step]'))) {
    const at = order.indexOf(li.dataset.step as LoginStep);
    li.hidden = at < 0;
    if (at < 0) continue;
    li.dataset.state = at < order.indexOf(step) ? 'done' : at === order.indexOf(step) ? 'current' : 'todo';
  }
  root.querySelector<HTMLElement>(`[data-pane="${step}"] input, [data-pane="${step}"] button`)?.focus({ preventScroll: true });
}

/**
 * Runs one async step with busy state and Polish error messages.
 *
 * Call: `await runStep(form, (values) => ...)`.
 * Expects: an action that may throw rpc errors.
 * Output: none. Values are read BEFORE the form is disabled, because
 * disabled fields are left out of `FormData`.
 */
async function runStep(form: HTMLFormElement, action: (values: Record<string, string>) => Promise<void>): Promise<void> {
  const values = formValues(form);
  setBusy(form, true);
  setStatus('');
  try {
    await action(values);
  } catch (e) {
    setStatus(messageFor(e), 'error');
  } finally {
    setBusy(form, false);
    paintResend(); // enabling the form must not end the cooldown
  }
}

/**
 * Requests a code and moves to the code step.
 *
 * Call: `await sendCode(call, email)`.
 * Expects: an e-mail address.
 * Output: none; the address is shown in the code step.
 */
async function sendCode(call: Call, email: string): Promise<void> {
  const r = await call('login.sendCode', { email });
  byId('email-shown').textContent = r.email;
  showStep('code');
  setStatus('Kod wysłany.', 'ok');
  startResendCooldown();
}

/** Seconds "Wyślij nowy kod" stays off after a code was sent (the server also limits tries). */
const RESEND_COOLDOWN_S = 30;
/** Timer of the running cooldown and when it ends (ms). */
let resendTimer: ReturnType<typeof setInterval> | undefined;
let resendUntil = 0;

/**
 * Shows the cooldown state on "Wyślij nowy kod": off with the seconds left, or on.
 *
 * Call: `paintResend()` after a tick or after a form was re-enabled.
 * Expects: the `#resend` button.
 * Output: none; stops the timer when the cooldown is over.
 */
function paintResend(): void {
  const b = byId<HTMLButtonElement>('resend');
  const left = Math.ceil((resendUntil - Date.now()) / 1000);
  if (left <= 0) clearInterval(resendTimer);
  b.disabled = left > 0;
  b.textContent = left > 0 ? `Wyślij nowy kod (za ${left} s)` : 'Wyślij nowy kod';
}

/**
 * Switches "Wyślij nowy kod" off for `RESEND_COOLDOWN_S` seconds with a countdown.
 *
 * Call: `startResendCooldown()` after a code was sent.
 * Expects: the `#resend` button.
 * Output: none; the button shows the seconds left and comes back on its own.
 */
function startResendCooldown(): void {
  clearInterval(resendTimer);
  resendUntil = Date.now() + RESEND_COOLDOWN_S * 1000;
  paintResend();
  resendTimer = setInterval(paintResend, 1000);
}

/**
 * Wires the folder step: pick, show, then save with "Dalej".
 *
 * Call: `wireFolderStep(call, onDone)` once.
 * Expects: main.html folder-step markup.
 * Output: none; "Dalej" stays disabled until a folder is chosen,
 * then saves it and calls `onDone`.
 */
function wireFolderStep(call: Call, onDone: () => void): void {
  const shown = byId('setup-folder');
  const next = byId<HTMLButtonElement>('setup-folder-next');
  let chosen = '';
  byId('setup-pick-folder').addEventListener('click', () => {
    pickFolder(call, chosen).then((path) => {
      if (path === null) return;
      chosen = path;
      setPath(shown, path);
      next.disabled = false;
      setStatus('');
    }, (e) => setStatus(messageFor(e), 'error'));
  });
  next.addEventListener('click', () => {
    call('config.setWorkFolder', { path: chosen }).then(onDone, (e) => setStatus(messageFor(e), 'error'));
  });
}

/**
 * Wires the guided setup screen.
 *
 * Call: `mountLogin(call, hasFolder)` once at window start.
 * Expects: main.html setup markup; `hasFolder()` tells whether the
 * work folder is already set (then the folder step is skipped).
 * Output: a handle to reset the flow or jump to the folder step.
 */
export function mountLogin(call: Call, hasFolder: () => boolean): LoginScreen {
  folderSet = hasFolder;
  const emailForm = byId<HTMLFormElement>('email-form');
  const codeForm = byId<HTMLFormElement>('code-form');
  let email = '';
  emailForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void runStep(emailForm, (values) => {
      email = values.email ?? '';
      return sendCode(call, email);
    });
  });
  codeForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void runStep(codeForm, async (values) => {
      const r = await call('login.confirm', { code: values.code ?? '' });
      codeForm.reset();
      byId('email-done').textContent = r.email;
      showStep(hasFolder() ? 'done' : 'folder');
    });
  });
  byId('resend').addEventListener('click', () => void runStep(codeForm, () => sendCode(call, email)));
  byId('login-start').addEventListener('click', () => showStep('email'));
  byId('change-email').addEventListener('click', () => showStep('email'));
  wireFolderStep(call, () => showStep('done'));
  showStep('start');
  return {
    reset: () => showStep('start'),
    showFolder: () => showStep('folder'),
    step: () => shownStep,
    /** Fills "Gotowe" for a session that was restored, not typed in (the form never set it). */
    setEmail: (value: string | null) => {
      if (value) byId('email-done').textContent = value;
    },
  };
}
