// "Skille i agenci" screen: what is installed on this computer and
// downloading it, the company's agents (on/off, default), and releasing
// the skills and agents the person edits in Heartwood. All data comes from
// the background window (`skills.*`); nothing here talks to CDC directly.
import type { ReleasePreview } from '@cognifly/wspolne/cdc';
import { hasUpdates } from '../../logic/skills.js';
import type { SkillsView, SourceView } from '../../logic/skills-service.js';
import { button, byId, el, messageFor, setStatus, type Call } from '../ui.js';

/** Time limit of a download (the client may fetch packages). */
const UPDATE_WAIT_MS = 300_000;
/** Time limit of reading the screen (client list, CDC, daemon). */
const LIST_WAIT_MS = 60_000;

/** The mounted screen. */
export interface SkillsScreen {
  /** Shows the screen and reads it. */
  show(): void;
  /** Leaves the screen. */
  hide(): void;
}

/**
 * Clears a list and fills it.
 *
 * Call: `fill('skills-list', rows)`.
 * Expects: the id of a `<ul>` and the items to put in it.
 * Output: none; the old items are replaced.
 */
function fill(id: string, rows: HTMLElement[]): void {
  byId(id).replaceChildren(...rows);
}

/**
 * Builds one row of a list.
 *
 * Call: `row(el('span', name, 'name'), el('span', meta, 'meta'), button(...))`.
 * Expects: the parts of the row; a `spacer` pushes the rest to the right.
 * Output: the `<li>`.
 */
function row(...parts: HTMLElement[]): HTMLLIElement {
  const li = document.createElement('li');
  li.append(...parts);
  return li;
}

/**
 * Builds a small label.
 *
 * Call: `badge('do aktualizacji', true)`.
 * Output: a `<span class="badge">`, with a stronger border for a warning.
 */
function badge(text: string, warn = false): HTMLElement {
  const b = el('span', text, 'badge');
  if (warn) b.dataset.tone = 'warn';
  return b;
}

/**
 * Text of a release number.
 *
 * Call: `rel(null)` gives `—`, `rel(3)` gives `3`.
 * Output: the number or a dash.
 */
const rel = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : String(n));

/**
 * Mounts the skills and agents screen.
 *
 * Call: `const skills = mountSkills(call)` once; `skills.show()` when the
 * screen opens.
 * Expects: main.html markup (`#screen-skills`, `#release-dialog`) and the
 * call to the background window.
 * Output: the screen handle.
 */
