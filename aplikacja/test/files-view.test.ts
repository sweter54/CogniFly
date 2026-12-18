import type { Task, TaskState } from '@cognifly/wspolne/api';
import { describe, expect, it } from 'vitest';
import {
  adoptErrorText, attachCommand, canLockFiles, conflictRows, copiesLabel, fileErrorText, filesViewModel, folderCrumbs, lockableTasks, parseTopics, spaceChoices, spaceStatusText,
  splitLabel, syncSummary, taskFilesModel, taskRefs, treeViewModel, untrackedRows, versionLine, versionsLabel, visibleRows,
} from '../src/logic/files-view.js';
import {
  NO_INFO, filesView, hwMessage, parseStatus, type HwBrowse, type HwBrowseEntry, type HwInfo, type HwState, type HwVersion, type HwWorkFiles,
  type HwWorkLock, type HwWorkVersion,
} from '../src/logic/heartwood.js';
import { RpcError } from '../src/logic/rpc.js';
import { STATUS_REPLY } from './helpers.js';

const info = (state: HwState): HwInfo => ({ state, root: '/Users/a/Heartwood/pilot', company: 'pilot' });
const running = (status: unknown = STATUS_REPLY) => filesView(info('running'), parseStatus(status));

describe('filesViewModel', () => {
  it('shows no banner and no spaces before a folder is known', () => {
    const m = filesViewModel(filesView(NO_INFO, null));
    expect(m.banner).toBeNull();
    expect(m.ready).toBe(false);
    expect(m.spaces).toEqual([]);
  });

  it.each([
    ['not_installed', hwMessage('NOT_INSTALLED')],
    ['no_service', hwMessage('NO_SERVICE')],
    ['not_served', `${hwMessage('NOT_SERVED')} heartwood attach "/Users/a/Heartwood/pilot" --org pilot`],
    ['no_folder', `${hwMessage('NO_FOLDER')} Utwórz go poleceniem: heartwood init --org pilot`],
  ] as const)('tells what to install or run for %s', (state, text) => {
    expect(filesViewModel(filesView(info(state), null)).banner).toBe(text);
  });

  it('attachCommand quotes the folder for a shell', () => {
    expect(attachCommand('/Users/a/Heartwood/pilot', 'pilot')).toBe('heartwood attach "/Users/a/Heartwood/pilot" --org pilot');
    expect(attachCommand('/a/"b"/$c', 'x')).toBe('heartwood attach "/a/\\"b\\"/\\$c" --org x');
  });

  it('the service hints name the commands', () => {
    expect(hwMessage('NO_SERVICE')).toContain('heartwood service install');
    expect(hwMessage('NOT_INSTALLED')).toContain('heartwood service install');
    expect(hwMessage('NOT_SERVED')).toContain('Przyłącz');
    expect(hwMessage('NOT_SERVED')).not.toContain('service install');
  });

  it('says the daemon does not answer when running without status', () => {
    expect(filesViewModel(filesView(info('running'), null)).banner).toBe('Heartwood nie odpowiada.');
  });

  it('says_why_the_status_is_missing_instead_of_no_answer', () => {
    expect(filesViewModel(filesView(info('running'), null, 'BAD_STATUS')).banner).toBe('Nieczytelna odpowiedź Heartwood.');
    expect(filesViewModel(filesView(info('running'), null, 'BAD_RESPONSE')).banner).toBe('Nieczytelna odpowiedź Heartwood.');
    expect(filesViewModel(filesView(info('running'), null, 'TIMEOUT')).banner).toBe('Heartwood nie odpowiada.');
    expect(filesViewModel(filesView(info('running'), null, 'NO_SUCH')).banner).toBe('Nie udało się (NO_SUCH).');
  });

  it('has no banner when connected', () => {
    expect(filesViewModel(running()).banner).toBeNull();
  });

  it('shows the offline banner when the daemon is not connected', () => {
    const m = filesViewModel(running({ ...STATUS_REPLY, connected: false }));
    expect(m.banner).toBe('Brak połączenia z serwerem plików — zmiany czekają.');
    expect(m.ready).toBe(true);
  });

  it('marks a space behind the server as not synced', () => {
    const m = filesViewModel(running());
    expect(m.spaces).toEqual([
      { label: 'ws:w1', folder: 'wspolne', synced: false, unsent: 3, seq: '5/7' },
      { label: 'prv:michal', folder: 'Prywatne', synced: true, unsent: 4, seq: '2/—' },
    ]);
  });

  it('passes conflicts, skipped files and issues with their fields', () => {
    const m = filesViewModel(running());
    expect(m.conflicts[0]).toMatchObject({
      space: 'ws:w1', path: 'b.docx', copyPath: 'b (konflikt).docx', message: 'Ktoś zmienił plik.', count: 2, countText: '2 kopie',
    });
    expect(m.untracked).toHaveLength(2);
    expect(m.skipped[0]).toEqual({
      space: 'ws:w1', path: 'x:y', reason: 'name:NAME_INVALID', reasonText: 'nieprawidłowa nazwa', suggestion: 'x_y', hint: 'zmień nazwę na „x_y”',
    });
    expect(m.skipped[1]).toMatchObject({ path: 'big.iso', reasonText: 'za duży' });
    expect(m.issues).toEqual([{ space: '', message: 'Brak połączenia z serwerem.' }]);
  });
});

