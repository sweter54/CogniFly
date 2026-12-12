// One-time consent to publish a code review. The hook
// `hooks/zgoda-wyslij.mjs` (UserPromptSubmit) writes it only when the
// human's own prompt is /cognifly:wyslij-komentarz; `cr.mjs wyslij`
// consumes it. The model cannot type a prompt, so it cannot start the
// hook; it could still write the file itself, which the PreToolUse gate
// (`bramka-wyslij.mjs`) blocks by the file name (second layer; a shell
// trick that builds the name can get past that layer). Storage: a
// private per-user file in ~/.cognifly (600, no symlinks), valid 5 min.
import { lstatSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { zapisz } from './sesja.mjs';

/** File name inside the session directory (the gate blocks tools naming it). */
export const ZGODA_PLIK = 'wyslij-zgoda.json';

/** How long a consent stays valid, in ms. */
const WAZNOSC_MS = 300_000;

/** The human's prompt that starts the send command. */
const KOMENDA = /^\s*\/(?:cognifly:)?wyslij-komentarz(?:\s|$)/;

/**
 * Tells whether a user prompt is the send command.
 *
 * Call: `jestKomendaWyslij(input.prompt)`.
 * Output: true for `/cognifly:wyslij-komentarz …` at the start.
 */
export const jestKomendaWyslij = (prompt) => typeof prompt === 'string' && KOMENDA.test(prompt);

/**
 * Records the consent.
 *
 * Call: `wystawZgode(kat)`.
 * Throws: `Stan('ODMOWA')` when the directory or file is a symlink.
 */
export function wystawZgode(kat, teraz = Date.now()) {
  zapisz(kat, ZGODA_PLIK, { czas: teraz });
}

/**
 * Consumes the consent: it works once.
 *
 * Call: `zuzyjZgode(kat)`.
 * Output: true when a fresh consent existed (now removed); false
 * otherwise. The file is claimed by an atomic rename, so two
 * parallel calls cannot both succeed.
 */
export function zuzyjZgode(kat, teraz = Date.now()) {
  const plik = join(kat, ZGODA_PLIK);
  const moj = `${plik}.${randomBytes(6).toString('hex')}.uzyta`;
  try { renameSync(plik, moj); } catch { return false; }
  try {
    if (!lstatSync(moj).isFile()) return false;
    const wiek = teraz - Number(JSON.parse(readFileSync(moj, 'utf8')).czas);
    return wiek >= 0 && wiek < WAZNOSC_MS;
  } catch { return false; } finally {
    try { unlinkSync(moj); } catch { /* gone */ }
  }
}
