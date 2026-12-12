// Wywołania API CogniFly i polecenia CLI. Zadania czyta wprost z CDC
// (`./work.mjs`); bundlowane esbuildem do `cli/dist/cognifly.mjs`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Stan, katalog, czytaj, zapisz, usun, punktCognito, odswiez, zaloguj, kod, wyloguj } from './sesja.mjs';
import { firmaPolecenia, KODY_LICENCJI, odmowaDostepu, wymagajDostepu, zapomnijDostep } from './dostep.mjs';
import { apiFailure } from './cdc-session.mjs';
import { autosaveStatus, clearSnapshots, setAutosave } from './autosave.mjs';
import { inbox, odchudz, packageDelete, packageSave, packageShow, readStdin, summary, taskDetails } from './work.mjs';

const DOBA = 86_400_000;
export const ID_ZADANIA = /^zad_([0-9a-f]{12}|[0-9a-f]{24})$/;
const REPO = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_.-]+$/;
const SHA = /^[0-9a-f]{40}$/;
const DOMYSLNA_KONF = fileURLToPath(new URL('../../konfiguracja.json', import.meta.url));

// Kolejność: zmienne środowiskowe > konfiguracja wtyczki > <katalog>/konfiguracja.json (~/.cognifly) > domyślne.
// Plik w katalogu użytkownika podlega tym samym zasadom (lstat, odmowa dla symlinków) co pozostałe pliki sesji.
export function wczytajKonfiguracje(env = process.env) {
  let k = {};
  try { k = JSON.parse(readFileSync(env.COGNIFLY_KONFIGURACJA || DOMYSLNA_KONF, 'utf8')); } catch {}
  const pole = (v) => (typeof v === 'string' ? v.trim() : '');
  const wtyczki = { adresApi: pole(k.adresApi), region: pole(k.region), klientCognito: pole(k.klientCognito), firmaDomyslna: pole(k.firmaDomyslna), adresTozsamosci: pole(k.adresTozsamosci), cdcHost: pole(k.cdcHost) };
  const zEnv = { adresApi: pole(env.COGNIFLY_ADRES_API), region: pole(env.COGNIFLY_REGION), klientCognito: pole(env.COGNIFLY_KLIENT), firmaDomyslna: pole(env.COGNIFLY_FIRMA), adresTozsamosci: pole(env.COGNIFLY_ADRES_TOZSAMOSCI), cdcHost: pole(env.COGNIFLY_ADRES_CDC) };
  let u = {};
  if (Object.keys(wtyczki).some((n) => !zEnv[n] && !wtyczki[n])) {
    const z = czytaj(katalog(env), 'konfiguracja.json');
    if (z && typeof z === 'object') u = z;
  }
  return {
    adresApi: pole(env.COGNIFLY_ADRES_API) || wtyczki.adresApi || pole(u.adresApi),
    region: pole(env.COGNIFLY_REGION) || wtyczki.region || pole(u.region) || 'eu-central-1',
    klientCognito: pole(env.COGNIFLY_KLIENT) || wtyczki.klientCognito || pole(u.klientCognito),
    firmaDomyslna: pole(env.COGNIFLY_FIRMA) || wtyczki.firmaDomyslna || pole(u.firmaDomyslna),
    adresTozsamosci: zEnv.adresTozsamosci || wtyczki.adresTozsamosci || pole(u.adresTozsamosci),
    cdcHost: (zEnv.cdcHost || wtyczki.cdcHost || pole(u.cdcHost)).toLowerCase(),
  };
}

/** Accepted shape of the API address. */
const ADRES = /^https?:\/\/[^\s]+$/;

/** Identity address: https only (a bearer token is sent there). */
const ADRES_TOZSAMOSCI = /^https:\/\/[^\s]+$/;

/** CDC host as `URL.host` gives it: name or IPv4 and an optional port. */
const HOST_CDC = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/**
 * Saves the user's configuration to `<katalog>/konfiguracja.json`.
 *
 * Call: `konfiguruj(kat, opcje)` for `cognifly konfiguruj`.
 * Expects: `--adres-api`, `--klient`, optional `--region`, `--firma`,
 * `--adres-tozsamosci` (Identity, https only; empty or missing
 * → the plugin does not check access) and `--adres-cdc` (the one CDC
 * host the person's token may be sent to, e.g. `cdc.example.com`;
 * stored lower-case as `cdcHost`).
 * Output: `{stan: 'KONFIGURACJA_ZAPISANA'}`.
 * Throws: `Stan('BLAD', {kod: 'ZLE_PARAMETRY_KONFIGURACJI'})`.
 */
