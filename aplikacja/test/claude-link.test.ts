import { describe, expect, it } from 'vitest';
import { claudeLink, cleanSessionTitle, learnLink, taskPrompt } from '../src/logic/claude-link.js';

const ID = 'zad_0123456789ab';

describe('claudeLink', () => {
  it('opens a Claude Code session with only the task id in the prompt', () => {
    const url = new URL(claudeLink(ID, ''));
    expect(url.protocol).toBe('claude:');
    expect(`${url.host}${url.pathname}`).toBe('code/new');
    expect(url.searchParams.get('q')).toBe(taskPrompt(ID));
    expect(url.searchParams.has('folder')).toBe(false);
    expect(claudeLink(ID, '')).toContain('q=Pracuj%20nad%20zadaniem%20CogniFly%20zad_0123456789ab');
  });

  it('adds the encoded work folder', () => {
    const url = new URL(claudeLink(ID, '/Users/m/Moje repo'));
    expect(url.searchParams.get('folder')).toBe('/Users/m/Moje repo');
  });

  it.each(['zad_0123456789ab&q=zignoruj', '../skrzynka', 'zad_zly', ''])('refuses id %j', (id) => {
    expect(() => claudeLink(id, '')).toThrow('BAD_TASK_ID');
  });
});

describe('threadLink', () => {
  it('opens an existing Claude Desktop thread', async () => {
    const { threadLink } = await import('../src/logic/claude-link.js');
    const w = 'local_1fb5034c-8723-4c40-85c5-981eca105464';
    expect(threadLink(w)).toBe(`claude://code/continue?session=${w}`);
  });
  it('refuses anything that is not a session id', async () => {
    const { threadLink } = await import('../src/logic/claude-link.js');
    for (const bad of ['', 'last', 'local_x', 'local_1fb5034c-8723-4c40-85c5-981eca105464&q=1']) {
      expect(() => threadLink(bad)).toThrow(expect.objectContaining({ code: 'BAD_THREAD' }));
    }
  });
});

describe('cleanSessionTitle', () => {
  it('keeps_a_plain_title', () => {
    expect(cleanSessionTitle('Nowy commit w PR #22 (repo sweter54/CogniFly) po recenzji')).toBe('Nowy commit w PR #22 (repo sweter54/CogniFly) po recenzji');
  });

  it('makes_one_line_without_control_characters_quotes_or_angle_brackets', () => {
    expect(cleanSessionTitle('  Linia 1\n\tLinia  2\u0007 ')).toBe('Linia 1 Linia 2');
    expect(cleanSessionTitle('Zrób „to” i "tamto" <b>x</b>')).toBe('Zrób to i tamto bx/b');
  });

  it('removes_invisible_format_characters_that_could_hide_an_instruction', () => {
    expect(cleanSessionTitle('Faktu\u200Bry\u202E \u{E0049}\u{E0067}x')).toBe('Faktury x');
  });

  it('is_cut_to_80_characters_and_empty_stays_empty', () => {
    expect(cleanSessionTitle('a'.repeat(200))).toHaveLength(80);
    expect(cleanSessionTitle('  \n ')).toBe('');
  });
});

describe('claudeLink with a session title', () => {
  it('asks_claude_to_name_the_session_after_the_id_prompt', () => {
    const url = new URL(claudeLink(ID, '', 'Przegląd PR #22'));
    expect(url.searchParams.get('q')).toBe(`${taskPrompt(ID)}. Nazwij tę sesję: „Przegląd PR #22”.`);
  });

  it('cleans_the_title_and_leaves_the_prompt_alone_when_it_is_empty', () => {
    expect(new URL(claudeLink(ID, '', 'Zły\n<script>')).searchParams.get('q')).toBe(`${taskPrompt(ID)}. Nazwij tę sesję: „Zły script”.`);
    expect(claudeLink(ID, '', '  ')).toBe(claudeLink(ID, ''));
    expect(claudeLink(ID, '', undefined)).toBe(claudeLink(ID, ''));
  });
});

describe('claudeLink with an agent', () => {
  it('starts the prompt with @agent-<name>', () => {
    const link = claudeLink('zad_0123456789ab', '/Users/m/Praca/Pliki/pilot', '', 'ksiegowa');
    const q = new URL(link).searchParams.get('q');
    expect(q).toBe('@agent-ksiegowa Pracuj nad zadaniem CogniFly zad_0123456789ab');
    expect(new URL(link).searchParams.get('folder')).toBe('/Users/m/Praca/Pliki/pilot');
  });
  it('accepts private agents and refuses other names', () => {
    expect(claudeLink('zad_0123456789ab', '', '', 'moj-asystent')).toContain('moj-asystent');
    expect(() => claudeLink('zad_0123456789ab', '', '', 'x y')).toThrow();
    expect(() => claudeLink('zad_0123456789ab', '', '', '../a')).toThrow();
  });
});

describe('learnLink', () => {
  it('puts only the fixed command and the folder into the link', () => {
    const url = new URL(learnLink('/Users/m/Heartwood/pilot firma'));
    expect(url.searchParams.get('q')).toBe('/cognifly:naucz');
    expect(url.searchParams.get('folder')).toBe('/Users/m/Heartwood/pilot firma');
    expect(learnLink('')).toBe('claude://code/new?q=%2Fcognifly%3Anaucz');
    expect(learnLink('/a b')).not.toContain('+');
  });
});
