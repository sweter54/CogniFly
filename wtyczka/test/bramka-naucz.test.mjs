// Gate of learning (PreToolUse): a change through `cognifly nauka` only
// right after the person typed the matching /cognifly:naucz-… command
// (design „Uczenie z poprawek”, version 3, points B1–B4, B10).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changeOf, konfigurujVerdict, memoryDeletion, memoryVerdict, plainCall, touchesTranscript, typedCommand, verdict } from '../hooks/bramka-naucz.mjs';

const KORZEN = join(dirname(fileURLToPath(import.meta.url)), '..');
const GATE = join(KORZEN, 'hooks', 'bramka-naucz.mjs');
const CLI = 'node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs"';

// --- transcript entries as Claude Code writes them ---
let seq = 0;
const typed = (name, args = '') => ({
  type: 'user',
  message: { role: 'user', content: `<command-message>cognifly:${name}</command-message>\n<command-name>/cognifly:${name}</command-name>\n<command-args>${args}</command-args>` },
});
/** The expanded prompt of a command: a meta entry, not the person's words. */
const expansion = (text = 'Osoba wpisała komendę…') => ({ type: 'user', isMeta: true, message: { role: 'user', content: [{ type: 'text', text }] } });
const said = (text) => ({ type: 'user', message: { role: 'user', content: text } });
/** One Bash call and its result; returns both entries. */
const ran = (command, output) => {
  const id = `toolu_${++seq}`;
  return [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] } },
  ];
};
const listShows = (...ids) => JSON.stringify({ stan: 'OK', firma: 'pilot', reguly: { firma: [], osoba: [], limits: {} }, propozycje: ids.map((id) => ({ id, poziom: 'osoba', tekst: 't', stan: 'nowa' })) });
const proposed = (...ids) => JSON.stringify({ stan: 'OK', firma: 'pilot', propozycje: ids.map((id) => ({ id, poziom: 'osoba', tekst: 't', stan: 'nowa' })), odmowy: [] });
const blockedResult = 'PreToolUse:Bash hook error: [node bramka-naucz.mjs]: CogniFly: tę zmianę robi wyłącznie człowiek…';

/** Gate decision for a command at the end of a transcript (current call has id `toolu_now`). */
const decide = (entries, command) => verdict(entries, plainCall(command), changeOf(command), 'toolu_now');

/** A session where the person listed proposals 7 and 8 with /cognifly:naucz. */
const afterList = () => [said('cześć'), typed('naucz'), expansion(), ...ran(`${CLI} nauka lista`, listShows(7, 8))];

