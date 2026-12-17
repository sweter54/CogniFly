// `cognifly nauka …`: proxy to the learning routes of CDC (design
// „Uczenie z poprawek”, version 3). The company is the one of the session
// folder (Heartwood client); CDC masks, checks rights and limits; the CLI
// only passes data on. A private skill's proposal is accepted as a new
// release made by `heartwood skille wydaj --json` (N13 handled here).
import { CdcError } from '@cognifly/wspolne/cdc';
import { Stan } from './sesja.mjs';
import { asStan, openCdc } from './cdc-session.mjs';
import { CLI_SESSION_PATTERN } from './threads.mjs';
import { release } from './heartwood.mjs';
import { join } from 'node:path';
import { forgetNote } from './pamiec.mjs';
import { pinWithSource } from './zrodlo.mjs';

/** Subcommands of `nauka`; the first two only read. */
export const SUBCOMMANDS = ['zasady', 'lista', 'zaproponuj', 'przyjmij', 'odrzuc', 'usun', 'cofnij'];

const LEVELS = ['osoba', 'skill', 'firma'];
const STATUSES = ['nowa', 'przyjeta', 'odrzucona'];
const NUMBER = /^[1-9]\d{0,8}$/;
const HANDLE = /^(?:moj-)?([a-z0-9][a-z0-9-]{0,62})$/;
const SKILL_REF = /^(skill|agent):([^\s:]{1,200})$/;

/** Longest stdin of `zaproponuj`, in UTF-16 units (`readStdin` stops just after 200 000). */
const MAX_STDIN = 200_000;

/** At most this many proposals in one call. */
const MAX_ITEMS = 50;

const bad = (komunikat) => new Stan('ZLE_PARAMETRY', { komunikat });

/**
 * Validates the local arguments of a subcommand, before any I/O.
 *
 * Call: `const a = naukaArgs(poz, opcje)`.
 * Expects: the parsed command line (`poz[0]` is `nauka`).
 * Output: `{sub, ids?, id?, what?, name?, n?, status?}`.
 * Throws: `Stan('ZLE_PARAMETRY', {komunikat})`.
 */
export function naukaArgs(poz, opcje) {
  const sub = poz[1];
  const rest = poz.slice(2);
  if (!SUBCOMMANDS.includes(sub)) throw bad(`Nieznane polecenie nauki. Dostępne: ${SUBCOMMANDS.join(', ')}.`);
  if (sub === 'zasady') return { sub };
  if (sub === 'lista') {
    const status = opcje.stan ?? 'nowa';
    if (status !== 'wszystkie' && !STATUSES.includes(status)) throw bad('--stan: nowa, przyjeta, odrzucona albo wszystkie.');
    return { sub, status: status === 'wszystkie' ? undefined : status };
  }
  if (sub === 'zaproponuj') {
    if (opcje.zrodlo !== 'auto_memory') throw bad('W etapie 1 propozycje powstają tylko z podsumowania pamięci: --zrodlo auto_memory (lista na stdin).');
    return { sub };
  }
  if (sub === 'przyjmij' || sub === 'odrzuc') {
    if (rest.length === 0 || rest.length > MAX_ITEMS || !rest.every((x) => NUMBER.test(x))) throw bad('Podaj numery propozycji, np. 3 5 7.');
    return { sub, ids: [...new Set(rest.map(Number))] };
  }
  if (sub === 'usun') {
    if (rest.length !== 1 || !NUMBER.test(rest[0])) throw bad('Podaj jeden numer reguły.');
    return { sub, id: Number(rest[0]) };
  }
  const [what, name] = rest;
  if (rest.length === 2 && what === 'regula' && NUMBER.test(name)) return { sub, what, id: Number(name) };
  if ((rest.length === 2 || (rest.length === 3 && NUMBER.test(rest[2]))) && (what === 'skill' || what === 'agent') && HANDLE.test(name)) {
    return { sub, what, name: HANDLE.exec(name)[1], ...(rest[2] ? { n: Number(rest[2]) } : {}) };
  }
  throw bad('Użycie: cofnij regula <numer> albo cofnij skill <nazwa> [wydanie] (także agent <nazwa> [wydanie]).');
}

