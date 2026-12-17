// What the skills screen and the agent choice at a task do: ask the
// Heartwood client and the daemon, ask CDC and shape the answers for the
// windows. The controller wires the dependencies; refusals become
// `RefusalError` with a Polish text, nothing else reaches a window.
import { CdcError, type CdcAgent, type CdcClient, type CdcMeItem, type ReleaseFile, type ReleasePreview, type ReleaseTarget } from '@cognifly/wspolne/cdc';
import type { CatalogEntry, OrgFinding } from './catalog.js';
import { ApiError, AppError, RefusalError, errorCode } from './errors.js';
import {
  disabledAgents, findingItems, firmItems, galleryItems, offers, type DisabledAgent, type FindingItem, type FirmItem, type GalleryItem,
  type OfferItem,
} from './gallery.js';
import { hwError, type HwBrowse, type HwReply, type HwRequest, type HwStatus, parseBrowse } from './heartwood.js';
import type { KeyValueStore } from './storage.js';
import {
  agentChoices, companyFolderReady, hasUnsent, parseSkillsList, readDefaultAgent, reportLines, skillsError,
  sourceLocations, sourcesOfLevel, unsentPaths, writeDefaultAgent, type AgentChoice, type SkillsList,
  type SourceRow,
} from './skills.js';
import type { HwInfo } from './heartwood.js';
import { clip } from './text.js';

/** Shown instead of the screen while the company's files are not running. */
export const NOT_READY_NOTE = 'Folder plików firmy nie jest gotowy. Otwórz „Pliki”: tam jest napisane, czego brakuje (folder firmy albo uruchomiona usługa Heartwood).';

/** A source with whether it has changes not sent to Heartwood and whether this person may release it. */
export interface SourceView extends SourceRow { unsent: boolean; canRelease: boolean }

/** Everything the skills screen shows. */
export interface SkillsView {
  /** The company's folder is running; without it nothing else is filled. */
  ready: boolean;
  /** Why something is missing (not ready, the client failed), or `null`. */
  note: string | null;
  list: SkillsList | null;
  /** Installed items (from the client's list). */
  items: GalleryItem[];
  /** "Dostępne": the company's catalog without what the company (or, for a member, the person) already has. */
  offers: OfferItem[];
  /** Why "Dostępne" is empty or incomplete (no access to the catalog, the Platforma failed), or `null`. */
  catalogNote: string | null;
  /** "Do zamówienia": skills MCS found and has not accepted yet; `null` hides the filter (the Platforma did not list them). */
  findings: FindingItem[] | null;
  /** The person is the company's admin (installs for the company). */
  admin: boolean;
  /** Agents turned off for everyone that the person may turn on again. */
  disabled: DisabledAgent[];
  /** Why CDC's part is missing (notes, who released, switches for everyone), or `null`. */
  cdcNote: string | null;
  sources: SourceView[];
  /** The agent last chosen for this company, if still usable. */
  defaultAgent: string | null;
}

/** What the preview shows of an installed item. */
export interface ItemText {
  /** The main file without its header, at most 20 000 characters. */
  text: string;
  /** The text was cut. */
  truncated: boolean;
  /** Files of a skill (`[]` for an agent). */
  files: string[];
  /** There are more files than listed. */
  more: boolean;
}

/** A catalog item to install or upgrade for the company. */
export interface CatalogTarget { kind: 'skill' | 'agent'; key: string }

/** What the window hears after installing or upgrading for the company. */
export interface FirmInstallResult { title: string; ok: boolean; report: string[] }

/** An item to turn off or on for the person. */
export interface OffTarget { kind: 'skill' | 'agent'; id: string; name: string }

/** The agent choice at a task. */
export interface ChoicesView { ready: boolean; choices: AgentChoice[]; defaultAgent: string | null }