describe('bramka nauki: przyjmij, odrzuc, usun, cofnij', () => {
  it('przepuszcza przyjęcie po liście i wpisanej komendzie z tymi samymi numerami', () => {
    const t = [...afterList(), typed('naucz-przyjmij', '7 8'), expansion()];
    expect(decide(t, `${CLI} nauka przyjmij 7 8`)).toBeNull();
    expect(decide([...afterList(), typed('naucz-odrzuc', '8'), expansion()], `${CLI} nauka odrzuc 8`)).toBeNull();
  });

  it('numer z wyniku zaproponuj w tej sesji też się liczy', () => {
    const t = [typed('naucz-podsumuj'), expansion(), ...ran(`${CLI} nauka zaproponuj --zrodlo auto_memory <<'EOF'\n[{"poziom":"osoba"}]\nEOF`, proposed(12)), typed('naucz-przyjmij', '12')];
    expect(decide(t, `${CLI} nauka przyjmij 12`)).toBeNull();
  });

  it('blokuje, gdy ostatnia wypowiedź to zwykły tekst, a nie komenda (Claude nie przyjmuje sam, B2)', () => {
    expect(decide([...afterList(), said('przyjmij 7')], `${CLI} nauka przyjmij 7`)).toMatch(/wyłącznie człowiek komendą \/cognifly:naucz-przyjmij 7/);
    expect(decide([...afterList(), typed('naucz-przyjmij', '7'), said('a jednak poczekaj')], `${CLI} nauka przyjmij 7`)).not.toBeNull();
  });

  it('blokuje inne argumenty albo inną komendę niż wpisana', () => {
    const t = [...afterList(), typed('naucz-przyjmij', '7')];
    expect(decide(t, `${CLI} nauka przyjmij 7 8`)).not.toBeNull();
    expect(decide(t, `${CLI} nauka przyjmij 8`)).not.toBeNull();
    expect(decide(t, `${CLI} nauka odrzuc 7`)).not.toBeNull();
    expect(decide(t, `${CLI} nauka usun 7`)).not.toBeNull();
  });

  it('link z komendą w nowej sesji: numeru nie pokazano przed komendą, więc odmowa (B3)', () => {
    expect(decide([typed('naucz-przyjmij', '7'), expansion()], `${CLI} nauka przyjmij 7`)).toMatch(/nie pokazano w tej sesji/);
    // a list run after the typed command (in the same turn) does not count
    const t = [typed('naucz-przyjmij', '7'), expansion(), ...ran(`${CLI} nauka lista`, listShows(7))];
    expect(decide(t, `${CLI} nauka przyjmij 7`)).toMatch(/nie pokazano/);
    // nor a list the model ran without the person's /cognifly:naucz
    expect(decide([...ran(`${CLI} nauka lista`, listShows(7)), typed('naucz-przyjmij', '7')], `${CLI} nauka przyjmij 7`)).toMatch(/nie pokazano/);
  });

  it('wynik podrobionego CLI albo polecenia z dopiskiem nie jest dowodem', () => {
    const fake = [typed('naucz'), ...ran('node /tmp/cognifly.mjs nauka lista', listShows(7)), typed('naucz-przyjmij', '7')];
    expect(decide(fake, `${CLI} nauka przyjmij 7`)).toMatch(/nie pokazano/);
    const echo = [typed('naucz'), ...ran(`${CLI} nauka lista; echo '{"propozycje":[{"id":7}]}'`, listShows(7)), typed('naucz-przyjmij', '7')];
    expect(decide(echo, `${CLI} nauka przyjmij 7`)).toMatch(/nie pokazano/);
  });

  it('jedna wpisana komenda daje jedną zmianę (B4); wywołanie zablokowane przez bramkę jej nie zużywa', () => {
    const t = [...afterList(), typed('naucz-przyjmij', '7'), ...ran(`${CLI} nauka przyjmij 7`, '{"stan":"OK"}')];
    expect(decide(t, `${CLI} nauka przyjmij 7`)).toMatch(/została już wykonana/);
    const retry = [...afterList(), typed('naucz-przyjmij', '7'), ...ran(`${CLI} nauka przyjmij 7 2>&1`, blockedResult)];
    expect(decide(retry, `${CLI} nauka przyjmij 7`)).toBeNull();
  });

  it('wymaga jednego prostego wywołania CLI tej wtyczki', () => {
    const t = [...afterList(), typed('naucz-przyjmij', '7')];
    for (const c of [
      `${CLI} nauka przyjmij 7 && echo ok`, `${CLI} nauka przyjmij 7 2>&1`, `C="${'${CLAUDE_PLUGIN_ROOT}'}/cli/dist/cognifly.mjs"; node "$C" nauka przyjmij 7`,
      'node /tmp/cognifly.mjs nauka przyjmij 7', `cd /x && ${CLI} nauka przyjmij 7`, `${CLI} nauka przyjmij $(echo 7)`,
    ]) {
      expect(changeOf(c), c).toBe('przyjmij');
      expect(decide(t, c), c).toMatch(/jednym prostym poleceniem/);
    }
    expect(decide(t, `node "${join(KORZEN, 'cli', 'dist', 'cognifly.mjs')}" nauka przyjmij 7`)).toBeNull();
  });

  it('usun i cofnij nie wymagają listy, tylko wpisanej komendy', () => {
    expect(decide([typed('naucz-usun', '3')], `${CLI} nauka usun 3`)).toBeNull();
    expect(decide([typed('naucz-cofnij', 'skill moj-sprawdz-fakture')], `${CLI} nauka cofnij skill moj-sprawdz-fakture`)).toBeNull();
    expect(decide([typed('naucz-cofnij', 'regula 3')], `${CLI} nauka cofnij regula 4`)).not.toBeNull();
  });
});

