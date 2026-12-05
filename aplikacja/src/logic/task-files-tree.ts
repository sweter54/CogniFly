// Files of a task as one tree: space → folders → files. A file that is both
// locked and changed is one node. Pure rules, no DOM.
import type { ChangeRow, LockRow, TaskFilesModel } from './files-view.js';
import { spaceName, versionsLabel } from './files-view.js';
import { plural } from './text.js';

/** More files than this start with their folders closed. */
export const MANY_FILES = 12;

/** One node of the tree. */
export interface FileNode {
  kind: 'space' | 'folder' | 'file';
  /** Identity across redraws: JSON of `[space, path]` (path `''` for a space). */
  key: string;
  /** Name to show: the space's name, the folder's or the file's last segment. */
  name: string;
  space: string;
  path: string;
  /** The task holds a lock on this file or folder (or on the space root). */
  lock?: LockRow;
  /** The task saved versions of this file. */
  change?: ChangeRow;
  children: FileNode[];
}

const keyOf = (space: string, path: string): string => JSON.stringify([space, path]);

/**
 * Finds or creates the node of a space, folder or file.
 *
 * Call: `ensure(index, roots, space, path, kind)`.
 * Expects: the index of nodes by key and the roots to add a new space to.
 * Output: the node (children of a new one are added to its parent by the caller).
 */
function ensure(index: Map<string, FileNode>, roots: FileNode[], space: string, path: string, kind: 'folder' | 'file'): FileNode {
  const at = index.get(keyOf(space, path));
  if (at) return at;
  const cut = path.lastIndexOf('/');
  const parentPath = cut < 0 ? '' : path.slice(0, cut);
  const parent = parentPath === '' ? spaceNode(index, roots, space) : ensure(index, roots, space, parentPath, 'folder');
  const node: FileNode = { kind, key: keyOf(space, path), name: cut < 0 ? path : path.slice(cut + 1), space, path, children: [] };
  index.set(node.key, node);
  parent.children.push(node);
  return node;
}

/**
 * Finds or creates the node of a space.
 *
 * Call: `spaceNode(index, roots, 'ws:w1')`.
 * Expects: the index and the roots list.
 * Output: the space node.
 */
function spaceNode(index: Map<string, FileNode>, roots: FileNode[], space: string): FileNode {
  const at = index.get(keyOf(space, ''));
  if (at) return at;
  const node: FileNode = { kind: 'space', key: keyOf(space, ''), name: spaceName(space), space, path: '', children: [] };
  index.set(node.key, node);
  roots.push(node);
  return node;
}

/**
 * Sorts a level: folders first, then files, each by name.
 *
 * Call: `sortNodes(nodes)`.
 * Expects: a list of sibling nodes.
 * Output: none; sorts in place, recursively.
 */
function sortNodes(nodes: FileNode[]): void {
  nodes.sort((a, b) => Number(b.kind !== 'file') - Number(a.kind !== 'file') || a.name.localeCompare(b.name));
  for (const n of nodes) sortNodes(n.children);
}

/**
 * Builds the tree of a task's files.
 *
 * Call: `taskFilesTree(model)` after `taskFilesModel`.
 * Expects: the model's locks and changes.
 * Output: space nodes sorted by name; a folder lock marks its folder (the
 * files inside stay their own nodes); a lock on the space root marks the
 * space; the same `space`+`path` of a lock and a change is one node.
 */
export function taskFilesTree(m: TaskFilesModel): FileNode[] {
  const index = new Map<string, FileNode>();
  const roots: FileNode[] = [];
  for (const l of m.locks) {
    const node = l.path === '' ? spaceNode(index, roots, l.space) : ensure(index, roots, l.space, l.path, l.folder ? 'folder' : 'file');
    node.lock = l;
  }
  for (const c of m.changes) ensure(index, roots, c.space, c.path, 'file').change = c;
  sortNodes(roots);
  return roots;
}