function konfiguruj(kat, opcje) {
  const adres = opcje['adres-api'], klient = opcje.klient, region = opcje.region ?? 'eu-central-1', firma = opcje.firma ?? '';
  const tozsamosc = opcje['adres-tozsamosci'] ?? '';
  const cdc = typeof opcje['adres-cdc'] === 'string' ? opcje['adres-cdc'].trim().toLowerCase() : opcje['adres-cdc'] ?? '';
  if (typeof cdc !== 'string' || (cdc !== '' && !HOST_CDC.test(cdc))) throw new Stan('BLAD', { kod: 'ZLE_PARAMETRY_KONFIGURACJI' });
  if (typeof adres !== 'string' || !ADRES.test(adres) || typeof klient !== 'string' || !/^[A-Za-z0-9]{1,128}$/.test(klient)
    || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region) || !/^[a-z0-9-]{0,40}$/.test(firma)
    || typeof tozsamosc !== 'string' || (tozsamosc !== '' && !ADRES_TOZSAMOSCI.test(tozsamosc))) {
    throw new Stan('BLAD', { kod: 'ZLE_PARAMETRY_KONFIGURACJI' });
  }
  zapisz(kat, 'konfiguracja.json', {
    adresApi: adres.replace(/\/+$/, ''), region, klientCognito: klient, firmaDomyslna: firma,
    ...(tozsamosc ? { adresTozsamosci: tozsamosc.replace(/\/+$/, '') } : {}),
    ...(cdc ? { cdcHost: cdc } : {}),
  });
  return { stan: 'KONFIGURACJA_ZAPISANA' };
}

const FLAGI = ['dane', 'autozapis']; // opcje bez wartości

export function parsuj(argv) {
  const poz = [], opcje = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const n = argv[i].slice(2);
      if (FLAGI.includes(n)) opcje[n] = true; else { opcje[n] = argv[i + 1]; i++; }
    } else poz.push(argv[i]);
  }
  return { poz, opcje };
}

function data(v) {
  if (!/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(v ?? '')) throw new Stan('ZLY_PRZEDZIAL');
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Stan('ZLY_PRZEDZIAL');
  return d;
}

export function przedzial(opcje, teraz = new Date()) {
  let od, doC;
  if (opcje.od !== undefined || opcje.do !== undefined) {
    doC = opcje.do !== undefined ? data(opcje.do) : teraz;
    od = opcje.od !== undefined ? data(opcje.od) : new Date(doC.getTime() - DOBA);
  } else {
    const m = /^(\d{1,4})([hd])$/.exec(opcje.ostatnie ?? '24h');
    if (!m) throw new Stan('ZLY_PRZEDZIAL');
    doC = teraz;
    od = new Date(teraz.getTime() - Number(m[1]) * (m[2] === 'h' ? 3_600_000 : DOBA));
  }
  if (od.getTime() > doC.getTime() || doC.getTime() - od.getTime() > 31 * DOBA) throw new Stan('ZLY_PRZEDZIAL');
  return { od: od.toISOString(), do: doC.toISOString() };
}

