// Wywołania API CogniFly i polecenia CLI. Zadania czyta wprost z CDC
// (`./work.mjs`); bundlowane esbuildem do `cli/dist/cognifly.mjs`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Stan, katalog, czytaj, zapisz, usun, punktCognito, cognito, odswiez, zaloguj, kod, wyloguj } from './sesja.mjs';
import { firmaPolecenia, wymagajDostepu, zapomnijDostep } from './dostep.mjs';
import { autosaveStatus, clearSnapshots, setAutosave } from './autosave.mjs';
import { inbox, packageDelete, packageSave, packageShow, readStdin, summary, taskDetails } from './work.mjs';
import { nauka, naukaArgs, proposalsFrom } from './nauka.mjs';
import { companyFolder } from './heartwood.mjs';

export const ID_ZADANIA = /^zad_([0-9a-f]{12}|[0-9a-f]{24})$/;
const DOMYSLNA_KONF = fileURLToPath(new URL('../../konfiguracja.json', import.meta.url));

// Kolejność: zmienne środowiskowe > konfiguracja wtyczki > <katalog>/konfiguracja.json (~/.cognifly) > domyślne.
// Plik w katalogu użytkownika podlega tym samym zasadom (lstat, odmowa dla symlinków) co pozostałe pliki sesji.
export function wczytajKonfiguracje(env = process.env) {
  let k = {};
  try { k = JSON.parse(readFileSync(env.COGNIFLY_KONFIGURACJA || DOMYSLNA_KONF, 'utf8')); } catch {}
  const pole = (v) => (typeof v === 'string' ? v.trim() : '');
  const wtyczki = { region: pole(k.region), klientCognito: pole(k.klientCognito), firmaDomyslna: pole(k.firmaDomyslna), adresTozsamosci: pole(k.adresTozsamosci), cdcHost: pole(k.cdcHost) };
  const zEnv = { region: pole(env.COGNIFLY_REGION), klientCognito: pole(env.COGNIFLY_KLIENT), firmaDomyslna: pole(env.COGNIFLY_FIRMA), adresTozsamosci: pole(env.COGNIFLY_ADRES_TOZSAMOSCI), cdcHost: pole(env.COGNIFLY_ADRES_CDC) };
  let u = {};
  if (Object.keys(wtyczki).some((n) => !zEnv[n] && !wtyczki[n])) {
    const z = czytaj(katalog(env), 'konfiguracja.json');
    if (z && typeof z === 'object') u = z;
  }
  return {
    region: pole(env.COGNIFLY_REGION) || wtyczki.region || pole(u.region) || 'eu-central-1',
    klientCognito: pole(env.COGNIFLY_KLIENT) || wtyczki.klientCognito || pole(u.klientCognito),
    firmaDomyslna: pole(env.COGNIFLY_FIRMA) || wtyczki.firmaDomyslna || pole(u.firmaDomyslna),
    adresTozsamosci: zEnv.adresTozsamosci || wtyczki.adresTozsamosci || pole(u.adresTozsamosci),
    cdcHost: (zEnv.cdcHost || wtyczki.cdcHost || pole(u.cdcHost)).toLowerCase(),
  };
}

/** Platforma Identity address: https only (a bearer token is sent there). */
const ADRES_TOZSAMOSCI = /^https:\/\/[^\s]+$/;

/** CDC host as `URL.host` gives it: name or IPv4 and an optional port. */
const HOST_CDC = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/**
 * Saves the user's configuration to `<katalog>/konfiguracja.json`.
 *
 * Call: `konfiguruj(kat, opcje)` for `cognifly konfiguruj`.
 * Expects: `--adres-tozsamosci` (Platforma Identity, https only),
 * `--klient`, optional `--region`, `--firma` and `--adres-cdc` (the one CDC
 * host the person's token may be sent to, e.g. `cdc.example.com`;
 * stored lower-case as `cdcHost`).
 * Output: `{stan: 'KONFIGURACJA_ZAPISANA'}`.
 * Throws: `Stan('BLAD', {kod: 'ZLE_PARAMETRY_KONFIGURACJI'})`.
 */
function konfiguruj(kat, opcje) {
  const tozsamosc = opcje['adres-tozsamosci'], klient = opcje.klient, region = opcje.region ?? 'eu-central-1', firma = opcje.firma ?? '';
  const cdc = typeof opcje['adres-cdc'] === 'string' ? opcje['adres-cdc'].trim().toLowerCase() : opcje['adres-cdc'] ?? '';
  if (typeof cdc !== 'string' || (cdc !== '' && !HOST_CDC.test(cdc))) throw new Stan('BLAD', { kod: 'ZLE_PARAMETRY_KONFIGURACJI' });
  if (typeof tozsamosc !== 'string' || !ADRES_TOZSAMOSCI.test(tozsamosc) || typeof klient !== 'string' || !/^[A-Za-z0-9]{1,128}$/.test(klient)
    || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region) || !/^[a-z0-9-]{0,40}$/.test(firma)) {
    throw new Stan('BLAD', { kod: 'ZLE_PARAMETRY_KONFIGURACJI' });
  }
  zapisz(kat, 'konfiguracja.json', {
    adresTozsamosci: tozsamosc.replace(/\/+$/, ''), region, klientCognito: klient, firmaDomyslna: firma,
    ...(cdc ? { cdcHost: cdc } : {}),
  });
  return { stan: 'KONFIGURACJA_ZAPISANA' };
}

