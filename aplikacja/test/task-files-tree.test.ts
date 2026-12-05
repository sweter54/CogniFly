import { describe, expect, it } from 'vitest';
import type { ChangeRow, LockRow, TaskFilesModel } from '../src/logic/files-view.js';
import { MANY_FILES, startCollapsed, taskFilesTree, treeSummary } from '../src/logic/task-files-tree.js';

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
