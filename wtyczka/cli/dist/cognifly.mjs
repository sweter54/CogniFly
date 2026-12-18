#!/usr/bin/env node
// Generated from cli/cognifly.mjs by `npm run build -w wtyczka`. Do not edit.

// cli/lib/api.mjs
import { readFileSync as readFileSync4 } from "node:fs";
import { fileURLToPath } from "node:url";

// cli/lib/sesja.mjs
import { lstatSync, mkdirSync, chmodSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, closeSync, constants } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
var Stan = class extends Error {
  constructor(stan, dane = {}) {
    super(stan);
    this.stan = stan;
    this.dane = dane;
  }
};
var katalog = (env = process.env) => env.COGNIFLY_KATALOG || join(homedir(), ".cognifly");
function przygotujKatalog(kat) {
  let st = null;
  try {
    st = lstatSync(kat);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new Stan("ODMOWA");
  if (!st) mkdirSync(kat, { recursive: true, mode: 448 });
  chmodSync(kat, 448);
}
function sprawdz(plik) {
  try {
    const st = lstatSync(plik);
    if (st.isSymbolicLink() || !st.isFile()) throw new Stan("ODMOWA");
    return true;
  } catch (e) {
    if (e instanceof Stan) throw e;
    if (e.code === "ENOENT") return false;
    throw e;
  }
}
function czytaj(kat, nazwa) {
  const plik = join(kat, nazwa);
  if (!sprawdz(plik)) return null;
  try {
    return JSON.parse(readFileSync(plik, "utf8"));
  } catch {
    return null;
  }
}
function zapisz(kat, nazwa, obj) {
  przygotujKatalog(kat);
  const plik = join(kat, nazwa);
  sprawdz(plik);
  const tmp = join(kat, `.${nazwa}.${randomBytes(6).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 384);
  try {
    writeFileSync(fd, JSON.stringify(obj));
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, 384);
  renameSync(tmp, plik);
}
function usun(kat, nazwa) {
  const plik = join(kat, nazwa);
  if (sprawdz(plik)) unlinkSync(plik);
}
function punktCognito(konf, env = process.env) {
  return env.COGNIFLY_COGNITO_ENDPOINT || `https://cognito-idp.${konf.region}.amazonaws.com/`;
}
async function cognito(endpoint, operacja, body, signal) {
  let r;
  try {
    r = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": `AWSCognitoIdentityProviderService.${operacja}` },
      body: JSON.stringify(body),
      signal
    });
  } catch {
    throw new Stan("BLAD_SIECI");
  }
  let json = {};
  try {
    json = await r.json();
  } catch {
    if (r.ok) throw new Stan(signal?.aborted ? "BLAD_SIECI" : "BLAD", signal?.aborted ? {} : { kod: "ZLA_ODPOWIEDZ" });
  }
  if (!r.ok) {
    const typ = String(json.__type ?? "").split("#").pop();
    return { blad: typ || `HTTP_${r.status}` };
  }
  return { ok: json };
}
var TRZY_MIN = 3 * 6e4;
async function zaloguj({ kat, konf, endpoint, email, signal }) {
  if (!email) throw new Stan("BLAD", { kod: "BRAK_EMAIL" });
  const r = await cognito(endpoint, "InitiateAuth", {
    AuthFlow: "USER_AUTH",
    ClientId: konf.klientCognito,
    AuthParameters: { USERNAME: email, PREFERRED_CHALLENGE: "EMAIL_OTP" }
  }, signal);
  if (r.blad) throw new Stan("BLAD", { kod: r.blad });
  if (r.ok.ChallengeName !== "EMAIL_OTP" || !r.ok.Session) throw new Stan("BLAD", { kod: "NIEOCZEKIWANE_WYZWANIE" });
  zapisz(kat, "oczekujace.json", { email, session: r.ok.Session, wygasa: Date.now() + TRZY_MIN });
  return { stan: "KOD_WYSLANY" };
}
function sesjaZWyniku(w, stara, klient) {
  return {
    klient,
    accessToken: w.AccessToken,
    idToken: w.IdToken ?? stara?.idToken,
    refreshToken: w.RefreshToken ?? stara?.refreshToken,
    wygasa: Date.now() + (Number(w.ExpiresIn) || 3600) * 1e3
  };
}
async function kod({ kat, konf, endpoint, kod: k, signal }) {
  const p = czytaj(kat, "oczekujace.json");
  if (!p || !p.session || !(p.wygasa > Date.now())) {
    usun(kat, "oczekujace.json");
    throw new Stan("WYMAGA_LOGOWANIA");
  }
  if (!k) throw new Stan("ZLY_KOD");
  const r = await cognito(endpoint, "RespondToAuthChallenge", {
    ChallengeName: "EMAIL_OTP",
    ClientId: konf.klientCognito,
    Session: p.session,
    ChallengeResponses: { USERNAME: p.email, EMAIL_OTP_CODE: String(k) }
  }, signal);
  if (r.blad) {
    if (r.blad === "CodeMismatchException" || r.blad === "ExpiredCodeException") throw new Stan("ZLY_KOD");
    usun(kat, "oczekujace.json");
    if (r.blad === "NotAuthorizedException") throw new Stan("WYMAGA_LOGOWANIA");
    throw new Stan("BLAD", { kod: r.blad });
  }
  if (!r.ok.AuthenticationResult?.AccessToken) throw new Stan("ZLY_KOD");
  zapisz(kat, "sesja.json", sesjaZWyniku(r.ok.AuthenticationResult, void 0, konf.klientCognito));
  usun(kat, "oczekujace.json");
  return { stan: "ZALOGOWANO", osoba: p.email, firmy: konf.firmaDomyslna ? [konf.firmaDomyslna] : [] };
}
async function odswiez({ kat, konf, endpoint, sesja, signal }) {
  const r = await cognito(endpoint, "InitiateAuth", {
    AuthFlow: "REFRESH_TOKEN_AUTH",
    ClientId: konf.klientCognito,
    AuthParameters: { REFRESH_TOKEN: sesja.refreshToken }
  }, signal);
  if (r.blad) {
    if (r.blad === "NotAuthorizedException" || r.blad === "UserNotFoundException") {
      usun(kat, "sesja.json");
      throw new Stan("WYMAGA_LOGOWANIA");
    }
    throw new Stan("BLAD", { kod: r.blad });
  }
  if (!r.ok.AuthenticationResult?.AccessToken) throw new Stan("BLAD", { kod: "ZLA_ODPOWIEDZ" });
  const nowa = sesjaZWyniku(r.ok.AuthenticationResult, sesja, konf.klientCognito);
  zapisz(kat, "sesja.json", nowa);
  return nowa;
}
function wyloguj(kat) {
  usun(kat, "sesja.json");
  usun(kat, "oczekujace.json");
  return { stan: "WYLOGOWANO" };
}

// cli/lib/dostep.mjs
var PLIK = "dostep.json";
var WAZNOSC_MS = 3e5;
var POWODY_WYLOGOWANIA = ["TOKEN_REVOKED", "ACCOUNT_DISABLED", "NOT_MEMBER"];
var WZOR_POWODU = /^[A-Z][A-Z0-9_]{0,63}$/;
var PREFIKS = "Brak dost\u0119pu do CogniFly: ";
var TEKSTY = {
  TOKEN_REVOKED: "sesja wygas\u0142a lub zosta\u0142a uniewa\u017Cniona \u2014 zaloguj si\u0119 ponownie.",
  ACCOUNT_DISABLED: "konto jest wy\u0142\u0105czone.",
  NOT_MEMBER: "nie nale\u017Cysz ju\u017C do firmy.",
  ORG_SUSPENDED: "firma jest zawieszona.",
  NO_LICENCE: "firma nie ma licencji na CogniFly.",
  LICENCE_EXPIRED: "licencja firmy na CogniFly wygas\u0142a.",
  ORG_REQUIRED: "nale\u017Cysz do kilku firm \u2014 wybierz firm\u0119 (`--firma`) w konfiguracji wtyczki.",
  MACHINE_REVOKED: "dost\u0119p tego urz\u0105dzenia zosta\u0142 cofni\u0119ty."
};
function firmaPolecenia(ctx) {
  return ctx.opcje?.firma || ctx.konf?.firmaDomyslna || "";
}
function komunikatDostepu(powod) {
  return PREFIKS + (Object.hasOwn(TEKSTY, powod) ? TEKSTY[powod] : `odmowa dost\u0119pu (${powod}).`);
}
function subZTokenu(token) {
  try {
    const sub = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8")).sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}
var BUDZET_TOZSAMOSCI_MS = 500;
function zPamieci(kat, sub, firma) {
  const z = czytaj(kat, PLIK);
  const wiek = Date.now() - Number(z?.czas);
  if (!sub || z?.sub !== sub || z.firma !== firma) return null;
  if (typeof z.aktywny !== "boolean" || !(wiek >= 0 && wiek < WAZNOSC_MS)) return null;
  if (z.aktywny) return { aktywny: true };
  return { aktywny: false, powod: WZOR_POWODU.test(z.powod ?? "") ? z.powod : "UNKNOWN" };
}
function zapomnijDostep(kat) {
  usun(kat, PLIK);
}
function adresDostepu(adres, firma) {
  const q = new URLSearchParams({ product: "cognifly" });
  if (firma) q.set("org", firma);
  return `${adres}/access?${q}`;
}
async function sprawdzDostep({ kat, konf, sesja, firma = "", signal }) {
  const adres = String(konf?.adresTozsamosci ?? "").replace(/\/+$/, "");
  if (!adres) return { aktywny: true };
  const sub = subZTokenu(sesja.accessToken);
  const pamiec = zPamieci(kat, sub, firma);
  if (pamiec) return pamiec;
  let json;
  try {
    const r = await fetch(adresDostepu(adres, firma), { headers: { Authorization: `Bearer ${sesja.accessToken}` }, signal });
    if (r.status !== 200) return { aktywny: true };
    json = await r.json();
  } catch {
    return { aktywny: true };
  }
  if (typeof json?.active !== "boolean") return { aktywny: true };
  const wynik = json.active ? { aktywny: true } : { aktywny: false, powod: WZOR_POWODU.test(json.reason ?? "") ? json.reason : "UNKNOWN" };
  if (sub) zapisz(kat, PLIK, { sub, firma, ...wynik, czas: Date.now() });
  return wynik;
}
function odmowaDostepu(kat, powod) {
  if (POWODY_WYLOGOWANIA.includes(powod)) {
    usun(kat, "sesja.json");
    zapomnijDostep(kat);
  }
  return new Stan("BRAK_DOSTEPU_FIRMY", { powod, komunikat: komunikatDostepu(powod) });
}
async function wymagajDostepu(ctx, sesja) {
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(BUDZET_TOZSAMOSCI_MS)]);
  const d = await sprawdzDostep({ kat: ctx.kat, konf: ctx.konf, sesja, firma: firmaPolecenia(ctx), signal });
  if (!d.aktywny) throw odmowaDostepu(ctx.kat, d.powod);
}

// cli/lib/autosave.mjs
import { closeSync as closeSync3, fstatSync, lstatSync as lstatSync2, openSync as openSync3, readdirSync, readSync } from "node:fs";
import { join as join3 } from "node:path";

// ../wspolne/src/api.ts
var TASK_STATES = ["wolne", "w_trakcie", "do_akceptacji", "zrobione", "anulowane"];
var THREAD_PATTERN = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ../wspolne/src/odpowiedzi.ts
var ERROR_CODES = [
  "ZAJETE",
  "ZLY_STAN",
  "NIE_KANDYDAT",
  "TYLKO_OSOBA",
  "BRAK_UPRAWNIEN",
  "WYMAGA_POWODU",
  "ZLY_AKCEPTUJACY",
  "ZLY_ADRESAT",
  "NIEAKTUALNE",
  "WYMAGA_ZGODY",
  "BRAK_DOSTEPU_FIRMY",
  "NIE_ZNALEZIONO",
  "PRZERWA",
  "WYMAGA_AKTUALIZACJI",
  "CDC_NIEDOSTEPNE",
  "CDC_NIEZGODNE",
  "ZA_DUZO",
  "ZA_DLUGI",
  "BRAK_MAGAZYNU"
];
var TEXTS = {
  ZAJETE: (r) => r.wlasciciel ? `${r.wlasciciel} ju\u017C to wzi\u0119\u0142a/wzi\u0105\u0142.` : "Zadanie jest ju\u017C zaj\u0119te.",
  ZLY_STAN: (r, cel) => {
    const head = r.stan ? `Zadanie jest teraz \xAB${r.stan}\xBB` : "Zadanie jest w innym stanie";
    if (cel) return r.stan ? `${head}, z tego stanu nie przejdzie do \xAB${cel}\xBB.` : `${head}, nie przejdzie do \xAB${cel}\xBB.`;
    return `${head}. Ta zmiana nie jest teraz mo\u017Cliwa.`;
  },
  NIE_KANDYDAT: () => "To zadanie jest przypisane do innych os\xF3b.",
  TYLKO_OSOBA: () => "Maszyna mo\u017Ce tylko wzi\u0105\u0107 zadanie, pracowa\u0107 i odda\u0107 do akceptacji.",
  BRAK_UPRAWNIEN: (r) => r.wymagana_rola ? `Tego mo\u017Ce dokona\u0107: ${r.wymagana_rola}.` : "Nie masz uprawnie\u0144 do tej zmiany.",
  WYMAGA_POWODU: () => "Podaj pow\xF3d.",
  ZLY_AKCEPTUJACY: () => "Akceptowa\u0107 mo\u017Ce admin, prowadz\u0105cy przestrzeni albo zlecaj\u0105cy (nie w\u0142a\u015Bciciel). Wska\u017C, kto ma zaakceptowa\u0107.",
  ZLY_ADRESAT: () => "Przekaza\u0107 mo\u017Cna tylko osobie.",
  NIEAKTUALNE: () => "Kto\u015B to zmieni\u0142; od\u015Bwie\u017C.",
  WYMAGA_ZGODY: () => "Najpierw poka\u017C, co ma si\u0119 sta\u0107; po zgodzie osoby powt\xF3rz polecenie ze zgod\u0105.",
  BRAK_DOSTEPU_FIRMY: () => "Nie masz dost\u0119pu do tej firmy w CDC.",
  NIE_ZNALEZIONO: () => "Nie znaleziono tego zadania (mog\u0142o znikn\u0105\u0107 albo go nie widzisz).",
  PRZERWA: () => "Trwa przenoszenie zada\u0144 do CDC (przerwa w dzia\u0142aniu). Spr\xF3buj za kilkana\u015Bcie minut.",
  WYMAGA_AKTUALIZACJI: () => "Ta wersja CogniFly jest za stara. Zaktualizuj aplikacj\u0119 lub wtyczk\u0119.",
  CDC_NIEDOSTEPNE: () => "CDC nie odpowiada (mo\u017Ce si\u0119 dopiero budzi\u0107). Spr\xF3buj ponownie za chwil\u0119.",
  CDC_NIEZGODNE: () => "Serwer CDC jeszcze nie na v2.",
  ZA_DUZO: () => "Masz zapisanych za du\u017Co kontekst\xF3w. Usu\u0144 kt\xF3ry\u015B i spr\xF3buj ponownie.",
  ZA_DLUGI: () => "Tekst jest za d\u0142ugi.",
  BRAK_MAGAZYNU: () => "Serwer CDC nie ma jeszcze magazynu kontekstu pracy.",
  BLAD: (r) => r.status ? `Co\u015B posz\u0142o nie tak (b\u0142\u0105d serwera ${r.status}).` : "Co\u015B posz\u0142o nie tak. Spr\xF3buj ponownie."
};
function komunikat(r, cel) {
  const text = Object.hasOwn(TEXTS, r.kod) ? TEXTS[r.kod] : TEXTS.BLAD;
  return text(r, cel);
}

