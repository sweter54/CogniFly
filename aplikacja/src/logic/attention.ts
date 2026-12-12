// "Do załatwienia" of the tray menu: a priority queue of what needs
// the user, rebuilt from every view. Pure; the tray only draws it.
import type { Task } from '@cognifly/wspolne/api';
import { classifyTasks, summaryLine, type TaskGroups } from '@cognifly/wspolne/podsumowanie';
import type { InboxView, Screen } from '../windows/protocol.js';
import { conflictKey, conflictRows, spaceName } from './files-view.js';
import { hwMessage } from './heartwood.js';
import { CHOOSE_COMPANY_TEXT } from './link-state.js';
import { oneLine } from './notify.js';
import { clip, shortPath } from './text.js';

/** Most queue items shown in the menu. */
export const MAX_ATTENTION_ITEMS = 5;
/** Longest path shown in a conflict item (characters). */
const PATH_CHARS = 40;
/** Longest task title or error shown in an item (characters). */
const TITLE_CHARS = 50;

/** Why a task waits for the person, most urgent first (spec §3.6). */
export type TaskGroup = 'alarm' | 'zwrocone' | 'doAkceptacji' | 'doWziecia' | 'doPoprawy';

/** Groups in queue order with their `classifyTasks` field and label. */
const GROUPS: readonly [TaskGroup, keyof TaskGroups, string][] = [
  ['alarm', 'alarmy', 'Alarm'], ['zwrocone', 'zwrocone', 'Zwrócone'], ['doAkceptacji', 'doAkceptacji', 'Do akceptacji'],
  ['doWziecia', 'doWziecia', 'Do wzięcia'], ['doPoprawy', 'doPoprawy', 'Do poprawy'],
];

/** What clicking an item does. */
export type AttentionAction =
  | { kind: 'refresh' }
  | { kind: 'main' }
  | { kind: 'screen'; screen: Screen; highlight?: string };

/** One thing that needs the user. */
export interface AttentionItem {
  /** Stable id of the thing (same item on the next render). */
  key: string;
  /** Polish menu text (plain; see `menuText` for the menu). */
  text: string;
  action: AttentionAction;
}

/** One line of the menu section. */
export interface AttentionEntry {
  text: string;
  /** `false` for the "all done" line. */
  enabled: boolean;
  /** `null` for a line that does nothing. */
  action: AttentionAction | null;
}

/**
 * Builds the queue of what needs the user, most urgent first.
 *
 * Call: `attentionQueue(view)` on every render.
 * Expects: a view.
 * Output: `[]` when logged out; else the "no access" item (work
 * stopped), one connection item (server or file server offline),
 * why tasks are missing (switching to CDC, CDC problem), then file
 * conflicts, spaces with unsent files, tasks waiting for the user
 * (`attentionTasks` order) and the last Heartwood error, each with
 * its action.
 */
export function attentionQueue(view: InboxView): AttentionItem[] {
  if (!view.loggedIn) return [];
  return [
    ...blockedItems(view), ...chooseCompanyItems(view), ...offlineItems(view), ...tasksNoteItems(view), ...conflictItems(view), ...unsentItems(view),
    ...taskItems(view), ...errorItems(view),
  ];
}

/**
 * The "tasks are not shown" item.
 *
 * Call: `tasksNoteItems(view)`.
 * Expects: a logged-in view.
 * Output: one refresh item with `tasksNote`, else none.
 */
function tasksNoteItems(view: InboxView): AttentionItem[] {
  return view.tasksNote ? [{ key: 'tasks-note', text: view.tasksNote, action: { kind: 'refresh' } }] : [];
}

/**
 * Tasks that wait for the person, most urgent first.
 *
 * Call: `attentionTasks(view.tasks, view.sub)`.
 * Expects: the person's CDC tasks and `sub` (null when unknown).
 * Output: alarms, returned (requester), awaiting my acceptance, free
 * for me, sent back for fixes; built from `classifyTasks` (the rule
 * set of the session hook too); a task is listed once, in its most
 * urgent group.
 */
export function attentionTasks(tasks: readonly Task[], sub: string | null): { task: Task; group: TaskGroup; label: string }[] {
  const groups = classifyTasks([...tasks], sub ?? '');
  const seen = new Set<string>();
  const out: { task: Task; group: TaskGroup; label: string }[] = [];
  for (const [group, field, label] of GROUPS) {
    for (const task of groups[field]) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      out.push({ task, group, label });
    }
  }
  return out;
}

/**
 * Task counts for the tray tooltip, by the same rules as the queue.
 *
 * Call: `taskSummary(view.tasks, view.sub, view.unread)`.
 * Expects: tasks, `sub` and the unread count.
 * Output: `summaryLine` without its `CogniFly: ` prefix, e.g.
 * "2 do akceptacji, 1 alarm, 3 nieprzeczytane"; `''` when all are 0.
 */
export function taskSummary(tasks: readonly Task[], sub: string | null, unread: number): string {
  const g = classifyTasks([...tasks], sub ?? '');
  const line = summaryLine({
    doWziecia: g.doWziecia.length, doAkceptacji: g.doAkceptacji.length, zwrocone: g.zwrocone.length,
    alarmy: g.alarmy.length, nieprzeczytane: unread,
  });
  return line.replace(/^CogniFly: /, '');
}