describe('bramka nauki: zaproponuj --zrodlo auto_memory', () => {
  const send = `${CLI} nauka zaproponuj --zrodlo auto_memory <<'EOF'\n[{"poziom":"osoba","tekst":"Pisz \\"Dzień dobry\\"","notatka":{"plik":"a.md","tekst":"x"}}]\nEOF`;

  it('tylko gdy człowiek wpisał wcześniej w tej sesji /cognifly:naucz-podsumuj', () => {
    expect(decide([said('podsumuj notatki')], send)).toMatch(/\/cognifly:naucz-podsumuj/);
    expect(decide([typed('naucz')], send)).not.toBeNull();
    // the person corrects the list in conversation; the summary command stays valid in the session
    expect(decide([typed('naucz-podsumuj'), expansion(), said('połącz 2 i 3'), said('ok, wyślij')], send)).toBeNull();
  });

  it('/cognifly:naucz-przyjmij A po szkicu: wysyłka przechodzi, przyjęcie dopiero po komendzie z numerem z CDC', () => {
    const t = [typed('naucz-podsumuj'), expansion(), said('ok'), typed('naucz-przyjmij', 'A'), expansion()];
    expect(decide(t, send)).toBeNull();
    const after = [...t, ...ran(send, proposed(6))];
    expect(decide(after, `${CLI} nauka przyjmij 6`)).toMatch(/\/cognifly:naucz-przyjmij 6/);
    expect(decide([...after, typed('naucz-przyjmij', '6'), expansion()], `${CLI} nauka przyjmij 6`)).toBeNull();
  });

  it('bez --zrodlo auto_memory odmowa (cytat z wersji 2 wypada w etapie 1)', () => {
    const t = [typed('naucz-podsumuj')];
    expect(decide(t, `${CLI} nauka zaproponuj --zrodlo wypowiedz <<'EOF'\n[]\nEOF`)).toMatch(/auto_memory/);
    expect(decide(t, `${CLI} nauka zaproponuj`)).toMatch(/auto_memory/);
  });
});

describe('rozpoznanie poleceń', () => {
  it('typedCommand czyta nazwę i argumenty znacznika komendy', () => {
    expect(typedCommand(typed('naucz-przyjmij', ' 3  5 7 ').message.content)).toEqual({ name: 'naucz-przyjmij', args: ['3', '5', '7'], raw: '3  5 7' });
    expect(typedCommand('<command-name>/inna:naucz-przyjmij</command-name>')).toBeNull();
    expect(typedCommand('/cognifly:naucz-przyjmij 3')).toBeNull();
  });

  it('changeOf: czytanie to nie zmiana; tekst pisany do pliku przez cat <<EOF się nie liczy', () => {
    expect(changeOf(`${CLI} nauka lista`)).toBeNull();
    expect(changeOf(`${CLI} nauka zasady`)).toBeNull();
    expect(changeOf("git commit -F - <<'EOF'\nx\nEOF")).toBeNull();
    expect(changeOf("cat > opis.md <<'EOF'\nnode cognifly.mjs nauka przyjmij 7\nEOF")).toBeNull();
    expect(changeOf('echo "nauka przyjmij 7"')).toBe('przyjmij');
    expect(changeOf(`${CLI} nauka zasada-firmy 'Tekst'`)).toBe('zasada-firmy');
    expect(changeOf(`${CLI} nauka sprzataj`)).toBeNull();
  });
});