describe('spaceStatusText', () => {
  it.each([
    [{ synced: true, unsent: 0 }, 'Zsynchronizowane'],
    [{ synced: true, unsent: 2 }, 'Do wysłania: 2'],
    [{ synced: false, unsent: 3 }, 'Do wysłania: 3'],
    [{ synced: false, unsent: 0 }, 'Pobieranie zmian…'],
  ])('%j → %s', (row, text) => expect(spaceStatusText({ label: 's', folder: 'f', ...row })).toBe(text));
});

describe('parseTopics', () => {
  it('splits by comma and drops blanks', () => expect(parseTopics(' Dokumenty, ,Umowy ,')).toEqual(['Dokumenty', 'Umowy']));
  it('gives undefined for no topics', () => expect(parseTopics('  , ')).toBeUndefined());
});

describe('versionLine', () => {
  it('shows number, date, author and kind', () => {
    const v: HwVersion = { seq: 4, versionId: 'v', sha256: 'h', size: 1, author: 'michal', at: '2026-11-19T10:00:00Z', kind: 'restore' };
    const line = versionLine(v);
    expect(line).toMatch(/^Wersja 4 · .+ · michal · przywrócenie$/);
    expect(line).toContain('2026');
  });
});

describe('fileErrorText', () => {
  it('uses the daemon text for a refusal', () => expect(fileErrorText(new RpcError('LOCKED', 'Plik jest zablokowany.'))).toBe('Plik jest zablokowany.'));
  it('uses app texts for app codes', () => expect(fileErrorText(new RpcError('TIMEOUT'))).toBe('Heartwood nie odpowiada.'));
  it('explains a path outside the root', () => expect(fileErrorText(new RpcError('OUTSIDE'))).toBe('Można wybrać tylko pliki z folderu Heartwood.'));
  it('names unknown errors', () => expect(fileErrorText(new Error('x'))).toBe('Nie udało się (UNEXPECTED).'));
});

describe('adoptErrorText', () => {
  it('explains the unselected Zadania topic', () => {
    expect(adoptErrorText(new RpcError('NOT_SELECTED', 'Temat nie jest wybrany.')))
      .toBe('Temat Zadania nie jest wybrany na tym komputerze — wybierz go w Przestrzeniach.');
  });
  it('uses the file texts otherwise', () => {
    expect(adoptErrorText(new RpcError('TASK_NOT_LOCKABLE'))).toBe('Do tego zadania nie można teraz dołączyć plików.');
    expect(adoptErrorText(new Error('x'))).toBe('Nie udało się (UNEXPECTED).');
  });
});

