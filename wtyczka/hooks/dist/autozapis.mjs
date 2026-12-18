#!/usr/bin/env node
// Generated from hooks/autozapis.mjs by `npm run build -w wtyczka`. Do not edit.

// cli/lib/api.mjs
import { readFileSync as readFileSync2 } from "node:fs";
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
function sesjaZWyniku(w, stara, klient) {
  return {
    klient,
    accessToken: w.AccessToken,
    idToken: w.IdToken ?? stara?.idToken,
    refreshToken: w.RefreshToken ?? stara?.refreshToken,
    wygasa: Date.now() + (Number(w.ExpiresIn) || 3600) * 1e3
  };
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

// cli/lib/dostep.mjs
function firmaPolecenia(ctx) {
  return ctx.opcje?.firma || ctx.konf?.firmaDomyslna || "";
}

// cli/lib/autosave.mjs
import { closeSync as closeSync2, fstatSync, lstatSync as lstatSync2, openSync as openSync2, readdirSync, readSync } from "node:fs";
import { hostname as hostname2 } from "node:os";
import { join as join2 } from "node:path";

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
function refusalState(refusal) {
  const { kod: kod2, status, ...fields } = refusal;
  const text = komunikat(refusal);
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
var THREADS_FILE = "watki.json";
var CLI_SESSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
var isPlain = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function readThreads(kat) {
  const all = czytaj(kat, THREADS_FILE);
  return isPlain(all) ? all : {};
}

// cli/lib/work.mjs
var MAX_STDIN = 2e5;
async function cdc(run2) {
  try {
    return await run2();
  } catch (e) {
    throw asStan(e);
  }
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

// cli/lib/snapshot.mjs
import { homedir as homedir2, hostname } from "node:os";
var MAX_SNAPSHOT_CHARS = 8e3;
var MAX_FILES_CHARS = 1e3;
var MAX_TURNS = 12;
var MAX_MACHINE_CHARS = 60;
var MASK = "[ukryte]";
var SHELL_OUTPUT = /^<(?:bash-stdout|bash-stderr|local-command-stdout|local-command-stderr)>/;
var EDIT_TOOLS = /* @__PURE__ */ new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
var TOKEN_PATTERNS = [
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g,
  // AWS access key ids
  /\bAuthorization["']?\s{0,5}[:=]\s{0,10}["']?Basic\s{1,10}[A-Za-z0-9+/=]{8,}/gi,
  // HTTP Basic
  /\bBearer\s{1,10}[A-Za-z0-9._~+/=-]{8,}/gi,
  // bearer tokens
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g,
  // JWT
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  // GitHub
  /\bxox[abprso]-[A-Za-z0-9-]{8,}/g,
  // Slack
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bsk_[A-Za-z0-9_]{16,}|\bsk-[A-Za-z0-9_-]{16,}/g,
  // Stripe, API keys
  /\bnpm_[A-Za-z0-9]{30,}/g,
  // npm
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  // GitLab
  /\bAIza[A-Za-z0-9_-]{35}/g,
  // Google API keys
  /\b(?:Set-)?Cookie\s{0,5}:[^\n]*/gi
  // cookie headers (the rest of the line)
];
var URL_CREDENTIALS = /(:\/\/)[^\s/:@]+:[^\s/@]+@/g;
var CODE_PARAMETER = /([?&]code=)[^\s&#"'<>]+/gi;
var ASSIGNMENT = /((?:password|passwd|has[lł]o|token|secret|key|klucz)[\w.-]{0,40}["']?\s{0,20}[:=]\s{0,20})("[^"]*"|'[^']*'|\[ukryte\]|[^\s,;&}\]"']+)/gi;
var KEY_BEGIN = /-----BEGIN [A-Z ]{0,40}KEY(?: BLOCK)?-----/g;
var KEY_END = /-----END [A-Z ]{0,40}KEY(?: BLOCK)?-----/g;
var MAX_TURN_CHARS = 2e4;
function maskKeyBlocks(text) {
  let out = "", from = 0;
  for (; ; ) {
    KEY_BEGIN.lastIndex = from;
    const begin = KEY_BEGIN.exec(text);
    if (!begin) return out + text.slice(from);
    out += text.slice(from, begin.index) + MASK;
    KEY_END.lastIndex = begin.index + begin[0].length;
    const end = KEY_END.exec(text);
    if (!end) return out;
    from = end.index + end[0].length;
  }
}
function redactSecrets(text) {
  let out = maskKeyBlocks(String(text));
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, MASK);
  out = out.replace(URL_CREDENTIALS, `$1${MASK}@`).replace(CODE_PARAMETER, `$1${MASK}`);
  return out.replace(ASSIGNMENT, (whole, head, value) => {
    if (value === MASK) return whole;
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
    return `${head}${quote}${MASK}${quote}`;
  });
}
function records(jsonl) {
  const out = [];
  for (const line of String(jsonl).split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === "object") out.push(entry);
    } catch {
    }
  }
  return out;
}
function textOf(record) {
  if (record.type !== "user" && record.type !== "assistant" || record.isMeta || record.isSidechain || record.isCompactSummary) return "";
  const content = record.message?.content;
  let text = "";
  if (typeof content === "string") text = content.trim();
  else if (Array.isArray(content)) text = content.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n").trim();
  return record.type === "user" && SHELL_OUTPUT.test(text) ? "" : text;
}
function turnsOf(list) {
  const turns = [];
  let lastId = null;
  for (const record of list) {
    const text = textOf(record);
    if (!text) continue;
    const who = record.type === "user" ? "U\u017Cytkownik" : "Claude";
    const id = who === "Claude" && typeof record.message?.id === "string" ? record.message.id : null;
    const last = turns.at(-1);
    if (last && id && id === lastId) last.text += `
${text}`;
    else turns.push({ who, text });
    lastId = id;
  }
  return turns;
}
function shownPath(path, cwd, home) {
  const inside = (base) => {
    const b = base.replace(/[\\/]+$/, "");
    const sep = path[b.length];
    return b && path.startsWith(b) && (sep === "/" || sep === "\\") ? { sep, rest: path.slice(b.length + 1) } : null;
  };
  const relative = inside(cwd);
  if (relative !== null) return relative.rest;
  const underHome = inside(home);
  if (underHome !== null) return `~${underHome.sep}${underHome.rest}`;
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
function filesOf(list, cwd, home) {
  const used = [];
  for (const record of list) {
    const parts = record.type === "assistant" && !record.isSidechain && Array.isArray(record.message?.content) ? record.message.content : [];
    for (const part of parts) {
      if (part?.type !== "tool_use" || !EDIT_TOOLS.has(part.name)) continue;
      const path = part.input?.file_path ?? part.input?.notebook_path;
      if (typeof path !== "string" || !path) continue;
      const shown = redactSecrets(shownPath(path, cwd, home));
      const at2 = used.indexOf(shown);
      if (at2 !== -1) used.splice(at2, 1);
      used.push(shown);
    }
  }
  const kept = [];
  let length = 0;
  for (const path of used.reverse()) {
    if (length + path.length + (kept.length ? 1 : 0) > MAX_FILES_CHARS) break;
    length += path.length + (kept.length ? 1 : 0);
    kept.unshift(path);
  }
  return kept;
}
function tailOf(text, count2) {
  const tail = text.slice(-count2);
  return /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail;
}
function buildSnapshot(transcript, { now = /* @__PURE__ */ new Date(), machine = hostname(), cwd = "", home = homedir2() } = {}) {
  const list = records(transcript);
  const files = filesOf(list, cwd, home);
  const turns = turnsOf(list).slice(-MAX_TURNS).map((t) => `${t.who}: ${tailOf(redactSecrets(t.text), MAX_TURN_CHARS)}`);
  const header = `Autozapis ${now.toISOString()} ${redactSecrets(Array.from(machine).slice(0, MAX_MACHINE_CHARS).join(""))}`;
  const head = `${header}

Pliki:
${files.length ? files.join("\n") : "(brak)"}

Ostatnie tury:`;
  const kept = [];
  let room = MAX_SNAPSHOT_CHARS - head.length;
  for (const line of turns.reverse()) {
    if (line.length + 1 <= room) {
      kept.unshift(line);
      room -= line.length + 1;
      continue;
    }
    if (!kept.length && room > 1) kept.unshift(tailOf(line, room - 1));
    break;
  }
  return [head, ...kept].join("\n");
}

// cli/lib/autosave.mjs
var SETTINGS_FILE = "ustawienia.json";
var STATE_DIR = "autozapis";
var THROTTLE_MS = 6e4;
var TAIL_BYTES = 2e5;
var DEADLINE_MS = 2800;
var STATE_TTL_MS = 90 * 864e5;
var PRUNE_LIMIT = 50;
var isPlain2 = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
function readSettings(kat) {
  const settings = czytaj(kat, SETTINGS_FILE);
  return isPlain2(settings) ? settings : {};
}
function readStates(kat) {
  const dir = join2(kat, STATE_DIR);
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
      usun(join2(kat, STATE_DIR), name);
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
function sessionIds(input, env) {
  const all = [input.session_id, env.CLAUDE_CODE_HOST_SESSION_ID, env.CLAUDE_CODE_SESSION_ID];
  return all.filter((id) => typeof id === "string" && (THREAD_PATTERN.test(id) || CLI_SESSION_PATTERN.test(id)));
}
function findBinding(threads, ids) {
  let best = null;
  for (const [firma, tasks] of Object.entries(threads)) {
    if (!isPlain2(tasks)) continue;
    for (const [zadanie, entry] of Object.entries(tasks)) {
      if (!isPlain2(entry) || typeof entry.sesja !== "string" || !THREAD_PATTERN.test(entry.sesja)) continue;
      if (!ids.includes(entry.sesja) && !(typeof entry.cli === "string" && ids.includes(entry.cli))) continue;
      if (!best || at(entry.czas) > best.at) best = { firma, zadanie, sesja: entry.sesja, at: at(entry.czas) };
    }
  }
  return best && { firma: best.firma, zadanie: best.zadanie, sesja: best.sesja };
}
function readTail(path, bytes = TAIL_BYTES) {
  let fd;
  try {
    if (typeof path !== "string" || !path) throw new Error("no path");
    fd = openSync2(path, "r");
    const size = fstatSync(fd);
    if (!size.isFile()) throw new Error("not a file");
    const start = Math.max(0, size.size - bytes);
    const buffer = Buffer.alloc(size.size - start);
    for (let done = 0; done < buffer.length; ) {
      const n = readSync(fd, buffer, done, buffer.length - done, start + done);
      if (n === 0) break;
      done += n;
    }
    const text = buffer.toString("utf8");
    if (start === 0) return text;
    const newline = text.indexOf("\n");
    return newline === -1 ? "" : text.slice(newline + 1);
  } catch {
    throw new Stan("BRAK_ZAPISU_SESJI");
  } finally {
    if (fd !== void 0) closeSync2(fd);
  }
}
function errorLabel(e) {
  const state = e instanceof Stan ? e.stan : "BLAD";
  const kod2 = e instanceof Stan && typeof e.dane?.kod === "string" ? `:${e.dane.kod}` : "";
  return `${state}${kod2}`.replace(/[^A-Za-z0-9_:]/g, "").slice(0, 60) || "BLAD";
}
function within(promise, ms) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Stan("LIMIT_CZASU")), Math.max(1, ms));
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
async function saveSnapshot(binding, input, makeDeps, deadline, tailBytes, now) {
  const transcript = readTail(input.transcript_path, tailBytes);
  const machine = hostname2();
  const tekst = buildSnapshot(transcript, { now, machine, cwd: typeof input.cwd === "string" ? input.cwd : "" });
  const { client } = await openCdc(makeDeps(binding.firma), { timeoutMs: Math.max(1, deadline - Date.now()) });
  await cdc(() => client.contextPut(binding.zadanie, "snapshot", { tekst, maszyna: machine }));
}
async function runAutosave({ input, env, makeDeps, now = () => /* @__PURE__ */ new Date(), tailBytes = TAIL_BYTES, deadlineMs = DEADLINE_MS }) {
  const deadline = Date.now() + deadlineMs;
  try {
    const kat = katalog(env);
    if (readSettings(kat).autozapis !== true) return "WYLACZONY";
    const binding = findBinding(readThreads(kat), sessionIds(input, env));
    if (!binding) return "NIEPOWIAZANA";
    przygotujKatalog(kat);
    const dir = join2(kat, STATE_DIR);
    przygotujKatalog(dir);
    const previous = czytaj(dir, `${binding.sesja}.json`);
    const kept = isPlain2(previous) ? { ostatniSukces: previous.ostatniSukces, ostatniBlad: previous.ostatniBlad } : {};
    const since = now().getTime() - at(previous?.proba);
    if (input.hook_event_name !== "SessionEnd" && since >= 0 && since < THROTTLE_MS) return "DLAWIK";
    const proba = now().toISOString();
    zapisz(dir, `${binding.sesja}.json`, { ...kept, proba });
    try {
      await within(saveSnapshot(binding, input, makeDeps, deadline, tailBytes, now()), deadline - Date.now());
      zapisz(dir, `${binding.sesja}.json`, { proba, ostatniSukces: now().toISOString() });
      try {
        pruneStates(kat, readStates(kat), now());
      } catch {
      }
      return "ZAPISANO";
    } catch (e) {
      const label = errorLabel(e);
      zapisz(dir, `${binding.sesja}.json`, { proba, ostatniSukces: kept.ostatniSukces, ostatniBlad: label });
      return label;
    }
  } catch (e) {
    return errorLabel(e);
  }
}

// cli/lib/api.mjs
var DOMYSLNA_KONF = fileURLToPath(new URL("../../konfiguracja.json", import.meta.url));
function wczytajKonfiguracje(env = process.env) {
  let k = {};
  try {
    k = JSON.parse(readFileSync2(env.COGNIFLY_KONFIGURACJA || DOMYSLNA_KONF, "utf8"));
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
var FLAGI = ["autozapis"];
var FLAGI_NAUKI = [...FLAGI, "firma", "zostaw-notatke"];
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

// hooks/autozapis.mjs
var HARD_LIMIT_MS = 3e3;
function parseInput(text) {
  try {
    const input = JSON.parse(text);
    return input && typeof input === "object" && !Array.isArray(input) ? input : {};
  } catch {
    return {};
  }
}
setTimeout(() => process.exit(0), HARD_LIMIT_MS);
try {
  const env = process.env;
  const input = parseInput(await readStdin(process.stdin));
  const makeDeps = (firma) => sessionDeps(kontekst(env, { firma }, AbortSignal.timeout(DEADLINE_MS)));
  await runAutosave({ input, env, makeDeps });
} catch {
}
process.exit(0);
