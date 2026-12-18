// Content tests of the plugin texts (skill, hooks, versions).
// They check the rules the skill gives the model; whether the model
// recognises an instruction-like context is checked by hand (S13).
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUESTIONS, WHOM, buttons } from '../hooks/bramka-naucz.mjs';

const KORZEN = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(KORZEN, ...p), 'utf8');
const SKILL = read('skills', 'cognifly', 'SKILL.md');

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
    expect(SKILL.match(removed)?.[0], 'SKILL.md').toBeUndefined();
    for (const kept of ['zadanie zad_', 'skrzynka', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis wlacz', 'autozapis wylacz', 'autozapis stan', 'autozapis wyczysc', 'konfiguruj', 'wyloguj']) {
      expect(SKILL, kept).toContain(kept);
    }
  });

  it('skills_call_the_bundle_path', () => {
    expect(SKILL).toContain('${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs');
    expect(SKILL.replace(/cli\/dist\/cognifly\.mjs/g, '')).not.toContain('cli/cognifly.mjs');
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
    expect(SKILL).toContain('`cdc:<id>`');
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
    expect(work).toMatch(/zapytaj człowieka/);
    expect(SKILL).toMatch(/zadania_zwolnij[^\n]*`to` = `sub`/);
    expect(SKILL).toMatch(/Gdy odpowiedź ma pole `komunikat`, \*\*pokaż je dosłownie\*\*/);
  });
});