/** What the service needs from the controller. */
export interface SkillsDeps {
  store: KeyValueStore;
  /** Active company id and the person's `sub` (`''` when unknown). */
  company(): string;
  sub(): string;
  info(): Promise<HwInfo>;
  /** Daemon status, `null` when it cannot be read. */
  status(): Promise<HwStatus | null>;
  /** One daemon call with refusals turned into errors. */
  hwCall(req: HwRequest): Promise<HwReply>;
  /** The Heartwood client's `skille` in the company folder; rejects with a code. */
  runSkills(update: string | null): Promise<{ code: number; stdout: string }>;
  /** Reads an installed item from the company folder (`heartwood_item_text`); rejects with a code. */
  readItem(kind: 'skill' | 'agent', name: string): Promise<unknown>;
  /** CDC client of the company; throws a `RefusalError` when tasks are not in CDC. */
  cdc(): Promise<CdcClient>;
  /** The company's catalog in the Platforma (`GET /catalog`); throws `ApiError`. */
  catalog(): Promise<CatalogEntry[]>;
  /** Findings MCS has not accepted yet (`GET /catalog/findings`); throws `ApiError`. */
  findings(): Promise<OrgFinding[]>;
  /** Asks MCS to accept a finding for the company (`POST /catalog/requests`); throws `ApiError`. */
  requestFinding(source: string, path: string): Promise<void>;
  /** The person's role in the company from the Platforma's `GET /me`, `null` when it said none. */
  platformRole(): string | null;
  log?(line: string): void;
}

/**
 * Skills and agents of the active company.
 *
 * Call: `new SkillsService(deps)`; then its methods from rpc handlers.
 * Expects: dependencies bound to the current session and company.
 * Output: plain data for the windows.
 */
export class SkillsService {
  /**
   * Call: `new SkillsService(deps)`.
   * Expects: the dependencies.
   * Output: the service.
   */
  constructor(private readonly deps: SkillsDeps) {}

  /**
   * Tells whether the company's folder runs.
   *
   * Call: `await this.ready()`.
   * Output: true when `companyFolderReady`.
   */
  private async ready(): Promise<boolean> {
    return companyFolderReady(await this.deps.info().catch(() => ({ state: 'no_service', root: '' }) as const));
  }

  /**
   * Runs the client's list for the company.
   *
   * Call: `await this.clientList()`.
   * Output: the parsed list and `null` note, or `null` and a note
   * when the client is missing, slow or answers something unreadable.
   */
  private async clientList(): Promise<{ list: SkillsList | null; note: string | null }> {
    try {
      const out = await this.deps.runSkills(null);
      const list = parseSkillsList(out.stdout);
      if (list) return { list, note: null };
      return { list: null, note: 'Nie udało się odczytać listy skilli. Sprawdź, czy Heartwood jest aktualny.' };
    } catch (e) {
      this.deps.log?.(`skills list: ${errorCode(e)}`);
      return { list: null, note: clientNote(errorCode(hwError(e))) };
    }
  }

