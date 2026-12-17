import { describe, expect, it } from 'vitest';
import type { ChangeRow, ConflictRow, FilesModel, LockRow, TaskFilesModel, UntrackedRow } from '../src/logic/files-view.js';
import { displayTree, issueCount, issuesTree, MANY_FILES, nodeTitle, startCollapsed, taskFilesTree, treeSummary, treeWriter } from '../src/logic/task-files-tree.js';

const lock = (path: string, over: Partial<LockRow> = {}): LockRow => ({ label: `w1/${path}`, who: 'michal', when: 'teraz', space: 'ws:w1', path, folder: false, ...over });
const change = (path: string, over: Partial<ChangeRow> = {}): ChangeRow => ({
  label: `w1/${path}`, latestSeq: 2, downloadSeq: 2, count: 2, kindText: 'zmiana', who: 'michal', when: 'teraz', space: 'ws:w1', path, versions: [], ...over,
});
const model = (locks: LockRow[] = [], changes: ChangeRow[] = []): TaskFilesModel => ({ canEdit: true, locks, changes, hiddenNote: null, closed: false });
const shape = (nodes: ReturnType<typeof taskFilesTree>): unknown[] => nodes.map((n) => [n.kind, n.name, ...(n.children.length ? [shape(n.children)] : [])]);

describe('taskFilesTree', () => {
  it('an_empty_model_has_no_tree', () => {
    expect(taskFilesTree(model())).toEqual([]);
  });

  it('a_file_that_is_locked_and_changed_is_one_node_with_both', () => {
    const t = taskFilesTree(model([lock('Oferty/a.docx')], [change('Oferty/a.docx')]));
    expect(shape(t)).toEqual([['space', 'w1', [['folder', 'Oferty', [['file', 'a.docx']]]]]]);
    const file = t[0]!.children[0]!.children[0]!;
    expect(file.lock?.who).toBe('michal');
    expect(file.change?.count).toBe(2);
  });

  it('nests_folders_and_lists_folders_before_files_each_sorted_by_name', () => {
    const t = taskFilesTree(model([], [change('z.txt'), change('Oferty/2026/b.docx'), change('Oferty/a.docx'), change('a.txt')]));
    expect(shape(t)).toEqual([['space', 'w1', [
      ['folder', 'Oferty', [['folder', '2026', [['file', 'b.docx']]], ['file', 'a.docx']]],
      ['file', 'a.txt'], ['file', 'z.txt'],
    ]]]);
  });

  it('a_folder_lock_marks_the_folder_and_keeps_the_files_inside_as_their_own_nodes', () => {
    const t = taskFilesTree(model([lock('Oferty', { folder: true, label: 'w1/Oferty/ — cały folder' })], [change('Oferty/a.docx')]));
    const folder = t[0]!.children[0]!;
    expect(folder).toMatchObject({ kind: 'folder', name: 'Oferty' });
    expect(folder.lock?.folder).toBe(true);
    expect(folder.children.map((c) => c.name)).toEqual(['a.docx']);
    expect(folder.children[0]!.lock).toBeUndefined();
  });

  it('a_folder_lock_alone_is_a_folder_node_without_children', () => {
    const t = taskFilesTree(model([lock('Umowy', { folder: true })]));
    expect(shape(t)).toEqual([['space', 'w1', [['folder', 'Umowy']]]]);
  });

  it('the_same_path_in_two_spaces_stays_apart_and_spaces_are_named_for_humans', () => {
    const t = taskFilesTree(model([], [change('a.txt', { space: 'user:u1', label: 'Prywatne/a.txt' }), change('a.txt')]));
    expect(t.map((n) => n.name)).toEqual(['Prywatne', 'w1']);
    expect(new Set(t.flatMap((n) => n.children.map((c) => c.key))).size).toBe(2);
  });

  it('a_lock_on_the_space_root_marks_the_space', () => {
    const t = taskFilesTree(model([lock('', { folder: true })]));
    expect(t[0]).toMatchObject({ kind: 'space', name: 'w1' });
    expect(t[0]!.lock).toBeDefined();
  });

  it('names_with_markup_or_slashes_stay_plain_text_data', () => {
    const t = taskFilesTree(model([], [change('<img src=x onerror=1>/y&z.txt')]));
    expect(shape(t)).toEqual([['space', 'w1', [['folder', '<img src=x onerror=1>', [['file', 'y&z.txt']]]]]]);
  });
});

describe('treeSummary', () => {
  it('counts_locked_and_changed_with_polish_plurals', () => {
    expect(treeSummary(model([lock('a'), lock('b')], [change('a'), change('b'), change('c')]))).toBe('2 zablokowane · 3 zmienione');
    expect(treeSummary(model([lock('a')], [change('a')]))).toBe('1 zablokowany · 1 zmieniony');
    expect(treeSummary(model([], [change('a'), change('b'), change('c'), change('d'), change('e')]))).toBe('5 zmienionych');
    expect(treeSummary(model())).toBe('');
  });
});