export function mountSkills(call: Call): SkillsScreen {
  let busy = false;
  let view: SkillsView | null = null;

  /**
   * Runs one action with the buttons of the screen off.
   *
   * Call: `await run(async () => {...})`.
   * Expects: an action that may throw (its text goes to the status line).
   * Output: none; the screen is read again afterwards, also after a failure.
   */
  async function run(action: () => Promise<string | void>): Promise<void> {
    if (busy) return;
    busy = true;
    setBusy(true);
    try {
      const said = await action();
      if (said) setStatus(said, 'ok');
    } catch (e) {
      setStatus(messageFor(e), 'error');
    } finally {
      busy = false;
      await load();
    }
  }

  /**
   * Switches the action buttons of the screen.
   *
   * Call: `setBusy(true)` while something runs.
   * Output: none.
   */
  function setBusy(on: boolean): void {
    for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('#screen-skills button'))) b.disabled = on || b.dataset.locked === 'true';
  }

  /**
   * Reads the screen from the background window and draws it.
   *
   * Call: `await load()`.
   * Output: none; a failure goes to the status line.
   */
  async function load(): Promise<void> {
    try {
      view = await call('skills.list', {}, LIST_WAIT_MS) as SkillsView;
      draw(view);
    } catch (e) {
      setStatus(messageFor(e), 'error');
    } finally {
      setBusy(busy);
    }
  }

  /**
   * Downloads one item or all with the Heartwood client.
   *
   * Call: `download('')` for everything, `download('ksiegowa')` for one.
   * Output: none; the client's report lines are shown under the list.
   */
  function download(name: string): Promise<void> {
    return run(async () => {
      byId('skills-update-all').textContent = 'Pobieranie…';
      const out = await call('skills.update', { name }, UPDATE_WAIT_MS) as { ok: boolean; report: string[] };
      fill('skills-report', out.report.map((l) => el('li', l)));
      if (!out.ok) throw new Error('UPDATE_FAILED');
      return 'Pobrano zmiany.';
    }).finally(() => {
      byId('skills-update-all').textContent = 'Pobierz wszystko';
    });
  }

  /**
   * Draws the whole screen.
   *
   * Call: `draw(view)`.
   * Expects: a view of `skills.list`.
   * Output: none; without a running company folder only the note.
   */
  function draw(v: SkillsView): void {
    const note = byId('skills-note');
    note.textContent = v.note ?? '';
    note.hidden = v.note === null;
    byId('skills-go-files').hidden = v.ready;
    for (const id of ['skills-local', 'skills-agents', 'skills-sources']) byId(id).hidden = !v.ready;
    if (!v.ready) return;
    drawLocal(v);
    drawAgents(v);
    drawSources(v);
  }

  /**
   * Draws "Na tym komputerze".
   *
   * Call: `drawLocal(view)`.
   * Output: none.
   */
  function drawLocal(v: SkillsView): void {
    const rows = v.list?.rows ?? [];
    byId('skills-local').hidden = v.list === null;
    byId('skills-empty').hidden = rows.length > 0;
    byId<HTMLButtonElement>('skills-update-all').hidden = !hasUpdates(rows);
    const lines = v.list ? [v.list.error, v.list.notice, ...v.list.warnings].filter((t): t is string => t !== null) : [];
    fill('skills-report', byId('skills-report').children.length > 0 && lines.length === 0 ? Array.from(byId('skills-report').children) as HTMLElement[] : lines.map((l) => el('li', l)));
    fill('skills-list', rows.map((r) => row(
      el('span', r.name, 'name'),
      badge(r.kind === 'agent' ? 'agent' : 'skill'),
      el('span', r.source, 'meta'),
      el('span', `zainstalowana ${rel(r.installed)} · wydana ${rel(r.released)}`, 'meta'),
      el('span', '', 'spacer'),
      badge(r.state, r.state !== 'aktualny'),
      ...(r.state === 'aktualny' ? [] : [pull(r.name, r.state === 'do usunięcia' ? 'Usuń z komputera' : 'Pobierz')]),
    )));
    const elsewhere = [...(v.list?.foreign ?? []), ...(v.list?.elsewhere ?? [])];
    byId('skills-elsewhere').hidden = elsewhere.length === 0;
    byId('skills-elsewhere-title').textContent = `Nie z Heartwood (tylko podgląd, ${elsewhere.length})`;
    fill('skills-foreign', elsewhere.map((f) => row(el('span', f.name, 'name'), badge(f.kind), badge(f.origin))));
  }

  /**
   * Builds a button that downloads one item.
   *
   * Call: `pull('ksiegowa', 'Pobierz')`.
   * Output: the button.
   */
  function pull(name: string, label: string): HTMLButtonElement {
    const b = button(label, 'secondary');
    b.addEventListener('click', () => void download(name));
    return b;
  }

  /**
   * Draws "Agenci".
   *
   * Call: `drawAgents(view)`.
   * Output: none.
   */
  function drawAgents(v: SkillsView): void {
    const note = byId('agents-note');
    const text = v.agentsNote ?? (v.agents.length === 0 ? 'Ta firma nie ma jeszcze agentów. Gdy się pojawią, wybierzesz jednego przy „Pracuj w Claude”.' : null);
    note.textContent = text ?? '';
    note.hidden = text === null;
    fill('agents-list', v.agents.map((a) => {
      const on = a.status === 'aktywny';
      const toggle = button(on ? 'Wyłącz' : 'Włącz', 'secondary');
      if (a.canEdit === false) {
        toggle.disabled = true;
        toggle.dataset.locked = 'true'; // stays off when the screen switches its buttons back on
        toggle.title = a.reason === 'ADMIN_ONLY' ? 'Tylko administrator firmy' : 'Brak uprawnień do tego agenta';
      }
      toggle.addEventListener('click', () => void run(async () => {
        await call('skills.agentStatus', { id: a.id, status: on ? 'wylaczony' : 'aktywny' });
        return on ? 'Agent wyłączony.' : 'Agent włączony.';
      }));
      const parts: HTMLElement[] = [
        el('span', a.title, 'name'), el('span', a.disk, 'meta'),
        badge(a.scope === 'osoba' ? 'prywatny' : 'firma'),
        el('span', `wydana ${rel(a.pinnedRelease)}`, 'meta'),
        el('span', '', 'spacer'),
        badge(on ? 'aktywny' : 'wyłączony', !on),
        badge(a.onDisk ? 'na komputerze' : 'nie pobrany', !a.onDisk),
      ];
      if (a.onDisk && on) {
        if (v.defaultAgent === a.disk) parts.push(badge('domyślny'));
        else {
          const def = button('Domyślny', 'secondary');
          def.addEventListener('click', () => void run(async () => {
            await call('skills.setDefaultAgent', { name: a.disk });
            return `Domyślny agent: ${a.title}.`;
          }));
          parts.push(def);
        }
      }
      parts.push(toggle);
      return row(...parts);
    }));
  }

  /**
   * Draws "Źródła".
   *
   * Call: `drawSources(view)`.
   * Output: none.
   */
  function drawSources(v: SkillsView): void {
    byId('sources-empty').hidden = v.sources.length > 0;
    fill('sources-list', v.sources.map((s) => {
      const go = button('Wydaj…', 'secondary');
      go.addEventListener('click', () => void openRelease(s));
      return row(
        el('span', s.handle, 'name'), badge(s.kind === 'agent' ? 'agent' : 'skill'), badge(s.scope === 'osoba' ? 'prywatny' : 'firma'),
        ...(s.unsent ? [badge('niewysłane zmiany', true)] : []),
        el('span', '', 'spacer'), ...(s.canRelease ? [go] : [badge('tylko admin')]),
      );
    }));
  }

  /**
   * Opens the release window of a source: preview, sending, release.
   *
   * Call: `await openRelease(source)`.
   * Expects: a source of the screen.
   * Output: none; the window shows CDC's preview and releases exactly
   * its files, only when no check rejects.
   */
  async function openRelease(s: SourceView): Promise<void> {
    const dlg = byId<HTMLDialogElement>('release-dialog');
    const target = { kind: s.kind, scope: s.scope, handle: s.handle };
    const send = byId<HTMLButtonElement>('rel-send');
    const release = byId<HTMLButtonElement>('rel-release');
    byId('rel-title').textContent = `Wydaj ${s.kind === 'agent' ? 'agenta' : 'skill'} „${s.handle}”`;
    byId<HTMLInputElement>('rel-note').value = '';
    let preview: ReleasePreview | null = null;

    /** Shows an error in the window. */
    const fail = (e: unknown): void => {
      const box = byId('rel-error');
      box.textContent = messageFor(e);
      box.hidden = false;
    };

    /** Reads the preview and draws it. */
    const refresh = async (): Promise<void> => {
      byId('rel-error').hidden = true;
      send.disabled = release.disabled = true;
      try {
        const out = await call('skills.preview', target, LIST_WAIT_MS) as { preview: ReleasePreview; unsent: boolean };
        preview = out.preview;
        drawPreview(out.preview, out.unsent);
      } catch (e) {
        preview = null;
        fail(e);
      }
    };

    /** Draws the preview: files, differences, checks and who edits. */
    const drawPreview = (p: ReleasePreview, unsent: boolean): void => {
      byId('rel-pinned').textContent = p.pinned
        ? `Obecnie wydana wersja ${p.pinned.n}. Od niej: ${p.diff.added.length} nowych, ${p.diff.changed.length} zmienionych, ${p.diff.removed.length} usuniętych plików.`
        : 'To będzie pierwsza wersja.';
      const added = new Set(p.diff.added.map((f) => f.path));
      const changed = new Set(p.diff.changed.map((f) => f.path));
      fill('rel-files', p.files.map((f) => row(
        el('span', f.path, 'name'),
        el('span', added.has(f.path) ? 'nowy' : changed.has(f.path) ? 'zmieniony' : 'bez zmian', 'meta'),
      )));
      const blocks = p.pending.map((x) => `Niewysłane zmiany: ${x.path}${x.by ? ` (${x.by}${x.since ? `, od ${x.since}` : ''})` : ''}`);
      fill('rel-checks', [...p.checks.map((c) => el('li', `${c.message}${c.path ? ` — ${c.path}` : ''}`)), ...blocks.map((t) => el('li', t))]);
      const using = byId('rel-extra');
      using.textContent = p.agentsUsing.length ? `Używają go agenci: ${p.agentsUsing.map((a) => a.handle).join(', ')}.` : '';
      using.hidden = p.agentsUsing.length === 0;
      send.hidden = !unsent;
      send.disabled = false;
      release.disabled = p.checks.length > 0 || p.files.length === 0 || unsent;
    };

    send.onclick = async () => {
      send.disabled = true;
      try {
        await call('skills.sendChanges', target, LIST_WAIT_MS);
      } catch (e) {
        fail(e);
      }
      await refresh();
    };
    byId('rel-cancel').onclick = () => dlg.close();
    byId<HTMLFormElement>('rel-form').onsubmit = (e) => {
      e.preventDefault();
      const p = preview;
      if (!p) return;
      release.disabled = true;
      const note = byId<HTMLInputElement>('rel-note').value.trim();
      void (async () => {
        try {
          const out = await call('skills.release', { target, files: p.files, ...(note ? { note } : {}) }, LIST_WAIT_MS) as { n: number };
          dlg.close();
          setStatus(`Wydano wersję ${out.n}. Osoby dostaną ją po kliknięciu „Pobierz”.`, 'ok');
          await load();
        } catch (err) {
          fail(err);
          await refresh();
        }
      })();
    };
    dlg.showModal();
    await refresh();
  }

  byId('skills-refresh').addEventListener('click', () => void run(async () => undefined));
  byId('skills-update-all').addEventListener('click', () => void download(''));

  return {
    show: () => {
      setStatus('');
      void load();
    },
    hide: () => {
      view = null;
    },
  };
}
