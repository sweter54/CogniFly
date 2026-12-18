// Cleans one note of Claude's memory in the company folder after CDC
// confirmed the decision about the learning proposal it came from
// (`nauka przyjmij|odrzuc`). The same cleanup the CogniFly app does
// (`claude_memory_forget`): remove the topic file
// (`<folder.files>/.claude/memory/<file>`) and its line in `MEMORY.md`.
// The file name comes from CDC and is checked here again. Nothing else is
// touched: no other file, no symlink, nothing outside the memory folder.
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Longest note file name CDC allows. */
const MAX_NAME = 200;

/** The index of Claude's memory. */
const INDEX = 'MEMORY.md';

/**
 * Checks a note file name from CDC.
 *
 * Call: `validFile('feedback_pisma.md')`.
 * Output: true for a plain file name: not empty, at most `MAX_NAME`
 * characters, without `/`, `\` or control characters, not `.`, `..` or
 * the index itself.
 */
export function validFile(name) {
  return typeof name === 'string' && name !== '' && [...name].length <= MAX_NAME
    && name !== '.' && name !== '..' && name !== INDEX && !/[/\\\u0000-\u001f\u007f]/.test(name);
}

/**
 * Removes the index lines that link a note.
 *
 * Call: `withoutLine(indexText, 'feedback_pisma.md')`.
 * Output: `{text, removed}`: the text without every line containing
 * `](feedback_pisma.md)`; other lines and their order stay.
 */
export function withoutLine(index, file) {
  const link = `](${file})`;
  const lines = index.split(/(?<=\n)/);
  const kept = lines.filter((l) => !l.includes(link));
  return { text: kept.join(''), removed: kept.length !== lines.length };
}

/**
 * Names of the notes in a memory folder.
 *
 * Call: `notesIn('/firma/.claude/memory')`.
 * Output: the sorted names of plain `.md` files with a valid name, the
 * index left out; `[]` when the folder is missing or unreadable.
 */
export function notesIn(dir) {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md') && validFile(f) && isFile(join(dir, f))).sort();
  } catch {
    return [];
  }
}

/** Whether a path is a plain file (not a symlink, not a folder). */
function isFile(path) {
  try { return lstatSync(path).isFile(); } catch { return false; }
}

/**
 * Removes one note and its index line from a memory folder.
 *
 * Call: `forgetNote('/firma/.claude/memory', 'feedback_pisma.md')`.
 * Expects: the memory folder and the proposal's `sourceNote.file`.
 * Output: `{plik, usunieto, linia}`: whether the topic file and an index
 * line went. A missing file, folder or index is not an error; a symlink
 * or folder of that name is left alone. `{plik, blad: 'ZLA_NAZWA'}` for
 * a bad name, `{plik, blad: 'ZAPIS'}` when the file or index cannot be
 * changed (the proposal's decision stays done in CDC).
 */
export function forgetNote(dir, file) {
  if (!validFile(file)) return { plik: String(file ?? ''), blad: 'ZLA_NAZWA' };
  try {
    const path = join(dir, file);
    const usunieto = isFile(path);
    if (usunieto) unlinkSync(path);
    const index = join(dir, INDEX);
    let linia = false;
    if (isFile(index)) {
      const { text, removed } = withoutLine(readFileSync(index, 'utf8'), file);
      if (removed) {
        const tmp = join(dir, `.${INDEX}.cognifly-${process.pid}`);
        try { writeFileSync(tmp, text); renameSync(tmp, index); } finally { rmSync(tmp, { force: true }); }
      }
      linia = removed;
    }
    return { plik: file, usunieto, linia };
  } catch {
    return { plik: file, blad: 'ZAPIS' };
  }
}