describe('startCollapsed', () => {
  const many = (n: number) => model([], Array.from({ length: n - 1 }, (_, i) => change(`Oferty/f${i}.txt`)).concat(change('Umowy/x.txt')));

  it('a_small_tree_starts_fully_open', () => {
    expect(startCollapsed(taskFilesTree(many(MANY_FILES - 1))).size).toBe(0);
  });

  it('a_big_tree_starts_with_folders_closed_but_spaces_open', () => {
    const t = taskFilesTree(many(MANY_FILES));
    const closed = startCollapsed(t);
    expect([...closed].sort()).toEqual([t[0]!.children[0]!.key, t[0]!.children[1]!.key].sort());
    expect(closed.has(t[0]!.key)).toBe(false);
  });
});

describe('displayTree', () => {
  it('one_space_has_no_header_and_its_folders_sit_at_the_top', () => {
    const t = displayTree(model([], [change('Oferty/a.docx'), change('b.txt')]));
    expect(shape(t)).toEqual([['folder', 'Oferty', [['file', 'a.docx']]], ['file', 'b.txt']]);
  });

  it('several_spaces_keep_their_headers', () => {
    const t = displayTree(model([], [change('a.txt'), change('a.txt', { space: 'user:u1' })]));
    expect(t.map((n) => [n.kind, n.name])).toEqual([['space', 'Prywatne'], ['space', 'w1']]);
  });

  it('a_locked_space_root_keeps_its_header', () => {
    const t = displayTree(model([lock('', { folder: true })], [change('a.txt')]));
    expect(t.map((n) => [n.kind, n.name])).toEqual([['space', 'w1']]);
  });

  it('a_chain_of_single_folders_is_one_line_named_with_slashes', () => {
    const t = displayTree(model([], [change('Oferty/2026/Q4/a.docx'), change('Oferty/2026/Q4/b.docx')]));
    expect(shape(t)).toEqual([['folder', 'Oferty/2026/Q4', [['file', 'a.docx'], ['file', 'b.docx']]]]);
    expect(t[0]!.path).toBe('Oferty/2026/Q4');
  });

  it('a_folder_with_its_own_lock_or_with_two_children_is_not_merged', () => {
    const locked = displayTree(model([lock('Oferty', { folder: true })], [change('Oferty/2026/a.docx')]));
    expect(shape(locked)).toEqual([['folder', 'Oferty', [['folder', '2026', [['file', 'a.docx']]]]]]);
    const forked = displayTree(model([], [change('Oferty/2026/a.docx'), change('Oferty/b.docx')]));
    expect(shape(forked)).toEqual([['folder', 'Oferty', [['folder', '2026', [['file', 'a.docx']]], ['file', 'b.docx']]]]);
  });

  it('a_merged_folder_keeps_the_lock_of_its_deepest_folder', () => {
    const t = displayTree(model([lock('Oferty/2026', { folder: true })], [change('Oferty/2026/a.docx')]));
    expect(t[0]).toMatchObject({ name: 'Oferty/2026' });
    expect(t[0]!.lock?.folder).toBe(true);
  });
});

describe('treeWriter', () => {
  it('names_the_one_person_who_holds_all_the_locks', () => {
    expect(treeWriter(model([lock('a', { who: 'michal' }), lock('b', { who: 'michal' })]))).toBe('Pisze: michal');
  });

  it('says_nothing_without_locks_or_with_different_holders', () => {
    expect(treeWriter(model([], [change('a')]))).toBe('');
    expect(treeWriter(model([lock('a', { who: 'michal' }), lock('b', { who: 'ania' })]))).toBe('');
  });
});

describe('nodeTitle', () => {
  it('tells_who_and_when_for_the_lock_and_the_change_on_separate_lines', () => {
    const t = taskFilesTree(model([lock('a.txt', { who: 'michal', when: '5.12.2026, 11:00' })], [change('a.txt', { kindText: 'zmiana', who: 'ania', when: '4.12.2026, 10:00', count: 2 })]));
    expect(nodeTitle(t[0]!.children[0]!)).toBe('a.txt\nZablokował michal, 5.12.2026, 11:00\nzmiana: ania, 4.12.2026, 10:00 (2 zapisy)');
  });

  it('the_first_line_is_the_full_path_so_a_shortened_name_can_be_read_in_full', () => {
    const t = taskFilesTree(model([], [change('Oferty/2026/Oferta_klient_ABC_wersja_koncowa_po_uwagach_dzialu_prawnego.docx')]));
    expect(nodeTitle(t[0]!.children[0]!.children[0]!.children[0]!).split('\n')[0]).toBe('Oferty/2026/Oferta_klient_ABC_wersja_koncowa_po_uwagach_dzialu_prawnego.docx');
  });

  it('a_problem_adds_its_sentence_after_the_path', () => {
    const t = issuesTree({ banner: null, ready: true, spaces: [], untracked: [], skipped: [], issues: [], waiting: [], download: null, conflicts: [{
      label: 'w1/Umowy/a.docx', space: 'ws:w1', path: 'Umowy/a.docx', copyPath: '', message: '', when: '', count: 2, countText: '2 kopie', copies: [],
    }] });
    expect(nodeTitle(t[0]!.children[0]!)).toBe('Umowy/a.docx\nDwie osoby zmieniły ten plik · 2 kopie');
  });

  it('a_folder_lock_says_the_whole_folder_and_a_space_has_no_title', () => {
    const t = taskFilesTree(model([lock('Umowy', { folder: true, who: 'michal', when: 'wczoraj' })]));
    expect(nodeTitle(t[0]!.children[0]!)).toBe('Umowy/\nZablokował michal, wczoraj (cały folder)');
    expect(nodeTitle(t[0]!)).toBe('');
  });
});