// ../wspolne/src/cdc.ts
var CDC_TIMEOUT_MS = 25e3;
var CONTEXT_MAX_CHARS = 2e4;
var MACHINE_MAX_CHARS = 60;
var MAX_PAGES = 100;
var CdcError = class extends Error {
  status;
  code;
  powod;
  dane;
  /**
   * Call: `new CdcError(409, { code: 'CONFLICT', powod: 'ZAJETE', dane })`.
   * Expects: the HTTP status (0 when none) and the parsed body parts.
   */
  constructor(status, init = {}) {
    super(`CDC ${status}${init.powod ? ` ${init.powod}` : init.code ? ` ${init.code}` : ""}`);
    this.name = "CdcError";
    this.status = status;
    this.code = init.code;
    this.powod = init.powod;
    this.dane = init.dane ?? {};
  }
};
function local(powod, code) {
  return new CdcError(0, { powod, code });
}
function isObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function codePoints(text) {
  return text.length <= CONTEXT_MAX_CHARS ? text.length : Array.from(text).length;
}
function resolveBase(cdcUrl, allowedHost) {
  let url;
  try {
    url = new URL(cdcUrl);
  } catch {
    return void 0;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return void 0;
  if (url.host !== allowedHost.trim().toLowerCase()) return void 0;
  return url.origin + url.pathname.replace(/\/+$/, "");
}
function parseJson(text) {
  if (text === "") return { ok: true };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}
function failure(status, text) {
  const parsed = parseJson(text).value;
  if (!isObject(parsed)) return new CdcError(status);
  const { code, powod, ...dane } = parsed;
  return new CdcError(status, {
    code: typeof code === "string" ? code : void 0,
    powod: typeof powod === "string" ? powod : void 0,
    dane
  });
}
async function exchange(fetchFn, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { ...init, signal: controller.signal });
    return { status: response.status, text: await response.text() };
  } catch {
    throw local("CDC_NIEDOSTEPNE");
  } finally {
    clearTimeout(timer);
  }
}
function headersOf(token, call) {
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  if (call.body !== void 0) headers["Content-Type"] = "application/json";
  if (call.version !== void 0) headers["If-Match"] = `"${call.version}"`;
  return headers;
}
function assertKnownState(t) {
  if (!isObject(t) || !TASK_STATES.includes(t.state)) {
    throw local("CDC_NIEZGODNE");
  }
  return t;
}
function itemsOf(body) {
  if (isObject(body) && Array.isArray(body.items)) return body.items;
  throw local("CDC_NIEZGODNE");
}
function subsOf(body) {
  const list = Array.isArray(body) ? body : isObject(body) && Array.isArray(body.items) ? body.items : null;
  if (list === null) throw local("CDC_NIEZGODNE");
  const subs = list.map((x) => typeof x === "string" ? x : isObject(x) && typeof x.sub === "string" ? x.sub : "").filter((x) => x !== "");
  return [...new Set(subs)];
}
function listOf(body) {
  if (Array.isArray(body) && body.every(isObject)) return body;
  throw local("CDC_NIEZGODNE");
}
async function orMissing(run2, fallback) {
  try {
    return await run2();
  } catch (e) {
    if (e instanceof CdcError && (e.status === 404 || e.status === 501)) return fallback;
    throw e;
  }
}
function cdcClient(opts) {
  const base = resolveBase(opts.cdcUrl, opts.allowedHost);
  const fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  const timeoutMs = opts.timeoutMs ?? CDC_TIMEOUT_MS;
  const orgPath = `/orgs/${encodeURIComponent(opts.org)}`;
  const taskPath = (id) => `${orgPath}/tasks/${encodeURIComponent(id)}`;
  const ctxPath = (id, slot) => `${orgPath}/me/context/${encodeURIComponent(id)}/${slot}`;
  const wrpPath = (id) => `${orgPath}/work-rule-proposals/${encodeURIComponent(String(id))}`;
  const rulePath = (id) => `${orgPath}/work-rules/${encodeURIComponent(String(id))}`;
  const itemPath = (kind, id) => `${orgPath}/${kind === "agent" ? "agents" : "skills"}/${encodeURIComponent(id)}`;
  async function attempt(token, call) {
    const init = {
      method: call.method,
      headers: headersOf(token, call),
      body: call.body === void 0 ? void 0 : JSON.stringify(call.body),
      redirect: "manual"
    };
    return exchange(fetchFn, `${base}${call.path}`, init, timeoutMs);
  }
  async function send(call) {
    if (base === void 0) throw new CdcError(0, { code: "ADRES_CDC" });
    let out = await attempt(await opts.token(), call);
    if (out.status === 401) out = await attempt(await opts.token(), call);
    if (out.status < 200 || out.status > 299) throw failure(out.status, out.text);
    const parsed = parseJson(out.text);
    if (!parsed.ok) throw local("CDC_NIEZGODNE");
    return { status: out.status, body: parsed.value };
  }
  const taskCall = async (call) => assertKnownState((await send(call)).body);
  async function retag(call, tags) {
    try {
      return await send(call);
    } catch (e) {
      if (!(e instanceof CdcError) || tags[e.status] === void 0) throw e;
      throw new CdcError(e.status, { code: e.code, powod: tags[e.status], dane: e.dane });
    }
  }
  return {
    async mine() {
      const byId = /* @__PURE__ */ new Map();
      let cursor;
      const seen = /* @__PURE__ */ new Set();
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = cursor === void 0 ? "" : `&cursor=${encodeURIComponent(cursor)}`;
        const { body } = await send({ method: "GET", path: `${orgPath}/tasks?mine=1${query}` });
        for (const item of itemsOf(body)) {
          const t = assertKnownState(item);
          const prev = byId.get(t.id);
          if (prev === void 0 || t.version >= prev.version) byId.set(t.id, t);
        }
        const next = isObject(body) && typeof body.next === "string" ? body.next : void 0;
        if (next === void 0 || seen.has(next)) break;
        seen.add(next);
        cursor = next;
      }
      return [...byId.values()];
    },
    create: (body) => taskCall({ method: "POST", path: `${orgPath}/tasks`, body }),
    task: (id) => taskCall({ method: "GET", path: taskPath(id) }),
    take: (id, version) => taskCall({ method: "POST", path: `${taskPath(id)}/take`, version }),
    state: (id, body, version) => taskCall({ method: "POST", path: `${taskPath(id)}/state`, body, version }),
    release: (id, body, version) => taskCall({ method: "POST", path: `${taskPath(id)}/release`, body, version }),
    async patch(id, body, version) {
      if (typeof version !== "number") throw new TypeError("patch requires the task version (If-Match)");
      return taskCall({ method: "PATCH", path: taskPath(id), body, version });
    },
    async addResult(id, body) {
      const { body: out } = await send({ method: "POST", path: `${taskPath(id)}/results`, body });
      if (!isObject(out)) throw local("CDC_NIEZGODNE");
      return out;
    },
    async results(id) {
      return listOf((await send({ method: "GET", path: `${taskPath(id)}/results` })).body);
    },
    async acceptors(id) {
      const { body } = await send({ method: "GET", path: `${taskPath(id)}/acceptors` });
      return subsOf(body);
    },
    async spaceMembers(spaceId) {
      const { body } = await send({ method: "GET", path: `${orgPath}/spaces/${encodeURIComponent(spaceId)}/members` });
      return subsOf(body);
    },
    async events(id) {
      return listOf((await send({ method: "GET", path: `${taskPath(id)}/events` })).body);
    },
    async contextPut(taskId, slot, body) {
      if (codePoints(body.tekst) > CONTEXT_MAX_CHARS) throw local("ZA_DLUGI");
      const maszyna = Array.from(body.maszyna).slice(0, MACHINE_MAX_CHARS).join("");
      await retag(
        { method: "PUT", path: ctxPath(taskId, slot), body: { tekst: body.tekst, maszyna } },
        { 404: "BRAK_MAGAZYNU", 501: "BRAK_MAGAZYNU", 409: "ZA_DUZO" }
      );
    },
    contextGet: (taskId, slot) => orMissing(async () => {
      const { body } = await send({ method: "GET", path: ctxPath(taskId, slot) });
      if (!isObject(body) || typeof body.tekst !== "string") throw local("CDC_NIEZGODNE");
      return { tekst: body.tekst, zapisano: String(body.zapisano ?? ""), maszyna: String(body.maszyna ?? "") };
    }, null),
    contextDelete: (taskId, slot) => orMissing(async () => {
      await send({ method: "DELETE", path: ctxPath(taskId, slot) });
    }, void 0),
    contextList: () => orMissing(async () => {
      const { body } = await send({ method: "GET", path: `${orgPath}/me/context` });
      const items = itemsOf(body).filter(isObject).map((m) => ({
        zadanie: String(m.zadanie),
        slot: m.slot,
        zapisano: String(m.zapisano),
        maszyna: String(m.maszyna)
      }));
      return { items };
    }, { items: [] }),
    async agents() {
      const { body } = await send({ method: "GET", path: `${orgPath}/agents` });
      const list = Array.isArray(body) ? body : itemsOf(body);
      return list.filter(isObject).map(toAgent);
    },
    async skills() {
      const { body } = await send({ method: "GET", path: `${orgPath}/skills` });
      const list = Array.isArray(body) ? body : itemsOf(body);
      const out = [];
      for (const v of list) {
        if (!isObject(v)) continue;
        try {
          out.push(toAgent(v));
        } catch {
        }
      }
      return out;
    },
    async myRole() {
      const { body } = await send({ method: "GET", path: `${orgPath}/me` });
      return isObject(body) && typeof body.role === "string" ? body.role : null;
    },
    async meItems() {
      const { body } = await send({ method: "GET", path: `${orgPath}/me/items?all=1` });
      const out = [];
      for (const v of Array.isArray(body) ? body : itemsOf(body)) {
        const item = isObject(v) ? toMeItem(v) : null;
        if (item) out.push(item);
      }
      return out;
    },
    async setItemOff(kind, id, off) {
      await send({ method: off ? "PUT" : "DELETE", path: `${orgPath}/me/items/${kind}/${encodeURIComponent(id)}/off` });
    },
    async installFromCatalog(kind, catalogKey) {
      const { body } = await send({ method: "POST", path: `${orgPath}/${kind === "agent" ? "agents" : "skills"}/install`, body: { catalogKey } });
      return toInstalled(body);
    },
    async deleteItem(kind, id) {
      await send({ method: "DELETE", path: itemPath(kind, id) });
    },
    async upgradeAgent(id) {
      const { body } = await send({ method: "POST", path: `${orgPath}/agents/${encodeURIComponent(id)}/upgrade`, body: {} });
      return toInstalled(body);
    },
    async upgradeSkill(id, version) {
      const { body } = await send({
        method: "POST",
        path: `${orgPath}/skills/${encodeURIComponent(id)}/upgrade`,
        body: version === void 0 ? {} : { version }
      });
      return toInstalled(body);
    },
    async setAgentStatus(id, status, version) {
      const { body } = await send({ method: "PATCH", path: `${orgPath}/agents/${encodeURIComponent(id)}`, body: { status }, version });
      if (!isObject(body)) throw local("CDC_NIEZGODNE");
      return toAgent(body);
    },
    async proposeWorkRule(input) {
      return proposalOf((await send({ method: "POST", path: `${orgPath}/work-rule-proposals`, body: input })).body);
    },
    async writeFirmRule(input) {
      const body = {
        level: "firma",
        source: "admin",
        text: input.text,
        ...input.replaces !== void 0 ? { replaces: input.replaces } : {},
        ...input.sessionId ? { sessionId: input.sessionId } : {}
      };
      const answer = (await send({ method: "POST", path: `${orgPath}/work-rule-proposals`, body })).body;
      if (!isObject(answer) || !isObject(answer.proposal)) return { proposal: proposalOf(answer) };
      const rule = isObject(answer.rule) ? toWorkRule(answer.rule) : null;
      return { proposal: proposalOf(answer.proposal), ...rule ? { rule } : {} };
    },
    async acceptWorkRuleProposal(id, releaseN) {
      const { body } = await send({ method: "POST", path: `${wrpPath(id)}/accept`, body: releaseN === void 0 ? {} : { releaseN } });
      if (!isObject(body)) throw local("CDC_NIEZGODNE");
      const rule = isObject(body.rule) ? toWorkRule(body.rule) : null;
      return { proposal: proposalOf(body.proposal), ...rule ? { rule } : {} };
    },
    async rejectWorkRuleProposal(id) {
      return proposalOf((await send({ method: "POST", path: `${wrpPath(id)}/reject`, body: {} })).body);
    },
    async deleteWorkRule(id) {
      await send({ method: "DELETE", path: rulePath(id) });
    },
    async pinWorkRule(id, n) {
      const { body } = await send({ method: "POST", path: `${rulePath(id)}/pin`, body: { n } });
      const rule = isObject(body) ? toWorkRule(body) : null;
      if (!rule) throw local("CDC_NIEZGODNE");
      return rule;
    },
    async itemReleases(kind, id) {
      const { body } = await send({ method: "GET", path: `${itemPath(kind, id)}/releases` });
      if (!Array.isArray(body)) throw local("CDC_NIEZGODNE");
      return body.filter((r) => isObject(r) && typeof r.n === "number").map((r) => ({
        n: r.n,
        pinned: r.pinned === true,
        ...typeof r.note === "string" ? { note: r.note } : {}
      }));
    },
    async pinItemRelease(kind, id, n) {
      await send({ method: "POST", path: `${itemPath(kind, id)}/pin`, body: { n } });
    },
    async previewSource(target) {
      const { body } = await send({ method: "POST", path: `${orgPath}/releases/preview`, body: target });
      return toPreview(body);
    },
    async releaseSource(target, files, note) {
      const { body } = await send({ method: "POST", path: `${orgPath}/releases`, body: { ...target, files, ...note ? { note } : {} } });
      const n = isObject(body) && isObject(body.release) ? body.release.n : void 0;
      if (typeof n !== "number") throw local("CDC_NIEZGODNE");
      return { n };
    },
    async notifications() {
      const { body } = await send({ method: "GET", path: `${orgPath}/notifications?unread=1` });
      const items = itemsOf(body);
      const unread = isObject(body) && typeof body.unread === "number" ? body.unread : items.length;
      return { items, unread };
    },
    async markRead(ids) {
      const { body } = await send({ method: "POST", path: `${orgPath}/notifications/read`, body: { ids } });
      return isObject(body) && typeof body.marked === "number" ? body.marked : 0;
    },
    async meWorkRules() {
      const { body } = await send({ method: "GET", path: `${orgPath}/me/work-rules` });
      if (!isObject(body) || !Array.isArray(body.firma) || !Array.isArray(body.osoba)) throw local("CDC_NIEZGODNE");
      const rules = (list, scope) => list.map((v) => isObject(v) ? toWorkRule(v) : null).filter((r) => r !== null && r.scope === scope);
      return { firma: rules(body.firma, "firma"), osoba: rules(body.osoba, "osoba"), limits: toLimits(body.limits) };
    },
    async workRuleProposals(status) {
      const { body } = await send({ method: "GET", path: `${orgPath}/work-rule-proposals${status ? `?status=${status}` : ""}` });
      const list = Array.isArray(body) ? body : itemsOf(body);
      return list.map((v) => isObject(v) ? toProposal(v) : null).filter((p) => p !== null);
    }
  };
}
function toAgent(v) {
  const { id, handle, title, scope, source, status, version, pinnedRelease, canEdit, canRelease, reason, catalogKey, catalogVersion } = v;
  if (typeof id !== "string" || typeof handle !== "string" || typeof version !== "number") throw local("CDC_NIEZGODNE");
  if (scope !== "firma" && scope !== "osoba") throw local("CDC_NIEZGODNE");
  if (status !== "aktywny" && status !== "wylaczony") throw local("CDC_NIEZGODNE");
  return {
    id,
    handle,
    scope,
    status,
    version,
    title: typeof title === "string" ? title : handle,
    source: source === "katalog" || source === "heartwood" ? source : "wlasny",
    ...typeof pinnedRelease === "number" ? { pinnedRelease } : {},
    ...typeof canEdit === "boolean" ? { canEdit } : {},
    ...typeof canRelease === "boolean" ? { canRelease } : {},
    ...typeof reason === "string" ? { reason } : {},
    ...typeof catalogKey === "string" ? { catalogKey } : {},
    ...typeof catalogVersion === "number" && Number.isInteger(catalogVersion) ? { catalogVersion } : {}
  };
}
function toInstalled(v) {
  if (!isObject(v) || typeof v.id !== "string" || typeof v.handle !== "string") throw local("CDC_NIEZGODNE");
  return {
    id: v.id,
    handle: v.handle,
    title: typeof v.title === "string" ? v.title : v.handle,
    ...typeof v.catalogVersion === "number" && Number.isInteger(v.catalogVersion) ? { catalogVersion: v.catalogVersion } : {}
  };
}
function strings(v) {
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : void 0;
}
function count(v) {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : void 0;
}
function toRuleSkill(v) {
  if (!isObject(v) || v.kind !== "skill" && v.kind !== "agent" || typeof v.id !== "string") return void 0;
  return { kind: v.kind, id: v.id, ...typeof v.handle === "string" ? { handle: v.handle } : {} };
}
function toWorkRule(v) {
  const id = count(v.id);
  const n = count(v.n);
  const versions = count(v.versions);
  if (id === void 0 || n === void 0 || versions === void 0) return null;
  if (v.scope !== "firma" && v.scope !== "osoba" || typeof v.text !== "string") return null;
  const skill = toRuleSkill(v.skill);
  return {
    id,
    scope: v.scope,
    n,
    versions,
    text: v.text,
    ...skill ? { skill } : {},
    ...typeof v.updatedAt === "string" ? { updatedAt: v.updatedAt } : {}
  };
}
function toLimits(v) {
  const out = {};
  if (!isObject(v)) return out;
  for (const key of ["workRulesPerPerson", "firmWorkRules", "workRuleChars"]) {
    const x = v[key];
    if (typeof x === "number" && Number.isInteger(x) && x >= 0) out[key] = x;
  }
  return out;
}
function toProposal(v) {
  const id = count(v.id);
  const { level, source, status, text, createdAt, quote, sourceNote } = v;
  if (id === void 0 || typeof text !== "string" || typeof createdAt !== "string") return null;
  if (level !== "osoba" && level !== "skill" && level !== "firma") return null;
  if (source !== "auto_memory" && source !== "wypowiedz" && source !== "admin") return null;
  if (status !== "nowa" && status !== "przyjeta" && status !== "odrzucona") return null;
  const skill = toRuleSkill(v.skill);
  const replacesRuleId = count(v.replacesRuleId);
  const releaseN = count(v.releaseN);
  const note = isObject(sourceNote) && typeof sourceNote.file === "string" && typeof sourceNote.text === "string" ? { file: sourceNote.file, text: sourceNote.text } : void 0;
  return {
    id,
    level,
    text,
    source,
    status,
    createdAt,
    ...typeof v.sub === "string" && v.sub !== "" ? { sub: v.sub } : {},
    ...skill ? { skill } : {},
    ...replacesRuleId !== void 0 ? { replacesRuleId } : {},
    ...typeof quote === "string" && quote !== "" ? { quote } : {},
    ...note ? { sourceNote: note } : {},
    ...releaseN !== void 0 ? { releaseN } : {},
    ...v.itemScope === "osoba" || v.itemScope === "firma" ? { itemScope: v.itemScope } : {},
    ...typeof v.decidedBy === "string" && v.decidedBy !== "" ? { decidedBy: v.decidedBy } : {}
  };
}
function toMeItem(v) {
  const { kind, id, handle, scope, source, n, description, note, releasedBy, off, canEdit, canRelease, catalogKey } = v;
  if (kind !== "skill" && kind !== "agent" || typeof id !== "string" || typeof handle !== "string") return null;
  if (scope !== "firma" && scope !== "osoba") return null;
  const skills = strings(v.skills);
  const requiredBy = strings(v.requiredBy);
  return {
    kind,
    id,
    handle,
    scope,
    source: source === "katalog" || source === "heartwood" ? source : "wlasny",
    ...typeof n === "number" && Number.isInteger(n) ? { n } : {},
    ...skills ? { skills } : {},
    ...typeof description === "string" ? { description } : {},
    ...typeof note === "string" ? { note } : {},
    ...typeof releasedBy === "string" ? { releasedBy } : {},
    ...typeof off === "boolean" ? { off } : {},
    ...requiredBy ? { requiredBy } : {},
    ...typeof canEdit === "boolean" ? { canEdit } : {},
    ...typeof canRelease === "boolean" ? { canRelease } : {},
    ...typeof catalogKey === "string" ? { catalogKey } : {}
  };
}
function toPreview(body) {
  if (!isObject(body)) throw local("CDC_NIEZGODNE");
  const list = (v) => Array.isArray(v) ? v.filter(isObject) : [];
  const files = list(body.files).map((f) => {
    if (typeof f.path !== "string" || typeof f.versionId !== "string" || typeof f.sha256 !== "string") throw local("CDC_NIEZGODNE");
    return {
      path: f.path,
      versionId: f.versionId,
      sha256: f.sha256,
      ...typeof f.size === "number" ? { size: f.size } : {},
      ...typeof f.author === "string" ? { author: f.author } : {}
    };
  });
  const diff = isObject(body.diff) ? body.diff : {};
  const paths = (v) => list(v).filter((x) => typeof x.path === "string").map((x) => ({ path: String(x.path), ...typeof x.author === "string" ? { author: x.author } : {} }));
  const pinned = isObject(body.pinned) && typeof body.pinned.n === "number" ? { n: body.pinned.n, ...typeof body.pinned.releasedAt === "string" ? { releasedAt: body.pinned.releasedAt } : {}, ...typeof body.pinned.releasedBy === "string" ? { releasedBy: body.pinned.releasedBy } : {} } : void 0;
  return {
    exists: body.exists === true,
    ...pinned ? { pinned } : {},
    files,
    diff: { added: paths(diff.added), changed: paths(diff.changed), removed: paths(diff.removed).map((x) => ({ path: x.path })), unchanged: typeof diff.unchanged === "number" ? diff.unchanged : 0 },
    pending: list(body.pending).filter((x) => typeof x.path === "string").map((x) => ({
      path: String(x.path),
      ...typeof x.by === "string" ? { by: x.by } : {},
      ...typeof x.since === "string" ? { since: x.since } : {}
    })),
    checks: list(body.checks).filter((x) => typeof x.code === "string").map((x) => ({
      code: String(x.code),
      message: typeof x.message === "string" ? x.message : "",
      ...typeof x.path === "string" ? { path: x.path } : {}
    })),
    agentsUsing: list(body.agentsUsing).filter((x) => typeof x.id === "string" && typeof x.handle === "string").map((x) => ({
      id: String(x.id),
      handle: String(x.handle),
      scope: String(x.scope ?? "")
    }))
  };
}
function str(dane, key) {
  const v = dane[key];
  return typeof v === "string" ? v : void 0;
}
function refusalData(dane) {
  const out = {};
  for (const key of ["stan", "wlasciciel", "wymagana_rola", "pole"]) {
    const v = str(dane, key);
    if (v !== void 0) out[key] = v;
  }
  const allowed = dane.dozwolone;
  if (Array.isArray(allowed) && allowed.every((x) => typeof x === "string")) out.dozwolone = allowed;
  if (typeof dane.wersja === "number" && Number.isInteger(dane.wersja)) out.wersja = dane.wersja;
  return out;
}
function refusalOf(e) {
  const known = ERROR_CODES.find((c) => c === e.powod);
  if (known !== void 0) return { kod: known, ...refusalData(e.dane) };
  if (e.status === 403 && e.code === "NO_ACCESS") return { kod: "BRAK_DOSTEPU_FIRMY" };
  if (e.status === 404) return { kod: "NIE_ZNALEZIONO" };
  return e.status > 0 ? { kod: "BLAD", status: e.status } : { kod: "BLAD" };
}
function proposalOf(v) {
  const p = isObject(v) ? toProposal(v) : null;
  if (!p) throw local("CDC_NIEZGODNE");
  return p;
}