/**
 * The "no access" item.
 *
 * Call: `blockedItems(view)`.
 * Expects: a logged-in view.
 * Output: one refresh item with the reason (checks access again)
 * when work is stopped, else none.
 */
function blockedItems(view: InboxView): AttentionItem[] {
  return view.blocked ? [{ key: 'blocked', text: view.blocked, action: { kind: 'refresh' } }] : [];
}

/**
 * The "choose a company" item.
 *
 * Call: `chooseCompanyItems(view)`.
 * Expects: a logged-in view.
 * Output: one item opening the inbox (where the company list is) while
 * the app does not know which company to work in, else none.
 */
function chooseCompanyItems(view: InboxView): AttentionItem[] {
  return view.chooseCompany ? [{ key: 'choose-company', text: CHOOSE_COMPANY_TEXT, action: { kind: 'screen', screen: 'inbox' } }] : [];
}

/**
 * The connection item.
 *
 * Call: `offlineItems(view)`.
 * Expects: a logged-in view.
 * Output: one refresh item when the server or the running file
 * daemon is offline, else none.
 */
function offlineItems(view: InboxView): AttentionItem[] {
  const { info, status } = view.files;
  const filesOffline = info.state === 'running' && status !== null && !status.connected;
  if (!view.offline && !filesOffline) return [];
  return [{ key: 'offline', text: 'Brak połączenia z serwerem — kliknij, aby odświeżyć', action: { kind: 'refresh' } }];
}

/**
 * Items of conflicting files.
 *
 * Call: `conflictItems(view)`.
 * Expects: a logged-in view.
 * Output: one item per file, opening the files screen with that
 * conflict highlighted.
 */
function conflictItems(view: InboxView): AttentionItem[] {
  return conflictRows(view.files.status).map((c) => {
    const key = conflictKey(c.space, c.path);
    return { key: `conflict:${key}`, text: `⚠ Konflikt: ${shortPath(c.label, PATH_CHARS)}`, action: { kind: 'screen', screen: 'files', highlight: key } };
  });
}

/**
 * Items of spaces with files waiting to be sent.
 *
 * Call: `unsentItems(view)`.
 * Expects: a logged-in view.
 * Output: one item per space with `unsent > 0`, opening the files
 * screen.
 */
function unsentItems(view: InboxView): AttentionItem[] {
  return (view.files.status?.spaces ?? []).filter((s) => s.unsent > 0).map((s) => ({
    key: `unsent:${s.space}`, text: `↑ Do wysłania: ${spaceName(s.space)} (${s.unsent})`, action: { kind: 'screen', screen: 'files' },
  }));
}

/**
 * Items of tasks waiting for the user.
 *
 * Call: `taskItems(view)`.
 * Expects: a logged-in view.
 * Output: one item per waiting task ("📥 <why>: <title>", the
 * title one line and shortened: it is data), opening the inbox with
 * the task highlighted.
 */
function taskItems(view: InboxView): AttentionItem[] {
  return attentionTasks(view.tasks, view.sub).map(({ task: t, label }) => ({
    key: `task:${t.id}`, text: `📥 ${label}: ${clip(oneLine(t.title) || t.id, TITLE_CHARS)}`, action: { kind: 'screen', screen: 'inbox', highlight: t.id },
  }));
}

/**
 * The item of a stopped Heartwood service.
 *
 * Call: `errorItems(view)`.
 * Expects: a logged-in view.
 * Output: one item opening the files screen when the company's folder
 * exists but no service answers (files do not sync); nothing in other
 * states (a missing folder or installation is not something to do
 * now, the files screen explains it).
 */
function errorItems(view: InboxView): AttentionItem[] {
  const state = view.files.info.state;
  if (state !== 'no_service' && state !== 'not_served') return [];
  const text = clip(oneLine(hwMessage(state === 'no_service' ? 'NO_SERVICE' : 'NOT_SERVED')), TITLE_CHARS);
  return [{ key: 'hw-error', text: `Pliki: ${text}`, action: { kind: 'screen', screen: 'files' } }];
}

/**
 * Lines of the menu section for a queue.
 *
 * Call: `attentionEntries(attentionQueue(view), view.loggedIn)`.
 * Expects: a queue, most urgent first.
 * Output: at most `MAX_ATTENTION_ITEMS` items, plus `…i jeszcze N`
 * (opens the main window) when more exist; for an empty queue one
 * disabled line: "Wszystko załatwione", or a login hint when
 * logged out. Texts are ready for the menu (`menuText`).
 */
export function attentionEntries(queue: readonly AttentionItem[], loggedIn: boolean): AttentionEntry[] {
  if (!queue.length) return [{ text: loggedIn ? 'Wszystko załatwione' : 'Zaloguj się, aby zobaczyć sprawy', enabled: false, action: null }];
  const shown = queue.slice(0, MAX_ATTENTION_ITEMS).map((i) => ({ text: menuText(i.text), enabled: true, action: i.action }));
  const more = queue.length - shown.length;
  return more > 0 ? [...shown, { text: `…i jeszcze ${more}`, enabled: true, action: { kind: 'main' } }] : shown;
}

/**
 * Escapes text for a native menu item.
 *
 * Call: `menuText(text)` before `MenuItem.setText`.
 * Expects: plain text.
 * Output: the text with `&` doubled: menus treat a single `&` as
 * a mnemonic mark and drop it.
 */
export function menuText(text: string): string {
  return text.replace(/&/g, '&&');
}
