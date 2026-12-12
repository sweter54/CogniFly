import type { Task, TaskState } from '@cognifly/wspolne/api';
import { classifyTasks } from '@cognifly/wspolne/podsumowanie';
import { describe, expect, it } from 'vitest';
import { attentionEntries, attentionQueue, attentionTasks, MAX_ATTENTION_ITEMS, menuText, taskSummary, type AttentionItem } from '../src/logic/attention.js';
import { conflictKey } from '../src/logic/files-view.js';
import { NO_INFO, filesView, parseStatus, type HwInfo } from '../src/logic/heartwood.js';
import type { InboxView } from '../src/windows/protocol.js';
import { EMPTY_VIEW, STATUS_REPLY } from './helpers.js';

const ME = 'sub-me';
/** A v2 task; by default free and offered to me. */
const task = (n: number, state: TaskState = 'wolne', title = `Zadanie ${n}`, over: Partial<Task> = {}): Task => ({
  id: `zad_${String(n).padStart(12, '0')}`, org: 'pilot', title, description: '', state, version: 1, candidates: [ME],
  createdAt: '', updatedAt: '', ...over,
});
const running: HwInfo = { state: 'running', root: '/Users/a/Heartwood/pilot', custom: false, company: 'pilot' };

/** A logged-in view; `status` is a daemon `status` reply or `null`. */
function view(over: Partial<InboxView> = {}, status: unknown = null, info: HwInfo = running): InboxView {
  return {
    ...EMPTY_VIEW, loggedIn: true, email: 'a@b.pl', osoba: 'os_1', sub: ME, workFolder: '/w',
    files: filesView(info, status === null ? null : parseStatus(status)), ...over,
  };
}

const keys = (items: AttentionItem[]) => items.map((i) => i.key);