// cli/lib/cdc-session.mjs
var NO_CDC_HOST = "Brak adresu CDC w konfiguracji wtyczki. Uruchom: cognifly konfiguruj --adres-tozsamosci \u2026 --klient \u2026 --adres-cdc <host>.";
var NO_CDC_URL = "CogniFly nie zna adresu CDC (Platforma go nie poda\u0142a); nic nie wys\u0142ano. Spr\xF3buj p\xF3\u017Aniej albo daj zna\u0107 prowadz\u0105cemu.";
var FOREIGN_HOST = "Adres CDC podany przez Platform\u0119 nie zgadza si\u0119 z adresem w konfiguracji wtyczki (konfiguruj --adres-cdc); nic nie wys\u0142ano.";
function refusalState(refusal2) {
  const { kod: kod2, status, ...fields } = refusal2;
  const text = komunikat(refusal2);
  if (kod2 === "BLAD") return { stan: "BLAD", kod: status ? `HTTP_${status}` : "CDC", komunikat: text };
  return { stan: kod2, ...fields, komunikat: text };
}
function apiFailure(r) {
  const kod2 = typeof r.json?.kod === "string" ? r.json.kod : "";
  if (ERROR_CODES.includes(kod2)) {
    const { kod: _k, komunikat: _t, ...dane } = r.json;
    return refusalState(refusalOf(new CdcError(r.status, { powod: kod2, dane })));
  }
  if (r.status === 426) return refusalState({ kod: "WYMAGA_AKTUALIZACJI" });
  return { stan: "BLAD", kod: kod2 || `HTTP_${r.status}` };
}
function asStan(e) {
  if (e instanceof Stan) return e;
  if (!(e instanceof CdcError)) return new Stan("BLAD", { kod: "NIEOCZEKIWANY" });
  if (e.status === 401) return new Stan("WYMAGA_LOGOWANIA");
  if (e.code === "ADRES_CDC") return new Stan("BLAD", { kod: "ADRES_CDC", komunikat: FOREIGN_HOST });
  const { stan, ...dane } = refusalState(refusalOf(e));
  return new Stan(stan, dane);
}
function pickCompany(orgs, chosen) {
  const list = Array.isArray(orgs) ? orgs.filter((f) => f && typeof f.org === "string") : [];
  if (chosen) return list.find((f) => f.org === chosen);
  return list.length === 1 ? list[0] : void 0;
}
function tokenSource(deps) {
  const base = deps.fetchFn ?? ((url, init) => fetch(url, init));
  let current = null, refreshed = null, saw401 = false;
  const fetchFn = async (url, init) => {
    const response = await base(url, init);
    if (response.status === 401) saw401 = true;
    return response;
  };
  const token = async () => {
    current ??= deps.session();
    const { sesja, odswiezono } = await current;
    if (!saw401) return sesja.accessToken;
    refreshed ??= odswiezono ? Promise.reject(new Stan("WYMAGA_LOGOWANIA")) : deps.refresh(sesja);
    return (await refreshed).accessToken;
  };
  return { token, fetchFn };
}
async function openCdc(deps, { timeoutMs } = {}) {
  const r = await deps.api("GET", "/me");
  if (r.status === 403) throw new Stan("BRAK_DOSTEPU");
  if (r.status !== 200) {
    const { stan, ...dane } = apiFailure(r);
    throw new Stan(stan, dane);
  }
  const entry = pickCompany(r.json?.orgs, deps.company);
  if (!entry || entry.status !== "active") throw new Stan("BRAK_DOSTEPU_FIRMY", { komunikat: komunikat({ kod: "BRAK_DOSTEPU_FIRMY" }) });
  if (!deps.cdcHost) throw new Stan("BRAK_KONFIGURACJI", { komunikat: NO_CDC_HOST });
  const cdcUrl = typeof entry.endpoints?.cdc === "string" ? entry.endpoints.cdc.trim() : "";
  if (!cdcUrl) throw new Stan("BLAD", { kod: "ADRES_CDC", komunikat: NO_CDC_URL });
  const { token, fetchFn } = tokenSource(deps);
  const client = cdcClient({
    cdcUrl,
    allowedHost: deps.cdcHost,
    token,
    org: entry.org,
    fetchFn,
    ...timeoutMs !== void 0 ? { timeoutMs } : {}
  });
  return { client, sub: typeof r.json.sub === "string" ? r.json.sub : "", firma: entry.org };
}