/**
 * One-line summary of the tree for the section header.
 *
 * Call: `treeSummary(model)`.
 * Expects: the model.
 * Output: e.g. `2 zablokowane · 3 zmienione`; a part with zero is left out;
 * `''` when there is nothing.
 */
export function treeSummary(m: TaskFilesModel): string {
  const locked = m.locks.length;
  const changed = m.changes.length;
  return [
    locked ? `${locked} ${plural(locked, 'zablokowany', 'zablokowane', 'zablokowanych')}` : '',
    changed ? `${changed} ${plural(changed, 'zmieniony', 'zmienione', 'zmienionych')}` : '',
  ].filter((p) => p !== '').join(' · ');
}

/**
 * Folders that start closed.
 *
 * Call: `startCollapsed(tree)`.
 * Expects: a tree from `taskFilesTree`.
 * Output: the keys of all folders when the tree has more than `MANY_FILES - 1`
 * files; none otherwise. Spaces are never closed.
 */
export function startCollapsed(tree: readonly FileNode[]): Set<string> {
  const folders: string[] = [];
  let files = 0;
  const walk = (nodes: readonly FileNode[]): void => {
    for (const n of nodes) {
      if (n.kind === 'file') files += 1;
      if (n.kind === 'folder') folders.push(n.key);
      walk(n.children);
    }
  };
  walk(tree);
  return files >= MANY_FILES ? new Set(folders) : new Set();
}

/**
 * Merges a chain of single folders into one line.
 *
 * Call: `compactFolders(nodes)`.
 * Expects: sibling nodes of `taskFilesTree`.
 * Output: new nodes where a folder with no lock and no change whose only
 * child is a folder becomes that child, named `a/b` (path, key, lock and
 * children are the child's); the rest is as it was.
 */
function compactFolders(nodes: readonly FileNode[]): FileNode[] {
  return nodes.map((n) => {
    let node = n;
    while (node.kind === 'folder' && !node.lock && !node.change && node.children.length === 1 && node.children[0]!.kind === 'folder') {
      const only = node.children[0]!;
      node = { ...only, name: `${node.name}/${only.name}` };
    }
    return { ...node, children: compactFolders(node.children) };
  });
}

/**
 * The tree as the card shows it.
 *
 * Call: `displayTree(model)`.
 * Expects: the model's locks and changes.
 * Output: `taskFilesTree` with single folders merged (`compactFolders`);
 * when there is exactly one space and it has no lock of its own, its
 * header is dropped and its children are the top level.
 */
export function displayTree(m: TaskFilesModel): FileNode[] {
  const roots = taskFilesTree(m);
  const only = roots.length === 1 && roots[0]!.kind === 'space' && !roots[0]!.lock ? roots[0]!.children : roots;
  return compactFolders(only);
}

/**
 * Who writes in the task, for the section header.
 *
 * Call: `treeWriter(model)`.
 * Expects: the model.
 * Output: `Pisze: <who>` when every lock is held by the same person, else `''`.
 */
export function treeWriter(m: TaskFilesModel): string {
  const who = new Set(m.locks.map((l) => l.who));
  return who.size === 1 ? `Pisze: ${[...who][0]}` : '';
}

/**
 * Tooltip of a node: who locked it and who changed it, when.
 *
 * Call: `nodeTitle(node)`.
 * Expects: a node.
 * Output: lines joined by `\n`: the full path (a folder ends in `/`; the
 * name on screen may be shortened), then who locked and who changed it;
 * `''` for a space without a lock.
 */
export function nodeTitle(n: FileNode): string {
  return [
    n.path === '' ? '' : `${n.path}${n.kind === 'folder' ? '/' : ''}`,
    n.lock ? `Zablokował ${n.lock.who}, ${n.lock.when}${n.lock.folder ? ' (cały folder)' : ''}` : '',
    n.change ? `${n.change.kindText}: ${n.change.who}, ${n.change.when} (${versionsLabel(n.change.count)})` : '',
  ].filter((t) => t !== '').join('\n');
}
