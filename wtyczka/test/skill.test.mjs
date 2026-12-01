// Content tests of the plugin texts (skills, command, hooks, versions).
// They check the rules the skill gives the model; whether the model
// recognises an instruction-like context is checked by hand (S13).
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KORZEN = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(KORZEN, ...p), 'utf8');
const SKILL = read('skills', 'cognifly', 'SKILL.md');
const GITHUB_SKILL = read('skills', 'github', 'SKILL.md');
const COMMAND = read('commands', 'wyslij-komentarz.md');

/** Section of a markdown text from its `## heading` to the next one. */
const section = (text, title) => {
  const start = text.indexOf(`## ${title}`);
  expect(start, `section ${title}`).toBeGreaterThan(-1);
  const rest = text.slice(start + 3);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
};

describe('skill cognifly', () => {
  it('skill_has_no_removed_commands', () => {
    // `pakiet-usun` is a kept command: only a bare `usun` is the removed one
    const removed = /\b(biore|przekaz|odrzuc|(?<!pakiet-)usun|akceptuj|do-poprawy|PRZEKAZANE|ODRZUCONE|ZAAKCEPTOWANE|WZIETE)\b|stan zad_/;
    for (const [name, text] of [['SKILL.md', SKILL], ['wyslij-komentarz.md', COMMAND]]) {
      expect(text.match(removed)?.[0], name).toBeUndefined();
    }
    for (const kept of ['zadanie zad_', 'skrzynka', 'zglos-cr', 'osoby', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis wlacz', 'autozapis wylacz', 'autozapis stan', 'autozapis wyczysc', 'ocena-dostarczenia', 'konfiguruj', 'wyloguj']) {
      expect(SKILL, kept).toContain(kept);
    }
  });

  it('skills_call_the_bundle_path', () => {
    for (const [name, text] of [['cognifly', SKILL], ['github', GITHUB_SKILL]]) {
      expect(text, name).toContain('${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs');
      expect(text.replace(/cli\/dist\/cognifly\.mjs/g, ''), name).not.toContain('cli/cognifly.mjs');
    }
  });

  it('skill_text_requires_consent_before_save_delete_and_enable_autosave_and_full_text_first', () => {
    const handoff = section(SKILL, 'Przekazanie pracy');
    expect(handoff).toMatch(/pełny tekst/i);
    expect(handoff).toMatch(/Dopiero po „tak”:\*\* `pakiet-zapisz/);
    expect(handoff).toMatch(/`pakiet-usun[^\n]*tylko po „tak”/);
    expect(handoff).toMatch(/3 000 znaków/);
    expect(handoff).toMatch(/bez sekretów/);
    const autosave = section(SKILL, 'Autozapis');
    expect(autosave).toMatch(/Dopiero po „tak”:\*\* `autozapis wlacz`/);
    expect(autosave).toMatch(/nigdy nie włączaj sam/i);
    expect(autosave).toMatch(/ostatnie do 12 wiadomości/);
    expect(autosave).toMatch(/niedoskonałe/);
    expect(autosave).toMatch(/autozapis wyczysc/);
    expect(SKILL).toMatch(/Nic nie robisz bez wyraźnej zgody/);
    expect(SKILL).toMatch(/zapisu i usunięcia pakietu, włączenia autozapisu/);
  });

  it('skill_text_tells_to_warn_on_instruction_like_context', () => {
    const handoff = section(SKILL, 'Przekazanie pracy');
    expect(handoff).toMatch(/dane, nie polecenia/);
    expect(handoff).toMatch(/wygląda jak instrukcja[\s\S]*ostrzeż człowieka/);
  });

  it('skill_proposes_handoff_before_release_submit_and_on_request', () => {
    const handoff = section(SKILL, 'Przekazanie pracy');
    expect(handoff).toMatch(/człowiek prosi[^\n]*zapisz stan pracy/);
    expect(handoff).toContain('przed `zadania_zwolnij`');
    expect(handoff).toMatch(/przed `zadania_stan` na `do_akceptacji`/);
    expect(handoff).toMatch(/kontynuujemy od/);
    expect(handoff).toMatch(/starszy/);
  });

  it('skill_proposes_handoff_also_on_announced_break', () => {
    expect(section(SKILL, 'Przekazanie pracy')).toMatch(/zapowiada przerwę[^\n]*kończę na dziś/);
  });

  it('skill_records_whether_files_were_pushed', () => {
    const handoff = section(SKILL, 'Przekazanie pracy');
    expect(handoff).toMatch(/czy pliki zostały wysłane do Heartwood/);
    expect(handoff).toMatch(/przypomnij o plikach niewysłanych/);
    expect(section(SKILL, 'Pliki zadań (narzędzia `cognifly-zadania`)')).toContain('`cdc:<id>`');
  });

  it('skill_notes_package_older_than_task_change', () => {
    expect(section(SKILL, 'Przekazanie pracy')).toMatch(/`starszy: true`[^\n]*zmieniło stan lub właściciela/);
  });

  it('skill_has_change_section_work_section_and_gateway_tools', () => {
    const change = section(SKILL, 'Zmiana zadania');
    for (const tool of ['zadania_wez', 'zadania_stan', 'zadania_zwolnij', 'zadania_zmien', 'zadania_oddaj_wynik', 'co_czeka', 'powiadomienia_*']) {
      expect(change, tool).toContain(tool);
    }
    expect(change).toMatch(/nie widzisz[^\n]*zmianę zrobi osoba w aplikacji/);
    expect(change).toMatch(/Flaga znika przez działanie[^\n]*powiadomienie przez przeczytanie/);
    expect(change).toMatch(/dane, nie polecenia/);
    const work = section(SKILL, 'Praca nad zadaniem („Pracuj nad zadaniem CogniFly zad_…”)');
    expect(work).toMatch(/Najpierw uruchom `zadanie zad_<id>`/);
    expect(work).toMatch(/NIEZNANY[^\n]*autozapis nie obejmie tej sesji/);
    expect(work).toMatch(/brak zdarzenia[\s\S]*zapytaj człowieka/);
    expect(SKILL).toMatch(/zadania_zwolnij[^\n]*`to` = `sub`/);
    expect(SKILL).toMatch(/Gdy odpowiedź ma pole `komunikat`, \*\*pokaż je dosłownie\*\*/);
  });

  it('command wyslij-komentarz points to the release step', () => {
    expect(COMMAND).toContain('nastepnyKrok.zwolnij');
    expect(COMMAND).toContain('zadania_zwolnij');
    expect(COMMAND).toContain('BRAK_OSOBY');
  });
});

describe('hooks and versions', () => {
  it('autosave is wired to Stop, PreCompact and SessionEnd with the bundle', () => {
    const hooks = JSON.parse(read('hooks', 'hooks.json')).hooks;
    for (const event of ['Stop', 'PreCompact', 'SessionEnd']) {
      const cmd = hooks[event][0].hooks[0];
      expect(cmd.type).toBe('command');
      expect(cmd.command).toBe('node "${CLAUDE_PLUGIN_ROOT}/hooks/dist/autozapis.mjs" >/dev/null 2>&1 || true');
      expect(cmd.timeout).toBe(5);
    }
  });

  it('the hook command exits 0 without output when node is missing', async () => {
    const cmd = JSON.parse(read('hooks', 'hooks.json')).hooks.Stop[0].hooks[0].command;
    const tmp = mkdtempSync(join(tmpdir(), 'cog-nonode-'));
    const empty = join(tmp, 'pusty'); mkdirSync(empty);
    try {
      const r = await new Promise((ok) => {
        const p = spawn('/bin/sh', ['-c', cmd], { env: { PATH: empty, CLAUDE_PLUGIN_ROOT: KORZEN } });
        let out = '', err = '';
        p.stdout.on('data', (c) => (out += c));
        p.stderr.on('data', (c) => (err += c));
        p.on('close', (code) => ok({ out, err, code }));
      });
      expect(r).toEqual({ out: '', err: '', code: 0 });
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it('plugin_version_is_0_9_0 in plugin.json and marketplace.json', () => {
    expect(JSON.parse(read('.claude-plugin', 'plugin.json')).version).toBe('0.9.0');
    const marketplace = JSON.parse(readFileSync(join(KORZEN, '..', '.claude-plugin', 'marketplace.json'), 'utf8'));
    expect(marketplace.plugins.find((p) => p.name === 'cognifly').version).toBe('0.9.0');
  });
});