// cli/lib/threads.mjs
import { closeSync as closeSync2, constants as constants2, openSync as openSync2, renameSync as renameSync2, unlinkSync as unlinkSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
import { randomBytes as randomBytes2 } from "node:crypto";
var THREADS_FILE = "watki.json";
var CLI_SESSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var isPlain = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function readThreads(kat) {
  const all = czytaj(kat, THREADS_FILE);
  return isPlain(all) ? all : {};
}
function withEntry(all, firma, taskId, entry) {
  const company = isPlain(all[firma]) ? all[firma] : {};
  return { ...all, [firma]: { ...company, [taskId]: entry } };
}
function writeMerged(kat, merge, hooks = {}) {
  przygotujKatalog(kat);
  const first = readThreads(kat);
  hooks.afterFirstRead?.();
  const tmp = join2(kat, `.${THREADS_FILE}.${randomBytes2(6).toString("hex")}.tmp`);
  const fd = openSync2(tmp, constants2.O_WRONLY | constants2.O_CREAT | constants2.O_EXCL, 384);
  try {
    try {
      writeFileSync2(fd, JSON.stringify(merge(first)));
    } finally {
      closeSync2(fd);
    }
    const fresh = readThreads(kat);
    if (JSON.stringify(fresh) !== JSON.stringify(first)) writeFileSync2(tmp, JSON.stringify(merge(fresh)));
    renameSync2(tmp, join2(kat, THREADS_FILE));
  } catch (e) {
    try {
      unlinkSync2(tmp);
    } catch {
    }
    throw e;
  }
}
function rememberThread(kat, firma, taskId, env, now = /* @__PURE__ */ new Date(), hooks = {}) {
  const sesja = env.CLAUDE_CODE_HOST_SESSION_ID;
  if (typeof sesja !== "string" || !THREAD_PATTERN.test(sesja)) return "NIEZNANY";
  try {
    const cli = CLI_SESSION_PATTERN.test(String(env.CLAUDE_CODE_SESSION_ID)) ? { cli: env.CLAUDE_CODE_SESSION_ID } : {};
    writeMerged(kat, (all) => withEntry(all, firma, taskId, { sesja, czas: now.toISOString(), ...cli }), hooks);
    return "ZAPISANO";
  } catch (e) {
    return e instanceof Stan ? e.stan : "BLAD";
  }
}

// cli/lib/work.mjs
import { hostname } from "node:os";

// ../wspolne/src/podsumowanie.ts
var SUMMARY_MAX_CHARS = 160;
var COUNT_CAP = 999;
function classifyTasks(tasks, sub) {
  const open = (t) => t.state !== "zrobione" && t.state !== "anulowane";
  return {
    doWziecia: tasks.filter((t) => t.state === "wolne" && sub !== "" && (t.candidates.length === 0 || t.candidates.includes(sub))),
    doAkceptacji: tasks.filter((t) => t.state === "do_akceptacji" && sub !== "" && t.acceptorSub === sub),
    zwrocone: tasks.filter((t) => t.state === "wolne" && t.returned !== void 0 && sub !== "" && t.requester === sub),
    alarmy: tasks.filter((t) => t.alarm !== void 0 && open(t) && sub !== "" && (t.ownerSub === sub || t.requester === sub || t.acceptorSub === sub)),
    doPoprawy: tasks.filter((t) => t.state === "w_trakcie" && t.review !== void 0 && sub !== "" && t.ownerSub === sub)
  };
}
function alarmWord(n) {
  if (n === 1) return "alarm";
  const last = n % 10;
  const tens = n % 100;
  return last >= 2 && last <= 4 && (tens < 12 || tens > 14) ? "alarmy" : "alarm\xF3w";
}
function clean(n) {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
function summaryLine(c) {
  const n = {
    doWziecia: clean(c.doWziecia),
    doAkceptacji: clean(c.doAkceptacji),
    zwrocone: clean(c.zwrocone),
    alarmy: clean(c.alarmy),
    nieprzeczytane: clean(c.nieprzeczytane),
    doPoprawy: clean(c.doPoprawy ?? 0)
  };
  const shown = (v) => v > COUNT_CAP ? `${COUNT_CAP}+` : String(v);
  const parts = [
    [n.doWziecia, "do wzi\u0119cia"],
    [n.doAkceptacji, "do akceptacji"],
    [n.zwrocone, "zwr\xF3cone"],
    [n.alarmy, alarmWord(n.alarmy)],
    [n.doPoprawy, "do poprawy"],
    [n.nieprzeczytane, "nieprzeczytane"]
  ];
  const text = parts.filter(([v]) => v > 0).map(([v, label]) => `${shown(v)} ${label}`).join(", ");
  return text === "" ? "" : `CogniFly: ${text}`.slice(0, SUMMARY_MAX_CHARS);
}

// cli/lib/work.mjs
var MAX_OUTPUT_CHARS = 3e4;
var LAST_RESULTS = 5;
var LAST_EVENTS = 10;
var MAX_STDIN = 2e5;
function isLoud(e) {
  if (!(e instanceof Stan)) return false;
  return ["WYMAGA_LOGOWANIA", "ODMOWA"].includes(e.stan) || e.stan === "BRAK_DOSTEPU_FIRMY" && Boolean(e.dane?.powod);
}
async function cdc(run2) {
  try {
    return await run2();
  } catch (e) {
    throw asStan(e);
  }
}
async function optional(run2, fallback, missing, name) {
  try {
    return await run2();
  } catch {
    missing.push(name);
    return fallback;
  }
}
async function inbox(deps) {
  const { client, sub } = await openCdc(deps);
  const zadania = await cdc(() => client.mine());
  const groups = classifyTasks(zadania, sub);
  const grupy = Object.fromEntries(Object.entries(groups).map(([k, list]) => [k, list.map((t) => t.id)]));
  return { stan: "OK", zadania, grupy };
}
function byDeadline(promise, deadline) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Stan("BLAD_SIECI")), Math.max(0, deadline - Date.now()));
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
async function summary(deps, deadline) {
  try {
    const { client, sub } = await openCdc(deps, { timeoutMs: Math.max(1, deadline - Date.now()) });
    const [tasks, inboxState] = await byDeadline(Promise.all([client.mine(), client.notifications()]), deadline);
    const g = classifyTasks(tasks, sub);
    const linia = summaryLine({
      doWziecia: g.doWziecia.length,
      doAkceptacji: g.doAkceptacji.length,
      zwrocone: g.zwrocone.length,
      alarmy: g.alarmy.length,
      doPoprawy: g.doPoprawy.length,
      nieprzeczytane: inboxState.unread
    });
    return { stan: "OK", linia };
  } catch (e) {
    if (isLoud(e)) throw e;
    return { stan: "OK", linia: "" };
  }
}
function changedSince(events, zapisano) {
  const saved = Date.parse(zapisano);
  if (Number.isNaN(saved)) return false;
  return events.some((e) => {
    const at2 = Date.parse(e?.at);
    return e?.kind === "state_changed" && !Number.isNaN(at2) && at2 > saved;
  });
}
async function contextOf(client, id, slot, events, missing, name) {
  const entry = await optional(() => client.contextGet(id, slot), null, missing, name);
  return entry ? { ...entry, starszy: changedSince(events, entry.zapisano) } : null;
}
var size = (v) => JSON.stringify(v).length;
var CUT_MARK = "\n[uci\u0119to]";
function shrinkField(out, holder, field, max) {
  if (!holder || typeof holder[field] !== "string") return false;
  while (size(out) > max && holder[field].length > 0) {
    const keep = Math.max(0, holder[field].length - (size(out) - max) - CUT_MARK.length - 16);
    holder[field] = keep > 0 ? holder[field].slice(0, keep) + CUT_MARK : "";
  }
  return true;
}
function shrinkSlot(out, key, max) {
  if (!shrinkField(out, out[key], "tekst", max)) return;
  if (out[key].tekst === "" && size(out) > max) out[key] = null;
}
function capOutput(out, max = MAX_OUTPUT_CHARS) {
  const cut = /* @__PURE__ */ new Set();
  const note = (name) => {
    cut.add(name);
    out.obcieto = [...cut];
  };
  const over = () => size(out) > max;
  while (over() && out.historia.length) {
    out.historia.shift();
    note("historia");
  }
  if (over() && out.autozapis) {
    note("autozapis");
    shrinkSlot(out, "autozapis", max);
  }
  while (over() && out.wyniki.length) {
    out.wyniki.shift();
    note("wyniki");
  }
  if (over() && out.pakiet) {
    note("pakiet");
    shrinkSlot(out, "pakiet", max);
  }
  if (over() && shrinkField(out, out.zadanie, "description", max)) note("opis_zadania");
  return out;
}
async function taskDetails(deps, id, env) {
  const { client, firma } = await openCdc(deps);
  const zadanie = await cdc(() => client.task(id));
  const missing = [];
  const [results, events] = await Promise.all([
    optional(() => client.results(id), [], missing, "wyniki"),
    optional(() => client.events(id), [], missing, "historia")
  ]);
  const [pakiet, autozapis] = await Promise.all([
    contextOf(client, id, "package", events, missing, "pakiet"),
    contextOf(client, id, "snapshot", events, missing, "autozapis")
  ]);
  const watek = rememberThread(deps.kat, firma, id, env);
  const out = {
    stan: "OK",
    zadanie,
    wyniki: results.slice(-LAST_RESULTS),
    historia: events.slice(-LAST_EVENTS),
    pakiet,
    autozapis,
    ...pakiet ? {} : { kontekst: "BRAK_PAKIETU" },
    watek,
    ...missing.length ? { niepobrane: missing } : {}
  };
  return capOutput(out);
}
async function readStdin(stream) {
  if (!stream || stream.isTTY) return "";
  let text = "";
  stream.setEncoding("utf8");
  for await (const chunk of stream) {
    text += chunk;
    if (text.length > MAX_STDIN) {
      stream.destroy();
      return text.slice(0, MAX_STDIN + 1);
    }
  }
  return text;
}
async function packageSave(deps, id, text) {
  if (typeof text !== "string" || text.trim() === "") throw new Stan("ZLE_PARAMETRY");
  const { client } = await openCdc(deps);
  const maszyna = hostname();
  await cdc(() => client.contextPut(id, "package", { tekst: text, maszyna }));
  return { stan: "ZAPISANO", zadanie: id, maszyna };
}
async function packageShow(deps, id) {
  const { client } = await openCdc(deps);
  const [pakiet, autozapis] = await Promise.all([
    cdc(() => client.contextGet(id, "package")),
    cdc(() => client.contextGet(id, "snapshot"))
  ]);
  if (!pakiet && !autozapis) return { stan: "BRAK_PAKIETU" };
  return { stan: "OK", pakiet, autozapis };
}
async function packageDelete(deps, id, snapshot) {
  const { client } = await openCdc(deps);
  const slot = snapshot ? "snapshot" : "package";
  await cdc(() => client.contextDelete(id, slot));
  return { stan: "USUNIETO", zadanie: id, slot };
}

// cli/lib/autosave.mjs
var SETTINGS_FILE = "ustawienia.json";
var STATE_DIR = "autozapis";
var STATE_TTL_MS = 90 * 864e5;
var PRUNE_LIMIT = 50;
var isPlain2 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function readSettings(kat) {
  const settings = czytaj(kat, SETTINGS_FILE);
  return isPlain2(settings) ? settings : {};
}
function setAutosave(kat, on) {
  zapisz(kat, SETTINGS_FILE, { ...readSettings(kat), autozapis: on });
  return { stan: "OK", wlaczony: on };
}
function readStates(kat) {
  const dir = join3(kat, STATE_DIR);
  let st;
  try {
    st = lstatSync2(dir);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Stan("ODMOWA");
  const states = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    try {
      const state = czytaj(dir, name);
      if (isPlain2(state)) states.push({ name, state });
    } catch {
    }
  }
  return states;
}
function pruneStates(kat, states, now) {
  let deleted = 0;
  for (const { name, state } of states) {
    if (deleted >= PRUNE_LIMIT) break;
    const last = at(state.proba);
    if (last === -Infinity || now.getTime() - last <= STATE_TTL_MS) continue;
    try {
      usun(join3(kat, STATE_DIR), name);
      deleted++;
    } catch {
    }
  }
  return deleted;
}
function at(value) {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? -Infinity : ms;
}
function newest(states, field) {
  return states.filter((s) => at(s[field]) > -Infinity).sort((a, b) => at(b[field]) - at(a[field]))[0];
}
function autosaveStatus(kat, now = /* @__PURE__ */ new Date()) {
  const wlaczony = readSettings(kat).autozapis === true;
  const files = readStates(kat);
  pruneStates(kat, files, now);
  const states = files.map((f) => f.state).filter((st) => at(st.proba) === -Infinity || now.getTime() - at(st.proba) <= STATE_TTL_MS);
  const success = newest(states, "ostatniSukces")?.ostatniSukces;
  const error = newest(states, "proba")?.ostatniBlad;
  return {
    stan: "OK",
    wlaczony,
    ...typeof success === "string" ? { ostatniSukces: success } : {},
    ...typeof error === "string" && error ? { ostatniBlad: error } : {}
  };
}
async function clearSnapshots(deps) {
  const { client } = await openCdc(deps);
  const { items } = await cdc(() => client.contextList());
  let usunieto = 0;
  try {
    for (const item of items.filter((i) => i.slot === "snapshot")) {
      await cdc(() => client.contextDelete(item.zadanie, "snapshot"));
      usunieto++;
    }
  } catch (e) {
    if (e instanceof Stan) throw new Stan(e.stan, { ...e.dane, usunieto });
    throw e;
  }
  return { stan: "OK", usunieto };
}