/** Polish texts of CDC refusals of the learning routes. */
const TEXTS = {
  LIMIT: (d) => `Osiągnięto limit firmy (${d.rodzaj}: ${d.limit}).`,
  ROZSTRZYGNIETA: (d) => `Propozycja jest już ${d.status === 'odrzucona' ? 'odrzucona' : 'przyjęta'}.`,
  REGULA_USUNIETA: () => 'Reguła, którą propozycja zastępuje, została w międzyczasie usunięta; propozycja czeka dalej.',
  TYLKO_ADMIN: () => 'To może zrobić tylko admin firmy.',
  TYLKO_OSOBA: () => 'Nauka działa tylko z kontem osoby, nie urządzenia.',
  NIE_ZNALEZIONO: () => 'Nie ma takiej propozycji albo reguły (albo nie jest Twoja).',
  BRAK_PLANU: () => 'Firma nie ma planu w Platformie: nauka jest niedostępna.',
  PLATFORMA_NIEDOSTEPNA: () => 'CDC nie może teraz sprawdzić limitów w Platformie; spróbuj za chwilę.',
  ZLE_POLE: (d) => `CDC odrzuciło pole ${d.pole}.`,
};

/**
 * Turns a failure of one learning call into a refusal object.
 *
 * Call: `refusal(e)`.
 * Expects: any thrown value.
 * Output: `{stan, …fields, komunikat}`; the CDC body codes become
 * Polish states (`LIMIT`, `ROZSTRZYGNIETA`, `TYLKO_ADMIN`, …); network,
 * login and dictionary errors keep the CLI's usual states.
 */
export function refusal(e) {
  if (e instanceof Stan) return { stan: e.stan, ...e.dane };
  if (!(e instanceof CdcError) || e.status === 0 || e.status === 401) {
    const s = asStan(e);
    return { stan: s.stan, ...s.dane };
  }
  const d = e.dane ?? {};
  const str = (v) => (typeof v === 'string' ? v : undefined);
  let out;
  if (e.code === 'PLAN_LIMIT') out = { stan: 'LIMIT', rodzaj: str(d.kind) ?? '', limit: d.limit };
  else if (e.code === 'NOT_IN_PLAN') out = { stan: 'BRAK_PLANU' };
  else if (e.code === 'SOURCE_UNAVAILABLE') out = { stan: 'PLATFORMA_NIEDOSTEPNA' };
  else if (e.status === 409 && d.reason === 'DECIDED') out = { stan: 'ROZSTRZYGNIETA', status: str(d.status) ?? '' };
  else if (e.status === 409 && d.reason === 'RULE_DELETED') out = { stan: 'REGULA_USUNIETA' };
  else if (e.status === 403 && d.reason === 'ADMIN_ONLY') out = { stan: 'TYLKO_ADMIN' };
  else if (e.status === 403 && d.reason === 'PERSON_ONLY') out = { stan: 'TYLKO_OSOBA' };
  else if (e.status === 404) out = { stan: 'NIE_ZNALEZIONO' };
  else if (e.status === 400 && str(d.field)) out = { stan: 'ZLE_POLE', pole: d.field };
  else return { stan: 'BLAD', kod: `HTTP_${e.status}`, ...(str(e.code) ? { cdc: e.code } : {}) };
  return { ...out, komunikat: TEXTS[out.stan](out) };
}

/**
 * Reads the proposals given on stdin to `zaproponuj`.
 *
 * Call: `proposalsFrom(text, env)`.
 * Expects: JSON — one object or a list of objects
 * `{poziom, tekst, notatka: {plik, tekst}, skill?: 'skill:<id>', zastepuje?}`;
 * the environment (`CLAUDE_CODE_SESSION_ID` becomes `sessionId`).
 * Output: bodies of `POST /work-rule-proposals` (`source: 'auto_memory'`,
 * no quote); the texts go as they are (CDC masks them).
 * Throws: `Stan('ZLE_PARAMETRY', {komunikat})`.
 */