describe('issuesTree', () => {
  const conflict = (path: string, over: Partial<ConflictRow> = {}): ConflictRow => ({
    label: `w1/${path}`, space: 'ws:w1', path, copyPath: '/k/x', message: 'm', when: 'teraz', count: 2, countText: '2 kopie', copies: [], ...over,
  });
  const outside = (path: string, over: Partial<UntrackedRow> = {}): UntrackedRow => ({
    path: `/disk/${path}`, relPath: path, label: `w1/${path}`, reasonText: 'brak blokady — dołącz do zadania, żeby wysłać', space: 'ws:w1', ...over,
  });
  const rejected = (path: string, over: Record<string, unknown> = {}) => ({ space: 'ws:w1', path, reason: 'bad_name', reasonText: 'nazwa zawiera niedozwolone znaki', ...over });
  const model = (over: Partial<FilesModel>): FilesModel => ({ banner: null, ready: true, spaces: [], untracked: [], conflicts: [], skipped: [], issues: [], waiting: [], download: null, ...over });
  const names = (nodes: ReturnType<typeof issuesTree>): unknown[] => nodes.map((n) => [n.kind, n.name, ...(n.children.length ? [names(n.children)] : [])]);

  it('nothing_to_decide_means_no_tree_and_no_count', () => {
    expect(issuesTree(model({}))).toEqual([]);
    expect(issueCount(model({}))).toBe(0);
  });

  it('problems_of_all_kinds_share_one_tree_grouped_by_folder_without_a_space_header', () => {
    const m = model({ conflicts: [conflict('Umowy/a.docx')], untracked: [outside('Oferty/b.docx')], skipped: [rejected('Oferty/c?.docx')] });
    expect(names(issuesTree(m))).toEqual([['folder', 'Oferty', [['file', 'b.docx'], ['file', 'c?.docx']]], ['folder', 'Umowy', [['file', 'a.docx']]]]);
    expect(issueCount(m)).toBe(3);
  });

  it('every_node_says_what_kind_of_problem_it_is_and_why', () => {
    const m = model({
      conflicts: [conflict('a.docx')], untracked: [outside('b.docx')],
      skipped: [rejected('c?.docx', { suggestion: 'c.docx' }), rejected('d?.docx', { hint: 'Zmień nazwę.' }), rejected('e?.docx')],
    });
    const byName = Object.fromEntries(issuesTree(m).map((n) => [n.name, n.issue]));
    expect(byName['a.docx']).toMatchObject({ kind: 'conflict', text: 'Dwie osoby zmieniły ten plik · 2 kopie' });
    expect(byName['b.docx']).toMatchObject({ kind: 'outside', text: 'brak blokady — dołącz do zadania, żeby wysłać' });
    expect(byName['c?.docx']).toMatchObject({ kind: 'rejected', text: 'nazwa zawiera niedozwolone znaki → c.docx' });
    expect(byName['d?.docx']).toMatchObject({ kind: 'rejected', text: 'nazwa zawiera niedozwolone znaki. Zmień nazwę.' });
    expect(byName['e?.docx']).toMatchObject({ kind: 'rejected', text: 'nazwa zawiera niedozwolone znaki' });
  });

  it('a_node_keeps_the_row_the_actions_need', () => {
    const c = conflict('a.docx');
    const o = outside('b.docx');
    const t = issuesTree(model({ conflicts: [c], untracked: [o] }));
    expect(t.find((n) => n.name === 'a.docx')!.issue!.conflict).toBe(c);
    expect(t.find((n) => n.name === 'b.docx')!.issue!.untracked).toBe(o);
  });

  it('two_spaces_keep_their_headers_and_single_folders_merge', () => {
    const t = issuesTree(model({ conflicts: [conflict('A/B/a.docx'), conflict('x.docx', { space: 'user:u1', label: 'Prywatne/x.docx' })] }));
    expect(names(t)).toEqual([['space', 'Prywatne', [['file', 'x.docx']]], ['space', 'w1', [['folder', 'A/B', [['file', 'a.docx']]]]]]);
  });
});