async function wywolaj(url, metoda, sesja, firma, body, signal) {
  const naglowki = { Authorization: `Bearer ${sesja.accessToken}` };
  if (firma) naglowki['X-Cognifly-Firma'] = firma;
  if (body !== undefined) naglowki['Content-Type'] = 'application/json';
  let r;
  try {
    r = await fetch(url, { method: metoda, headers: naglowki, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch { throw new Stan('BLAD_SIECI'); }
  let json = {};
  try { json = await r.json(); } catch {
    if (r.status >= 200 && r.status < 300) throw new Stan(signal?.aborted ? 'BLAD_SIECI' : 'BLAD', signal?.aborted ? {} : { kod: 'ZLA_ODPOWIEDZ' });
  }
  return { status: r.status, json };
}

/**
 * Loads the stored session, refreshing the token when it is close
 * to expiry.
 *
 * Call: `const { sesja, odswiezono } = await sesjaAktualna(ctx)`.
 * Expects: a context from `kontekst()`.
 * Output: the session with a usable ACCESS token and whether it was
 * refreshed now.
 * Throws: `Stan('WYMAGA_LOGOWANIA')` (also for a session of another
 * Cognito client, whose file is deleted), `Stan('BLAD_SIECI')`, ...
 */
export async function sesjaAktualna(ctx) {
  const sesja = czytaj(ctx.kat, 'sesja.json');
  if (!sesja || !sesja.accessToken || !sesja.refreshToken) throw new Stan('WYMAGA_LOGOWANIA');
  if (sesja.klient !== ctx.konf.klientCognito) {
    usun(ctx.kat, 'sesja.json');
    throw new Stan('WYMAGA_LOGOWANIA');
  }
  if (sesja.wygasa - Date.now() > 60_000) return { sesja, odswiezono: false };
  return { sesja: await odswiez({ ...daneOdswiezenia(ctx), sesja }), odswiezono: true };
}

/** Arguments of `odswiez` taken from a call context. */
const daneOdswiezenia = (ctx) => ({ kat: ctx.kat, konf: ctx.konf, endpoint: ctx.endpoint, signal: ctx.signal });

/**
 * Refreshes the token after a 401, once per context: parallel calls
 * (MCP tools reading many tasks) share one refresh instead of
 * starting several (the refresh token may rotate).
 *
 * Call: `await odswiezWspolnie(ctx, sesja)`.
 * Output: the refreshed session; a failure is shared too.
 */
function odswiezWspolnie(ctx, sesja) {
  ctx.odswiezanie ??= odswiez({ ...daneOdswiezenia(ctx), sesja });
  return ctx.odswiezanie;
}

/** Tells whether an API answer is a 403 licence refusal. */
const odmowaLicencji = (r) => r.status === 403 && Object.hasOwn(KODY_LICENCJI, r.json?.kod ?? '');

/**
 * Handles a 403 licence refusal of the API: the stored access
 * answer is dropped and Identity asked again; when it says active
 * (or is not configured / unreachable), the token is refreshed once
 * (its licence claim may be stale) and the call repeated once.
 *
 * Call: `await poOdmowieLicencji(ctx, wyslij, sesja, r, odswiezono)`.
 * Expects: `wyslij(sesja)` repeating the call; the refused answer.
 * Output: the answer of the repeated call.
 * Throws: `Stan('BRAK_DOSTEPU_FIRMY', {powod, komunikat})` when
 * refused again or Identity says inactive; `WYMAGA_LOGOWANIA`.
 */
async function poOdmowieLicencji(ctx, wyslij, sesja, r, odswiezono) {
  zapomnijDostep(ctx.kat);
  await wymagajDostepu(ctx, sesja);
  if (odswiezono) throw odmowaDostepu(ctx.kat, KODY_LICENCJI[r.json.kod]);
  const r2 = await wyslij(await odswiez({ ...daneOdswiezenia(ctx), sesja }));
  if (r2.status === 401) throw new Stan('WYMAGA_LOGOWANIA');
  if (odmowaLicencji(r2)) {
    zapomnijDostep(ctx.kat);
    throw odmowaDostepu(ctx.kat, KODY_LICENCJI[r2.json.kod]);
  }
  return r2;
}

/**
 * Calls the CogniFly API with the stored session.
 *
 * Call: `await zSesja(ctx, 'GET', '/skrzynka')`.
 * Expects: a context from `kontekst()`; a path starting with `/`.
 * Output: `{status, json}`; the token is refreshed when it is close
 * to expiry or on a 401 (at most once); a 403 licence refusal is
 * handled by `poOdmowieLicencji`.
 * Throws: `Stan('WYMAGA_LOGOWANIA')`, `Stan('BLAD_SIECI')`,
 * `Stan('BRAK_DOSTEPU_FIRMY', {powod, komunikat})`, ...
 */
export async function zSesja(ctx, metoda, sciezka, body) {
  let { sesja, odswiezono } = await sesjaAktualna(ctx);
  const url = ctx.konf.adresApi.replace(/\/+$/, '') + sciezka;
  const firma = firmaPolecenia(ctx);
  const wyslij = (s) => wywolaj(url, metoda, s, firma, body, ctx.signal);
  let r = await wyslij(sesja);
  if (r.status === 401) {
    if (odswiezono) throw new Stan('WYMAGA_LOGOWANIA');
    sesja = await odswiezWspolnie(ctx, sesja);
    odswiezono = true;
    r = await wyslij(sesja);
    if (r.status === 401) throw new Stan('WYMAGA_LOGOWANIA');
  }
  if (odmowaLicencji(r)) return poOdmowieLicencji(ctx, wyslij, sesja, r, odswiezono);
  return r;
}

/**
 * Builds the call context from the configuration.
 *
 * Call: `kontekst(env, opcje, AbortSignal.timeout(10_000))`.
 * Expects: the environment, parsed options and an abort signal.
 * Output: `{kat, konf, endpoint, signal, opcje}` for `zSesja`.
 * Throws: `Stan('BRAK_KONFIGURACJI')` without API address or client.
 */
export function kontekst(env, opcje, signal) {
  const konf = wczytajKonfiguracje(env);
  if (!konf.adresApi || !konf.klientCognito) throw new Stan('BRAK_KONFIGURACJI');
  return { kat: katalog(env), konf, endpoint: punktCognito(konf, env), signal, opcje };
}


/**
 * Session operations a CDC call needs, bound to one context.
 *
 * Call: `sessionDeps(ctx)` for `openCdc` and the work commands.
 * Expects: a context from `kontekst()`; `ctx.fetchFn` (tests) is
 * passed to the CDC client.
 * Output: `{kat, company, cdcHost, api(metoda, sciezka, body),
 * session(), refresh(sesja), access(sesja), fetchFn?}`; `access`
 * is the Identity check of the work commands (`wymagajDostepu`).
 */
export function sessionDeps(ctx) {
  return {
    kat: ctx.kat,
    company: firmaPolecenia(ctx),
    cdcHost: ctx.konf.cdcHost,
    api: (metoda, sciezka, body) => zSesja(ctx, metoda, sciezka, body),
    session: () => sesjaAktualna(ctx),
    refresh: (sesja) => odswiezWspolnie(ctx, sesja),
    access: (sesja) => wymagajDostepu(ctx, sesja),
    ...(ctx.fetchFn ? { fetchFn: ctx.fetchFn } : {}),
  };
}

/** Commands of the CLI (the v1 task changes are gone: CDC and the gateway do them). */
const POLECENIA = ['zaloguj', 'kod', 'zdarzenia', 'skrzynka', 'zadanie', 'ocena-dostarczenia', 'dostarczenie', 'osoby',
  'zglos-cr', 'podsumowanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis'];

/** Work commands: they run only with an active access (Identity). */
const PRACA = ['skrzynka', 'zadanie', 'zglos-cr', 'podsumowanie', 'zdarzenia', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis'];

/** Subcommands of `autozapis`; only `wyczysc` goes to CDC, the rest is local. */
const AUTOSAVE = ['wlacz', 'wylacz', 'stan', 'wyczysc'];

/** Commands taking a task id as the second word. */
const Z_ZADANIEM = ['zadanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun'];

/** Commands that call CDC (it may need ~15 s to wake up; limit 25 s). */
const CDC = ['skrzynka', 'zadanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis'];

/** Time budget of `podsumowanie` (the hook gives it 1,5 s in total). */
const CZAS_PODSUMOWANIA = 1200;

/**
 * Time budget of a command.
 *
 * Call: `budzet('zadanie')`.
 * Output: ms — the summary's short budget, 40 s for CDC commands
 * (API calls before and after a slow CDC), else 10 s.
 */
function budzet(polecenie) {
  if (polecenie === 'podsumowanie') return CZAS_PODSUMOWANIA;
  return CDC.includes(polecenie) ? 40_000 : 10_000;
}

/**
 * Keeps the public fields of a person from `GET /osoby`.
 *
 * Call: `osobaZApi(o)`.
 * Expects: an entry of the API list (any value).
 * Output: `{osoba, github?, sub?}` with strings only.
 */
function osobaZApi(o) {
  const out = { osoba: String(o?.osoba ?? '') };
  if (typeof o?.github === 'string') out.github = o.github;
  if (typeof o?.sub === 'string') out.sub = o.sub;
  return out;
}

/**
 * Validates the local arguments of a command, before any I/O.
 *
 * Call: `const a = argumenty(polecenie, poz, opcje)`.
 * Expects: the parsed command line.
 * Output: `{zapytanie, id, dostawa, recenzenci}` as needed.
 * Throws: `Stan('ZLY_PRZEDZIAL')`, `Stan('NIE_ZNALEZIONO')` (bad
 * task id), `Stan('ZLE_PARAMETRY')`.
 */
function argumenty(polecenie, poz, opcje) {
  const a = {};
  if (polecenie === 'zdarzenia') {
    const q = new URLSearchParams(przedzial(opcje));
    if (opcje.zrodlo) q.set('zrodlo', opcje.zrodlo);
    if (opcje.typ) q.set('typ', opcje.typ);
    a.zapytanie = `?${q}`;
  }
  if (Z_ZADANIEM.includes(polecenie)) {
    a.id = poz[1];
    if (!ID_ZADANIA.test(a.id ?? '')) throw new Stan('NIE_ZNALEZIONO');
  }
  if (polecenie === 'autozapis' && !AUTOSAVE.includes(poz[1])) throw new Stan('ZLE_PARAMETRY');
  if (polecenie === 'zglos-cr') {
    a.recenzenci = String(opcje.recenzenci ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!a.recenzenci.length || !a.recenzenci.every((x) => /^[A-Za-z0-9._-]{1,64}$/.test(x))) throw new Stan('ZLE_PARAMETRY');
  }
  if (['ocena-dostarczenia', 'dostarczenie', 'zglos-cr'].includes(polecenie)) {
    a.dostawa = { repo: opcje.repo, pr: Number(opcje.pr) };
    const zle = typeof a.dostawa.repo !== 'string' || !REPO.test(a.dostawa.repo) || a.dostawa.repo.split('/').includes('..')
      || !Number.isInteger(a.dostawa.pr) || a.dostawa.pr < 1
      || (polecenie === 'dostarczenie' && (!ID_ZADANIA.test(opcje.zadanie ?? '') || !SHA.test(opcje.sha ?? '')));
    if (zle) throw new Stan('ZLE_PARAMETRY');
  }
  return a;
}

/**
 * Runs a command on the CogniFly API (everything except CDC reads).
 *
 * Call: `await polecenieApi(ctx, polecenie, a, opcje)`.
 * Expects: a context and validated arguments.
 * Output: the command's JSON answer; failures via `apiFailure`.
 */
async function polecenieApi(ctx, polecenie, a, opcje) {
  switch (polecenie) {
    case 'zdarzenia': {
      const r = await zSesja(ctx, 'GET', `/zdarzenia${a.zapytanie}`);
      if (r.status === 200) {
        const lista = Array.isArray(r.json.zdarzenia) ? r.json.zdarzenia : [];
        return { stan: 'OK', zdarzenia: opcje.dane === true ? lista : lista.map(odchudz) };
      }
      if (r.status === 400 && r.json?.kod === 'ZLY_PRZEDZIAL') return { stan: 'ZLY_PRZEDZIAL' };
      if (r.status === 403) return { stan: 'BRAK_DOSTEPU' };
      return apiFailure(r);
    }
    case 'ocena-dostarczenia': {
      const q = new URLSearchParams({ repo: a.dostawa.repo, pr: String(a.dostawa.pr) });
      const r = await zSesja(ctx, 'GET', `/dostarczenia/ocena?${q}`);
      if (r.status === 200) return { stan: 'OK', ocena: r.json.ocena };
      if (r.status === 403) return { stan: 'BRAK_DOSTEPU' };
      return apiFailure(r);
    }
    case 'dostarczenie': {
      const r = await zSesja(ctx, 'POST', '/dostarczenia', { ...a.dostawa, zadanieId: opcje.zadanie, sha: opcje.sha });
      if (r.status === 200) return { stan: 'NASLUCH', ocena: r.json.ocena };
      if (r.status === 403 && r.json?.kod === 'INNY_PR') return apiFailure(r); // the task belongs to another PR: say so
      if (r.status === 403) return { stan: 'BRAK_DOSTEPU' };
      if (r.status === 404) return { stan: 'NIE_ZNALEZIONO' };
      return apiFailure(r);
    }
    case 'osoby': {
      const r = await zSesja(ctx, 'GET', '/osoby');
      if (r.status === 200) return { stan: 'OK', osoby: Array.isArray(r.json.osoby) ? r.json.osoby.map(osobaZApi) : [] };
      if (r.status === 403) return { stan: 'BRAK_DOSTEPU' };
      return apiFailure(r);
    }
    case 'zglos-cr': {
      const r = await zSesja(ctx, 'POST', '/recenzje', { ...a.dostawa, recenzenci: a.recenzenci });
      if (r.status === 200) return { stan: 'ZGLOSZONO', zadanie: r.json.zadanie };
      if (['ZLI_RECENZENCI', 'BRAK_PR', 'PR_ZAMKNIETY'].includes(r.json?.kod)) return { stan: r.json.kod };
      if (r.status === 403) return { stan: 'BRAK_DOSTEPU' };
      return apiFailure(r);
    }
  }
  return { stan: 'BLAD', kod: 'NIEZNANE_POLECENIE' };
}

/**
 * Runs the local subcommands of `autozapis` (no network, no login).
 *
 * Call: `localAutosave(kat, 'wlacz')`.
 * Output: `{stan: 'OK', wlaczony}` (`wlacz`, `wylacz`) or the status
 * with the last success and error (`stan`).
 * Throws: `Stan('ODMOWA')` for a symlinked settings file.
 */
function localAutosave(kat, sub) {
  if (sub === 'stan') return autosaveStatus(kat);
  return setAutosave(kat, sub === 'wlacz');
}

/**
 * Runs one CLI command.
 *
 * Call: `await wykonaj(process.argv.slice(2))`.
 * Expects: argv without node and the script; the environment; stdin
 * (text of `pakiet-zapisz`; `process.stdin` when not given).
 * Output: one JSON-able object with `stan`; never throws. Unknown or
 * removed commands (`biore`, `przekaz`, `stan`, ...) give
 * `{stan: 'BLAD', kod: 'NIEZNANE_POLECENIE'}`.
 */
export async function wykonaj(argv, env = process.env, stdin = undefined) {
  const { poz, opcje } = parsuj(argv);
  const polecenie = poz[0];
  const kat = katalog(env);
  try {
    if (polecenie === 'wyloguj') { zapomnijDostep(kat); return wyloguj(kat); }
    if (polecenie === 'konfiguruj') return konfiguruj(kat, opcje);
    if (!POLECENIA.includes(polecenie)) throw new Stan('BLAD', { kod: 'NIEZNANE_POLECENIE' });
    const a = argumenty(polecenie, poz, opcje);
    if (polecenie === 'autozapis' && poz[1] !== 'wyczysc') return localAutosave(kat, poz[1]);
    const tekst = polecenie === 'pakiet-zapisz' ? await readStdin(stdin ?? process.stdin) : undefined;

    const start = Date.now();
    const ctx = kontekst(env, opcje, AbortSignal.timeout(budzet(polecenie)));
    if (PRACA.includes(polecenie)) await wymagajDostepu(ctx, (await sesjaAktualna(ctx)).sesja);
    const deps = sessionDeps(ctx);

    switch (polecenie) {
      case 'zaloguj': return await zaloguj({ ...ctx, email: opcje.email });
      case 'kod': return await kod({ ...ctx, kod: opcje.kod });
      case 'skrzynka': return await inbox(deps);
      case 'podsumowanie': return await summary(deps, start + CZAS_PODSUMOWANIA);
      case 'zadanie': return await taskDetails(deps, a.id, env);
      case 'pakiet-zapisz': return await packageSave(deps, a.id, tekst);
      case 'pakiet-pokaz': return await packageShow(deps, a.id);
      case 'pakiet-usun': return await packageDelete(deps, a.id, opcje.autozapis === true);
      case 'autozapis': return await clearSnapshots(deps);
      default: return await polecenieApi(ctx, polecenie, a, opcje);
    }
  } catch (e) {
    if (e instanceof Stan) return { stan: e.stan, ...e.dane };
    return { stan: 'BLAD', kod: 'NIEOCZEKIWANY' };
  }
}
