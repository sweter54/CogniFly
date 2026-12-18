// `cognifly nauka …`: proxy to the learning routes of CDC (design
// „Uczenie z poprawek”, version 3). The company is the one of the session
// folder (Heartwood client); CDC masks, checks rights and limits; the CLI
// only passes data on. A private skill's proposal is accepted as a new
// release made by `heartwood skille wydaj --json` (N13 handled here); a
// company skill's (the admin, design g2) after sending its source edited
// under the lock (`heartwood wyslij … --release`) and with `--firma`.
// `zasada-firmy` writes a company rule as the admin in one CDC call;
// `sprzataj` removes the notes of the person's own proposals someone else
// decided (run first by `/cognifly:naucz-podsumuj`).
import { cleanUpDecidedByOthers, decideProposal, learningRefusal, proposalView as view, undoItem, undoRule } from '@cognifly/wspolne/nauka';
import { Stan } from './sesja.mjs';
import { asStan, openCdc } from './cdc-session.mjs';
import { CLI_SESSION_PATTERN } from './threads.mjs';
import { pushFirmSkill, release, run } from './heartwood.mjs';
import { join } from 'node:path';
import { forgetNote, notesIn } from './pamiec.mjs';
import { pinWithSource } from './zrodlo.mjs';

/** Subcommands of `nauka`; the first two only read. */
export const SUBCOMMANDS = ['zasady', 'lista', 'zaproponuj', 'przyjmij', 'odrzuc', 'usun', 'cofnij', 'zasada-firmy', 'sprzataj'];

/** Longest company rule text CDC takes (400 above it); the plan's `workRuleChars` may be lower, and CDC checks that. */
const MAX_RULE = 2000;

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
 * Output: `{sub, ids?, id?, what?, name?, n?, status?, scope?, text?, replaces?}`
 * (`scope: 'firma'` for `cofnij skill <name> --firma`; `--firma` is a
 * flag of `nauka`, see `parsuj`).
 * Throws: `Stan('ZLE_PARAMETRY', {komunikat})`.
 */
export function naukaArgs(poz, opcje) {
  const sub = poz[1];
  const rest = poz.slice(2);
  if (!SUBCOMMANDS.includes(sub)) throw bad(`Nieznane polecenie nauki. Dostępne: ${SUBCOMMANDS.join(', ')}.`);
  if (opcje.firma !== undefined && sub !== 'cofnij') throw bad('--firma działa tylko z cofnij skill <nazwa> --firma.');
  if (opcje['zostaw-notatke'] !== undefined && sub !== 'przyjmij' && sub !== 'odrzuc') throw bad('--zostaw-notatke działa tylko z przyjmij i odrzuc.');
  if (sub === 'zasady' || sub === 'sprzataj') return { sub };
  if (sub === 'zasada-firmy') {
    const usage = "Użycie: zasada-firmy '<tekst zasady w jednej linii>' [--zastepuje <numer reguły>].";
    if (rest.length !== 1 || typeof rest[0] !== 'string' || !rest[0].trim() || /[\r\n]/.test(rest[0])) throw bad(usage);
    if ([...rest[0]].length > MAX_RULE) throw bad(`Zasada może mieć najwyżej ${MAX_RULE} znaków.`);
    if (opcje.zastepuje !== undefined && !NUMBER.test(String(opcje.zastepuje))) throw bad(usage);
    return { sub, text: rest[0].trim(), ...(opcje.zastepuje !== undefined ? { replaces: Number(opcje.zastepuje) } : {}) };
  }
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
    return { sub, ids: [...new Set(rest.map(Number))], ...(opcje['zostaw-notatke'] ? { keepNote: true } : {}) };
  }
  if (sub === 'usun') {
    if (rest.length !== 1 || !NUMBER.test(rest[0])) throw bad('Podaj jeden numer reguły.');
    return { sub, id: Number(rest[0]) };
  }
  const [what, name] = rest;
  const firm = opcje.firma !== undefined;
  const usage = 'Użycie: cofnij regula <numer> [wersja] albo cofnij skill <nazwa> [wydanie] (także agent <nazwa> [wydanie]); skill firmy: cofnij skill <nazwa> [wydanie] --firma.';
  if (firm && (opcje.firma !== true || what !== 'skill')) throw bad(usage);
  if ((rest.length === 2 || (rest.length === 3 && NUMBER.test(rest[2]))) && what === 'regula' && NUMBER.test(name)) {
    return { sub, what, id: Number(name), ...(rest[2] ? { n: Number(rest[2]) } : {}) };
  }
  // a company skill has no `moj-` on disk: its handle is taken as it is
  if ((rest.length === 2 || (rest.length === 3 && NUMBER.test(rest[2]))) && (what === 'skill' || what === 'agent') && HANDLE.test(name) && !(firm && name.startsWith('moj-'))) {
    return { sub, what, name: firm ? name : HANDLE.exec(name)[1], ...(rest[2] ? { n: Number(rest[2]) } : {}), ...(firm ? { scope: 'firma' } : {}) };
  }
  throw bad(usage);
}