  /**
   * What CDC says about the right to release each item.
   *
   * Call: `await this.rights()`.
   * Output: `kind:scope:handle` to `canRelease` for every item CDC listed
   * with that field; empty when CDC is older, unreachable or silent (the
   * caller then falls back to the role, and CDC's refusal stays final).
   */
  private async rights(): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    try {
      const cdc = await this.deps.cdc();
      const [agents, skills] = await Promise.all([cdc.agents(), cdc.skills()]);
      for (const [kind, items] of [['agent', agents], ['skill', skills]] as const) {
        for (const i of items) if (typeof i.canRelease === 'boolean') out.set(`${kind}:${i.scope}:${i.handle}`, i.canRelease);
      }
    } catch {
      // no rights known: the role decides what is shown
    }
    return out;
  }

  /**
   * The person's role in the company, read from CDC.
   *
   * Call: `await this.role()`.
   * Output: `'admin'`, `'member'` or `null` when CDC does not answer (then
   * nothing is hidden: CDC still refuses a release with `ADMIN_ONLY`).
   */
  private async role(): Promise<string | null> {
    try {
      return await (await this.deps.cdc()).myRole();
    } catch {
      return null;
    }
  }

  /**
   * Reads the sources the person can edit.
   *
   * Call: `await this.sources(status)`.
   * Output: one source per skill folder and agent file found in the
   * spaces that exist on this computer; a level the daemon cannot read
   * is skipped.
   */
  private async sources(status: HwStatus | null): Promise<SourceView[]> {
    const here = new Set((status?.spaces ?? []).map((s) => s.space));
    const out: SourceView[] = [];
    const role = await this.role();
    const rights = await this.rights();
    for (const loc of sourceLocations(this.deps.sub())) {
      if (!here.has(loc.space)) continue;
      const level = await this.browse(loc.space, loc.folder);
      if (!level) continue;
      for (const s of sourcesOfLevel(level, loc.kind, loc.scope)) out.push({ ...s, unsent: hasUnsent(status, s), canRelease: rights.get(`${loc.kind}:${loc.scope}:${s.handle}`) ?? (loc.scope === 'osoba' || role !== 'member') });
    }
    return out;
  }

  /**
   * Reads one folder level from the daemon.
   *
   * Call: `await this.browse('ws:claude', '')`.
   * Output: the level, or `null` when the daemon refuses or answers
   * something unreadable.
   */
  private async browse(space: string, folder: string): Promise<HwBrowse | null> {
    try {
      return parseBrowse(await this.deps.hwCall({ cmd: 'files', space, ...(folder ? { folder } : {}) }));
    } catch {
      return null;
    }
  }

  /**
   * Builds the whole screen.
   *
   * Call: rpc `skills.list`.
   * Expects: nothing.
   * Output: the view; without a running company folder only `ready:
   * false` and a note. CDC trouble only empties the agents (with a note).
   * The findings are read next to the catalog; any failure only hides
   * "Do zamówienia".
   */
  async view(): Promise<SkillsView> {
    const company = this.deps.company();
    const none = { list: null, items: [], offers: [], catalogNote: null, findings: null, admin: false, disabled: [], cdcNote: null, sources: [], defaultAgent: null };
    if (!(await this.ready())) return { ready: false, note: NOT_READY_NOTE, ...none };
    const [{ list, note }, status, catalog, found, role] = await Promise.all([
      this.clientList(), this.deps.status(), this.catalog(), this.findings(), this.adminRole(),
    ]);
    const admin = role === 'admin';
    let agents: CdcAgent[] = [];
    let me: CdcMeItem[] = [];
    let firm: FirmItem[] = [];
    let cdcNote: string | null = null;
    try {
      const cdc = await this.deps.cdc();
      const [a, m, skills] = await Promise.all([cdc.agents(), cdc.meItems().catch(() => []), admin ? cdc.skills() : Promise.resolve([])]);
      [agents, me, firm] = [a, m, firmItems(skills, a)];
    } catch (e) {
      const why = e instanceof RefusalError ? (e.text ?? 'CDC nie odpowiada.') : skillsError(e);
      cdcNote = `Bez notatek do wydań i przełączników dla całej firmy: ${why}`;
    }
    const sources = await this.sources(status);
    const items = galleryItems(list?.rows ?? [], me, agents, sources, catalog.entries);
    // Without CDC's lists nothing tells what the company already has: "Dostępne" would offer it all again.
    const offered = cdcNote === null ? offers(catalog.entries, { admin, firm, mine: me }) : [];
    return {
      ready: true, note, list, items, offers: offered,
      catalogNote: catalog.note ?? (cdcNote === null ? null : 'Bez CDC nie wiadomo, co firma już ma. Odśwież, gdy CDC odpowie.'),
      findings: found === null ? null : findingItems(found, admin),
      admin, disabled: disabledAgents(agents, items), cdcNote, sources,
      defaultAgent: this.usableDefault(list, company),
    };
  }

  /**
   * Reads the company's catalog.
   *
   * Call: `await this.catalog()`.
   * Output: the entries and `null` note; on a failure no entries and
   * the note "Brak dostępu do katalogu" (403: no CDC licence) or "Nie
   * udało się wczytać katalogu" (anything else). "Zainstalowane" does not
   * depend on it.
   */
  private async catalog(): Promise<{ entries: CatalogEntry[]; note: string | null }> {
    try {
      return { entries: await this.deps.catalog(), note: null };
    } catch (e) {
      this.deps.log?.(`catalog: ${errorCode(e)}`);
      return { entries: [], note: catalogNote(e) };
    }
  }

  /**
   * Reads the findings MCS has not accepted yet.
   *
   * Call: `await this.findings()`.
   * Output: the findings; `null` for any failure (an older Platforma
   * answers 400, 403 or 404, a person without a licence 403; a login
   * that ended shows in the catalog's note, which fails the same way).
   * Nothing else on the screen depends on it.
   */
  private async findings(): Promise<OrgFinding[] | null> {
    try {
      return await this.deps.findings();
    } catch (e) {
      this.deps.log?.(`findings: ${errorCode(e)}`);
      return null;
    }
  }

  /**
   * Asks MCS to accept a finding for the company ("Poproś MCS o przyjęcie").
   *
   * Call: rpc `skills.requestFinding` with `{ source, path }`.
   * Expects: a finding the screen listed; the Platforma checks again that
   * the person is the company's admin and that the finding can be asked for.
   * Output: none.
   * Throws: `RefusalError('REQUEST_FINDING')` with the refusal in Polish
   * (`findingRequestError`); session and network errors as they are.
   */
  async requestFinding(source: string, path: string): Promise<{ ok: true }> {
    try {
      await this.deps.requestFinding(source, path);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      this.deps.log?.(`request finding: ${e.status} ${e.code}`);
      throw new RefusalError('REQUEST_FINDING', findingRequestError(e));
    }
    return { ok: true };
  }

  /**
   * The person's role, for what "Dostępne" offers.
   *
   * Call: `await this.adminRole()`.
   * Output: the role the Platforma gave in `GET /me`, else CDC's
   * (`GET /orgs/{org}/me`), else `null` (then nothing is offered to
   * install; CDC refuses a non-admin anyway).
   */
  private async adminRole(): Promise<string | null> {
    return this.deps.platformRole() ?? await this.role();
  }

  /**
   * Installs a catalog item for the whole company, then downloads.
   *
   * Call: rpc `skills.install` with `{ kind, key }`.
   * Expects: a catalog key the screen listed (CDC checks again that the
   * company may have it and that the person is its admin).
   * Output: the item's title and the client's report of `skille
   * aktualizuj` (empty when the company folder does not run).
   * Throws: `RefusalError('INSTALL')` with CDC's refusal in Polish.
   */
  async installForFirm(target: CatalogTarget): Promise<FirmInstallResult> {
    let title: string;
    try {
      title = (await (await this.deps.cdc()).installFromCatalog(target.kind, target.key)).title;
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('INSTALL', installError(e));
    }
    return { title, ...await this.afterFirmChange() };
  }

  /**
   * Moves a catalog item of the company to the catalog's latest version,
   * then downloads.
   *
   * Call: rpc `skills.upgrade` with `{ kind, key }`.
   * Expects: the key of an item the company has. Both kinds are moved
   * with CDC's `upgrade` of the company's newest row of that key: an
   * agent's pinned skills follow it; a skill keeps its id, audience and
   * the people's opt-outs (CDC adds a row of the new version only when an
   * agent pins the old one, and gives people just the newest). A CDC
   * without the skill route (404 before its release) gets the old way:
   * the latest version installed next to the old one.
   * Output: as `installForFirm`.
   * Throws: `RefusalError('UPGRADE')` with CDC's refusal in Polish, also
   * when the company has no such item.
   */
  async upgradeForFirm(target: CatalogTarget): Promise<FirmInstallResult> {
    let title: string;
    try {
      const cdc = await this.deps.cdc();
      const row = (await (target.kind === 'skill' ? cdc.skills() : cdc.agents()))
        .filter((a) => a.source === 'katalog' && a.scope === 'firma' && (a.catalogKey === target.key || a.catalogKey?.replace(/-v\d+$/, '') === target.key))
        .sort((a, b) => (b.catalogVersion ?? 0) - (a.catalogVersion ?? 0))[0];
      if (!row) throw new RefusalError('UPGRADE', target.kind === 'skill' ? 'Firma nie ma tego skilla. Odśwież listę.' : 'Firma nie ma tego agenta. Odśwież listę.');
      if (target.kind === 'agent') title = (await cdc.upgradeAgent(row.id)).title;
      else title = (await skillUpgrade(cdc, row.id, target.key)).title;
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('UPGRADE', installError(e));
    }
    return { title, ...await this.afterFirmChange() };
  }

  /**
   * Removes a catalog item from the whole company for good, then
   * downloads (the client deletes from disk what CDC no longer gives).
   *
   * Call: rpc `skills.uninstall` with `{ kind, id, name }`.
   * Expects: the CDC id of an item the screen offered to remove. CDC's
   * company list is read first: only a catalog item of the company is
   * deleted, so a company item from Heartwood (with its releases) is
   * never removed here. CDC checks the admin role again and takes a
   * removed skill out of the company's agents.
   * Output: as `afterFirmChange`.
   * Throws: `RefusalError('UNINSTALL')` with CDC's refusal in Polish, also
   * when the company has no such catalog item.
   */
  async uninstallForFirm(target: OffTarget): Promise<{ ok: boolean; report: string[] }> {
    try {
      const cdc = await this.deps.cdc();
      const listed = (await (target.kind === 'agent' ? cdc.agents() : cdc.skills())).find((x) => x.id === target.id);
      if (!listed) throw new RefusalError('UNINSTALL', 'Firma nie ma już tej pozycji. Odśwież listę.');
      if (listed.source !== 'katalog' || listed.scope !== 'firma') throw new RefusalError('UNINSTALL', 'Tu usuwasz z firmy tylko pozycje z katalogu MCS.');
      await cdc.deleteItem(target.kind, target.id);
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('UNINSTALL', uninstallError(e));
    }
    this.deps.log?.(`skills uninstall: ${target.kind} ${target.name}`);
    return this.afterFirmChange();
  }

  /**
   * Brings the disk in line after a change for the company.
   *
   * Call: `await this.afterFirmChange()`.
   * Output: the client's report of `skille aktualizuj`; `ok: false` with
   * a line when the folder does not run or the client fails (the change
   * in CDC stays).
   */
  private async afterFirmChange(): Promise<{ ok: boolean; report: string[] }> {
    if (!(await this.ready())) return { ok: false, report: [NOT_READY_NOTE] };
    try {
      return await this.update('');
    } catch (e) {
      return { ok: false, report: [e instanceof RefusalError && e.text ? e.text : 'Nie udało się pobrać zmian.'] };
    }
  }

  /**
   * Turns a company or MCS item off or on for the person, then brings
   * the disk in line.
   *
   * Call: rpc `skills.setOff` with `{ kind, id, name, off }`.
   * Expects: the CDC id and the name on disk of a card (the Rust side
   * checks the name again).
   * Output: the client's report of `skille aktualizuj <name>`.
   * Throws: `RefusalError` with a Polish text when CDC refuses (the
   * disk is then left alone) or the client cannot run.
   */
  async setOff(target: OffTarget, off: boolean): Promise<{ ok: boolean; report: string[] }> {
    if (!(await this.ready())) throw new RefusalError('NOT_READY', NOT_READY_NOTE);
    try {
      await (await this.deps.cdc()).setItemOff(target.kind, target.id, off);
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('ITEM_OFF', offError(e));
    }
    return this.update(target.name);
  }

  /**
   * Reads what an installed item says, for its preview.
   *
   * Call: rpc `skills.text` with `{ kind, name }`.
   * Expects: the name on disk of a card.
   * Output: the text without its header (cut) and the skill's files.
   * Throws: `RefusalError('NOT_ON_DISK')` when the item is not on disk,
   * `RefusalError('ITEM_TEXT')` when it cannot be read.
   */
  async text(kind: 'skill' | 'agent', name: string): Promise<ItemText> {
    if (!(await this.ready())) throw new RefusalError('NOT_READY', NOT_READY_NOTE);
    let raw: unknown;
    try {
      raw = await this.deps.readItem(kind, name);
    } catch (e) {
      const code = errorCode(hwError(e));
      if (code === 'NOT_FOUND') throw new RefusalError('NOT_ON_DISK', 'Pobierz, żeby zobaczyć treść.');
      this.deps.log?.(`skills text: ${code}`);
      throw new RefusalError('ITEM_TEXT', 'Nie udało się odczytać treści z dysku.');
    }
    const out = parseItemText(raw);
    if (!out) throw new RefusalError('ITEM_TEXT', 'Nie udało się odczytać treści z dysku.');
    return out;
  }

  /**
   * The remembered agent when it can still be used.
   *
   * Call: `this.usableDefault(list, company)`.
   * Output: the name, or `null` when none is stored or the agent is not
   * among the company's agents any more.
   */
  private usableDefault(list: SkillsList | null, company: string): string | null {
    const name = readDefaultAgent(this.deps.store, company);
    return name !== null && agentChoices(list?.rows ?? []).some((c) => c.name === name) ? name : null;
  }

  /**
   * The agents to choose from at a task.
   *
   * Call: rpc `skills.choices`.
   * Output: the choices from the client's list (no CDC call); empty
   * with `ready: false` when the company's folder does not run.
   */
  async choices(): Promise<ChoicesView> {
    if (!(await this.ready())) return { ready: false, choices: [], defaultAgent: null };
    const { list } = await this.clientList();
    return { ready: true, choices: agentChoices(list?.rows ?? []), defaultAgent: this.usableDefault(list, this.deps.company()) };
  }

  /**
   * Downloads from the company's CDC with the Heartwood client.
   *
   * Call: rpc `skills.update` with `name` for one item, `''` for all.
   * Expects: a valid name (the Rust side checks it again).
   * Output: the client's report lines, and `ok` for exit code 0.
   * Throws: `RefusalError` with a Polish text for a missing client,
   * a time out and the like.
   */
  async update(name: string): Promise<{ ok: boolean; report: string[] }> {
    if (!(await this.ready())) throw new RefusalError('NOT_READY', NOT_READY_NOTE);
    try {
      const out = await this.deps.runSkills(name);
      return { ok: out.code === 0, report: reportLines(out.stdout) };
    } catch (e) {
      this.deps.log?.(`skills update: ${errorCode(e)}`);
      throw new RefusalError('SKILLS_CLIENT', clientNote(errorCode(hwError(e))));
    }
  }

  /**
   * Turns an agent on or off in CDC.
   *
   * Call: rpc `skills.agentStatus`.
   * Expects: an agent id the person sees and the new status; the
   * version is read just before, so a change by someone else in
   * between gives `VERSION_CONFLICT`.
   * Output: the agent as CDC returns it.
   * Throws: `RefusalError` with CDC's refusal in Polish (admin only,
   * plan limit, no plan, plan source unavailable).
   */
  async setAgentStatus(id: string, status: 'aktywny' | 'wylaczony'): Promise<CdcAgent> {
    const cdc = await this.deps.cdc();
    try {
      const agent = (await cdc.agents()).find((a) => a.id === id);
      if (!agent) throw new RefusalError('NOT_FOUND', 'Nie znaleziono tego agenta. Odśwież listę.');
      return await cdc.setAgentStatus(id, status, agent.version);
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('AGENT_STATUS', skillsError(e));
    }
  }

  /**
   * Remembers the agent chosen for the company.
   *
   * Call: rpc `skills.setDefaultAgent`; `null` clears.
   * Output: none.
   */
  setDefaultAgent(name: string | null): void {
    writeDefaultAgent(this.deps.store, this.deps.company(), name);
  }

  /**
   * Checks that a source belongs to a place the person edits.
   *
   * Call: `await this.knownSource(target)`.
   * Output: the source as listed now (with its space and path).
   * Throws: `AppError('BAD_REQUEST')` for a source that is not there.
   */
  private async knownSource(target: ReleaseTarget): Promise<SourceView> {
    const found = (await this.sources(await this.deps.status())).find((s) => s.kind === target.kind && s.scope === target.scope && s.handle === target.handle);
    if (!found) throw new AppError('BAD_REQUEST');
    return found;
  }

  /**
   * Sends the person's unsent changes of a source to Heartwood.
   *
   * Call: rpc `skills.sendChanges`.
   * Expects: a source that is listed now.
   * Output: how many paths were sent.
   * Throws: `AppError` of the daemon's refusal.
   */
  async sendChanges(target: ReleaseTarget): Promise<{ sent: number }> {
    const source = await this.knownSource(target);
    const paths = unsentPaths(await this.deps.status(), source);
    if (paths.length === 0) return { sent: 0 };
    await this.deps.hwCall({ cmd: 'send', space: source.space, paths, keepLock: false } as HwRequest);
    return { sent: paths.length };
  }

  /**
   * Asks CDC what releasing a source would do.
   *
   * Call: rpc `skills.preview`.
   * Expects: a source that is listed now.
   * Output: CDC's preview and whether the person still has unsent
   * changes there.
   * Throws: `RefusalError` with CDC's refusal in Polish.
   */
  async preview(target: ReleaseTarget): Promise<{ preview: ReleasePreview; unsent: boolean }> {
    const source = await this.knownSource(target);
    try {
      const preview = await (await this.deps.cdc()).previewSource({ kind: source.kind, scope: source.scope, handle: source.handle });
      return { preview, unsent: hasUnsent(await this.deps.status(), source) };
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('PREVIEW', skillsError(e));
    }
  }

  /**
   * Releases exactly the files of the preview.
   *
   * Call: rpc `skills.release`.
   * Expects: a source that is listed now, the files unchanged from the
   * preview and an optional note.
   * Output: the number of the new release.
   * Throws: `RefusalError` with CDC's refusal in Polish (also when the
   * checks reject the release).
   */
  async release(target: ReleaseTarget, files: ReleaseFile[], note?: string): Promise<{ n: number }> {
    const source = await this.knownSource(target);
    try {
      return await (await this.deps.cdc()).releaseSource({ kind: source.kind, scope: source.scope, handle: source.handle }, files, note);
    } catch (e) {
      throw e instanceof RefusalError ? e : new RefusalError('RELEASE', skillsError(e));
    }
  }
}

