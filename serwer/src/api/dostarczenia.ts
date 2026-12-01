// API of delivery watches: start a watch after an accepted CR, and
// assess any PR on demand (CR context in Claude).
import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { taskMode } from '../cdc/mode.js';
import { asHttpError, readTask } from '../cdc/system.js';
import { zdarzenieZadania } from '../dane/historia.js';
import { pobierzZadanie } from '../dane/kolejka.js';
import { assessPr, startWatch } from '../dostarczenia/obsluz.js';
import { isRepo } from '../dostarczenia/zaleznosci.js';
import { HttpBlad, obiektJson, type Kontekst, type Odpowiedz } from './kontekst.js';
import { sprawdzId } from './zadania.js';

const SHA = /^[0-9a-f]{40}$/;

/**
 * Validates a PR number.
 *
 * Call: `prNumber(value)`.
 * Expects: a number or numeric string.
 * Output: a positive integer.
 * Throws: `HttpBlad(400, 'ZLY_PR')`.
 */
export function prNumber(value: unknown): number {
  const n = typeof value === 'string' && /^\d{1,7}$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new HttpBlad(400, 'ZLY_PR');
  return n;
}

/**
 * Validates a repository name.
 *
 * Call: `repoName(value)`.
 * Expects: anything.
 * Output: the `owner/name` string.
 * Throws: `HttpBlad(400, 'ZLE_REPO')`.
 */
export function repoName(value: unknown): string {
  if (typeof value !== 'string' || !isRepo(value)) throw new HttpBlad(400, 'ZLE_REPO');
  return value;
}

/**
 * Whether the task's event concerns this PR.
 *
 * Call: `zgodnyPr(podmiot, repo, pr)`.
 * Expects: the event `podmiot` (or undefined when the event expired).
 * Output: true only when the event names this repo (case-insensitive)
 * and PR number; false when it names another one, when it lacks either
 * (e.g. a task from outside GitHub) or when the event expired (fail closed).
 */
function zgodnyPr(podmiot: { repo?: unknown; pr?: unknown } | undefined, repo: string, pr: number): boolean {
  if (typeof podmiot?.repo !== 'string' || podmiot.pr === undefined || podmiot.pr === null) return false;
  return podmiot.repo.toLowerCase() === repo.toLowerCase() && Number(podmiot.pr) === pr;
}

/** The CR task's description as `requestInCdc` writes it (a PR URL). */
const PR_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/([1-9][0-9]*)$/;

/**
 * Reads the CR task from the old table and checks the caller owns it.
 *
 * Call: `await reviewTaskOld(k, id)`.
 * Expects: a validated task id.
 * Output: the id and the `repo`/`pr` of its event (undefined when the
 * event expired).
 * Throws: 404 `NIE_ZNALEZIONO`, 403 `BRAK_DOSTEPU` for a non-owner.
 */
async function reviewTaskOld(k: Kontekst, id: string): Promise<{ id: string; podmiot: { repo?: unknown; pr?: unknown } | undefined }> {
  const task = await pobierzZadanie(k.firma, id);
  if (!task) throw new HttpBlad(404, 'NIE_ZNALEZIONO');
  if (task.wlasciciel !== k.osoba) throw new HttpBlad(403, 'BRAK_DOSTEPU');
  const podmiot = (await zdarzenieZadania(k.firma, task.zdarzenieId, task.utworzono))?.podmiot as { repo?: unknown; pr?: unknown } | undefined;
  return { id: task.id, podmiot };
}

/**
 * Reads `repo`/`pr` of an imported CR task from its old rows.
 *
 * Call: `await importedPr(k, id)`.
 * Expects: a task id CDC already showed to its owner (imported tasks keep
 * their `zad_` id; the migration does not delete the old ZAD/HIST rows).
 * Output: `{repo, pr}` from the old task's event, or null when the old
 * task, its event or either field is missing. Ownership is not checked
 * here: CDC already proved it.
 */
async function importedPr(k: Kontekst, id: string): Promise<{ repo: string; pr: number } | null> {
  const task = await pobierzZadanie(k.firma, id);
  if (!task) return null;
  const podmiot = (await zdarzenieZadania(k.firma, task.zdarzenieId, task.utworzono))?.podmiot as
    { repo?: unknown; pr?: unknown } | undefined;
  const pr = Number(podmiot?.pr);
  if (typeof podmiot?.repo !== 'string' || !isRepo(podmiot.repo) || !Number.isInteger(pr) || pr < 1) return null;
  return { repo: podmiot.repo, pr };
}