// ../wspolne/src/nauka.ts
var TEXTS2 = {
  LIMIT: (d) => `Osi\u0105gni\u0119to limit firmy (${String(d.rodzaj)}: ${String(d.limit)}).`,
  ROZSTRZYGNIETA: (d) => `Propozycja jest ju\u017C ${d.status === "odrzucona" ? "odrzucona" : "przyj\u0119ta"}.`,
  REGULA_USUNIETA: () => "Regu\u0142a, kt\xF3r\u0105 propozycja zast\u0119puje, zosta\u0142a w mi\u0119dzyczasie usuni\u0119ta; propozycja czeka dalej.",
  TYLKO_ADMIN: () => "To mo\u017Ce zrobi\u0107 tylko admin firmy.",
  TYLKO_OSOBA: () => "Nauka dzia\u0142a tylko z kontem osoby, nie urz\u0105dzenia.",
  NIE_Z_HEARTWOOD: () => "Ten skill firmy nie pochodzi z Heartwood, wi\u0119c nauka go nie zmienia; zaproponuj regu\u0142\u0119 osoby przy tym skillu.",
  NIE_ZNALEZIONO: () => "Nie ma takiej propozycji albo regu\u0142y (albo nie jest Twoja).",
  BRAK_PLANU: () => "Firma nie ma planu w Platformie: nauka jest niedost\u0119pna.",
  PLATFORMA_NIEDOSTEPNA: () => "CDC nie mo\u017Ce teraz sprawdzi\u0107 limit\xF3w w Platformie; spr\xF3buj za chwil\u0119.",
  ZLE_POLE: (d) => `CDC odrzuci\u0142o pole ${String(d.pole)}.`
};
var NO_EARLIER = "Nie ma wcze\u015Bniejszej wersji.";
function learningRefusal(e) {
  if (!(e instanceof CdcError) || e.status === 0 || e.status === 401) return null;
  const d = e.dane ?? {};
  const str2 = (v) => typeof v === "string" ? v : void 0;
  let out;
  if (e.code === "PLAN_LIMIT") out = { stan: "LIMIT", rodzaj: str2(d.kind) ?? "", limit: d.limit };
  else if (e.code === "NOT_IN_PLAN") out = { stan: "BRAK_PLANU" };
  else if (e.code === "SOURCE_UNAVAILABLE") out = { stan: "PLATFORMA_NIEDOSTEPNA" };
  else if (e.status === 409 && d.reason === "DECIDED") out = { stan: "ROZSTRZYGNIETA", status: str2(d.status) ?? "" };
  else if (e.status === 409 && d.reason === "RULE_DELETED") out = { stan: "REGULA_USUNIETA" };
  else if (e.status === 403 && d.reason === "ADMIN_ONLY") out = { stan: "TYLKO_ADMIN" };
  else if (e.status === 403 && d.reason === "PERSON_ONLY") out = { stan: "TYLKO_OSOBA" };
  else if ((e.status === 400 || e.status === 403) && d.reason === "NOT_FROM_HEARTWOOD") out = { stan: "NIE_Z_HEARTWOOD" };
  else if (e.status === 404) out = { stan: "NIE_ZNALEZIONO" };
  else if (e.status === 400 && str2(d.field)) out = { stan: "ZLE_POLE", pole: d.field };
  else return { stan: "BLAD", kod: `HTTP_${e.status}`, ...str2(e.code) ? { cdc: e.code } : {} };
  return { ...out, komunikat: TEXTS2[out.stan](out) };
}
function proposalView(p) {
  return {
    id: p.id,
    poziom: p.level,
    tekst: p.text,
    stan: p.status,
    ...p.skill ? { skill: p.skill } : {},
    ...p.itemScope ? { zakres: p.itemScope } : {},
    ...p.replacesRuleId ? { zastepuje: p.replacesRuleId } : {},
    ...p.sourceNote ? { notatka: p.sourceNote } : {},
    ...p.releaseN ? { wydanie: p.releaseN } : {}
  };
}
function parseRelease(code, stdout, stderr) {
  if (code === 0) {
    let j;
    try {
      j = JSON.parse(stdout.trim().split("\n").pop() ?? "");
    } catch {
      j = void 0;
    }
    const id = typeof j?.id === "string" ? j.id : null;
    if (j && typeof j.n === "number" && typeof j.unchanged === "boolean") return { ok: true, n: j.n, id, unchanged: j.unchanged };
    if (j && j.unchanged === true) return { ok: true, n: null, id, unchanged: true };
  }
  const linie = (stderr || stdout).split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(0, 20);
  return { ok: false, linie: linie.length ? linie : ["heartwood skille wydaj nie odpowiedzia\u0142."] };
}
function refuse(deps, e) {
  return learningRefusal(e) ?? deps.refusal(e);
}
async function beforeFirmRelease(deps, p, item) {
  const local2 = `claude/${item.handle}/SKILL.md`;
  if (item.kind !== "skill") return { id: p.id, stan: "AGENT_FIRMY", komunikat: "Nauka nie zmienia agent\xF3w firmy; zaproponuj regu\u0142\u0119 osoby przy tym agencie." };
  if (item.source !== "heartwood") return { id: p.id, stan: "NIE_Z_HEARTWOOD", komunikat: TEXTS2.NIE_Z_HEARTWOOD({}) };
  if (!deps.push) {
    return { id: p.id, stan: "W_CLAUDE", komunikat: `Skill firmy przyjmuje admin w Claude: Claude zmienia jego \u017Ar\xF3d\u0142o (${local2}) pod blokad\u0105, potem /cognifly:naucz-przyjmij ${p.id}.` };
  }
  const role = await deps.client.myRole();
  if (role !== "admin" || item.canRelease === false) {
    return {
      id: p.id,
      stan: "TYLKO_ADMIN",
      lokalnie: local2,
      komunikat: `Skill firmy zmienia tylko admin firmy; nic nie wys\u0142ano ani nie wydano. Zmiana w ${local2} jest tylko na tym komputerze, pod Twoj\u0105 blokad\u0105: cofnij j\u0105 i zwolnij blokad\u0119 poleceniem heartwood zwolnij --odrzuc ${local2}.`
    };
  }
  const releases = await deps.client.itemReleases(item.kind, item.id);
  const newest2 = releases.reduce((a, r) => !a || r.n > a.n ? r : a, void 0);
  if (newest2?.note !== void 0 && newest2.note.trim() === p.text.trim()) return null;
  const sent = await deps.push(item.handle);
  if (!sent.ok) {
    return {
      id: p.id,
      stan: "NIE_WYSLANO",
      linie: sent.linie,
      komunikat: `Nie wys\u0142ano zmiany skilla firmy (${local2}); nic nie wydano, propozycja czeka dalej. Zmiana jest tylko na tym komputerze, pod Twoj\u0105 blokad\u0105.`
    };
  }
  return null;
}
async function acceptSkill(deps, p) {
  const { client } = deps;
  const items = await client.meItems();
  const match = (scope) => items.find((x) => x.kind === p.skill.kind && x.id === p.skill.id && x.scope === scope);
  const item = p.itemScope === "firma" ? match("firma") : match("osoba") ?? (p.itemScope ? void 0 : match("firma"));
  if (!item) {
    return { id: p.id, stan: "BRAK_SKILLA", komunikat: p.itemScope === "firma" ? "Nie ma skilla firmy tej propozycji w CDC." : "Nie ma Twojego prywatnego skilla tej propozycji w CDC." };
  }
  const firm = item.scope === "firma";
  if (firm) {
    const stop = await beforeFirmRelease(deps, p, item);
    if (stop) return stop;
  }
  const accepted = async (r2) => ({
    id: p.id,
    stan: "OK",
    propozycja: proposalView(p),
    wydanie: r2.n,
    uchwyt: item.handle,
    ...firm ? { zakres: "firma", aktualizacja: deps.update ? await deps.update().catch(() => false) : false } : {}
  });
  const r = await deps.release({ handle: item.handle, kind: item.kind, note: p.text, scope: item.scope });
  if (!r.ok) return { id: p.id, stan: "NIE_WYDANO", linie: r.linie, komunikat: "Nie wydano skilla; propozycja czeka dalej." };
  if (r.id && r.id !== p.skill.id) return { id: p.id, stan: "BLAD", kod: "INNY_SKILL" };
  if (r.unchanged) {
    const rel = typeof r.n === "number" ? (await client.itemReleases(item.kind, item.id)).find((x) => x.n === r.n) : void 0;
    if (rel?.note?.trim() !== p.text.trim()) {
      return { id: p.id, stan: "ZRODLO_BEZ_ZMIAN", komunikat: "\u0179r\xF3d\u0142o nie zmieni\u0142o si\u0119; popraw skill i powt\xF3rz." };
    }
  }
  try {
    const { proposal } = await client.acceptWorkRuleProposal(p.id, r.n ?? void 0);
    return { ...await accepted(r), propozycja: proposalView(proposal) };
  } catch (e) {
    const why = refuse(deps, e);
    if (why.stan === "ROZSTRZYGNIETA" && why.status === "przyjeta") return accepted(r);
    return {
      id: p.id,
      stan: "WYDANO_BEZ_PRZYJECIA",
      wydanie: r.n,
      przyczyna: why,
      komunikat: `Wydano wersj\u0119 ${String(r.n)}, przyj\u0119cie w CDC nie powiod\u0142o si\u0119, powt\xF3rz /cognifly:naucz-przyjmij ${p.id}.`
    };
  }
}
function codeOf(e) {
  const c = typeof e === "string" ? e : e instanceof Error ? e.message : "";
  return /^[A-Z_]{1,40}$/.test(c) ? c : "NIE_USUNIETO";
}
async function decideProposal(deps, sub, id, byId, opts = {}) {
  const r = await decideOnly(deps, sub, id, byId);
  const p = byId.get(id);
  if (r.stan === "OK" && p) byId.set(id, { ...p, status: sub === "przyjmij" ? "przyjeta" : "odrzucona" });
  const file = r.stan === "OK" ? r.propozycja?.notatka?.file : void 0;
  if (file === void 0 || !deps.me || p?.sub !== deps.me) return r;
  if (opts.keepNote) return { ...r, pamiec: { plik: file, zostawiona: true } };
  const zostaje = [...byId.values()].filter((q) => q.id !== id && q.status === "nowa" && q.sourceNote?.file === file && (!q.sub || q.sub === p.sub)).map((q) => q.id).sort((a, b) => a - b);
  if (zostaje.length) return { ...r, pamiec: { plik: file, zostaje } };
  return { ...r, pamiec: await forgetOne(deps, file) };
}
async function forgetOne(deps, file) {
  try {
    const out = await deps.forget(file);
    return { plik: file, usunieto: out.file, linia: out.line };
  } catch (e) {
    return { plik: file, blad: codeOf(e) };
  }
}
async function cleanUpDecidedByOthers(deps, proposals, me) {
  if (!me) return [];
  const own = proposals.filter((p) => p.sub === me);
  const files = [...new Set(own.filter((p) => p.status !== "nowa" && p.decidedBy !== void 0 && p.decidedBy !== me && p.sourceNote).map((p) => p.sourceNote.file))].sort();
  const out = [];
  for (const file of files) {
    const zostaje = own.filter((q) => q.status === "nowa" && q.sourceNote?.file === file).map((q) => q.id).sort((a, b) => a - b);
    const r = zostaje.length ? { plik: file, zostaje } : await forgetOne(deps, file);
    if (!("usunieto" in r) || r.usunieto || r.linia) out.push(r);
  }
  return out;
}
async function decideOnly(deps, sub, id, byId) {
  const { client } = deps;
  const p = byId.get(id);
  if (!p) return { id, ...refuse(deps, new CdcError(404)) };
  const want = sub === "przyjmij" ? "przyjeta" : "odrzucona";
  if (p.status === want) return { id, stan: "OK", propozycja: proposalView(p), juz: true };
  if (p.status !== "nowa") return { id, ...refuse(deps, new CdcError(409, { dane: { reason: "DECIDED", status: p.status } })) };
  if (sub === "przyjmij" && p.level === "skill" && p.skill) return acceptSkill(deps, { ...p, skill: p.skill });
  try {
    if (sub === "odrzuc") return { id, stan: "OK", propozycja: proposalView(await client.rejectWorkRuleProposal(id)) };
    const { proposal, rule } = await client.acceptWorkRuleProposal(id);
    return { id, stan: "OK", propozycja: proposalView(proposal), ...rule ? { regula: rule } : {} };
  } catch (e) {
    const why = refuse(deps, e);
    if (why.stan === "ROZSTRZYGNIETA" && why.status === want) return { id, stan: "OK", propozycja: proposalView(p), juz: true };
    return { id, ...why };
  }
}
async function undoItem(client, kind, handle, n, scope = "osoba") {
  const item = (await client.meItems()).find((x) => x.kind === kind && x.handle === handle && x.scope === scope);
  if (!item) {
    const what = kind === "agent" ? "agenta" : "skilla";
    return { stan: "NIE_ZNALEZIONO", komunikat: scope === "firma" ? `Nie ma ${what} firmy \u201E${handle}\u201D.` : `Nie ma Twojego prywatnego ${what} \u201E${handle}\u201D.` };
  }
  if (scope === "firma" && item.source !== "heartwood") return { stan: "NIE_Z_HEARTWOOD", komunikat: TEXTS2.NIE_Z_HEARTWOOD({}) };
  const releases = await client.itemReleases(kind, item.id);
  const pinned = releases.find((r) => r.pinned)?.n ?? item.n ?? 0;
  if (n !== void 0) {
    if (!releases.some((r) => r.n === n)) {
      return { stan: "NIE_MA_WYDANIA", komunikat: `Nie ma wydania ${n} (s\u0105: ${releases.map((r) => r.n).sort((a, b) => a - b).join(", ")}).` };
    }
    await client.pinItemRelease(kind, item.id, n);
    return { stan: "OK", uchwyt: handle, n, poprzednio: pinned };
  }
  const older = releases.filter((r) => r.n < pinned).sort((a, b) => b.n - a.n)[0];
  if (!older) return { stan: "NIE_MA_WCZESNIEJSZEJ", komunikat: NO_EARLIER };
  await client.pinItemRelease(kind, item.id, older.n);
  return { stan: "OK", uchwyt: handle, n: older.n, poprzednio: pinned };
}
async function undoRule(client, id, n) {
  const me = await client.meWorkRules();
  const rule = [...me.firma, ...me.osoba].find((r) => r.id === id);
  if (!rule) return { stan: "NIE_ZNALEZIONO", komunikat: TEXTS2.NIE_ZNALEZIONO({}) };
  if (n !== void 0) {
    if (!Number.isInteger(n) || n < 1 || n > rule.versions) {
      return { stan: "NIE_MA_WERSJI", komunikat: `Regu\u0142a ${id} nie ma wersji ${n} (s\u0105: 1\u2013${rule.versions}).` };
    }
    return { stan: "OK", regula: await client.pinWorkRule(id, n), poprzednio: rule.n };
  }
  if (rule.n <= 1) return { stan: "NIE_MA_WCZESNIEJSZEJ", komunikat: NO_EARLIER };
  return { stan: "OK", regula: await client.pinWorkRule(id, rule.n - 1), poprzednio: rule.n };
}