const FLAGI = ['autozapis']; // opcje bez wartości

/** Options of the learning command without a value: `--firma` marks a company skill there (its company is the folder's). */
const FLAGI_NAUKI = [...FLAGI, 'firma', 'zostaw-notatke'];

export function parsuj(argv) {
  const poz = [], opcje = {};
  const flagi = argv[0] === 'nauka' ? FLAGI_NAUKI : FLAGI;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const n = argv[i].slice(2);
      if (flagi.includes(n)) opcje[n] = true; else { opcje[n] = argv[i + 1]; i++; }
    } else poz.push(argv[i]);
  }
  return { poz, opcje };
}

async function wywolaj(url, metoda, sesja, body, signal) {
  const naglowki = { Authorization: `Bearer ${sesja.accessToken}` };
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
 * Calls Platforma Identity with the stored session.
 *
 * Call: `await zSesja(ctx, 'GET', '/me')`.
 * Expects: a context from `kontekst()`; a path starting with `/`.
 * Output: `{status, json}`; the token is refreshed when it is close
 * to expiry or on a 401 (at most once).
 * Throws: `Stan('WYMAGA_LOGOWANIA')`, `Stan('BLAD_SIECI')`,
 * `Stan('BRAK_DOSTEPU_FIRMY', {powod, komunikat})`, ...
 */
export async function zSesja(ctx, metoda, sciezka, body) {
  let { sesja, odswiezono } = await sesjaAktualna(ctx);
  const url = ctx.konf.adresTozsamosci.replace(/\/+$/, '') + sciezka;
  const wyslij = (s) => wywolaj(url, metoda, s, body, ctx.signal);
  let r = await wyslij(sesja);
  if (r.status === 401) {
    if (odswiezono) throw new Stan('WYMAGA_LOGOWANIA');
    sesja = await odswiez({ ...daneOdswiezenia(ctx), sesja });
    odswiezono = true;
    r = await wyslij(sesja);
    if (r.status === 401) throw new Stan('WYMAGA_LOGOWANIA');
  }
  return r;
}

/**
 * Builds the call context from the configuration.
 *
 * Call: `kontekst(env, opcje, AbortSignal.timeout(10_000))`.
 * Expects: the environment, parsed options and an abort signal.
 * Output: `{kat, konf, endpoint, signal, opcje}` for `zSesja`.
 * Throws: `Stan('BRAK_KONFIGURACJI')` without Identity address or client.
 */
export function kontekst(env, opcje, signal) {
  const konf = wczytajKonfiguracje(env);
  if (!konf.adresTozsamosci || !konf.klientCognito) throw new Stan('BRAK_KONFIGURACJI');
  return { kat: katalog(env), konf, endpoint: punktCognito(konf, env), signal, opcje };
}


/**
 * Session operations a CDC call needs, bound to one context.
 *
 * Call: `sessionDeps(ctx)` for `openCdc` and the work commands.
 * Expects: a context from `kontekst()`; `ctx.fetchFn` (tests) is
 * passed to the CDC client.
 * Output: `{kat, company, cdcHost, api(metoda, sciezka, body),
 * session(), refresh(sesja), fetchFn?}`.
 */
export function sessionDeps(ctx) {
  return {
    kat: ctx.kat,
    company: firmaPolecenia(ctx),
    cdcHost: ctx.konf.cdcHost,
    api: (metoda, sciezka, body) => zSesja(ctx, metoda, sciezka, body),
    session: () => sesjaAktualna(ctx),
    refresh: (sesja) => odswiez({ ...daneOdswiezenia(ctx), sesja }),
    ...(ctx.fetchFn ? { fetchFn: ctx.fetchFn } : {}),
  };
}

/** Commands of the CLI (the v1 task changes are gone: CDC and the gateway do them). */
const POLECENIA = ['zaloguj', 'kod', 'skrzynka', 'zadanie', 'podsumowanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis', 'nauka'];

/** Work commands: they run only with an active access (Identity). */
const PRACA = ['skrzynka', 'zadanie', 'podsumowanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis', 'nauka'];

/** Subcommands of `autozapis`; only `wyczysc` goes to CDC, the rest is local. */
const AUTOSAVE = ['wlacz', 'wylacz', 'stan', 'wyczysc'];

/** Commands taking a task id as the second word. */
const Z_ZADANIEM = ['zadanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun'];

/** Commands that call CDC (it may need ~15 s to wake up; limit 25 s). */
const CDC = ['skrzynka', 'zadanie', 'pakiet-zapisz', 'pakiet-pokaz', 'pakiet-usun', 'autozapis'];

/** Time budget of `podsumowanie` (the hook gives it 1,5 s in total). */
const CZAS_PODSUMOWANIA = 1200;

/**
 * Time budget of `nauka zasady`, Heartwood answer included (its own hook
 * gives it 5,5 s), and of that answer. A cold CDC Lambda needs ~2 s for its
 * first answer (start plus the first database query), so 2 s was too short.
 */
const CZAS_ZASAD = 5000;
const CZAS_FOLDERU_ZASAD = 1000;

/** Time for the Heartwood answer of the other `nauka` commands (it takes ~0,3 s, longer under load). */
const CZAS_FOLDERU = 10_000;

/**
 * Time budget of a command.
 *
 * Call: `budzet('zadanie')`.
 * Output: ms — the summary's short budget, 40 s for CDC commands
 * (API calls before and after a slow CDC), else 10 s.
 */
function budzet(polecenie, sub) {
  if (polecenie === 'podsumowanie') return CZAS_PODSUMOWANIA;
  if (polecenie === 'nauka') return sub === 'zasady' ? CZAS_ZASAD : 120_000;
  return CDC.includes(polecenie) ? 40_000 : 10_000;
}

/**
 * Validates the local arguments of a command, before any I/O.
 *
 * Call: `const a = argumenty(polecenie, poz, opcje)`.
 * Expects: the parsed command line.
 * Output: `{id}` for the commands taking a task id.
 * Throws: `Stan('NIE_ZNALEZIONO')` (bad task id), `Stan('ZLE_PARAMETRY')`.
 */
function argumenty(polecenie, poz, opcje) {
  const a = {};
  if (Z_ZADANIEM.includes(polecenie)) {
    a.id = poz[1];
    if (!ID_ZADANIA.test(a.id ?? '')) throw new Stan('NIE_ZNALEZIONO');
  }
  if (polecenie === 'autozapis' && !AUTOSAVE.includes(poz[1])) throw new Stan('ZLE_PARAMETRY');
  if (polecenie === 'nauka') return naukaArgs(poz, opcje);
  return a;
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
 * Ends the stored session at Cognito (RevokeToken) before `wyloguj` removes
 * the files; best effort: offline, no configuration or an already invalid
 * token must not keep the person logged in here (3 s limit).
 *
 * Call: `await uniewaznijSesje(kat, env)`.
 * Output: none; every failure is swallowed.
 */
async function uniewaznijSesje(kat, env) {
  try {
    const sesja = czytaj(kat, 'sesja.json');
    const konf = wczytajKonfiguracje(env);
    if (typeof sesja?.refreshToken !== 'string' || !konf.klientCognito) return;
    await cognito(punktCognito(konf, env), 'RevokeToken', { Token: sesja.refreshToken, ClientId: konf.klientCognito }, AbortSignal.timeout(3000));
  } catch { /* the local logout goes on */ }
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
    if (polecenie === 'wyloguj') { await uniewaznijSesje(kat, env); zapomnijDostep(kat); return wyloguj(kat); }
    if (polecenie === 'konfiguruj') return konfiguruj(kat, opcje);
    if (!POLECENIA.includes(polecenie)) throw new Stan('BLAD', { kod: 'NIEZNANE_POLECENIE' });
    const a = argumenty(polecenie, poz, opcje);
    if (polecenie === 'autozapis' && poz[1] !== 'wyczysc') return localAutosave(kat, poz[1]);
    const czytajStdin = polecenie === 'pakiet-zapisz' || (polecenie === 'nauka' && a.sub === 'zaproponuj');
    const tekst = czytajStdin ? await readStdin(stdin ?? process.stdin) : undefined;
    if (polecenie === 'nauka' && a.sub === 'zaproponuj') a.bodies = proposalsFrom(tekst, env); // before any I/O

    const start = Date.now();
    // Learning works only for the company of the session folder, as the Heartwood client names it.
    const folder = polecenie === 'nauka' ? await companyFolder(process.cwd(), env, a.sub === 'zasady' ? CZAS_FOLDERU_ZASAD : CZAS_FOLDERU) : null;
    const ctx = kontekst(env, folder ? { ...opcje, firma: folder.org } : opcje, AbortSignal.timeout(Math.max(1, start + budzet(polecenie, a.sub) - Date.now())));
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
      case 'nauka': return await nauka(deps, a, {
        folder, env, timeoutMs: a.sub === 'zasady' ? Math.max(1, start + CZAS_ZASAD - Date.now()) : undefined,
      });
      default: return { stan: 'BLAD', kod: 'NIEZNANE_POLECENIE' };
    }
  } catch (e) {
    if (e instanceof Stan) return { stan: e.stan, ...e.dane };
    return { stan: 'BLAD', kod: 'NIEOCZEKIWANY' };
  }
}