describe('canLockFiles', () => {
  const task = (state: TaskState, extra: Partial<Task> = {}): Task => ({
    id: 'zad_000000000001', org: 'pilot', title: 'x', description: '', state, version: 1, candidates: [], ownerSub: 'anna',
    createdAt: '', updatedAt: '', ...extra,
  });

  it('allows the owner of a task in progress', () => expect(canLockFiles(task('w_trakcie'), 'anna', 'running')).toBe(true));

  it('allows the acceptor of a task waiting for acceptance', () => {
    expect(canLockFiles(task('do_akceptacji', { acceptorSub: 'jan' }), 'jan', 'running')).toBe(true);
    expect(canLockFiles(task('do_akceptacji', { acceptorSub: 'jan' }), 'anna', 'running')).toBe(false);
  });

  it('refuses others, other states and unusable files', () => {
    expect(canLockFiles(task('w_trakcie'), 'jan', 'running')).toBe(false);
    expect(canLockFiles(task('wolne'), 'anna', 'running')).toBe(false);
    expect(canLockFiles(task('zrobione'), 'anna', 'running')).toBe(false);
    expect(canLockFiles(task('w_trakcie'), null, 'running')).toBe(false);
    expect(canLockFiles(task('w_trakcie'), 'anna', 'no_folder')).toBe(false);
    expect(canLockFiles(task('w_trakcie'), 'anna', 'no_service')).toBe(false);
    expect(canLockFiles(task('w_trakcie'), 'anna', 'not_installed')).toBe(false);
  });
});

const AT = '2026-11-19T10:00:00Z';
const lock = (path: string, folder = false): HwWorkLock => ({
  space: 'ws:w1', path, folder, by: 'u1', at: AT, workId: 'cdc:zad_0123456789ab', writer: 'u1', localPath: null,
});
const ver = (path: string, seq: number, kind: HwWorkVersion['kind'] = 'put', extra: Partial<HwWorkVersion> = {}): HwWorkVersion => ({
  space: 'ws:w1', path, seq, author: 'u1', at: AT, kind, localPath: null, ...extra,
});
const work = (extra: Partial<HwWorkFiles> = {}): HwWorkFiles => ({
  writer: 'u1', closed: false, locks: [], hiddenLocks: 0, versions: [], ...extra,
});