/** Longest preview text kept (the Rust side cuts to the same). */
const TEXT_CHARS = 20_000;
/** Most files of a skill listed. */
const FILES_MAX = 200;

/**
 * Reads the answer of `heartwood_item_text`.
 *
 * Call: `parseItemText(value)`.
 * Output: the preview, cut again to its limits; `null` when the answer
 * has no text.
 */
export function parseItemText(v: unknown): ItemText | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.text !== 'string') return null;
  const files = (Array.isArray(r.files) ? r.files : []).filter((f): f is string => typeof f === 'string').map((f) => clip(f, 200));
  const chars = Array.from(r.text);
  return {
    text: chars.length > TEXT_CHARS ? chars.slice(0, TEXT_CHARS).join('') : r.text,
    truncated: r.truncated === true || chars.length > TEXT_CHARS,
    files: files.slice(0, FILES_MAX),
    more: r.more === true || files.length > FILES_MAX,
  };
}

/**
 * Polish text of a refused "U mnie" switch.
 *
 * Call: `offError(e)` in a `catch`.
 * Output: the text for 404 (the person does not get the item), 400
 * `OWN_ITEM` and `REQUIRED`, 403 `PERSON_ONLY`; any other failure as
 * `skillsError`.
 */
export function offError(e: unknown): string {
  if (e instanceof CdcError) {
    if (e.status === 404) return 'Nie dostajesz już tej pozycji. Odśwież listę.';
    if (e.status === 400 && e.dane.reason === 'OWN_ITEM') return 'Swojej pozycji nie wyłączasz przełącznikiem „Włączony u mnie”.';
    if (e.status === 400 && e.dane.reason === 'REQUIRED') return 'Firma wymaga tej pozycji, więc nie można jej wyłączyć.';
    if (e.status === 403 && (e.dane.reason === 'PERSON_ONLY' || e.code === 'PERSON_ONLY')) return 'Pozycję wyłącza u siebie tylko sama osoba, na swoim koncie.';
  }
  return skillsError(e);
}