// cli/lib/heartwood.mjs
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join4, relative } from "node:path";
var MAX_OUT = 1e6;
function binary(env) {
  if (env.COGNIFLY_HEARTWOOD) return env.COGNIFLY_HEARTWOOD;
  const local2 = join4(homedir2(), ".local", "bin", "heartwood");
  const onPath = (env.PATH ?? "").split(":").some((d) => d && existsSync(join4(d, "heartwood")));
  return !onPath && existsSync(local2) ? local2 : "heartwood";
}
function run(args, { cwd, env, timeoutMs }) {
  return new Promise((ok) => {
    try {
      execFile(binary(env), args, { cwd, env, timeout: timeoutMs, maxBuffer: MAX_OUT, killSignal: "SIGKILL" }, (e, out, err) => {
        const code = e ? typeof e.code === "number" ? e.code : null : 0;
        ok({ code, out: String(out ?? ""), err: String(err ?? ""), timedOut: code === null && e?.killed === true, missing: e?.code === "ENOENT" });
      });
    } catch {
      ok({ code: null, out: "", err: "", timedOut: false, missing: false });
    }
  });
}
var ORG = /^[a-z0-9][a-z0-9-]{0,62}$/;
async function companyFolder(cwd, env, timeoutMs) {
  const r = await run(["status", "--json"], { cwd, env, timeoutMs });
  const unavailable = (powod, komunikat2) => new Stan("HEARTWOOD_NIEDOSTEPNY", { powod, komunikat: komunikat2 });
  if (r.missing) throw unavailable("BRAK", "Nie znaleziono klienta Heartwood (polecenie heartwood); nauka z poprawek dzia\u0142a tylko z nim.");
  if (r.code === null) throw unavailable("CZAS", "Heartwood nie odpowiedzia\u0142 w czasie, spr\xF3buj ponownie.");
  let status;
  if (r.code === 0) {
    try {
      status = JSON.parse(r.out);
    } catch {
      throw unavailable("NIECZYTELNE", "Heartwood da\u0142 nieczyteln\u0105 odpowied\u017A, spr\xF3buj ponownie.");
    }
  }
  const folder = status?.folder;
  if (r.code !== 0 || typeof folder?.org !== "string" || !ORG.test(folder.org) || typeof folder.files !== "string" || !folder.files) {
    throw new Stan("POZA_FOLDEREM_FIRMY", { komunikat: "Ta sesja nie dzia\u0142a w folderze firmy Heartwood: nauka z poprawek nic tu nie robi." });
  }
  return { org: folder.org, files: folder.files };
}
async function release(files, { handle, kind, note, scope }, env) {
  const args = ["skille", "wydaj", handle, ...kind === "agent" ? ["--agent"] : [], ...scope === "firma" ? ["--firma"] : [], "--notatka", note, "--json"];
  const r = await run(args, { cwd: files, env, timeoutMs: 6e4 });
  return parseRelease(r.code, r.out, r.err);
}
function linesOf(r, fallback) {
  const linie = (r.err || r.out).split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(0, 20);
  return linie.length ? linie : [fallback];
}
async function lock(files, paths, env) {
  const r = await run(["zablokuj", ...paths], { cwd: files, env, timeoutMs: 6e4 });
  return r.code === 0 ? { ok: true, linie: [] } : { ok: false, linie: linesOf(r, "heartwood zablokuj nie odpowiedzia\u0142.") };
}
async function stillHeld(files, paths, env) {
  const r = await run(["status", "--json"], { cwd: files, env, timeoutMs: 1e4 });
  let s;
  try {
    s = r.code === 0 ? JSON.parse(r.out) : null;
  } catch {
    s = null;
  }
  if (!s) return null;
  const folders = new Map((Array.isArray(s.spaces) ? s.spaces : []).map((x) => [x.space, x.folder]));
  const held = new Set([...Array.isArray(s.unsent) ? s.unsent : [], ...Array.isArray(s.editing) ? s.editing : []].filter((x) => folders.has(x.space) && typeof x.path === "string").map((x) => join4(folders.get(x.space), ...x.path.split("/"))));
  return paths.filter((p) => held.has(p)).map((p) => relative(files, p));
}
async function push(files, paths, env) {
  const r = await run(["wyslij", ...paths, "--release"], { cwd: files, env, timeoutMs: 12e4 });
  if (r.code !== 0) return { ok: false, linie: linesOf(r, "heartwood wyslij nie odpowiedzia\u0142.") };
  const held = await stillHeld(files, paths, env);
  if (held === null) return { ok: false, linie: ["Nie uda\u0142o si\u0119 sprawdzi\u0107 w Heartwood, czy zmiany wys\u0142ano (heartwood status)."] };
  if (!held.length) return { ok: true, linie: [] };
  return { ok: false, linie: [...linesOf(r, ""), `Heartwood nie wys\u0142a\u0142 albo nie zwolni\u0142: ${held.join(", ")}.`].filter(Boolean) };
}
function pushFirmSkill(files, handle, env) {
  return push(files, [join4(files, "claude", handle, "SKILL.md")], env);
}

// cli/lib/nauka.mjs
import { join as join7 } from "node:path";