export function proposalsFrom(text, env) {
  if (typeof text !== 'string' || text.length > MAX_STDIN) throw bad('Lista propozycji na stdin jest za długa.');
  let list;
  try { list = JSON.parse(text); } catch { throw bad('Na stdin podaj listę propozycji w JSON.'); }
  if (!Array.isArray(list)) list = [list];
  if (list.length === 0 || list.length > MAX_ITEMS) throw bad(`Podaj od 1 do ${MAX_ITEMS} propozycji.`);
  const sessionId = CLI_SESSION_PATTERN.test(String(env.CLAUDE_CODE_SESSION_ID)) ? env.CLAUDE_CODE_SESSION_ID : undefined;
  return list.map((p, i) => {
    const at = `Propozycja ${i + 1}: `;
    if (typeof p !== 'object' || p === null) throw bad(`${at}to nie obiekt.`);
    if (!LEVELS.includes(p.poziom)) throw bad(`${at}poziom: osoba, skill albo firma.`);
    if (typeof p.tekst !== 'string' || !p.tekst.trim()) throw bad(`${at}brak tekstu reguły.`);
    const n = p.notatka;
    if (typeof n?.plik !== 'string' || !n.plik || /[/\\]/.test(n.plik) || typeof n.tekst !== 'string') {
      throw bad(`${at}notatka: {plik: nazwa pliku tematu bez ścieżki, tekst: jego treść}.`);
    }
    const body = { level: p.poziom, source: 'auto_memory', text: p.tekst, sourceNote: { file: n.plik, text: n.tekst } };
    if (sessionId) body.sessionId = sessionId;
    if (p.skill !== undefined) {
      const m = SKILL_REF.exec(String(p.skill));
      if (!m) throw bad(`${at}skill w postaci skill:<id> albo agent:<id>.`);
      body.skill = { kind: m[1], id: m[2] };
    }
    if (p.poziom === 'skill' && !body.skill) throw bad(`${at}poziom skill wymaga pola skill.`);
    if (p.zastepuje !== undefined) {
      if (!NUMBER.test(String(p.zastepuje))) throw bad(`${at}zastepuje to numer reguły.`);
      body.replaces = Number(p.zastepuje);
    }
    return body;
  });
}

/**
 * Short view of a proposal for the output (what the person sees and
 * what Claude needs to clean the memory directory).
 *
 * Call: `view(p)`.
 */
function view(p) {
  return {
    id: p.id, poziom: p.level, tekst: p.text, stan: p.status,
    ...(p.skill ? { skill: p.skill } : {}),
    ...(p.replacesRuleId ? { zastepuje: p.replacesRuleId } : {}),
    ...(p.sourceNote ? { notatka: p.sourceNote } : {}),
    ...(p.releaseN ? { wydanie: p.releaseN } : {}),
  };
}

/**
 * Removes the memory note of a decision CDC confirmed (`OK`, also when
 * it was already decided the same way). Claude does not remove notes
 * itself (design „Uczenie z poprawek”: a note leaves only through a
 * decision CDC confirmed).
 *
 * Call: `withMemoryCleaned(result, folder.files)`.
 * Output: the result with `pamiec` (see `forgetNote`) when it is `OK`
 * and the proposal has a note file; others unchanged.
 */
function withMemoryCleaned(w, files) {
  const file = w?.stan === 'OK' ? w.propozycja?.notatka?.file : undefined;
  return file === undefined ? w : { ...w, pamiec: forgetNote(join(files, '.claude', 'memory'), file) };
}

/** Overall state of a call over several items. */
const overall = (results) => (results.every((r) => r.stan === 'OK') ? 'OK' : 'NIE_WSZYSTKO');

/**
 * Accepts one proposal of level `skill`: release first, then accept
 * with the release number (N13).
 *
 * Call: `await acceptSkill(client, p, files, env)`.
 * Expects: the CDC client, a `nowa` proposal with `skill`, the company
 * folder and the environment.
 * Output: one result `{id, stan, …}`. A failed accept after a new
 * release says so and asks to repeat the command; on the repeat
 * `unchanged` is taken only when the note of that release is this
 * proposal's text.
 */