describe('taskFilesModel', () => {
  it('empty work is not an error', () => {
    const m = taskFilesModel(work({ writer: null }), 'u1');
    expect(m).toEqual({ canEdit: false, locks: [], changes: [], hiddenNote: null, closed: false });
    expect(taskFilesModel(work(), 'u1')).toMatchObject({ canEdit: true, locks: [], changes: [] });
    expect(taskFilesModel(null, 'u1')).toEqual({ canEdit: false, locks: [], changes: [], hiddenNote: null, closed: false });
  });

  it('only the writer gets actions', () => {
    expect(taskFilesModel(work({ writer: 'u2' }), 'u1').canEdit).toBe(false);
    expect(taskFilesModel(work(), null).canEdit).toBe(false);
    expect(taskFilesModel(work({ closed: true }), 'u1')).toMatchObject({ canEdit: false, closed: true });
    expect(taskFilesModel(work(), 'u1').canEdit).toBe(true);
  });

  it('labels locks with the workspace and marks folders', () => {
    const m = taskFilesModel(work({ locks: [lock('Oferty/a.docx'), lock('Oferty', true)] }), 'u1');
    expect(m.locks.map((r) => r.label)).toEqual(['w1/Oferty/a.docx', 'w1/Oferty/ — cały folder (wszystkie pliki w środku)']);
    expect(m.locks[0]).toMatchObject({ who: 'u1', space: 'ws:w1', path: 'Oferty/a.docx' });
    expect(m.locks[0]!.when).not.toBe('');
  });

  it('groups versions per file', () => {
    const versions = [ver('b.txt', 40), ...Array.from({ length: 30 }, (_, i) => ver('a.txt', 30 - i))];
    const m = taskFilesModel(work({ versions }), 'u1');
    expect(m.changes).toHaveLength(2);
    expect(m.changes[1]).toMatchObject({ label: 'w1/a.txt', latestSeq: 30, count: 30, kindText: 'zmiana', path: 'a.txt' });
    expect(m.changes[1]!.versions[0]!.seq).toBe(30);
    expect(m.changes[0]).toMatchObject({ label: 'w1/b.txt', count: 1 });
  });

  it('keeps the same path in two spaces apart and puts the newest on top', () => {
    const m = taskFilesModel(work({ versions: [ver('a.txt', 2), ver('a.txt', 5, 'put', { space: 'ws:w2' }), ver('a.txt', 3)] }), 'u1');
    expect(m.changes.map((c) => [c.label, c.latestSeq, c.count])).toEqual([['w1/a.txt', 3, 2], ['w2/a.txt', 5, 1]]);
  });

  it.each([
    ['put', {}, 'zmiana'],
    ['restore', {}, 'przywrócenie'],
    ['move', { fromPath: 'stary.txt' }, 'przeniesienie z stary.txt'],
    ['delete', {}, 'usunięcie'],
  ] as const)('names the newest kind %s', (kind, extra, text) => {
    const m = taskFilesModel(work({ versions: [ver('a.txt', 9, kind, extra), ver('a.txt', 1)] }), 'u1');
    expect(m.changes[0]!.kindText).toBe(text);
  });

  it('offers the newest version with content for download', () => {
    const m = taskFilesModel(work({ versions: [ver('a.txt', 9, 'delete'), ver('a.txt', 4), ver('a.txt', 1)] }), 'u1');
    expect(m.changes[0]).toMatchObject({ latestSeq: 9, downloadSeq: 4 });
    const gone = taskFilesModel(work({ versions: [ver('b.txt', 2, 'delete')] }), 'u1');
    expect(gone.changes[0]!.downloadSeq).toBeNull();
  });

  it('labels private versions as Prywatne', () => {
    const m = taskFilesModel(work({ versions: [ver('a.txt', 1, 'put', { space: 'user:u1' })] }), 'u1');
    expect(m.changes[0]!.label).toBe('Prywatne/a.txt');
  });

  it.each([
    [0, null],
    [1, '1 blokada w tematach, do których nie masz dostępu'],
    [3, '3 blokady w tematach, do których nie masz dostępu'],
    [5, '5 blokad w tematach, do których nie masz dostępu'],
    [12, '12 blokad w tematach, do których nie masz dostępu'],
    [22, '22 blokady w tematach, do których nie masz dostępu'],
  ])('notes %i hidden locks', (n, note) => {
    expect(taskFilesModel(work({ hiddenLocks: n }), 'u1').hiddenNote).toBe(note);
  });
});

const entry = (path: string, state: HwBrowseEntry['state'], extra: Partial<HwBrowseEntry> = {}): HwBrowseEntry => ({
  path, localPath: `/R/pilot/w1/${path}`, folder: false, state, ...extra,
});
const browse = (entries: HwBrowseEntry[], extra: Partial<HwBrowse> = {}): HwBrowse => ({
  space: 'ws:w1', folder: 'T', selected: true, entries, ...extra,
});
const TASKS = [{ id: 'zad_0123456789ab', workId: 'cdc:zad_0123456789ab', title: 'Oferta' }];