/**
 * Polish text of a catalog that could not be read.
 *
 * Call: `catalogNote(e)`.
 * Output: "Brak dostępu do katalogu…" for a 403 of the Platforma (no CDC
 * licence, or no access to the company), "Nie udało się wczytać
 * katalogu…" for anything else.
 */
export function catalogNote(e: unknown): string {
  if (e instanceof ApiError && e.status === 403) return 'Brak dostępu do katalogu. Katalog MCS widzi osoba z licencją CDC w tej firmie.';
  return 'Nie udało się wczytać katalogu. Zainstalowane działa dalej; spróbuj „Odśwież”.';
}

/**
 * Polish text of a refused request to MCS to accept a finding.
 *
 * Call: `findingRequestError(e)` in a `catch`.
 * Output: the text for the Platforma's refusals of `POST /catalog/requests`:
 * 403 not an admin, 404 gone from the source, 409 `REQUEST_PENDING`,
 * `ALREADY_AVAILABLE` and `TOO_MANY_REQUESTS`; any other as the app's
 * general text. The screen reads the list again after every answer.
 */
export function findingRequestError(e: ApiError): string {
  if (e.status === 403) return 'Prosić MCS może tylko admin firmy.';
  if (e.status === 404) return 'Tego skilla nie ma już w źródle. Odśwież listę.';
  if (e.status === 409 && e.code === 'REQUEST_PENDING') return 'Prośba już wysłana.';
  if (e.status === 409 && e.code === 'ALREADY_AVAILABLE') return 'MCS już przyjął ten skill. Odśwież listę.';
  if (e.status === 409 && e.code === 'TOO_MANY_REQUESTS') return 'Firma ma za dużo otwartych próśb do MCS.';
  return skillsError(e);
}

