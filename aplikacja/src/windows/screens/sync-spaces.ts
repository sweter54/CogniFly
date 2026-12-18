// "Kopie plików na tym komputerze" in Settings: which spaces of the active
// company are copied to a folder on disk. Ids, folders and states come from
// the daemon: they are data and go into the page via textContent only.
import { fileErrorText, filesViewModel, parseTopics, spaceStatusText, type SpaceRow } from '../../logic/files-view.js';
import type { FilesView } from '../../logic/heartwood.js';
import { RpcError } from '../../logic/rpc.js';
import { button, byId, DAEMON_WAIT_MS, fileCell, fileRow, formValues, prime, runFileAction, setBusy, setStatus, takePrimed, type Call, type Said } from '../ui.js';

/** Handle returned by `mountSyncSpaces`. */
export interface SyncSpaces {
  /** Draws the list (skipped when unchanged; an open question is kept). */
  render(files: FilesView, company: string): void;
}

/** Question asked when unselecting would delete the local folder. */
const UNSELECT_QUESTION = 'Usunąć folder z dysku? Pliki zostają na serwerze.';

/** Shown instead of the list when there is no company. */
const NO_COMPANY_TEXT = 'Wybierz firmę.';

/** Shown instead of the list while files do not work. */
const NOT_READY_TEXT = 'Lista będzie dostępna, gdy pliki ruszą.';

/** Shown when no space is copied. */
const NONE_TEXT = 'Żaden dział nie jest kopiowany na ten komputer.';

/**
 * Unselects a space; asks before the daemon deletes the folder.
 *
 * Call: `await unselect(call, button, space)` on "Odznacz".
 * Expects: a space id.
 * Output: the outcome; on `CONFIRM` the button asks the question and the
 * next click confirms; other refusals throw (shown as the daemon's text).
 */
async function unselect(call: Call, b: HTMLButtonElement, space: string): Promise<Said> {
  const yes = takePrimed(b);
  try {
    await call('files.unselect', { space, yes }, DAEMON_WAIT_MS);
    return { text: 'Odznaczono przestrzeń.', kind: 'ok' };
  } catch (e) {
    if (yes || !(e instanceof RpcError) || e.code !== 'CONFIRM') throw e;
    prime(b, UNSELECT_QUESTION);
    return { text: UNSELECT_QUESTION, kind: 'info' };
  }
}

/**
 * Friendly name of a space id for the status line.
 *
 * Call: `spaceName('user:333…')` gives `osobista`; `spaceName('ws:ksiegowosc')` gives `ksiegowosc`.
 * Expects: a space id (`user:<id>` or `ws:<name>`).
 * Output: the name without the technical prefix and id.
 */
export function spaceName(label: string): string {
  return label.startsWith('user:') ? 'osobista' : label.replace(/^ws:/, '');
}

/**
 * Name of a space's folder.
 *
 * Call: `spaceFolderName('/Users/ja/pilot/Prywatne')` gives `Prywatne`.
 * Expects: a folder path (a trailing `/` allowed).
 * Output: its last part; the whole text when it has none.
 */
export function spaceFolderName(folder: string): string {
  return folder.replace(/\/+$/, '').split('/').pop() || folder;
}

/**
 * Row of one selected space.
 *
 * Call: `spaceRow(call, space)`.
 * Expects: a row of the view model.
 * Output: the folder's name with its path below (tooltip: the full path),
 * then the space id and its state, with "Odznacz".
 */
function spaceRow(call: Call, space: SpaceRow): HTMLLIElement {
  const unsel = button('Odznacz', 'secondary');
  unsel.addEventListener('click', () => void runFileAction(unsel, () => unselect(call, unsel, space.label)));
  const name = spaceFolderName(space.folder);
  const cell = fileCell(name);
  cell.title = space.seq ? `${space.folder} · seq ${space.seq}` : space.folder; // the full path is the tooltip; the company folder is shown above
  const alias = spaceName(space.label); // the id adds something only when it differs from the folder's name
  const state = spaceStatusText(space); // the sequence number is a technical detail: it stays in the tooltip
  return fileRow(cell, [alias === name || space.label.startsWith('user:') ? state : `${alias} · ${state}`], [unsel]);
}

/**
 * Wires "Dodaj…" and its form.
 *
 * Call: `wireAdd(call)` once.
 * Expects: the settings markup (`#space-open`, `#space-form`, `#space-cancel`).
 * Output: none; sending selects the space with optional topics.
 */
function wireAdd(call: Call): void {
  const form = byId<HTMLFormElement>('space-form');
  const open = byId<HTMLButtonElement>('space-open');
  const toggle = (show: boolean): void => {
    form.hidden = !show;
    open.hidden = show;
    if (show) form.querySelector<HTMLInputElement>('[name=space]')?.focus();
    else form.reset();
  };
  open.addEventListener('click', () => toggle(true));
  byId('space-cancel').addEventListener('click', () => toggle(false));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const { space = '', topics = '' } = formValues(form);
    if (!space.trim()) return;
    setBusy(form, true);
    call('files.select', { space: space.trim(), topics: parseTopics(topics) }, DAEMON_WAIT_MS)
      .then(() => {
        toggle(false);
        setStatus('Dodano przestrzeń do kopiowania.', 'ok');
      })
      .catch((err) => setStatus(fileErrorText(err), 'error'))
      .finally(() => setBusy(form, false));
  });
}

/**
 * Wires the "Kopie plików na tym komputerze" section of the settings.
 *
 * Call: `mountSyncSpaces(call)` once at window start.
 * Expects: the settings markup.
 * Output: a handle to draw the list.
 */
export function mountSyncSpaces(call: Call): SyncSpaces {
  let drawn = '';
  wireAdd(call);
  return {
    render(files, company) {
      const model = filesViewModel(files);
      const key = JSON.stringify([company, model.ready, model.banner, model.spaces]);
      if (key === drawn) return;
      drawn = key;
      byId('sync-title').textContent = company ? `Przestrzenie firmy ${company}` : 'Przestrzenie';
      const note = byId('sync-note');
      const text = !company ? NO_COMPANY_TEXT : !model.ready ? (model.banner ?? NOT_READY_TEXT) : model.spaces.length === 0 ? NONE_TEXT : '';
      note.textContent = text;
      note.hidden = text === '';
      byId('sync-spaces').replaceChildren(...(company && model.ready ? model.spaces.map((s) => spaceRow(call, s)) : []));
      byId<HTMLButtonElement>('space-open').disabled = !company || !model.ready;
    },
  };
}