describe('treeViewModel', () => {
  it('names rows and their states', () => {
    const m = treeViewModel(browse([
      entry('T/a.txt', 'free'), entry('T/b.txt', 'writable'), entry('T/c.txt', 'locked', { writer: 'ola' }),
      entry('T/d.txt', 'locked'), entry('T/e.txt', 'local_changed'), entry('T/f.txt', 'conflict'),
    ]), TASKS);
    expect(m.rows.map((r) => [r.name, r.stateText])).toEqual([
      ['a.txt', 'wolny'], ['b.txt', 'moje zadanie'], ['c.txt', 'zablokowany — ola'],
      ['d.txt', 'zablokowany — nikt nie pisze'], ['e.txt', 'czeka na wysłanie'], ['f.txt', 'konflikt'],
    ]);
    expect(m.rows[0]).toMatchObject({ path: 'T/a.txt', folder: false });
  });

  it('names an untracked file and offers no history or lock', () => {
    const m = treeViewModel(browse([entry('T/n.txt', 'untracked')]), TASKS);
    expect(m.rows[0]).toMatchObject({ stateText: 'nieśledzony', actions: ['open'], locked: false });
  });

  it('offers actions by state', () => {
    const m = treeViewModel(browse([
      entry('T/a.txt', 'free'), entry('T/b.txt', 'writable'), entry('T/c.txt', 'locked'),
      entry('T/X', 'free', { folder: true }), entry('T/Y', 'locked', { folder: true }),
    ]), TASKS);
    expect(m.rows.map((r) => r.actions)).toEqual([
      ['lock', 'history', 'open'], ['history', 'open'], ['requestRelease', 'history', 'open'],
      ['lock', 'open'], ['requestRelease', 'open'],
    ]);
  });

  it('unselected space has no local actions', () => {
    const m = treeViewModel(browse([entry('T/a.txt', 'free', { localPath: null })], { selected: false }), TASKS);
    expect(m.canOpenFolder).toBe(false);
    expect(m.rows[0]!.actions).toEqual(['lock', 'history']);
  });

  it('opens a partly selected space only where it is local', () => {
    const local = treeViewModel(browse([entry('a.txt', 'free'), entry('U', 'free', { folder: true, localPath: null })], { folder: '' }), TASKS);
    expect(local.canOpenFolder).toBe(true);
    expect(local.rows[1]!.actions).toEqual(['lock']);
    const remote = treeViewModel(browse([entry('U/b.txt', 'free', { localPath: null })], { folder: 'U' }), TASKS);
    expect(remote.canOpenFolder).toBe(false);
  });

  it('does not lock in a private space', () => {
    const m = treeViewModel(browse([entry('a.txt', 'free')], { space: 'user:u1' }), TASKS);
    expect(m.rows[0]!.actions).toEqual(['history', 'open']);
  });

  it('links locks to CogniFly tasks', () => {
    const m = treeViewModel(browse([
      entry('T/a.txt', 'writable', { workId: 'cdc:zad_0123456789ab' }),
      entry('T/b.txt', 'locked', { workId: 'cdc:zad_aaaaaaaaaaaa' }),
      entry('T/c.txt', 'locked', { workId: 'cognifly:zle' }),
      entry('T/d.txt', 'locked', { workId: 'inny:zad_aaaaaaaaaaaa' }),
      entry('T/e.txt', 'free'),
    ]), TASKS);
    expect(m.rows.map((r) => r.taskLink)).toEqual([
      { taskId: 'zad_0123456789ab', title: 'Oferta' }, { taskId: 'zad_aaaaaaaaaaaa', title: 'zad_aaaaaaaaaaaa' }, null, null, null,
    ]);
  });
});

describe('versionLine of a work version', () => {
  it('reads a version from the task files list', () => {
    expect(versionLine(ver('a.txt', 2))).toMatch(/^Wersja 2 · .+ · u1 · zapis$/);
  });
});

describe('tree filter "Tylko zablokowane"', () => {
  const m = treeViewModel(browse([
    entry('T/a.txt', 'free'), entry('T/b.txt', 'writable'), entry('T/c.txt', 'locked'),
    entry('T/d.txt', 'local_changed', { workId: 'cdc:zad_0123456789ab' }), entry('T/X', 'free', { folder: true }),
  ]), TASKS);

  it('marks locked rows', () => expect(m.rows.map((r) => r.locked)).toEqual([false, true, true, true, false]));

  it('keeps every row without the filter', () => expect(visibleRows(m.rows, false)).toEqual(m.rows));

  it('keeps locked rows and folders (to go deeper) with the filter', () => {
    expect(visibleRows(m.rows, true).map((r) => r.name)).toEqual(['b.txt', 'c.txt', 'd.txt', 'X']);
  });
});