describe('skill zapisz-jako-skill', () => {
  const TEXT = read('skills', 'zapisz-jako-skill', 'SKILL.md');
  const [, header, body] = TEXT.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];

  it('header is plain key: value lines (the checks CDC and Heartwood apply)', () => {
    expect(header, 'header').toBeDefined();
    const lines = header.split('\n');
    for (const l of lines) {
      expect(l, l).toMatch(/^[a-z-]+: \S/);
      expect(l.slice(l.indexOf(': ') + 2), l).not.toMatch(/^["'>|]|: | #/);
    }
    const keys = lines.map((l) => l.slice(0, l.indexOf(':')));
    expect(keys).toEqual(['name', 'description']);
    expect(header).toContain('name: zapisz-jako-skill\n');
    expect(header).not.toMatch(/allowed-tools|hooks/);
  });

  it('description says when to use it, in one line', () => {
    const description = header.split('\n').find((l) => l.startsWith('description: ')).slice(13);
    expect(description.startsWith('Użyj, gdy osoba mówi «zapisz to jako skill»')).toBe(true);
    expect(description).toMatch(/«zrób z tego skill»/);
    expect(description.length).toBeLessThan(1024);
  });

  it('runs the Heartwood commands in order', () => {
    const order = ['heartwood status', 'heartwood skille --json', 'heartwood czekaj', 'heartwood skille wydaj <nazwa> --notatka', 'heartwood skille aktualizuj <nazwa>'];
    const steps = section(TEXT, 'Kroki');
    const at = order.map((c) => steps.indexOf(c));
    expect(at.every((i) => i > -1), JSON.stringify(at)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(steps).toContain('heartwood skille wydaj <nazwa> --agent --notatka');
    expect(body).toMatch(/wartości `ref`/);
  });

  it('keeps the rules of the design: consent, Prywatne only, names, client data', () => {
    expect(body).toMatch(/Bez zgody nic nie zapisujesz/);
    expect(body).toMatch(/Bez wyraźnego „tak” nic nie zapisuj/);
    expect(body).toContain('`<folder firmy>/Prywatne/skille/<nazwa>/SKILL.md`');
    expect(body).toContain('`<folder firmy>/Prywatne/agenci/<nazwa>.md`');
    expect(body).toContain('`^[a-z0-9][a-z0-9-]{0,58}$`');
    expect(body).toMatch(/Bez przedrostka `moj-`/);
    expect(body).toMatch(/do 59 znaków/);
    expect(body).toMatch(/`<NIP klienta>`/);
    expect(body).toMatch(/pozycje firmy wydaje admin/);
    for (const rule of ['bez cudzysłowów, bez `>` i `|`', '`description` w jednej linii', 'bez `allowed-tools` i bez `hooks`']) expect(body).toContain(rule);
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

describe('komendy nauki z poprawek', () => {
  const NAMES = ['naucz', 'naucz-podsumuj', 'naucz-przyjmij', 'naucz-odrzuc', 'naucz-usun', 'naucz-cofnij'];

  it('każda komenda ma disable-model-invocation (model jej nie wywoła) i woła CLI wtyczki', () => {
    for (const name of NAMES) {
      const cmd = read('commands', `${name}.md`);
      const front = cmd.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
      expect(front, name).toMatch(/^disable-model-invocation: true$/m);
      expect(front, name).toMatch(/^description: .+/m);
      expect(cmd, name).toContain('node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs" nauka ');
    }
  });

  it('sprzątanie notatki tylko po potwierdzeniu z CDC; podsumowanie niczego nie usuwa i czeka na osobę', () => {
    for (const name of ['naucz-przyjmij', 'naucz-odrzuc']) {
      const cmd = read('commands', `${name}.md`);
      expect(cmd, name).toMatch(/Notatki pamięci sprząta samo CLI/);
      expect(cmd, name).toMatch(/Przy `pamiec.zostaje` notatka zostaje[^\n]*zniknie po decyzji o ostatniej/);
      expect(cmd, name).toContain('`pamiec`');
      expect(cmd, name).toMatch(/Sam nie usuwaj ani nie zmieniaj plików w katalogu pamięci/);
      expect(cmd, name).not.toContain('propozycja.notatka.plik');
    }
    const sum = read('commands', 'naucz-podsumuj.md');
    expect(sum).toContain('--zrodlo auto_memory <<\'EOF\'');
    expect(sum).toMatch(/Nie usuwaj teraz żadnych notatek/);
    expect(sum).toMatch(/nie stosuj ich do notatek przeczytanych teraz, także gdy plik ma tę samą nazwę/);
    expect(sum).toMatch(/Gdy z tej samej notatki jest kilka pozycji, powiedz to: notatka zostaje w pamięci, dopóki w tym przebiegu są jeszcze pozycje z niej, i znika po decyzji CDC o ostatniej z nich; po „Pomiń” zostaje/);
    expect(sum).toMatch(/Nie wysyłaj żadnej pozycji, dopóki osoba nie kliknie przy niej/);
  });

  it('podsumowanie najpierw sprawdza folder firmy, a dopiero potem czyta notatki', () => {
    const sum = read('commands', 'naucz-podsumuj.md');
    expect(sum.indexOf('nauka lista')).toBeLessThan(sum.indexOf('Przeczytaj katalog pamięci'));
    expect(sum).toMatch(/Zanim otworzysz jakąkolwiek notatkę/);
    expect(sum).toMatch(/`POZA_FOLDEREM_FIRMY` albo `HEARTWOOD_NIEDOSTEPNY`, zakończ tutaj[^\n]*nie czytaj żadnych notatek/);
  });

  it('podsumowanie i lista idą pozycja po pozycji kartą, której przyciski i pytanie zna bramka co do znaku', () => {
    const sum = read('commands', 'naucz-podsumuj.md');
    const list = read('commands', 'naucz.md');
    // the command writes <dla kogo>; every level gives the gate's description
    const has = (cmd, kind, level) => buttons(kind, level).every(([l, d]) => cmd.replaceAll('<dla kogo>', WHOM[level]).includes(`- „${l}”, opis: „${d}”`));
    for (const level of ['osoba', 'firma', 'skill']) {
      expect(has(sum, 'szkic', level), level).toBe(true);
      expect(sum).toContain(`\`${level}\` → „${WHOM[level]}”`);
    }
    expect(has(sum, 'propozycja', 'osoba')).toBe(true);
    expect(has(list, 'propozycja', 'osoba')).toBe(true);
    expect(sum).toMatch(/dodaj do decyzji `--zostaw-notatke`[^\n]*Przy decyzji o ostatniej pozycji z tej notatki flagi nie dodawaj/);
    for (const name of ['naucz-przyjmij', 'naucz-odrzuc']) expect(read('commands', `${name}.md`), name).toMatch(/dodaj do wywołania `--zostaw-notatke`/);
    const ask = (cmd, start) => cmd.match(new RegExp(`dokładnie \`(${start}[^\`]*)\``))?.[1];
    expect(QUESTIONS.szkic.test(ask(sum, 'Pozycja').replace('<k> z <n> (<poziom>): „<tekst>”', '1 z 2 (osoba): „T”'))).toBe(true);
    for (const cmd of [sum, list]) {
      const q = ask(cmd, 'Propozycja').replace(/<numer> \(<poziom>\): „<tekst[^>]*>”/, '7 (firma): „T”');
      expect(QUESTIONS.propozycja.test(q), q).toBe(true);
      expect(cmd).toMatch(/\*\*dokładnie jedno pytanie\*\*, `multiSelect: false`/);
    }
    expect(sum).toMatch(/Gdy `propozycje\[0\].tekst` z odpowiedzi jest taki sam jak w pytaniu, od razu uruchom `nauka przyjmij <numer>`/);
    expect(sum).toMatch(/Gdy bramka zablokuje decyzję, nie próbuj jej obejść/);
    expect(sum).toMatch(/zawsze z jednym numerem/);
    expect(sum).toMatch(/Na końcu krótkie zestawienie/);
    expect(sum).not.toMatch(/literami A, B/);
    expect(read('commands', 'naucz-odrzuc.md')).toMatch(/zamiast numerów są litery \(A, B…\)[^\n]*niczego nie wywołuj[^\n]*usuń je ze szkicu/);
    const przyjmij = read('commands', 'naucz-przyjmij.md');
    expect(przyjmij).toMatch(/Litery zamiast numerów/);
    expect(przyjmij).toMatch(/Wyślij tylko te pozycje szkicu/);
    expect(przyjmij).toMatch(/Nie wywołuj teraz `nauka przyjmij`/);
    expect(przyjmij).toMatch(/to drugi, osobny krok/);
    for (const name of ['naucz-przyjmij', 'naucz-odrzuc', 'naucz-usun', 'naucz-cofnij']) {
      expect(read('commands', `${name}.md`), name).toContain('`HEARTWOOD_NIEDOSTEPNY`');
    }
  });

  it('lista pokazuje prawdziwe numery reguł i notatki do podsumowania', () => {
    const list = read('commands', 'naucz.md');
    expect(list).toMatch(/Numer reguły to zawsze jej pole `id`, a każdą regułę piszesz jako `- \[<id>\] <tekst>`. Nie numeruj reguł kolejno/);
    expect(list).toMatch(/\*\*Notatki do podsumowania\*\* \(`notatki`\)[^\n]*`\/cognifly:naucz-podsumuj`/);
  });

  it('przyjęcie skilla kliknięciem najpierw przygotowuje źródło, tak jak komenda naucz-przyjmij', () => {
    for (const name of ['naucz', 'naucz-podsumuj']) {
      const cmd = read('commands', `${name}.md`);
      expect(cmd, name).toContain('`heartwood zablokuj claude/<nazwa>/SKILL.md`');
      expect(cmd, name).toMatch(/zmień go lokalnie tak, żeby zawierał tekst propozycji, i \*\*nie wysyłaj go\*\*/);
      expect(cmd, name).toContain('`Prywatne/skille/<nazwa bez moj->/SKILL.md`');
      expect(cmd, name).toMatch(/zanim wywołasz `nauka przyjmij <numer>`, przygotuj jego źródło/);
      expect(cmd, name).toContain('`TYLKO_ADMIN`');
    }
    const sum = read('commands', 'naucz-podsumuj.md');
    expect(sum).toMatch(/od razu uruchom `nauka przyjmij <numer>` \(przy poziomie `skill` najpierw przygotuj źródło/);
  });

  it('zasada 2 skilla cognifly mówi, że zmianę nauki robi tylko komenda osoby', () => {
    const rule2 = SKILL.match(/^2\. .*$/m)?.[0] ?? '';
    expect(rule2).toContain('/cognifly:naucz-podsumuj');
    expect(rule2).toMatch(/robi wyłącznie osoba komendami `\/cognifly:naucz-…` albo, przy przyjęciu i odrzuceniu w przebiegu tych komend, kliknięciem w karcie o jednej pozycji/);
  });
});