async function acceptSkill(client, p, files, env) {
  const items = await client.meItems();
  const item = items.find((x) => x.kind === p.skill.kind && x.id === p.skill.id && x.scope === 'osoba');
  if (!item) return { id: p.id, stan: 'BRAK_SKILLA', komunikat: 'Nie ma Twojego prywatnego skilla tej propozycji w CDC.' };
  const r = await release(files, { handle: item.handle, kind: item.kind, note: p.text }, env);
  if (!r.ok) return { id: p.id, stan: 'NIE_WYDANO', linie: r.linie, komunikat: 'Nie wydano skilla; propozycja czeka dalej.' };
  if (r.id && r.id !== p.skill.id) return { id: p.id, stan: 'BLAD', kod: 'INNY_SKILL' };
  if (r.unchanged) {
    const rel = typeof r.n === 'number' ? (await client.itemReleases(item.kind, item.id)).find((x) => x.n === r.n) : undefined;
    if (rel?.note?.trim() !== p.text.trim()) {
      return { id: p.id, stan: 'ZRODLO_BEZ_ZMIAN', komunikat: 'Źródło nie zmieniło się; popraw skill i powtórz.' };
    }
  }
  try {
    const { proposal } = await client.acceptWorkRuleProposal(p.id, r.n);
    return { id: p.id, stan: 'OK', propozycja: view(proposal), wydanie: r.n, uchwyt: item.handle };
  } catch (e) {
    const why = refusal(e);
    if (why.stan === 'ROZSTRZYGNIETA' && why.status === 'przyjeta') return { id: p.id, stan: 'OK', propozycja: view(p), wydanie: r.n, uchwyt: item.handle };
    return {
      id: p.id, stan: 'WYDANO_BEZ_PRZYJECIA', wydanie: r.n, przyczyna: why,
      komunikat: `Wydano wersję ${r.n}, przyjęcie w CDC nie powiodło się, powtórz /cognifly:naucz-przyjmij ${p.id}.`,
    };
  }
}

/**
 * Accepts or rejects one proposal.
 *
 * Call: `await decide(client, 'przyjmij', id, byId, files, env)`.
 * Output: one result; `OK` carries the proposal with its note file
 * (the memory file to clean up), also when CDC says it was already
 * decided the same way.
 */
async function decide(client, sub, id, byId, files, env) {
  const p = byId.get(id);
  if (!p) return { id, ...refusal(new CdcError(404)) };
  const want = sub === 'przyjmij' ? 'przyjeta' : 'odrzucona';
  if (p.status === want) return { id, stan: 'OK', propozycja: view(p), juz: true };
  if (p.status !== 'nowa') return { id, ...refusal(new CdcError(409, { dane: { reason: 'DECIDED', status: p.status } })) };
  if (sub === 'przyjmij' && p.level === 'skill' && p.skill) return acceptSkill(client, p, files, env);
  try {
    if (sub === 'odrzuc') return { id, stan: 'OK', propozycja: view(await client.rejectWorkRuleProposal(id)) };
    const { proposal, rule } = await client.acceptWorkRuleProposal(id);
    return { id, stan: 'OK', propozycja: view(proposal), ...(rule ? { regula: rule } : {}) };
  } catch (e) {
    const why = refusal(e);
    if (why.stan === 'ROZSTRZYGNIETA' && why.status === want) return { id, stan: 'OK', propozycja: view(p), juz: true };
    return { id, ...why };
  }
}

/**
 * Pins the release before the pinned one of a private skill or agent,
 * or the release `n` when given (also a newer one: the way back).
 *
 * Call: `await undoItem(client, 'skill', 'sprawdz-fakture', n?)`.
 * Output: `{stan: 'OK', uchwyt, n, poprzednio}`, `NIE_ZNALEZIONO`,
 * `NIE_MA_WCZESNIEJSZEJ` or `NIE_MA_WYDANIA`.
 */