/**
 * Polish text of a refused install or upgrade for the company.
 *
 * Call: `installError(e)` in a `catch`.
 * Output: the text for CDC's refusals of `skills|agents/install` and
 * `agents/{id}/upgrade`: 409 with the handle taken by a company skill or
 * with the version already installed, 400 for an item not available to
 * the company or withdrawn, 403 for a person without the admin role,
 * 502 for a package that differs from the catalog; any other as
 * `skillsError`.
 */
/**
 * Moves a catalog skill of the company to the latest version.
 *
 * Call: `await skillUpgrade(cdc, id, key)`.
 * Output: CDC's answer to `upgradeSkill`; a CDC without that route (404
 * or 501, before its release) gets the old way: the latest version
 * installed next to the old one with `installFromCatalog`.
 */
async function skillUpgrade(cdc: CdcClient, id: string, key: string): ReturnType<CdcClient['upgradeSkill']> {
  try {
    return await cdc.upgradeSkill(id);
  } catch (e) {
    if (e instanceof CdcError && (e.status === 404 || e.status === 501)) return cdc.installFromCatalog('skill', key);
    throw e;
  }
}

export function installError(e: unknown): string {
  if (e instanceof CdcError) {
    const field = e.dane.field;
    if (e.status === 409 && field === 'handle') return 'Nazwa tej pozycji jest już zajęta w firmie (np. przez skill firmy o tej samej nazwie). Zmień nazwę skilla firmy albo poproś MCS o inną nazwę.';
    if (e.status === 409 && (field === 'catalogKey' || field === 'version')) return 'Ta wersja jest już zainstalowana w firmie. Odśwież listę.';
    if (e.status === 400 && field === 'catalogKey') return 'Tej pozycji nie ma w katalogu albo firma nie ma do niej dostępu. Odśwież listę.';
    if (e.status === 400 && field === 'tools') return 'Nowa wersja agenta nie ma żadnego z narzędzi, które firma mu zostawiła. Zmień narzędzia agenta w panelu firmy.';
    if (e.status === 400 && field === 'source') return 'Ten agent nie pochodzi z katalogu MCS.';
    if (e.status === 403 && (e.dane.reason === 'ADMIN_ONLY' || e.code === 'FORBIDDEN' || e.code === 'ADMIN_ONLY')) return 'Instalować dla firmy może tylko admin firmy.';
    if (e.status === 502 && e.code === 'CATALOG_INVALID') return 'Paczka w katalogu nie zgadza się z opisem. Zgłoś to MCS.';
  }
  return skillsError(e);
}