/**
 * Turns a failure of one learning call into a refusal object.
 *
 * Call: `refusal(e)`.
 * Expects: any thrown value.
 * Output: `{stan, …fields, komunikat}`; the CDC body codes become
 * Polish states (`LIMIT`, `ROZSTRZYGNIETA`, `TYLKO_ADMIN`, …, shared
 * with the app in `@cognifly/wspolne/nauka`); network, login and
 * dictionary errors keep the CLI's usual states.
 */
export function refusal(e) {
  if (e instanceof Stan) return { stan: e.stan, ...e.dane };
  const known = learningRefusal(e);
  if (known) return known;
  const s = asStan(e);
  return { stan: s.stan, ...s.dane };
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
 * The `forget` port of `decideProposal` for the CLI: removes a note in
 * `<folder.files>/.claude/memory` (see `forgetNote`). Claude does not
 * remove notes itself.
 *
 * Call: `forgetIn(folder.files)`.
 * Output: `async (file) => ({file, line})`; throws the short code.
 */
function forgetIn(files) {
  return async (file) => {
    const r = forgetNote(join(files, '.claude', 'memory'), file);
    if (r.blad) throw r.blad;
    return { file: r.usunieto, line: r.linia };
  };
}

/** Overall state of a call over several items. */
const overall = (results) => (results.every((r) => r.stan === 'OK') ? 'OK' : 'NIE_WSZYSTKO');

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
  const { client, sub: me } = await openCdc(deps, timeoutMs ? { timeoutMs } : {});
  const firma = folder.org;
  const call = async (run) => { try { return await run(); } catch (e) { throw asStanOf(e); } };
  switch (a.sub) {
    case 'zasada-firmy': {
      const sessionId = CLI_SESSION_PATTERN.test(String(env.CLAUDE_CODE_SESSION_ID)) ? env.CLAUDE_CODE_SESSION_ID : undefined;
      try {
        const { proposal, rule } = await client.writeFirmRule({ text: a.text, ...(a.replaces ? { replaces: a.replaces } : {}), ...(sessionId ? { sessionId } : {}) });
        // the text as CDC stored it (masked), not as typed
        return { stan: 'OK', firma, propozycja: view(proposal), ...(rule ? { regula: rule } : {}), tekst: rule?.text ?? proposal.text };
      } catch (e) {
        const why = refusal(e);
        if (why.stan === 'TYLKO_ADMIN') {
          why.komunikat = 'Zasadę firmy wpisuje tylko admin firmy; nic nie zapisano. Zaproponuj ją przez /cognifly:naucz-podsumuj (poziom firma): trafi do admina.';
        }
        const { stan, ...dane } = why;
        throw new Stan(stan, dane);
      }
    }
    case 'sprzataj': {
      if (!me) return { stan: 'OK', firma, pamiec: [] };
      const all = await call(() => client.workRuleProposals());
      return { stan: 'OK', firma, pamiec: await cleanUpDecidedByOthers({ forget: forgetIn(folder.files) }, all, me) };
    }
    case 'zasady':
      return { stan: 'OK', firma, reguly: await call(() => client.meWorkRules()) };
    case 'lista': {
      const [reguly, propozycje] = await call(() => Promise.all([client.meWorkRules(), client.workRuleProposals(a.status)]));
      const lista = propozycje.map(view);
      if (a.status !== 'nowa') return { stan: 'OK', firma, reguly, propozycje: lista };
      // notes no waiting proposal came from: still to be summarised (/cognifly:naucz-podsumuj)
      const waiting = new Set(lista.map((p) => p.notatka?.file).filter(Boolean));
      const notatki = notesIn(join(folder.files, '.claude', 'memory')).filter((f) => !waiting.has(f));
      return { stan: 'OK', firma, reguly, propozycje: lista, notatki };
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
      const deps = {
        client, refusal, me, release: (target) => release(folder.files, target, env), forget: forgetIn(folder.files),
        push: (handle) => pushFirmSkill(folder.files, handle, env),
        update: async () => (await run(['skille', 'aktualizuj'], { cwd: folder.files, env, timeoutMs: 60_000 })).code === 0,
      };
      const wyniki = [];
      for (const id of a.ids) {
        try { wyniki.push(await decideProposal(deps, a.sub, id, byId, { keepNote: a.keepNote })); } catch (e) { wyniki.push({ id, ...refusal(e) }); }
      }
      return { stan: overall(wyniki), firma, wyniki };
    }
    case 'usun':
      await call(() => client.deleteWorkRule(a.id));
      return { stan: 'OK', firma, regula: a.id };
    default: {
      if (a.what !== 'regula') {
        const scope = a.scope ?? 'osoba';
        const pin = () => call(() => undoItem(client, a.what, a.name, a.n, scope));
        return { firma, ...(await pinWithSource({ files: folder.files, env, kind: a.what, handle: a.name, scope, pin })) };
      }
      return { firma, ...(await call(() => undoRule(client, a.id, a.n))) };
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