/**
 * Reads the CR task from CDC (as the person) and checks the caller owns it.
 *
 * Call: `await reviewTaskCdc(k, id)`.
 * Expects: a validated task id; CDC already hides tasks the person may not see.
 * Output: the id and the `repo`/`pr` parsed strictly from the description
 * when it is exactly `https://github.com/<repo>/pull/<pr>` (written by
 * `POST /recenzje`); otherwise (tasks imported at migration) from the old rows the task
 * kept (`importedPr`). Tasks created by the CDC rule after the cut-over
 * have no old rows and CDC does not return `sourceKey` yet (Q5), so for
 * them this answers 400 `ZLE_ZADANIE` (known gap). Any other text
 * of the description is never parsed.
 * Throws: CDC failures as `asHttpError` (404 `NIE_ZNALEZIONO`, 503
 * `CDC_NIEDOSTEPNE`), 403 `BRAK_DOSTEPU` when the caller is not the owner,
 * 400 `ZLE_ZADANIE` when neither source names a repo and PR.
 */
async function reviewTaskCdc(k: Kontekst, id: string): Promise<{ id: string; podmiot: { repo: string; pr: number } }> {
  const task = await readTask(k, id).catch((e: unknown) => { throw asHttpError(e); });
  if (task.ownerSub !== k.sub) throw new HttpBlad(403, 'BRAK_DOSTEPU');
  const m = PR_URL.exec(task.description);
  const podmiot = m && isRepo(m[1]!) ? { repo: m[1]!, pr: Number(m[2]) } : await importedPr(k, task.id);
  if (!podmiot) throw new HttpBlad(400, 'ZLE_ZADANIE');
  return { id: task.id, podmiot };
}

/**
 * `POST /dostarczenia {repo, pr, zadanieId, sha}`: CR accepted.
 *
 * Call: by the plugin after an accepting review was sent.
 * Expects: the caller owns the CR task (old table, or CDC in mode `cdc`);
 * `sha` = reviewed head commit; the task (its event, or in `cdc` its
 * PR-URL description, else the old event of an imported task) must name
 * this repo and PR.
 * Output: 200 `{ ocena }` with the first assessment; 400 for bad
 * input (in `cdc` also `ZLE_ZADANIE`), 404 unknown task, 403 not the
 * owner (`BRAK_DOSTEPU`) or a task of another PR (`INNY_PR`), 503
 * `PRZERWA` in mode `przerwa`.
 */
export async function rozpocznij(k: Kontekst, surowe: string | null | undefined): Promise<Odpowiedz> {
  const tryb = await taskMode(k.firma);
  if (tryb === 'przerwa') throw new HttpBlad(503, 'PRZERWA', { komunikat: komunikat({ kod: 'PRZERWA' }) });
  const b = obiektJson(surowe);
  const repo = repoName(b.repo);
  const pr = prNumber(b.pr);
  if (typeof b.sha !== 'string' || !SHA.test(b.sha)) throw new HttpBlad(400, 'ZLY_SHA');
  const id = sprawdzId(typeof b.zadanieId === 'string' ? b.zadanieId : undefined);
  const review = tryb === 'cdc' ? await reviewTaskCdc(k, id) : await reviewTaskOld(k, id);
  if (!zgodnyPr(review.podmiot, repo, pr)) throw new HttpBlad(403, 'INNY_PR');
  const ocena = await startWatch({ firma: k.firma, repo, pr, reviewTaskId: review.id, reviewer: k.osoba, acceptedSha: b.sha });
  return { status: 200, body: { ocena } };
}

/**
 * `GET /dostarczenia/ocena?repo&pr`: can this PR be delivered now?
 *
 * Call: by the plugin when preparing a CR.
 * Expects: query `repo` and `pr`.
 * Output: 200 `{ ocena }` (`ready`, `reasons`, `order`).
 */
export async function ocena(k: Kontekst, q: Record<string, string | undefined> = {}): Promise<Odpowiedz> {
  const result = await assessPr(k.firma, repoName(q.repo), prNumber(q.pr));
  return { status: 200, body: { ocena: result } };
}