/**
 * Polish text of a refused removal from the company.
 *
 * Call: `uninstallError(e)` in a `catch`.
 * Output: the text for CDC's refusals of `DELETE /skills|agents/{id}`:
 * 403 for a person without the admin role, 404 for an item already
 * gone; any other as `skillsError`.
 */
export function uninstallError(e: unknown): string {
  if (e instanceof CdcError) {
    if (e.status === 403 && (e.dane.reason === 'ADMIN_ONLY' || e.code === 'FORBIDDEN' || e.code === 'ADMIN_ONLY')) return 'Usuwać z firmy może tylko admin firmy.';
    if (e.status === 404) return 'Firma nie ma już tej pozycji. Odśwież listę.';
  }
  return skillsError(e);
}

/**
 * Polish text for a failure of the Heartwood client run.
 *
 * Call: `clientNote(code)`.
 * Output: the text for `NOT_INSTALLED`, `NOT_RUNNING`, `TIMEOUT`; a
 * general one for any other code.
 */
export function clientNote(code: string): string {
  switch (code) {
    case 'NOT_INSTALLED': return 'Heartwood nie jest zainstalowany na tym komputerze.';
    case 'NOT_RUNNING': return 'Heartwood nie działa. Poczekaj chwilę i odśwież.';
    case 'TIMEOUT': return 'Heartwood nie odpowiedział na czas. Pobieranie mogło się przerwać; kliknij Pobierz jeszcze raz.';
    default: return 'Nie udało się uruchomić klienta Heartwood. Sprawdź, czy jest aktualny.';
  }
}
