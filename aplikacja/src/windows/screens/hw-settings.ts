// "Parametry Heartwooda" in the advanced part of Settings: the two minute
// values of the Heartwood client that the app may change, and a copy of
// the daemon's last status for support. Values come from the daemon and
// go into the page as input values only.
import { fileErrorText } from '../../logic/files-view.js';
import type { FilesView, HwSettingName } from '../../logic/heartwood.js';
import { byId, setBusy, setStatus, type Call } from '../ui.js';

/** Handle returned by `mountHwSettings`. */
export interface HwSettings {
  /** Fills the fields from the daemon's answer (a field being edited is left alone). */
  render(files: FilesView): void;
}

/** Fields of the form with the minutes accepted by the Heartwood client. */
const FIELDS: readonly { name: HwSettingName; min: number; max: number; label: string }[] = [
  { name: 'edit-prompt-delay', min: 1, max: 60, label: 'Czas pytania o blokadę' },
  { name: 'lock-release-after', min: 15, max: 1440, label: 'Czas zwolnienia blokady' },
];

/**
 * Wires the parameters form and the "Kopiuj stan" button.
 *
 * Call: `mountHwSettings(call)` once at window start.
 * Expects: the settings markup (`#hw-settings`, `#copy-status`).
 * Output: a handle to fill the fields; saving sends only the fields that
 * hold a value (a number in range), one setting after the other.
 */
export function mountHwSettings(call: Call): HwSettings {
  const form = byId<HTMLFormElement>('hw-settings');
  let last: FilesView | null = null;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const todo = FIELDS.flatMap((f) => {
      const raw = form.querySelector<HTMLInputElement>(`[name="${f.name}"]`)?.value.trim() ?? '';
      return raw === '' ? [] : [{ ...f, mins: Number(raw) }];
    });
    const bad = todo.find((f) => !Number.isInteger(f.mins) || f.mins < f.min || f.mins > f.max);
    if (bad) { setStatus(`${bad.label}: podaj liczbę minut od ${bad.min} do ${bad.max}.`, 'error'); return; }
    if (todo.length === 0) return;
    setBusy(form, true);
    void (async () => {
      try {
        for (const f of todo) await call('heartwood.setting', { name: f.name, mins: f.mins });
        setStatus('Zapisano ustawienia Heartwooda.', 'ok');
      } catch (err) {
        setStatus(fileErrorText(err), 'error');
      } finally {
        setBusy(form, false);
      }
    })();
  });
  byId('copy-status').addEventListener('click', () => {
    if (!last?.status) { setStatus('Brak stanu do skopiowania.', 'info'); return; }
    void navigator.clipboard.writeText(JSON.stringify({ info: last.info, status: last.status, checkedAt: last.checkedAt ?? null }, null, 2))
      .then(() => setStatus('Skopiowano stan Heartwooda.', 'ok'), () => setStatus('Nie udało się skopiować.', 'error'));
  });
  return {
    render(files) {
      last = files;
      const input = form.querySelector<HTMLInputElement>('[name="edit-prompt-delay"]');
      const secs = files.status?.editPromptDelaySecs;
      if (input && document.activeElement !== input && secs !== null && secs !== undefined) input.value = String(Math.round(secs / 60));
    },
  };
}