async function undoItem(client, kind, handle, n) {
  const item = (await client.meItems()).find((x) => x.kind === kind && x.handle === handle && x.scope === 'osoba');
  if (!item) return { stan: 'NIE_ZNALEZIONO', komunikat: `Nie ma Twojego prywatnego ${kind === 'agent' ? 'agenta' : 'skilla'} „${handle}”.` };
  const releases = await client.itemReleases(kind, item.id);
  const pinned = releases.find((r) => r.pinned)?.n ?? item.n;
  if (n !== undefined) {
    if (!releases.some((r) => r.n === n)) return { stan: 'NIE_MA_WYDANIA', komunikat: `Nie ma wydania ${n} (są: ${releases.map((r) => r.n).sort((a, b) => a - b).join(', ')}).` };
    await client.pinItemRelease(kind, item.id, n);
    return { stan: 'OK', uchwyt: handle, n, poprzednio: pinned };
  }
  const older = releases.filter((r) => r.n < pinned).sort((a, b) => b.n - a.n)[0];
  if (!older) return { stan: 'NIE_MA_WCZESNIEJSZEJ', komunikat: 'Nie ma wcześniejszej wersji.' };
  await client.pinItemRelease(kind, item.id, older.n);
  return { stan: 'OK', uchwyt: handle, n: older.n, poprzednio: pinned };
}

/**
 * Runs one `nauka` subcommand against the company's CDC.
 *
 * Call: `await nauka(deps, args, { folder, env, timeoutMs })`.
 * Expects: `deps` from `sessionDeps(ctx)` with the folder's company,
 * validated `args` (`naukaArgs`; for `zaproponuj` with `bodies` from
 * `proposalsFrom`), the company folder (`companyFolder`).
 * Output: one JSON-able object with `stan` and `firma`.
 * Throws: `Stan` (login, access, CDC address, …).
 */
export async function nauka(deps, a, { folder, env, timeoutMs }) {
  const { client } = await openCdc(deps, timeoutMs ? { timeoutMs } : {});
  const firma = folder.org;
  const call = async (run) => { try { return await run(); } catch (e) { throw asStanOf(e); } };
  switch (a.sub) {
    case 'zasady':
      return { stan: 'OK', firma, reguly: await call(() => client.meWorkRules()) };
    case 'lista': {
      const [reguly, propozycje] = await call(() => Promise.all([client.meWorkRules(), client.workRuleProposals(a.status)]));
      return { stan: 'OK', firma, reguly, propozycje: propozycje.map(view) };
    }
    case 'zaproponuj': {
      const propozycje = [], odmowy = [];
      for (const [i, body] of a.bodies.entries()) {
        try { propozycje.push(view(await client.proposeWorkRule(body))); } catch (e) { odmowy.push({ indeks: i + 1, ...refusal(e) }); }
      }
      return { stan: odmowy.length ? 'NIE_WSZYSTKO' : 'OK', firma, propozycje, odmowy };
    }
    case 'przyjmij':
    case 'odrzuc': {
      const all = await call(() => client.workRuleProposals());
      const byId = new Map(all.map((p) => [p.id, p]));
      const wyniki = [];
      for (const id of a.ids) {
        try { wyniki.push(await decide(client, a.sub, id, byId, folder.files, env)); } catch (e) { wyniki.push({ id, ...refusal(e) }); }
      }
      return { stan: overall(wyniki), firma, wyniki: wyniki.map((w) => withMemoryCleaned(w, folder.files)) };
    }
    case 'usun':
      await call(() => client.deleteWorkRule(a.id));
      return { stan: 'OK', firma, regula: a.id };
    default: {
      if (a.what !== 'regula') {
        const pin = () => call(() => undoItem(client, a.what, a.name, a.n));
        return { firma, ...(await pinWithSource({ files: folder.files, env, kind: a.what, handle: a.name, pin })) };
      }
      const me = await call(() => client.meWorkRules());
      const rule = [...me.firma, ...me.osoba].find((r) => r.id === a.id);
      if (!rule) return { stan: 'NIE_ZNALEZIONO', firma, komunikat: TEXTS.NIE_ZNALEZIONO() };
      if (rule.n <= 1) return { stan: 'NIE_MA_WCZESNIEJSZEJ', firma, komunikat: 'Nie ma wcześniejszej wersji.' };
      return { stan: 'OK', firma, regula: await call(() => client.pinWorkRule(a.id, rule.n - 1)) };
    }
  }
}

/**
 * A refusal as a thrown `Stan` (for single calls of a subcommand).
 *
 * Call: `throw asStanOf(e)`.
 */
function asStanOf(e) {
  const { stan, ...dane } = refusal(e);
  return new Stan(stan, dane);
}