describe('attentionQueue', () => {
  it('is empty when logged out or when nothing waits', () => {
    expect(attentionQueue(view({ loggedIn: false, offline: true, tasks: [task(1)] }))).toEqual([]);
    expect(attentionQueue(view({}, null, NO_INFO))).toEqual([]);
  });

  it('orders offline, conflicts, unsent spaces, tasks, then the error', () => {
    const items = attentionQueue(view({ offline: true, tasks: [task(1), task(2, 'zrobione', 'x', { alarm: undefined })] }, STATUS_REPLY, { ...running, state: 'no_service' }));
    expect(keys(items)).toEqual([
      'offline', `conflict:${conflictKey('ws:w1', 'b.docx')}`, `conflict:${conflictKey('ws:w1', 'c.docx')}`, 'unsent:ws:w1', 'unsent:prv:michal',
      `task:${task(1).id}`, 'hw-error',
    ]);
    expect(items[0]).toEqual({ key: 'offline', text: 'Brak połączenia z serwerem — kliknij, aby odświeżyć', action: { kind: 'refresh' } });
  });

  it('asks_to_choose_a_company_when_none_is_known', () => {
    const items = attentionQueue(view({ chooseCompany: true }));
    expect(items).toEqual([{ key: 'choose-company', text: 'Wybierz firmę, w której chcesz pracować.', action: { kind: 'screen', screen: 'inbox' } }]);
    expect(attentionEntries(items, true)[0]!.enabled).toBe(true);
  });

  it('blocked_is_first_in_queue', () => {
    const reason = 'Brak dostępu do CogniFly: licencja firmy na CogniFly wygasła.';
    const items = attentionQueue(view({ blocked: reason, offline: true, tasks: [task(1)] }, STATUS_REPLY));
    expect(items[0]).toEqual({ key: 'blocked', text: reason, action: { kind: 'refresh' } });
    expect(keys(items)[1]).toBe('offline');
    expect(attentionQueue(view({ loggedIn: false, blocked: reason }))).toEqual([]);
  });

  it('shows one offline item also when only the file server is offline', () => {
    const items = attentionQueue(view({ offline: true }, { ...STATUS_REPLY, connected: false, conflicts: [], spaces: [] }));
    expect(keys(items)).toEqual(['offline']);
    expect(keys(attentionQueue(view({}, { ...STATUS_REPLY, connected: false, conflicts: [], spaces: [] })))).toEqual(['offline']);
  });

  it('links a conflict to the files screen with the conflict highlighted', () => {
    const [item] = attentionQueue(view({}, STATUS_REPLY));
    expect(item).toEqual({
      key: `conflict:${conflictKey('ws:w1', 'b.docx')}`, text: '⚠ Konflikt: w1/b.docx',
      action: { kind: 'screen', screen: 'files', highlight: conflictKey('ws:w1', 'b.docx') },
    });
  });

  it('shortens a long conflict path from the start', () => {
    const status = { ...STATUS_REPLY, conflicts: [{ ...STATUS_REPLY.conflicts[0], path: 'Klienci/2026/Oferty/Bardzo długi katalog/umowa.docx' }] };
    const [item] = attentionQueue(view({}, status));
    expect(item!.text).toBe('⚠ Konflikt: …/Oferty/Bardzo długi katalog/umowa.docx');
  });

  it('names spaces with unsent files and their counts', () => {
    const texts = attentionQueue(view({}, { ...STATUS_REPLY, conflicts: [] })).map((i) => i.text);
    expect(texts).toEqual(['↑ Do wysłania: w1 (3)', '↑ Do wysłania: prv:michal (4)']);
  });

  it('links a waiting task to the inbox, title on one shortened line', () => {
    const long = `Przygotuj\nofertę ${'x'.repeat(80)}`;
    const [item] = attentionQueue(view({ tasks: [task(7, 'wolne', long)] }));
    expect(item!.action).toEqual({ kind: 'screen', screen: 'inbox', highlight: task(7).id });
    expect(item!.text.startsWith('📥 Do wzięcia: Przygotuj ofertę x')).toBe(true);
    expect(item!.text.endsWith('…')).toBe(true);
    expect(Array.from(item!.text).length).toBeLessThanOrEqual(66);
  });

  it('attention_queue_alarms_first', () => {
    const tasks = [
      task(1, 'w_trakcie', 'Popraw', { candidates: [], ownerSub: ME, review: { note: 'n', by: 'x', at: '' } }),
      task(2, 'wolne', 'Weź'),
      task(3, 'do_akceptacji', 'Sprawdź', { candidates: [], acceptorSub: ME }),
      task(4, 'wolne', 'Wróciło', { candidates: ['x'], requester: ME, returned: { note: 'n', by: 'x', at: '' } }),
      task(5, 'w_trakcie', 'Utknęło', { candidates: [], ownerSub: 'x', alarm: { kind: 'utknelo', at: '' } }),
      task(6, 'zrobione', 'Gotowe', { alarm: { kind: 'termin', at: '' } }),
    ];
    const items = attentionQueue(view({ tasks }));
    expect(items.map((i) => i.text)).toEqual([
      '📥 Alarm: Utknęło', '📥 Zwrócone: Wróciło', '📥 Do akceptacji: Sprawdź', '📥 Do wzięcia: Weź', '📥 Do poprawy: Popraw',
    ]);
  });

  it('a task in several groups is listed once, in its most urgent place', () => {
    const t = task(1, 'wolne', 'A', { alarm: { kind: 'nikt_nie_wzial', at: '' } });
    expect(attentionTasks([t], ME).map((x) => x.group)).toEqual(['alarm']);
  });

  it('attention_and_summary_use_same_classification', () => {
    const tasks = [task(1), task(2, 'do_akceptacji', 'B', { acceptorSub: ME }), task(3, 'wolne', 'C', { candidates: ['x'] })];
    const groups = classifyTasks(tasks, ME);
    const ids = new Set([...groups.alarmy, ...groups.zwrocone, ...groups.doAkceptacji, ...groups.doWziecia, ...groups.doPoprawy].map((t) => t.id));
    expect(new Set(attentionTasks(tasks, ME).map((x) => x.task.id))).toEqual(ids);
    expect(taskSummary(tasks, ME, 4)).toBe('1 do wzięcia, 1 do akceptacji, 4 nieprzeczytane');
    expect(taskSummary([], ME, 0)).toBe('');
  });

  it('shows why tasks are missing (switching, CDC not on v2) as a refresh item', () => {
    const items = attentionQueue(view({ tasksNote: 'Przełączanie zadań', tasks: [] }));
    expect(items).toEqual([{ key: 'tasks-note', text: 'Przełączanie zadań', action: { kind: 'refresh' } }]);
  });

  it('a_stopped_service_is_an_item_that_opens_the_files_screen', () => {
    expect(attentionQueue(view({}, null, { ...running, state: 'no_service' }))[0]).toEqual({
      key: 'hw-error', text: expect.stringMatching(/^Pliki: Usługa Heartwood nie działa/), action: { kind: 'screen', screen: 'files' },
    });
  });

  it('a_running_service_has_no_item', () => {
    expect(keys(attentionQueue(view({}, STATUS_REPLY)))).not.toContain('hw-error');
  });

  it.each(['not_installed', 'no_folder'] as const)('does_not_list_%s_as_something_to_do', (state) => {
    expect(keys(attentionQueue(view({}, null, { ...running, state })))).not.toContain('hw-error');
  });

  it('moves items up once higher ones are resolved', () => {
    const before = keys(attentionQueue(view({ tasks: [task(1)] }, STATUS_REPLY)));
    const after = keys(attentionQueue(view({ tasks: [task(1)] }, { ...STATUS_REPLY, conflicts: [] })));
    expect(before[0]).toMatch(/^conflict:/);
    expect(after[0]).toBe('unsent:ws:w1');
  });
});

describe('attentionEntries', () => {
  const item = (n: number): AttentionItem => ({ key: `k${n}`, text: `Sprawa ${n}`, action: { kind: 'refresh' } });

  it('shows a disabled line for an empty queue', () => {
    expect(attentionEntries([], true)).toEqual([{ text: 'Wszystko załatwione', enabled: false, action: null }]);
    expect(attentionEntries([], false)).toEqual([{ text: 'Zaloguj się, aby zobaczyć sprawy', enabled: false, action: null }]);
  });

  it('shows up to five items without a "more" line', () => {
    const entries = attentionEntries([1, 2, 3, 4, 5].map(item), true);
    expect(entries.map((e) => e.text)).toEqual(['Sprawa 1', 'Sprawa 2', 'Sprawa 3', 'Sprawa 4', 'Sprawa 5']);
  });

  it('cuts to five and adds "…i jeszcze N" that opens the main window', () => {
    const entries = attentionEntries([1, 2, 3, 4, 5, 6, 7, 8].map(item), true);
    expect(entries).toHaveLength(MAX_ATTENTION_ITEMS + 1);
    expect(entries.at(-1)).toEqual({ text: '…i jeszcze 3', enabled: true, action: { kind: 'main' } });
  });

  it('escapes & for the native menu', () => {
    expect(attentionEntries([{ ...item(1), text: 'A & B' }], true)[0]!.text).toBe('A && B');
    expect(menuText('a&&b&')).toBe('a&&&&b&&');
  });
});