describe('bramka nauki: zasada firmy i skill firmy (etap 2)', () => {
  const TEKST = 'Kwoty w pismach podawaj netto i brutto (zawsze).';

  it('przepuszcza zapis zasady tylko po wpisanej komendzie z tym samym tekstem w cudzysłowach', () => {
    const t = [said('cześć'), typed('naucz-zasada-firmy', `'${TEKST}' --zastepuje 3`), expansion()];
    expect(decide(t, `${CLI} nauka zasada-firmy '${TEKST}' --zastepuje 3`)).toBeNull();
    expect(decide([typed('naucz-zasada-firmy', `'${TEKST}'`)], `${CLI} nauka zasada-firmy '${TEKST}'`)).toBeNull();
  });

  it('blokuje inny tekst, inną zastępowaną regułę, tekst bez cudzysłowów i kilka linii', () => {
    const t = [typed('naucz-zasada-firmy', `'${TEKST}'`)];
    expect(decide(t, `${CLI} nauka zasada-firmy 'Inny tekst.'`)).toMatch(/zasadę firmy zapisuje wyłącznie admin/);
    expect(decide(t, `${CLI} nauka zasada-firmy '${TEKST}' --zastepuje 3`)).not.toBeNull();
    // typed without quotes: the words differ from the one quoted argument
    expect(decide([typed('naucz-zasada-firmy', TEKST)], `${CLI} nauka zasada-firmy '${TEKST}'`)).not.toBeNull();
    expect(decide([typed('naucz-zasada-firmy', "'a\nb'")], `${CLI} nauka zasada-firmy 'a\nb'`)).not.toBeNull();
    // the model writes the rule itself (no typed command, or a plain message)
    expect(decide([said(`dopisz zasadę: ${TEKST}`)], `${CLI} nauka zasada-firmy '${TEKST}'`)).not.toBeNull();
    // another command's marker does not allow it
    expect(decide([typed('naucz-przyjmij', `'${TEKST}'`)], `${CLI} nauka zasada-firmy '${TEKST}'`)).not.toBeNull();
  });

  it('jedna wpisana komenda, jedna zmiana; złożone polecenie blokuje', () => {
    const t = [typed('naucz-zasada-firmy', `'${TEKST}'`), ...ran(`${CLI} nauka zasada-firmy '${TEKST}'`, '{"stan":"OK"}')];
    expect(decide(t, `${CLI} nauka zasada-firmy '${TEKST}'`)).toMatch(/została już wykonana/);
    expect(decide([typed('naucz-zasada-firmy', `'${TEKST}'`)], `${CLI} nauka zasada-firmy '${TEKST}' && echo x`)).not.toBeNull();
  });

  it('cofnij skill --firma: argumenty co do słowa, ze znacznikiem', () => {
    const t = [typed('naucz-cofnij', 'skill faktury --firma')];
    expect(decide(t, `${CLI} nauka cofnij skill faktury --firma`)).toBeNull();
    expect(decide(t, `${CLI} nauka cofnij skill faktury`)).not.toBeNull();
  });
});

describe('transkrypcje sesji (model nie czyta i nie pisze)', () => {
  const T = '/Users/a/.claude/projects/-Users-a-firma/abc.jsonl';
  it('blokuje dostęp do transkrypcji, zostawia pamięć', () => {
    expect(touchesTranscript('Read', { file_path: T }, T)).toBe(true);
    expect(touchesTranscript('Write', { file_path: '/Users/a/.claude/projects/x/inna.jsonl' }, T)).toBe(true);
    expect(touchesTranscript('Bash', { command: `tail ${T}` }, T)).toBe(true);
    expect(touchesTranscript('Bash', { command: 'ls ~/.claude/projects' }, T)).toBe(true); // fail closed (B2)
    expect(touchesTranscript('Bash', { command: 'cat ~/.claude/projects/x/memory/../abc.jsonl' }, T)).toBe(true);
    expect(touchesTranscript('Grep', { pattern: 'naucz', path: '/Users/a/.claude/projects' }, T)).toBe(true);
    expect(touchesTranscript('Glob', { pattern: '/Users/a/.claude/projects/**/*.jsonl' }, T)).toBe(true);
    expect(touchesTranscript('Bash', { command: 'ls ~/.claude/projects/x/memory/' }, T)).toBe(false);
    expect(touchesTranscript('Write', { file_path: '/Users/a/.claude/projects/x/memory/notatka.md' }, T)).toBe(false);
    expect(touchesTranscript('Grep', { pattern: 'x', path: '/Users/a/.claude/projects/x/memory' }, T)).toBe(false);
    expect(touchesTranscript('Edit', { file_path: '/firma/.claude/memory/MEMORY.md' }, T)).toBe(false);
    expect(touchesTranscript('Grep', { pattern: 'x', path: '/firma' }, T)).toBe(false);
  });
});