describe('folderCrumbs', () => {
  it('starts at the space root', () => expect(folderCrumbs('ws:w1', '')).toEqual([{ label: 'w1', folder: '' }]));

  it('adds one crumb per folder', () => {
    expect(folderCrumbs('ws:w1', 'Oferty/2026/')).toEqual([
      { label: 'w1', folder: '' }, { label: 'Oferty', folder: 'Oferty' }, { label: '2026', folder: 'Oferty/2026' },
    ]);
  });

  it('names a private space Prywatne', () => expect(folderCrumbs('user:u1', '')[0]!.label).toBe('Prywatne'));
});

describe('task refs of the browser', () => {
  const task = (n: number, state: TaskState, ownerSub?: string): Task => ({
    id: `zad_00000000000${n}`, org: 'pilot', title: `Zadanie ${n}`, description: '', state, version: 1, candidates: [],
    createdAt: '', updatedAt: '', ...(ownerSub ? { ownerSub } : {}),
  });
  const tasks = [task(1, 'w_trakcie', 'anna'), task(2, 'wolne'), task(3, 'w_trakcie', 'jan')];

  it('maps every task to its work id and title', () => {
    expect(taskRefs(tasks)[0]).toEqual({ id: 'zad_000000000001', workId: 'cdc:zad_000000000001', title: 'Zadanie 1' });
    expect(taskRefs(tasks)).toHaveLength(3);
  });

  it('offers only tasks the user may lock files for', () => {
    expect(lockableTasks(tasks, 'anna', 'running').map((t) => t.id)).toEqual(['zad_000000000001']);
    expect(lockableTasks(tasks, 'anna', 'no_service')).toEqual([]);
  });
});

describe('versionsLabel', () => {
  it.each([[1, '1 zapis'], [3, '3 zapisy'], [5, '5 zapisów'], [12, '12 zapisów'], [24, '24 zapisy']])('%i → %s', (n, text) => {
    expect(versionsLabel(n)).toBe(text);
  });
});

describe('spaceChoices', () => {
  it('lists the selected spaces of the status', () => expect(spaceChoices(running())).toEqual(['ws:w1', 'prv:michal']));
  it('is empty without a status', () => expect(spaceChoices(filesView(NO_INFO, null))).toEqual([]));
});


describe('untrackedRows', () => {
  const R = '/Users/a/Heartwood/pilot/w1';
  const status = (untracked: unknown[]) =>
    parseStatus({ ...STATUS_REPLY, spaces: [{ space: 'ws:w1', folder: R, lastSeq: 1, serverSeq: 1, unsent: 0 }], untracked })!;

  it('one row per untracked file with its local path, label and reason', () => {
    const rows = untrackedRows(status(STATUS_REPLY.untracked));
    expect(rows).toEqual([
      { path: `${R}/Oferty/nowy.docx`, relPath: 'Oferty/nowy.docx', label: 'w1/Oferty/nowy.docx', reasonText: 'brak blokady — dołącz do zadania, żeby wysłać', space: 'ws:w1' },
      { path: `${R}/luzem.txt`, relPath: 'luzem.txt', label: 'w1/luzem.txt', reasonText: 'poza tematem — przenieś do zadania', space: 'ws:w1' },
    ]);
  });

  it('drops a trailing slash of the space folder', () => {
    const st = parseStatus({ ...STATUS_REPLY, spaces: [{ space: 'ws:w1', folder: `${R}/`, lastSeq: 1, serverSeq: 1, unsent: 0 }] })!;
    expect(untrackedRows(st)[1]!.path).toBe(`${R}/luzem.txt`);
  });

  it('skips rows of spaces not on this computer', () => {
    const rows = untrackedRows(status([{ space: 'ws:w9', path: 'a.txt', folder: false, reason: 'no_lock', reasonText: 'r' }]));
    expect(rows).toEqual([]);
  });

  it('no status, no rows', () => expect(untrackedRows(null)).toEqual([]));
});