// cli/lib/pamiec.mjs
import { lstatSync as lstatSync3, readdirSync as readdirSync2, readFileSync as readFileSync2, renameSync as renameSync3, rmSync, unlinkSync as unlinkSync3, writeFileSync as writeFileSync3 } from "node:fs";
import { join as join5 } from "node:path";
var MAX_NAME = 200;
var INDEX = "MEMORY.md";
function validFile(name) {
  return typeof name === "string" && name !== "" && [...name].length <= MAX_NAME && name !== "." && name !== ".." && name !== INDEX && !/[/\\\u0000-\u001f\u007f]/.test(name);
}
function withoutLine(index, file) {
  const link = `](${file})`;
  const lines = index.split(/(?<=\n)/);
  const kept = lines.filter((l) => !l.includes(link));
  return { text: kept.join(""), removed: kept.length !== lines.length };
}
function notesIn(dir) {
  try {
    return readdirSync2(dir).filter((f) => f.endsWith(".md") && validFile(f) && isFile(join5(dir, f))).sort();
  } catch {
    return [];
  }
}
function isFile(path) {
  try {
    return lstatSync3(path).isFile();
  } catch {
    return false;
  }
}
function forgetNote(dir, file) {
  if (!validFile(file)) return { plik: String(file ?? ""), blad: "ZLA_NAZWA" };
  try {
    const path = join5(dir, file);
    const usunieto = isFile(path);
    if (usunieto) unlinkSync3(path);
    const index = join5(dir, INDEX);
    let linia = false;
    if (isFile(index)) {
      const { text, removed } = withoutLine(readFileSync2(index, "utf8"), file);
      if (removed) {
        const tmp = join5(dir, `.${INDEX}.cognifly-${process.pid}`);
        try {
          writeFileSync3(tmp, text);
          renameSync3(tmp, index);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
      linia = removed;
    }
    return { plik: file, usunieto, linia };
  } catch {
    return { plik: file, blad: "ZAPIS" };
  }
}

// cli/lib/zrodlo.mjs
import { lstatSync as lstatSync4, mkdirSync as mkdirSync2, readdirSync as readdirSync3, readFileSync as readFileSync3, rmSync as rmSync2, writeFileSync as writeFileSync4 } from "node:fs";
import { dirname, join as join6, relative as relative2, sep } from "node:path";

// ../wspolne/src/zrodlo.ts
function places(kind, handle, scope = "osoba") {
  if (scope === "firma") {
    if (kind !== "skill") throw new Error("FIRM_AGENT");
    return { name: handle, installed: `.claude/skills/${handle}`, source: `claude/${handle}` };
  }
  const name = `moj-${handle}`;
  return kind === "agent" ? { name, installed: `.claude/agents/${name}.md`, source: `Prywatne/agenci/${handle}.md` } : { name, installed: `.claude/skills/${name}`, source: `Prywatne/skille/${handle}` };
}
var literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function asSource(tree, kind, handle) {
  const main = kind === "agent" ? "" : "SKILL.md";
  const out = new Map(tree);
  const bytes = out.get(main);
  if (bytes !== void 0) {
    const text = new TextDecoder().decode(bytes);
    const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
    if (m) {
      const front = m[0].replace(new RegExp(`^name:[ \\t]*["']?moj-${literal(handle)}["']?[ \\t]*$`, "m"), `name: ${handle}`);
      if (front !== m[0]) out.set(main, new TextEncoder().encode(front + text.slice(m[0].length)));
    }
  }
  return out;
}
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function sameTree(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (w === void 0 || !sameBytes(v, w)) return false;
  }
  return true;
}
function installedRelease(stdout, kind, name, scope = "osoba") {
  const source = scope === "firma" ? "firma" : "prywatny";
  let j;
  try {
    j = JSON.parse(stdout);
  } catch {
    return null;
  }
  const firms = j?.firms;
  const items = (Array.isArray(firms) ? firms : []).flatMap((f) => Array.isArray(f?.items) ? f.items : []);
  const item = items.find((x) => x?.kind === kind && x?.name === name && x?.source === source);
  return typeof item?.installed === "number" && Number.isInteger(item.installed) ? item.installed : null;
}
async function pinWithSource(ports, item, pin) {
  const { kind, handle } = item;
  const p = places(kind, handle, item.scope);
  let before = null;
  let sourceBefore = null;
  let clean2 = false;
  try {
    before = await ports.installed();
    const t = await ports.read();
    sourceBefore = t.source;
    clean2 = before !== null && t.source.size > 0 && sameTree(asSource(t.installed, kind, handle), t.source);
  } catch {
  }
  const out = await pin();
  if (out?.stan !== "OK" || typeof out.n !== "number") return out;
  const n = out.n;
  const sciezka = p.source;
  const no = (komunikat2) => ({ ...out, zrodlo: { stan: "NIE_PRZYWROCONO", sciezka, komunikat: komunikat2 } });
  try {
    await ports.update();
  } catch {
  }
  let after = null;
  try {
    after = await ports.installed();
  } catch {
  }
  let now = null;
  if (after === n) {
    try {
      now = await ports.read();
    } catch {
    }
  }
  if (after !== n || now !== null && now.installed.size === 0) {
    return no(`Wydanie ${n} jest przypi\u0119te, ale nie uda\u0142o si\u0119 go pobra\u0107 na ten komputer, wi\u0119c \u017Ar\xF3d\u0142o (${sciezka}) zosta\u0142o bez zmian. ${item.retry(n)}`);
  }
  const compare = `por\xF3wnaj je z wydaniem ${n} (${p.installed}) i zdecyduj, co zostawi\u0107`;
  if (now === null) return no(`Nie uda\u0142o si\u0119 odczyta\u0107 \u017Ar\xF3d\u0142a (${sciezka}), wi\u0119c zosta\u0142o bez zmian; ${compare}.`);
  const target = asSource(now.installed, kind, handle);
  const current = now.source;
  if (sameTree(target, current)) return { ...out, zrodlo: { stan: "ZGODNE", sciezka } };
  if (!clean2 || sourceBefore === null || !sameTree(current, sourceBefore)) {
    const why = sourceBefore === null ? `Nie uda\u0142o si\u0119 odczyta\u0107 \u017Ar\xF3d\u0142a (${sciezka}) przed przypi\u0119ciem, wi\u0119c zosta\u0142o bez zmian; ${compare}.` : sourceBefore.size === 0 ? `Nie ma \u017Ar\xF3d\u0142a (${sciezka}), wi\u0119c niczego w nim nie zmieniono.` : before === null ? `Heartwood nie pokaza\u0142 tej pozycji przed przypi\u0119ciem, wi\u0119c \u017Ar\xF3d\u0142o (${sciezka}) zosta\u0142o bez zmian; ${compare}.` : `\u0179r\xF3d\u0142o (${sciezka}) ma zmiany spoza wydania ${before}, wi\u0119c zosta\u0142o bez zmian. Nast\u0119pne wydanie zawiera\u0142oby je razem z cofni\u0119t\u0105 zmian\u0105: ${compare}.`;
    return no(why);
  }
  try {
    await ports.write(target, current);
  } catch (e) {
    const told = e instanceof Error ? e.komunikat : void 0;
    return no(typeof told === "string" ? told : `Nie uda\u0142o si\u0119 zapisa\u0107 \u017Ar\xF3d\u0142a (${sciezka}), mo\u017Ce by\u0107 zmienione tylko w cz\u0119\u015Bci: ${compare}.`);
  }
  return { ...out, zrodlo: { stan: "PRZYWROCONE", sciezka } };
}

// cli/lib/zrodlo.mjs
var CZAS = 6e4;
function places2(files, kind, handle, scope = "osoba") {
  const p = places(kind, handle, scope);
  return { name: p.name, installed: join6(files, ...p.installed.split("/")), source: join6(files, ...p.source.split("/")) };
}
function readTree(path) {
  const out = /* @__PURE__ */ new Map();
  const walk = (p) => {
    let st;
    try {
      st = lstatSync4(p);
    } catch {
      return;
    }
    if (st.isFile()) out.set(relative2(path, p).split(sep).join("/"), readFileSync3(p));
    else if (st.isDirectory()) for (const e of readdirSync3(p)) walk(join6(p, e));
  };
  walk(path);
  return out;
}
function writeTree(source, tree, current) {
  const at2 = (rel) => rel === "" ? source : join6(source, ...rel.split("/"));
  for (const rel of current.keys()) if (!tree.has(rel)) rmSync2(at2(rel));
  for (const [rel, data] of tree) {
    mkdirSync2(dirname(at2(rel)), { recursive: true });
    writeFileSync4(at2(rel), data);
  }
}
async function writeFirm(files, source, target, current, env) {
  const rel = relative2(files, source);
  const at2 = (k) => join6(source, ...k.split("/"));
  const paths = [.../* @__PURE__ */ new Set([...current.keys(), ...target.keys()])].filter((k) => !target.has(k) || !current.has(k) || Buffer.compare(target.get(k), current.get(k)) !== 0).sort();
  if (!paths.length) return;
  const only = (tree) => new Map([...tree].filter(([k]) => paths.includes(k)));
  const told = (komunikat2) => Object.assign(new Error("ZRODLO_FIRMY"), { komunikat: komunikat2 });
  const locked = await lock(files, paths.map(at2), env);
  if (!locked.ok) throw told(`Nie uda\u0142o si\u0119 zablokowa\u0107 \u017Ar\xF3d\u0142a (${rel}), wi\u0119c zosta\u0142o bez zmian: ${locked.linie.join(" ")}`);
  try {
    writeTree(source, only(target), only(current));
  } catch {
    throw told(`Nie uda\u0142o si\u0119 zapisa\u0107 \u017Ar\xF3d\u0142a (${rel}), mo\u017Ce by\u0107 zmienione tylko w cz\u0119\u015Bci; jest pod Twoj\u0105 blokad\u0105. Sprawd\u017A je i wy\u015Blij (heartwood wyslij \u2026 --release) albo cofnij (heartwood zwolnij --odrzuc \u2026).`);
  }
  const sent = await push(files, paths.map(at2), env);
  if (!sent.ok) throw told(`\u0179r\xF3d\u0142o (${rel}) przywr\xF3cono na tym komputerze, ale nie wys\u0142ano: ${sent.linie.join(" ")} Wy\u015Blij je: heartwood wyslij ${rel} --release.`);
}
async function pinWithSource2({ files, env, kind, handle, scope = "osoba", pin }) {
  const p = places2(files, kind, handle, scope);
  const ports = {
    installed: async () => installedRelease((await run(["skille", "--json"], { cwd: files, env, timeoutMs: CZAS })).out, kind, p.name, scope),
    read: async () => ({ source: readTree(p.source), installed: readTree(p.installed) }),
    update: () => run(["skille", "aktualizuj"], { cwd: files, env, timeoutMs: CZAS }),
    write: async (target, current) => scope === "firma" ? writeFirm(files, p.source, target, current, env) : writeTree(p.source, target, current)
  };
  const retry = (n) => `Powt\xF3rz /cognifly:naucz-cofnij ${kind} ${handle} ${n}${scope === "firma" ? " --firma" : ""}.`;
  const out = await pinWithSource(ports, { kind, handle, scope, retry }, pin);
  return out.zrodlo ? { ...out, zrodlo: { ...out.zrodlo, sciezka: relative2(files, p.source) } } : out;
}

// cli/lib/nauka.mjs
var SUBCOMMANDS = ["zasady", "lista", "zaproponuj", "przyjmij", "odrzuc", "usun", "cofnij", "zasada-firmy", "sprzataj"];
var MAX_RULE = 2e3;
var LEVELS = ["osoba", "skill", "firma"];
var STATUSES = ["nowa", "przyjeta", "odrzucona"];
var NUMBER = /^[1-9]\d{0,8}$/;
var HANDLE = /^(?:moj-)?([a-z0-9][a-z0-9-]{0,62})$/;
var SKILL_REF = /^(skill|agent):([^\s:]{1,200})$/;
var MAX_STDIN2 = 2e5;
var MAX_ITEMS = 50;
var bad = (komunikat2) => new Stan("ZLE_PARAMETRY", { komunikat: komunikat2 });
function naukaArgs(poz, opcje) {
  const sub = poz[1];
  const rest = poz.slice(2);
  if (!SUBCOMMANDS.includes(sub)) throw bad(`Nieznane polecenie nauki. Dost\u0119pne: ${SUBCOMMANDS.join(", ")}.`);
  if (opcje.firma !== void 0 && sub !== "cofnij") throw bad("--firma dzia\u0142a tylko z cofnij skill <nazwa> --firma.");
  if (opcje["zostaw-notatke"] !== void 0 && sub !== "przyjmij" && sub !== "odrzuc") throw bad("--zostaw-notatke dzia\u0142a tylko z przyjmij i odrzuc.");
  if (sub === "zasady" || sub === "sprzataj") return { sub };
  if (sub === "zasada-firmy") {
    const usage2 = "U\u017Cycie: zasada-firmy '<tekst zasady w jednej linii>' [--zastepuje <numer regu\u0142y>].";
    if (rest.length !== 1 || typeof rest[0] !== "string" || !rest[0].trim() || /[\r\n]/.test(rest[0])) throw bad(usage2);
    if ([...rest[0]].length > MAX_RULE) throw bad(`Zasada mo\u017Ce mie\u0107 najwy\u017Cej ${MAX_RULE} znak\xF3w.`);
    if (opcje.zastepuje !== void 0 && !NUMBER.test(String(opcje.zastepuje))) throw bad(usage2);
    return { sub, text: rest[0].trim(), ...opcje.zastepuje !== void 0 ? { replaces: Number(opcje.zastepuje) } : {} };
  }
  if (sub === "lista") {
    const status = opcje.stan ?? "nowa";
    if (status !== "wszystkie" && !STATUSES.includes(status)) throw bad("--stan: nowa, przyjeta, odrzucona albo wszystkie.");
    return { sub, status: status === "wszystkie" ? void 0 : status };
  }
  if (sub === "zaproponuj") {
    if (opcje.zrodlo !== "auto_memory") throw bad("W etapie 1 propozycje powstaj\u0105 tylko z podsumowania pami\u0119ci: --zrodlo auto_memory (lista na stdin).");
    return { sub };
  }
  if (sub === "przyjmij" || sub === "odrzuc") {
    if (rest.length === 0 || rest.length > MAX_ITEMS || !rest.every((x) => NUMBER.test(x))) throw bad("Podaj numery propozycji, np. 3 5 7.");
    return { sub, ids: [...new Set(rest.map(Number))], ...opcje["zostaw-notatke"] ? { keepNote: true } : {} };
  }
  if (sub === "usun") {
    if (rest.length !== 1 || !NUMBER.test(rest[0])) throw bad("Podaj jeden numer regu\u0142y.");
    return { sub, id: Number(rest[0]) };
  }
  const [what, name] = rest;
  const firm = opcje.firma !== void 0;
  const usage = "U\u017Cycie: cofnij regula <numer> [wersja] albo cofnij skill <nazwa> [wydanie] (tak\u017Ce agent <nazwa> [wydanie]); skill firmy: cofnij skill <nazwa> [wydanie] --firma.";
  if (firm && (opcje.firma !== true || what !== "skill")) throw bad(usage);
  if ((rest.length === 2 || rest.length === 3 && NUMBER.test(rest[2])) && what === "regula" && NUMBER.test(name)) {
    return { sub, what, id: Number(name), ...rest[2] ? { n: Number(rest[2]) } : {} };
  }
  if ((rest.length === 2 || rest.length === 3 && NUMBER.test(rest[2])) && (what === "skill" || what === "agent") && HANDLE.test(name) && !(firm && name.startsWith("moj-"))) {
    return { sub, what, name: firm ? name : HANDLE.exec(name)[1], ...rest[2] ? { n: Number(rest[2]) } : {}, ...firm ? { scope: "firma" } : {} };
  }
  throw bad(usage);
}
function refusal(e) {
  if (e instanceof Stan) return { stan: e.stan, ...e.dane };
  const known = learningRefusal(e);
  if (known) return known;
  const s = asStan(e);
  return { stan: s.stan, ...s.dane };
}
function proposalsFrom(text, env) {
  if (typeof text !== "string" || text.length > MAX_STDIN2) throw bad("Lista propozycji na stdin jest za d\u0142uga.");
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    throw bad("Na stdin podaj list\u0119 propozycji w JSON.");
  }
  if (!Array.isArray(list)) list = [list];
  if (list.length === 0 || list.length > MAX_ITEMS) throw bad(`Podaj od 1 do ${MAX_ITEMS} propozycji.`);
  const sessionId = CLI_SESSION_PATTERN.test(String(env.CLAUDE_CODE_SESSION_ID)) ? env.CLAUDE_CODE_SESSION_ID : void 0;
  return list.map((p, i) => {
    const at2 = `Propozycja ${i + 1}: `;
    if (typeof p !== "object" || p === null) throw bad(`${at2}to nie obiekt.`);
    if (!LEVELS.includes(p.poziom)) throw bad(`${at2}poziom: osoba, skill albo firma.`);
    if (typeof p.tekst !== "string" || !p.tekst.trim()) throw bad(`${at2}brak tekstu regu\u0142y.`);
    const n = p.notatka;
    if (typeof n?.plik !== "string" || !n.plik || /[/\\]/.test(n.plik) || typeof n.tekst !== "string") {
      throw bad(`${at2}notatka: {plik: nazwa pliku tematu bez \u015Bcie\u017Cki, tekst: jego tre\u015B\u0107}.`);
    }
    const body = { level: p.poziom, source: "auto_memory", text: p.tekst, sourceNote: { file: n.plik, text: n.tekst } };
    if (sessionId) body.sessionId = sessionId;
    if (p.skill !== void 0) {
      const m = SKILL_REF.exec(String(p.skill));
      if (!m) throw bad(`${at2}skill w postaci skill:<id> albo agent:<id>.`);
      body.skill = { kind: m[1], id: m[2] };
    }
    if (p.poziom === "skill" && !body.skill) throw bad(`${at2}poziom skill wymaga pola skill.`);
    if (p.zastepuje !== void 0) {
      if (!NUMBER.test(String(p.zastepuje))) throw bad(`${at2}zastepuje to numer regu\u0142y.`);
      body.replaces = Number(p.zastepuje);
    }
    return body;
  });
}
function forgetIn(files) {
  return async (file) => {
    const r = forgetNote(join7(files, ".claude", "memory"), file);
    if (r.blad) throw r.blad;
    return { file: r.usunieto, line: r.linia };
  };
}
var overall = (results) => results.every((r) => r.stan === "OK") ? "OK" : "NIE_WSZYSTKO";
async function nauka(deps, a, { folder, env, timeoutMs }) {
  const { client, sub: me } = await openCdc(deps, timeoutMs ? { timeoutMs } : {});
  const firma = folder.org;
  const call = async (run2) => {
    try {
      return await run2();
    } catch (e) {
      throw asStanOf(e);
    }
  };
  switch (a.sub) {
    case "zasada-firmy": {
      const sessionId = CLI_SESSION_PATTERN.test(String(env.CLAUDE_CODE_SESSION_ID)) ? env.CLAUDE_CODE_SESSION_ID : void 0;
      try {
        const { proposal, rule } = await client.writeFirmRule({ text: a.text, ...a.replaces ? { replaces: a.replaces } : {}, ...sessionId ? { sessionId } : {} });
        return { stan: "OK", firma, propozycja: proposalView(proposal), ...rule ? { regula: rule } : {}, tekst: rule?.text ?? proposal.text };
      } catch (e) {
        const why = refusal(e);
        if (why.stan === "TYLKO_ADMIN") {
          why.komunikat = "Zasad\u0119 firmy wpisuje tylko admin firmy; nic nie zapisano. Zaproponuj j\u0105 przez /cognifly:naucz-podsumuj (poziom firma): trafi do admina.";
        }
        const { stan, ...dane } = why;
        throw new Stan(stan, dane);
      }
    }
    case "sprzataj": {
      if (!me) return { stan: "OK", firma, pamiec: [] };
      const all = await call(() => client.workRuleProposals());
      return { stan: "OK", firma, pamiec: await cleanUpDecidedByOthers({ forget: forgetIn(folder.files) }, all, me) };
    }
    case "zasady":
      return { stan: "OK", firma, reguly: await call(() => client.meWorkRules()) };
    case "lista": {
      const [reguly, propozycje] = await call(() => Promise.all([client.meWorkRules(), client.workRuleProposals(a.status)]));
      const lista = propozycje.map(proposalView);
      if (a.status !== "nowa") return { stan: "OK", firma, reguly, propozycje: lista };
      const waiting = new Set(lista.map((p) => p.notatka?.file).filter(Boolean));
      const notatki = notesIn(join7(folder.files, ".claude", "memory")).filter((f) => !waiting.has(f));
      return { stan: "OK", firma, reguly, propozycje: lista, notatki };
    }
    case "zaproponuj": {
      const propozycje = [], odmowy = [];
      for (const [i, body] of a.bodies.entries()) {
        try {
          propozycje.push(proposalView(await client.proposeWorkRule(body)));
        } catch (e) {
          odmowy.push({ indeks: i + 1, ...refusal(e) });
        }
      }
      return { stan: odmowy.length ? "NIE_WSZYSTKO" : "OK", firma, propozycje, odmowy };
    }
    case "przyjmij":
    case "odrzuc": {
      const all = await call(() => client.workRuleProposals());
      const byId = new Map(all.map((p) => [p.id, p]));
      const deps2 = {
        client,
        refusal,
        me,
        release: (target) => release(folder.files, target, env),
        forget: forgetIn(folder.files),
        push: (handle) => pushFirmSkill(folder.files, handle, env),
        update: async () => (await run(["skille", "aktualizuj"], { cwd: folder.files, env, timeoutMs: 6e4 })).code === 0
      };
      const wyniki = [];
      for (const id of a.ids) {
        try {
          wyniki.push(await decideProposal(deps2, a.sub, id, byId, { keepNote: a.keepNote }));
        } catch (e) {
          wyniki.push({ id, ...refusal(e) });
        }
      }
      return { stan: overall(wyniki), firma, wyniki };
    }
    case "usun":
      await call(() => client.deleteWorkRule(a.id));
      return { stan: "OK", firma, regula: a.id };
    default: {
      if (a.what !== "regula") {
        const scope = a.scope ?? "osoba";
        const pin = () => call(() => undoItem(client, a.what, a.name, a.n, scope));
        return { firma, ...await pinWithSource2({ files: folder.files, env, kind: a.what, handle: a.name, scope, pin }) };
      }
      return { firma, ...await call(() => undoRule(client, a.id, a.n)) };
    }
  }
}
function asStanOf(e) {
  const { stan, ...dane } = refusal(e);
  return new Stan(stan, dane);
}