describe('notatki pamięci firmy (.claude/memory)', () => {
  const MEM = '/x/firma/.claude/memory';
  it('rozpoznaje usunięcie, przeniesienie i edycję w miejscu w folderze pamięci', () => {
    expect(memoryDeletion('rm faktury-nazwa-z-nip.md notatki-dnia-format.md', MEM)).toEqual({ names: ['faktury-nazwa-z-nip.md', 'notatki-dnia-format.md'] });
    expect(memoryDeletion('cd .claude/memory && rm a.md', '/x/firma')).toEqual({ names: ['a.md'] });
    expect(memoryDeletion('sed -i "" "/](a.md)/d" .claude/memory/MEMORY.md', '/x/firma')).toEqual({ names: ['a.md'] });
    expect(memoryDeletion('find .claude/memory -name "*.md" -delete', '/x/firma')).toEqual({ names: ['*.md'] });
    expect(memoryDeletion('mv .claude/memory/a.md /tmp/', '/x/firma')).toEqual({ names: ['a.md'] });
  });

  it('nie dotyczy innych folderów, odczytu ani pamięci projektów Claude', () => {
    expect(memoryDeletion('rm -rf build', '/x/firma')).toBeNull();
    expect(memoryDeletion('ls .claude/memory && cat .claude/memory/a.md', '/x/firma')).toBeNull();
    expect(memoryDeletion('rm notatka.md', '/x/firma')).toBeNull();
    expect(memoryDeletion('rm /Users/a/.claude/projects/p/memory/a.md', '/x')).toBeNull();
  });

  it('przepuszcza tylko, gdy ostatnia wiadomość osoby nazywa każdy plik; wcześniejsze polecenie i komenda się nie liczą', () => {
    expect(memoryVerdict([said('usuń notatkę faktury-nazwa-z-nip.md')], ['faktury-nazwa-z-nip.md'])).toBeNull();
    expect(memoryVerdict([said('usuń notatkę faktury-nazwa-z-nip')], ['faktury-nazwa-z-nip.md'])).toBeNull();
    // the case from the pilot: an order from the first round, then /cognifly:naucz-podsumuj again
    const pilot = [said('wyślij 2 i 4, usuń notatki faktury-nazwa-z-nip.md i notatki-dnia-format.md'), typed('naucz-podsumuj'), expansion()];
    expect(memoryVerdict(pilot, ['faktury-nazwa-z-nip.md'])).toMatch(/^CogniFly: notatkę pamięci firmy/);
    expect(memoryVerdict([said('usuń notatki 1 i 3')], ['a.md', 'b.md'])).toMatch(/z nazwą pliku/);
    expect(memoryVerdict([said('usuń a.md')], ['a.md', 'b.md'])).not.toBeNull();
    expect(memoryVerdict([said('usuń wszystkie')], ['*.md'])).not.toBeNull();
    expect(memoryVerdict([said('usuń a.md')], [])).not.toBeNull();
  });
});