describe('conflictRows', () => {
  it('one row per file with the number of copies and the copies newest first', () => {
    const rows = conflictRows(parseStatus(STATUS_REPLY));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      label: 'w1/b.docx', space: 'ws:w1', path: 'b.docx', count: 2, countText: '2 kopie', copyPath: 'b (konflikt).docx', message: 'Ktoś zmienił plik.',
    });
    expect(rows[0]!.copies.map((c) => c.copyPath)).toEqual(['b (konflikt).docx', 'b (konflikt 2).docx']);
    expect(rows[1]).toMatchObject({ count: 1, countText: '1 kopia' });
  });

  it('no status, no rows', () => expect(conflictRows(null)).toEqual([]));
});

describe('copiesLabel', () => {
  it.each([[1, '1 kopia'], [2, '2 kopie'], [4, '4 kopie'], [5, '5 kopii'], [12, '12 kopii'], [22, '22 kopie']])(
    '%i → %s', (n, text) => expect(copiesLabel(n)).toBe(text),
  );
});

describe('splitLabel', () => {
  it('puts_the_file_name_first_and_its_folder_apart', () => {
    expect(splitLabel('wspolne/Oferty/2026/umowa.docx')).toEqual({ name: 'umowa.docx', dir: 'wspolne/Oferty/2026', note: '' });
    expect(splitLabel('w1/a.txt')).toEqual({ name: 'a.txt', dir: 'w1', note: '' });
  });

  it('a_folder_lock_names_the_folder_and_says_it_covers_all_files', () => {
    expect(splitLabel('w1/Oferty/2026/ — cały folder (wszystkie pliki w środku)')).toEqual({
      name: '2026/', dir: 'w1/Oferty', note: 'cały folder (wszystkie pliki w środku)',
    });
  });

  it('a_label_without_a_path_shows_the_space_as_the_name', () => {
    expect(splitLabel('w1/')).toEqual({ name: 'w1', dir: '', note: '' });
    expect(splitLabel('luzem.txt')).toEqual({ name: 'luzem.txt', dir: '', note: '' });
  });
});

describe('a paused sync', () => {
  const paused = (code: string) => filesViewModel(filesView({ state: 'running', root: '/r', company: 'pilot' }, parseStatus({ ...STATUS_REPLY, paused: code })));

  it('is_the_banner_with_the_reason_in_polish_and_wins_over_a_synced_look', () => {
    const m = paused('NO_LICENCE');
    expect(m.banner).toBe('Synchronizacja wstrzymana: firma nie ma licencji na CogniFly.');
    expect(syncSummary(m)).toEqual({ state: 'off', text: 'Synchronizacja wstrzymana: firma nie ma licencji na CogniFly.' });
  });

  it('an_unknown_code_still_says_it_is_paused', () => {
    expect(paused('NIEZNANY_POWOD').banner).toBe('Synchronizacja wstrzymana: odmowa dostępu (NIEZNANY_POWOD).');
  });
});

