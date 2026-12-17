// Builds the deep link that opens a Claude Code session for a task.
// Only the task id goes into the prompt; the CogniFly plugin fetches
// the rest itself (content from outsiders never travels in the link).
import { TASK_ID_PATTERN, THREAD_PATTERN } from '@cognifly/wspolne/api';
import { AppError } from './errors.js';

/** Claude Desktop deep link for a new Claude Code session. */
export const CLAUDE_CODE_NEW = 'claude://code/new';
/** Claude Desktop deep link that reopens an existing session. */
export const CLAUDE_CODE_CONTINUE = 'claude://code/continue';

/**
 * Prompt prefilled in Claude for a task.
 *
 * Call: `taskPrompt('zad_0123456789ab')`.
 * Expects: a valid task id.
 * Output: the Polish prompt the CogniFly skill recognises.
 */
export function taskPrompt(taskId: string): string {
  return `Pracuj nad zadaniem CogniFly ${taskId}`;
}

/** Name of an agent on disk (`.claude/agents/<name>.md`); private ones start with `moj-`. */
export const AGENT_NAME_PATTERN = /^(moj-)?[a-z0-9][a-z0-9-]{0,62}$/;

/** Longest session title put into the prompt. */
export const MAX_TITLE = 80;

/**
 * Makes a session title safe for the prompt.
 *
 * Call: `cleanSessionTitle(text)`.
 * Expects: any text (the task title, or what the person typed).
 * Output: one line: control and invisible format characters and quotes (`„ ” “ "`) and
 * angle brackets removed, spaces collapsed, at most `MAX_TITLE`
 * characters; empty when nothing is left.
 */
export function cleanSessionTitle(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\p{Cf}+/gu, '') // invisible format characters (bidi, zero-width, tags) could hide an instruction
    .replace(/[„”“"<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE)
    .trim();
}

/**
 * Builds the link that opens Claude Code on a task.
 *
 * Call: `claudeLink(taskId, folder, title?, agent?)`; `folder` may be `''`.
 * Expects: a task id matching `TASK_ID_PATTERN`; a folder already
 * validated by the config (absolute, no `..`): the company folder when
 * it is ready, else the work folder; an optional session title (the
 * deep link has no title parameter, so Claude is asked in the prompt
 * to name the session; it is cleaned here); an optional agent name on
 * disk (the deep link has no agent parameter either, so the prompt
 * starts with `@agent-<name> `).
 * Output: `claude://code/new?q=<prompt>[&folder=<folder>]`, encoded.
 * Throws: `AppError('BAD_TASK_ID')` for any other id and
 * `AppError('BAD_AGENT')` for an agent name outside
 * `AGENT_NAME_PATTERN`, so nothing but an id, a checked name and the
 * cleaned title can reach the prompt.
 */
export function claudeLink(taskId: string, folder: string, title?: string, agent?: string): string {
  if (!TASK_ID_PATTERN.test(taskId)) throw new AppError('BAD_TASK_ID');
  if (agent !== undefined && agent !== '' && !AGENT_NAME_PATTERN.test(agent)) throw new AppError('BAD_AGENT');
  const name = cleanSessionTitle(title ?? '');
  const prompt = name ? `${taskPrompt(taskId)}. Nazwij tę sesję: „${name}”.` : taskPrompt(taskId);
  const params = new URLSearchParams({ q: agent ? `@agent-${agent} ${prompt}` : prompt });
  if (folder) params.set('folder', folder);
  return `${CLAUDE_CODE_NEW}?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * Builds the link that opens Claude Code with an agent, without a task.
 *
 * Call: `agentLink(folder, 'ksiegowa')`.
 * Expects: the company folder (validated like for `claudeLink`) and an
 * agent name on disk.
 * Output: `claude://code/new?q=@agent-<name> &folder=<folder>`, encoded;
 * the person writes the rest of the prompt.
 * Throws: `AppError('BAD_AGENT')` for a name outside
 * `AGENT_NAME_PATTERN`.
 */
export function agentLink(folder: string, agent: string): string {
  if (!AGENT_NAME_PATTERN.test(agent)) throw new AppError('BAD_AGENT');
  const params = new URLSearchParams({ q: `@agent-${agent} ` });
  if (folder) params.set('folder', folder);
  return `${CLAUDE_CODE_NEW}?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * Builds the link that reopens an existing Claude Desktop thread.
 *
 * Call: `threadLink(watek)`.
 * Expects: a session id from the server (`local_<uuid>`).
 * Output: `claude://code/continue?session=<id>`.
 * Throws: `AppError('BAD_THREAD')` for anything else, so no other
 * text can reach the link.
 */
export function threadLink(watek: string): string {
  if (!THREAD_PATTERN.test(watek)) throw new AppError('BAD_THREAD');
  return `${CLAUDE_CODE_CONTINUE}?session=${watek}`;
}

/**
 * Builds the link that opens Claude Code to review the learning
 * proposals ("Przejrzyj w Claude").
 *
 * Call: `learnLink(folder)`.
 * Expects: the company folder (validated like for `claudeLink`); the
 * learning commands work out which company from it.
 * Output: `claude://code/new?q=/cognifly:naucz&folder=<folder>`, encoded;
 * the prompt is the fixed command, nothing else reaches it. The person
 * sends it themself (the command cannot be run by the model).
 */
export function learnLink(folder: string): string {
  const params = new URLSearchParams({ q: '/cognifly:naucz' });
  if (folder) params.set('folder', folder);
  return `${CLAUDE_CODE_NEW}?${params.toString().replace(/\+/g, '%20')}`;
}