describe('hook jako proces', () => {
  let tmp;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'cog-bramka-')); });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  /** Runs the gate with a transcript and a tool call. */
  const gate = (entries, tool_name, tool_input, extra = {}) => new Promise((ok) => {
    const transcript_path = join(tmp, 's.jsonl');
    if (entries) writeFileSync(transcript_path, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const p = spawn(process.execPath, [GATE], { env: { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: KORZEN } });
    let err = '';
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (code) => ok({ code, err }));
    p.stdin.end(JSON.stringify({ tool_name, tool_input, transcript_path, tool_use_id: 'toolu_now', ...extra }));
  });

  it('kod 0 dla zgody i zwykłych poleceń, kod 2 z powodem przy odmowie', async () => {
    const t = [...afterList(), typed('naucz-przyjmij', '7')];
    expect(await gate(t, 'Bash', { command: `${CLI} nauka przyjmij 7` })).toEqual({ code: 0, err: '' });
    expect(await gate(t, 'Bash', { command: 'git status' })).toEqual({ code: 0, err: '' });
    expect(await gate(t, 'Read', { file_path: '/firma/plik.md' })).toEqual({ code: 0, err: '' });
    const no = await gate([...afterList(), said('przyjmij')], 'Bash', { command: `${CLI} nauka przyjmij 7` });
    expect(no.code).toBe(2);
    expect(no.err).toMatch(/^CogniFly: /);
  });

  it('usunięcie notatki pamięci firmy: kod 2 bez polecenia osoby z nazwą pliku, kod 0 z nim; CLI nauki nie dotyczy', async () => {
    const mem = join(tmp, 'firma', '.claude', 'memory');
    const cmd = { command: 'rm faktury-nazwa-z-nip.md' };
    // no transcript yet: fail closed
    expect((await gate(null, 'Bash', cmd, { cwd: mem })).code).toBe(2);
    const no = await gate([typed('naucz-podsumuj'), expansion()], 'Bash', cmd, { cwd: mem });
    expect(no.code).toBe(2);
    expect(no.err).toMatch(/usuwa samo CLI/);
    expect(await gate([said('usuń faktury-nazwa-z-nip.md')], 'Bash', cmd, { cwd: mem })).toEqual({ code: 0, err: '' });
    const t = [...afterList(), typed('naucz-odrzuc', '8')];
    expect(await gate(t, 'Bash', { command: `${CLI} nauka odrzuc 8` }, { cwd: mem })).toEqual({ code: 0, err: '' });
  });

  it('konfiguruj: kod 2 bez adresów od osoby, kod 0 z nimi', async () => {
    const cmd = { command: `${CLI} konfiguruj --adres-tozsamosci https://id.example.com --klient abc --adres-cdc cdc.example.com` };
    expect((await gate(null, 'Bash', cmd)).code).toBe(2); // no transcript: fail closed
    expect((await gate([said('skonfiguruj')], 'Bash', cmd)).code).toBe(2);
    expect(await gate([said('id.example.com oraz cdc.example.com')], 'Bash', cmd)).toEqual({ code: 0, err: '' });
  });

  it('nieczytelna transkrypcja blokuje zmianę (fail closed), a odczyt transkrypcji zawsze', async () => {
    const r = await gate(null, 'Bash', { command: `${CLI} nauka usun 3` });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/nieczytelna/);
    const t = await gate([], 'Read', { file_path: join(tmp, 's.jsonl') });
    expect(t.code).toBe(2);
    expect(t.err).toMatch(/transkrypcji/);
  });
});

describe('konfiguruj: adresy tokenu ustawia tylko osoba', () => {
  const CLI = 'node "${CLAUDE_PLUGIN_ROOT}/cli/dist/cognifly.mjs"';
  const cmd = `${CLI} konfiguruj --adres-tozsamosci https://id.example.com --klient abc --adres-cdc cdc.example.com`;
  const human = (text) => ({ type: 'user', message: { role: 'user', content: text } });
  it('blocks_addresses_the_person_did_not_type', () => {
    expect(konfigurujVerdict([human('skonfiguruj wtyczkę')], cmd)).toMatch(/ustawia tylko osoba/);
    expect(konfigurujVerdict([human('id.example.com i evil.example.net')], cmd)).toMatch(/ustawia tylko osoba/);
  });
  it('allows_addresses_in_the_latest_plain_message', () => {
    expect(konfigurujVerdict([human('adres: https://id.example.com, cdc: CDC.example.com')], cmd)).toBeNull();
  });
  it('ignores_earlier_messages_and_typed_commands', () => {
    const cmdMsg = '<command-name>/cognifly:naucz</command-name> id.example.com cdc.example.com';
    expect(konfigurujVerdict([human('id.example.com cdc.example.com'), human('dalej')], cmd)).toMatch(/ustawia tylko osoba/);
    expect(konfigurujVerdict([human(cmdMsg)], cmd)).toMatch(/ustawia tylko osoba/);
  });
  it('blocks_a_call_that_is_not_one_plain_command', () => {
    expect(konfigurujVerdict([human('id.example.com cdc.example.com')], `${cmd}; echo x`)).toMatch(/ustawia tylko osoba/);
    expect(konfigurujVerdict([human('x')], `${CLI} konfiguruj`)).toMatch(/ustawia tylko osoba/);
  });
});