// cli/lib/api.mjs
var ID_ZADANIA = /^zad_([0-9a-f]{12}|[0-9a-f]{24})$/;
var DOMYSLNA_KONF = fileURLToPath(new URL("../../konfiguracja.json", import.meta.url));
function wczytajKonfiguracje(env = process.env) {
  let k = {};
  try {
    k = JSON.parse(readFileSync4(env.COGNIFLY_KONFIGURACJA || DOMYSLNA_KONF, "utf8"));
  } catch {
  }
  const pole = (v) => typeof v === "string" ? v.trim() : "";
  const wtyczki = { region: pole(k.region), klientCognito: pole(k.klientCognito), firmaDomyslna: pole(k.firmaDomyslna), adresTozsamosci: pole(k.adresTozsamosci), cdcHost: pole(k.cdcHost) };
  const zEnv = { region: pole(env.COGNIFLY_REGION), klientCognito: pole(env.COGNIFLY_KLIENT), firmaDomyslna: pole(env.COGNIFLY_FIRMA), adresTozsamosci: pole(env.COGNIFLY_ADRES_TOZSAMOSCI), cdcHost: pole(env.COGNIFLY_ADRES_CDC) };
  let u = {};
  if (Object.keys(wtyczki).some((n) => !zEnv[n] && !wtyczki[n])) {
    const z = czytaj(katalog(env), "konfiguracja.json");
    if (z && typeof z === "object") u = z;
  }
  return {
    region: pole(env.COGNIFLY_REGION) || wtyczki.region || pole(u.region) || "eu-central-1",
    klientCognito: pole(env.COGNIFLY_KLIENT) || wtyczki.klientCognito || pole(u.klientCognito),
    firmaDomyslna: pole(env.COGNIFLY_FIRMA) || wtyczki.firmaDomyslna || pole(u.firmaDomyslna),
    adresTozsamosci: zEnv.adresTozsamosci || wtyczki.adresTozsamosci || pole(u.adresTozsamosci),
    cdcHost: (zEnv.cdcHost || wtyczki.cdcHost || pole(u.cdcHost)).toLowerCase()
  };
}
var ADRES_TOZSAMOSCI = /^https:\/\/[^\s]+$/;
var HOST_CDC = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;
function konfiguruj(kat, opcje) {
  const tozsamosc = opcje["adres-tozsamosci"], klient = opcje.klient, region = opcje.region ?? "eu-central-1", firma = opcje.firma ?? "";
  const cdc2 = typeof opcje["adres-cdc"] === "string" ? opcje["adres-cdc"].trim().toLowerCase() : opcje["adres-cdc"] ?? "";
  if (typeof cdc2 !== "string" || cdc2 !== "" && !HOST_CDC.test(cdc2)) throw new Stan("BLAD", { kod: "ZLE_PARAMETRY_KONFIGURACJI" });
  if (typeof tozsamosc !== "string" || !ADRES_TOZSAMOSCI.test(tozsamosc) || typeof klient !== "string" || !/^[A-Za-z0-9]{1,128}$/.test(klient) || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region) || !/^[a-z0-9-]{0,40}$/.test(firma)) {
    throw new Stan("BLAD", { kod: "ZLE_PARAMETRY_KONFIGURACJI" });
  }
  zapisz(kat, "konfiguracja.json", {
    adresTozsamosci: tozsamosc.replace(/\/+$/, ""),
    region,
    klientCognito: klient,
    firmaDomyslna: firma,
    ...cdc2 ? { cdcHost: cdc2 } : {}
  });
  return { stan: "KONFIGURACJA_ZAPISANA" };
}
var FLAGI = ["autozapis"];
var FLAGI_NAUKI = [...FLAGI, "firma", "zostaw-notatke"];
function parsuj(argv) {
  const poz = [], opcje = {};
  const flagi = argv[0] === "nauka" ? FLAGI_NAUKI : FLAGI;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const n = argv[i].slice(2);
      if (flagi.includes(n)) opcje[n] = true;
      else {
        opcje[n] = argv[i + 1];
        i++;
      }
    } else poz.push(argv[i]);
  }
  return { poz, opcje };
}
async function wywolaj(url, metoda, sesja, body, signal) {
  const naglowki = { Authorization: `Bearer ${sesja.accessToken}` };
  if (body !== void 0) naglowki["Content-Type"] = "application/json";
  let r;
  try {
    r = await fetch(url, { method: metoda, headers: naglowki, body: body === void 0 ? void 0 : JSON.stringify(body), signal });
  } catch {
    throw new Stan("BLAD_SIECI");
  }
  let json = {};
  try {
    json = await r.json();
  } catch {
    if (r.status >= 200 && r.status < 300) throw new Stan(signal?.aborted ? "BLAD_SIECI" : "BLAD", signal?.aborted ? {} : { kod: "ZLA_ODPOWIEDZ" });
  }
  return { status: r.status, json };
}
async function sesjaAktualna(ctx) {
  const sesja = czytaj(ctx.kat, "sesja.json");
  if (!sesja || !sesja.accessToken || !sesja.refreshToken) throw new Stan("WYMAGA_LOGOWANIA");
  if (sesja.klient !== ctx.konf.klientCognito) {
    usun(ctx.kat, "sesja.json");
    throw new Stan("WYMAGA_LOGOWANIA");
  }
  if (sesja.wygasa - Date.now() > 6e4) return { sesja, odswiezono: false };
  return { sesja: await odswiez({ ...daneOdswiezenia(ctx), sesja }), odswiezono: true };
}
var daneOdswiezenia = (ctx) => ({ kat: ctx.kat, konf: ctx.konf, endpoint: ctx.endpoint, signal: ctx.signal });
async function zSesja(ctx, metoda, sciezka, body) {
  let { sesja, odswiezono } = await sesjaAktualna(ctx);
  const url = ctx.konf.adresTozsamosci.replace(/\/+$/, "") + sciezka;
  const wyslij = (s) => wywolaj(url, metoda, s, body, ctx.signal);
  let r = await wyslij(sesja);
  if (r.status === 401) {
    if (odswiezono) throw new Stan("WYMAGA_LOGOWANIA");
    sesja = await odswiez({ ...daneOdswiezenia(ctx), sesja });
    odswiezono = true;
    r = await wyslij(sesja);
    if (r.status === 401) throw new Stan("WYMAGA_LOGOWANIA");
  }
  return r;
}
function kontekst(env, opcje, signal) {
  const konf = wczytajKonfiguracje(env);
  if (!konf.adresTozsamosci || !konf.klientCognito) throw new Stan("BRAK_KONFIGURACJI");
  return { kat: katalog(env), konf, endpoint: punktCognito(konf, env), signal, opcje };
}
function sessionDeps(ctx) {
  return {
    kat: ctx.kat,
    company: firmaPolecenia(ctx),
    cdcHost: ctx.konf.cdcHost,
    api: (metoda, sciezka, body) => zSesja(ctx, metoda, sciezka, body),
    session: () => sesjaAktualna(ctx),
    refresh: (sesja) => odswiez({ ...daneOdswiezenia(ctx), sesja }),
    ...ctx.fetchFn ? { fetchFn: ctx.fetchFn } : {}
  };
}
var POLECENIA = ["zaloguj", "kod", "skrzynka", "zadanie", "podsumowanie", "pakiet-zapisz", "pakiet-pokaz", "pakiet-usun", "autozapis", "nauka"];
var PRACA = ["skrzynka", "zadanie", "podsumowanie", "pakiet-zapisz", "pakiet-pokaz", "pakiet-usun", "autozapis", "nauka"];
var AUTOSAVE = ["wlacz", "wylacz", "stan", "wyczysc"];
var Z_ZADANIEM = ["zadanie", "pakiet-zapisz", "pakiet-pokaz", "pakiet-usun"];
var CDC = ["skrzynka", "zadanie", "pakiet-zapisz", "pakiet-pokaz", "pakiet-usun", "autozapis"];
var CZAS_PODSUMOWANIA = 1200;
var CZAS_ZASAD = 5e3;
var CZAS_FOLDERU_ZASAD = 1e3;
var CZAS_FOLDERU = 1e4;
function budzet(polecenie, sub) {
  if (polecenie === "podsumowanie") return CZAS_PODSUMOWANIA;
  if (polecenie === "nauka") return sub === "zasady" ? CZAS_ZASAD : 12e4;
  return CDC.includes(polecenie) ? 4e4 : 1e4;
}
function argumenty(polecenie, poz, opcje) {
  const a = {};
  if (Z_ZADANIEM.includes(polecenie)) {
    a.id = poz[1];
    if (!ID_ZADANIA.test(a.id ?? "")) throw new Stan("NIE_ZNALEZIONO");
  }
  if (polecenie === "autozapis" && !AUTOSAVE.includes(poz[1])) throw new Stan("ZLE_PARAMETRY");
  if (polecenie === "nauka") return naukaArgs(poz, opcje);
  return a;
}
function localAutosave(kat, sub) {
  if (sub === "stan") return autosaveStatus(kat);
  return setAutosave(kat, sub === "wlacz");
}
async function uniewaznijSesje(kat, env) {
  try {
    const sesja = czytaj(kat, "sesja.json");
    const konf = wczytajKonfiguracje(env);
    if (typeof sesja?.refreshToken !== "string" || !konf.klientCognito) return;
    await cognito(punktCognito(konf, env), "RevokeToken", { Token: sesja.refreshToken, ClientId: konf.klientCognito }, AbortSignal.timeout(3e3));
  } catch {
  }
}
async function wykonaj(argv, env = process.env, stdin = void 0) {
  const { poz, opcje } = parsuj(argv);
  const polecenie = poz[0];
  const kat = katalog(env);
  try {
    if (polecenie === "wyloguj") {
      await uniewaznijSesje(kat, env);
      zapomnijDostep(kat);
      return wyloguj(kat);
    }
    if (polecenie === "konfiguruj") return konfiguruj(kat, opcje);
    if (!POLECENIA.includes(polecenie)) throw new Stan("BLAD", { kod: "NIEZNANE_POLECENIE" });
    const a = argumenty(polecenie, poz, opcje);
    if (polecenie === "autozapis" && poz[1] !== "wyczysc") return localAutosave(kat, poz[1]);
    const czytajStdin = polecenie === "pakiet-zapisz" || polecenie === "nauka" && a.sub === "zaproponuj";
    const tekst = czytajStdin ? await readStdin(stdin ?? process.stdin) : void 0;
    if (polecenie === "nauka" && a.sub === "zaproponuj") a.bodies = proposalsFrom(tekst, env);
    const start = Date.now();
    const folder = polecenie === "nauka" ? await companyFolder(process.cwd(), env, a.sub === "zasady" ? CZAS_FOLDERU_ZASAD : CZAS_FOLDERU) : null;
    const ctx = kontekst(env, folder ? { ...opcje, firma: folder.org } : opcje, AbortSignal.timeout(Math.max(1, start + budzet(polecenie, a.sub) - Date.now())));
    if (PRACA.includes(polecenie)) await wymagajDostepu(ctx, (await sesjaAktualna(ctx)).sesja);
    const deps = sessionDeps(ctx);
    switch (polecenie) {
      case "zaloguj":
        return await zaloguj({ ...ctx, email: opcje.email });
      case "kod":
        return await kod({ ...ctx, kod: opcje.kod });
      case "skrzynka":
        return await inbox(deps);
      case "podsumowanie":
        return await summary(deps, start + CZAS_PODSUMOWANIA);
      case "zadanie":
        return await taskDetails(deps, a.id, env);
      case "pakiet-zapisz":
        return await packageSave(deps, a.id, tekst);
      case "pakiet-pokaz":
        return await packageShow(deps, a.id);
      case "pakiet-usun":
        return await packageDelete(deps, a.id, opcje.autozapis === true);
      case "autozapis":
        return await clearSnapshots(deps);
      case "nauka":
        return await nauka(deps, a, {
          folder,
          env,
          timeoutMs: a.sub === "zasady" ? Math.max(1, start + CZAS_ZASAD - Date.now()) : void 0
        });
      default:
        return { stan: "BLAD", kod: "NIEZNANE_POLECENIE" };
    }
  } catch (e) {
    if (e instanceof Stan) return { stan: e.stan, ...e.dane };
    return { stan: "BLAD", kod: "NIEOCZEKIWANY" };
  }
}

// cli/cognifly.mjs
try {
  const wynik = await wykonaj(process.argv.slice(2));
  process.stdout.write(JSON.stringify(wynik) + "\n");
} catch {
  process.stdout.write(JSON.stringify({ stan: "BLAD", kod: "NIEOCZEKIWANY" }) + "\n");
  process.exitCode = 1;
}