describe('syncSummary', () => {
  const model = (over: Partial<ReturnType<typeof filesViewModel>>): ReturnType<typeof filesViewModel> => ({
    banner: null, ready: true, spaces: [], untracked: [], conflicts: [], skipped: [], issues: [], waiting: [], download: null, ...over,
  });
  const sp = (over: Record<string, unknown> = {}) => ({ label: 'ws:w1', folder: 'wspolne', synced: true, unsent: 0, ...over });

  it('an_edit_held_back_by_the_daemon_is_not_reported_as_synchronised', () => {
    const files = filesView({ state: 'running', root: '/r', company: 'p' }, parseStatus({
      ...STATUS_REPLY, spaces: [{ space: 'ws:k', folder: 'k', lastSeq: 1, serverSeq: 1, unsent: 0 }], pending: [], conflicts: [], issues: [], skipped: [], untracked: [],
      unsent: [{ space: 'ws:k', path: 'a.xlsx', op: 'put' }],
    }));
    expect(syncSummary(filesViewModel(files))).toEqual({ state: 'busy', text: 'Do wysłania: 1' });
  });

  it('a_reason_for_files_not_working_wins', () => {
    expect(syncSummary(model({ banner: 'Brak połączenia z serwerem plików.' }))).toEqual({ state: 'off', text: 'Brak połączenia z serwerem plików.' });
  });

  it('no_status_yet_means_starting', () => {
    expect(syncSummary(model({ ready: false }))).toEqual({ state: 'busy', text: 'Uruchamianie plików…' });
  });

  it('unsent_changes_are_counted_over_all_spaces', () => {
    expect(syncSummary(model({ spaces: [sp({ unsent: 2 }), sp({ label: 'user:u', unsent: 3 })] }))).toEqual({ state: 'busy', text: 'Do wysłania: 5' });
  });

  it('a_space_that_is_behind_the_server_means_fetching', () => {
    expect(syncSummary(model({ spaces: [sp({ synced: false })] }))).toEqual({ state: 'busy', text: 'Pobieranie zmian…' });
  });

  it('everything_in_sync_is_ok_even_with_no_space_selected', () => {
    expect(syncSummary(model({ spaces: [sp()] }))).toEqual({ state: 'ok', text: 'Połączono, wszystko zsynchronizowane' });
    expect(syncSummary(model({}))).toEqual({ state: 'ok', text: 'Połączono, wszystko zsynchronizowane' });
  });
});

describe('waiting changes and the first download', () => {
  const files = (over: Record<string, unknown>) => ({
    info: { root: '/R', state: 'running', company: 'k' }, counts: { conflicts: 0, unsent: 1 },
    status: parseStatus({
      ok: true, running: true, connected: true, spaces: [{ space: 'ws:k', folder: '/R/k', lastSeq: 1, serverSeq: 1, unsent: 0 }],
      pending: [], conflicts: [], skipped: [], issues: [], untracked: [],
      unsent: [{ space: 'ws:k', path: 'Arkusze/a.xlsx', op: 'put' }, { space: 'ws:k', path: 'b.docx', op: 'delete' }], ...over,
    }),
  }) as unknown as Parameters<typeof filesViewModel>[0];

  it('names each waiting file and says why, open files first', () => {
    const rows = filesViewModel(files({ editing: [{ space: 'ws:k', path: 'Arkusze/a.xlsx' }] })).waiting;
    expect(rows.map((r) => [r.name, r.dir, r.open])).toEqual([['a.xlsx', 'Arkusze', true], ['b.docx', '', false]]);
    expect(rows[0]!.reason).toMatch(/otwarty w programie/);
    expect(rows[1]!.reason).toBe('usunięty, jeszcze nie wysłany');
  });

  it('takes a bare path of the daemon as open in any space', () => {
    expect(filesViewModel(files({ editing: ['b.docx'] })).waiting.map((r) => [r.name, r.open])).toEqual([['b.docx', true], ['a.xlsx', false]]);
  });

  it('shows the first download as the status while it runs', () => {
    const m = filesViewModel(files({ download: { active: true, bytesDone: 5, bytesTotal: 50, filesDone: 12, filesTotal: 40 } }));
    expect(syncSummary(m)).toEqual({ state: 'busy', text: 'Pobieranie plików: 12 z 40' });
    expect(syncSummary(filesViewModel(files({ download: { active: false, bytesDone: 5, bytesTotal: 5, filesDone: 1, filesTotal: 1 } }))).text).toBe('Do wysłania: 2');
  });
});
