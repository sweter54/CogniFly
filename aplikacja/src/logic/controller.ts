// Brain of the background window: owns config, session, polling,
// notifications and the rpc handlers. Platform effects are injected
// as ports, so the whole flow is unit-tested without Tauri.
import { TASK_ID_PATTERN, THREAD_PATTERN, type FileServer, type Task, type TaskState } from '@cognifly/wspolne/api';
import type { CdcClient, CdcNotification, ContextMeta, ReleaseFile, ReleaseTarget } from '@cognifly/wspolne/cdc';
import { komunikat, type ErrorCode } from '@cognifly/wspolne/odpowiedzi';
import type { InboxView, Methods, Screen } from '../windows/protocol.js';
import {
  accessMessage, ACCESS_EVERY_MS, checkAccess, companyChoiceMessage, companySwitchedMessage, isLicenceError, licenceMessage,
  LOGOUT_REASONS, type Access, type CompanyFit,
} from './access.js';
import { badgeCount } from './actions.js';
import { ApiClient, type Me, type Membership } from './api.js';
import type { Licence } from './company-rows.js';
import { CDC_LOGIN_REFUSED, cdcFailure, readWithRetry, taskAccess, type TaskAccess } from './cdc-session.js';
import { confirmEmailCode, refreshTokens, revokeRefreshToken, startEmailLogin, type CognitoContext, type PendingLogin } from './cognito.js';
import { fileRows } from './file-server.js';
import { DEFAULT_CONFIG, isSafeFolder, loadConfig, saveChoices, type AppConfig, type UserChoices } from './config.js';
import { AGENT_NAME_PATTERN, agentLink, claudeLink, learnLink, threadLink } from './claude-link.js';
import { ReadCache } from './read-cache.js';
import { decide, deleteRule, readLearning, undoItemRelease, undoRuleVersion, type DecisionDeps } from './learning.js';
import { FINDING_SOURCE_RE, isOriginLink, repoPath, requestPageUrl } from './catalog.js';
import { NOT_READY_NOTE, SkillsService, type CatalogTarget, type OffTarget } from './skills-service.js';
import { companyFolderReady } from './skills.js';
import { ApiError, AppError, CognitoError, errorCode, LoginRequiredError, RefusalError } from './errors.js';
import { canLockFiles } from './files-view.js';
import { isFinished } from './inbox-view.js';
import { taskHistory as buildTaskHistory } from './task-history.js';
import {
  checkReply, fileCounts, NO_INFO, existingTaskFolder, inSpaceFolder, filesView, groupBySpace, hwError, inBatches, isSpacePath, isUnderRoot,
  conflictCopyPaths, locksBySpace, parseAdopt, parseBrowse, parseStatus, parseVersions, parseWorkFiles, taskFolderName, TASKS_TOPIC, workIdFor, type FilesView,
  type HeartwoodPort, type HwAdopted, type HwBrowse, type HwInfo, type HwReply, type HwSettingName, type HwRequest, type HwStatus, type HwWorkFiles,
} from './heartwood.js';
import type { FetchFn } from './http.js';
import { clearSeen, loadSeen, notificationBody, pickNewNotifications, saveSeen } from './notify.js';
import type { Handler } from './rpc.js';
import { SessionManager, subOf, type Vault } from './session.js';
import type { KeyValueStore } from './storage.js';
import { autosaveFailed, autosaveText, parseAutosave, parseThreads, savedStateLabels, savedWorkRows } from './work-context.js';

/** Poll interval (ms). */
export const POLL_INTERVAL_MS = 60_000;

/** Longest accepted space or topic name (the daemon checks more). */
/** Minutes accepted for each setting of the Heartwood client (the client's own ranges). */
/** Refusals of a task change that mean "the list on screen is out of date": the list is fetched again. */
const STALE_CODES: readonly string[] = ['NIEAKTUALNE', 'ZAJETE', 'ZLY_STAN', 'NIE_KANDYDAT', 'BRAK_UPRAWNIEN', 'CDC_NIEDOSTEPNE'];

const SETTING_RANGES: Readonly<Record<string, readonly [number, number]>> = { 'edit-prompt-delay': [1, 60], 'lock-release-after': [15, 1440] };
const MAX_NAME = 200;
/** Most `work-files` pages read for one task (100 versions each). */
const MAX_WORK_PAGES = 20;
/** Most files moved into a task by one `files.adopt`. */
const MAX_ADOPT_PATHS = 1000;
/** A CDC person id (`sub`) as the app accepts it from a window. */
const SUB_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;
/** Most candidates set by one "Zmień kandydatów". */
const MAX_CANDIDATES = 50;
/** Shown when the service does not know the person (403 `BRAK_DOSTEPU` from `GET /ja`). */
const NO_ACCOUNT_TEXT = 'Twojego konta nie ma w CogniFly. Poproś administratora firmy o dodanie.';
/** Title of a system notification of a CDC inbox entry. */
const NOTIFICATION_TITLE = 'CogniFly';

/** Platform effects used by the controller. */
export interface Ports {
  store: KeyValueStore;
  vault: Vault;
  fetch: FetchFn;
  /** Heartwood service (detected, never started), its local API and the file picker. */
  heartwood: HeartwoodPort;
  /** Shows one system notification. */
  notify(title: string, body: string): Promise<void>;
  /** Updates tray and inbox window with the latest view. */
  render(view: InboxView): void;
  /** Brings the main window to the front on a screen; optionally
   *  highlights one task there. */
  showScreen(screen: Screen, highlightTask?: string): Promise<void>;
  /** Shows the OS folder picker; resolves `null` when cancelled. */
  pickFolder(startAt: string): Promise<string | null>;
  /** Opens a URL with the OS (only `claude://` is allowed by scope). */
  openUrl(url: string): Promise<void>;
  /** Shows (selects) a local item in Finder; never opens or runs
   *  it, so a bundle such as `X.app` is not launched. */
  revealFolder(path: string): Promise<void>;
  /** Writes a diagnostic line (counts and codes only, no task text). */
  log?(line: string): void;
  now?: () => number;
  /** Read the slow lists (skills, learning) in the background after a poll, so the first click finds them ready. Off in tests. */
  prefetch?: boolean;
  /** Raw `~/.cognifly/watki.json` (Rust `read_threads`); may fail. */
  readThreads?(): Promise<string>;
  /** Raw autosave status JSON (Rust `read_autosave_status`); may fail. */
  readAutosaveStatus?(): Promise<string>;
  /** Shows the unread count on the app icon (Rust `set_badge`). */
  setBadge?(count: number): Promise<void>;
}

/**
 * The view of a logged-out app with nothing loaded.
 *
 * Call: `initialView(config.workFolder)`.
 * Expects: the stored work folder (`''` when none).
 * Output: a fresh view.
 */
export function initialView(workFolder: string): InboxView {
  return {
    loggedIn: false, offline: false, email: null, osoba: null, sub: null, updatedAt: null, workFolder,
    files: filesView(NO_INFO, null), blocked: null, ...NO_COMPANIES, ...NO_TASKS,
  };
}

/** Task part of a view without tasks (logout, company change). */
const NO_TASKS = {
  tasks: [] as Task[], taskMode: null, tasksNote: null, unread: 0, notifications: [] as CdcNotification[],
  threads: {}, takenHere: [] as string[], savedState: {}, autosave: null, autosaveFailed: false, savedWork: [],
} satisfies Partial<InboxView>;

/** Company part of a view without a person (logout, login, revocation). */
const NO_COMPANIES = {
  companies: [] as Membership[], company: '', licences: {} as Record<string, Licence>, chooseCompany: false,
} satisfies Partial<InboxView>;

/** Time limit of the licence check of one company (ms). */
/** How long the slow lists (skills, learning) are reused: CDC answers them in seconds, not milliseconds. */
const READ_CACHE_MS = 60_000;

const LICENCE_TIMEOUT_MS = 8000;

/** Background controller. */
export class Controller {
  private config: AppConfig;
  private readonly session: SessionManager;
  private pending: PendingLogin | null = null;
  private polling: Promise<InboxView> | null = null;
  /** Counts company switches; a result read for an older one is dropped. */
  private companyGen = 0;
  /** The company the person picked in the settings during this login; `fitCompany` keeps it. */
  private pickedCompany: string | null = null;
  private view: InboxView;
  /** Who the person is (`GET /ja`); null = not loaded. */
  private me: Me | null = null;
  /** Task id → result text sent by a submit that did not finish yet. */
  private readonly sentResults = new Map<string, string>();
  /** The latest queued change per task id (`taskChange` runs one at a time per task). */
  private readonly taskLocks = new Map<string, Promise<void>>();
  /** A poll of this app run already handled notifications. */
  private announcedInRun = false;
  /** Tasks taken with "Biorę" in this app run. */
  private readonly takenHere = new Set<string>();
  /** The access check in flight (shared by concurrent callers). */
  private accessCheck: Promise<void> | null = null;
  /** Time of the last successful access check; null = never. */
  private accessCheckedAt: number | null = null;
  /** Company → time of its last answered licence check (the cache of `company.status`). */
  private readonly licenceAt = new Map<string, number>();

  /**
   * Call: `new Controller(ports)`; tests pass another built-in
   * connection (e.g. a CDC host).
   * Expects: ports of the running platform.
   * Output: a controller with config loaded; call `start()` next.
   */
  constructor(private readonly ports: Ports, private readonly builtIn: Readonly<AppConfig> = DEFAULT_CONFIG) {
    this.reads = new ReadCache(READ_CACHE_MS, ports.now);
    this.config = loadConfig(ports.store, builtIn);
    this.view = initialView(this.config.workFolder);
    this.session = new SessionManager(ports.vault, (rt) => refreshTokens(this.cognito(), rt), this.config.clientId, ports.now);
  }

  /**
   * Starts the app: restores the session and polls once.
   *
   * Call: `await controller.start()` when the background window loads.
   * Expects: nothing.
   * Output: the first view; without a session (or when the keychain
   * refuses access) or without a work folder, the main window opens
   * on the guided setup. The poll checks access first (never done
   * yet), so an inactive access is known before any task is shown.
   */
  async start(): Promise<InboxView> {
    let s: Awaited<ReturnType<SessionManager['current']>>;
    try {
      s = await this.session.current();
    } catch (e) {
      this.ports.log?.(`vault read failed: ${errorCode(e)}`);
      s = null;
    }
    this.update({ loggedIn: !!s, email: s?.email ?? null });
    if (!s) {
      await this.ports.showScreen('login');
      return this.view;
    }
    if (!this.config.workFolder) await this.ports.showScreen('login');
    return this.poll();
  }

  /**
   * Polls the inbox once (concurrent calls share one request).
   *
   * Call: `await controller.poll()` from the timer, tray or a window.
   * Expects: nothing; does nothing remote when logged out.
   * Output: the new view. Offline keeps the last tasks and marks
   * `offline`; a revoked session marks logged out and opens login;
   * stopped work (`blocked`) keeps the last tasks unfetched.
   */
  poll(): Promise<InboxView> {
    return this.polling ?? this.pollFresh();
  }

  /**
   * Polls once more, starting after the poll in flight (if any).
   *
   * Call: `await this.pollFresh()` after something changed (a task
   * action, a login, a company switch), when the poll in flight may
   * have read the state from before the change.
   * Expects: nothing.
   * Output: the view after a poll that began after this call; later
   * `poll()` calls join the newest one.
   */
  private pollFresh(): Promise<InboxView> {
    const after = this.polling;
    const run: Promise<InboxView> = (after ? after.then(() => this.runPoll()) : this.runPoll()).finally(() => {
      if (this.polling === run) this.polling = null;
    });
    this.polling = run;
    return run;
  }

  /**
   * Checks access with Identity when due (concurrent calls share one
   * request).
   *
   * Call: `await controller.checkAccessIfDue(force?)` from polls,
   * and with `force` after the API refused for lack of a licence.
   * Expects: nothing; does nothing when logged out.
   * Output: none (never throws). Due = never checked successfully
   * in this session or `ACCESS_EVERY_MS` passed since; the view is
   * updated by `applyAccess`.
   */
  checkAccessIfDue(force = false): Promise<void> {
    if (!this.view.loggedIn || (!force && !this.accessDue())) return Promise.resolve();
    if (this.accessCheck) return this.accessCheck;
    const run: Promise<void> = this.runAccessCheck().finally(() => {
      if (this.accessCheck === run) this.accessCheck = null; // a new session may run its own
    });
    this.accessCheck = run;
    return run;
  }

  /**
   * Ends the stored session at Cognito (RevokeToken), best effort: offline
   * or an already invalid token must not keep the person logged in here.
   *
   * Call: `await this.revokeSession()` before the local logout.
   * Expects: nothing; works without a session.
   * Output: none; a failure is only logged.
   */
  private async revokeSession(): Promise<void> {
    try {
      const session = await this.session.current();
      if (session?.refreshToken) await revokeRefreshToken(this.cognito(), session.refreshToken);
    } catch (e) {
      this.ports.log?.(`Cognito token revocation failed: ${e instanceof Error ? e.name : 'error'}`);
    }
  }

  /**
   * Logs out: clears tokens and the notification memory.
   *
   * Call: `await controller.logout()` from the tray menu.
   * Expects: nothing.
   * Output: none; view becomes logged out (no stop reason) and the
   * daemon stops; the next login checks access again (a check still
   * in flight is not shared with it).
   */
  async logout(): Promise<void> {
    await this.revokeSession();
    await this.session.logout();
    clearSeen(this.ports.store);
    this.pending = null;
    this.pickedCompany = null;
    this.me = null;
    this.warmedFor = '';
    this.reads.clear();
    this.forgetAccess();
    this.forgetLicences();
    this.forgetTasks();
    this.update({ loggedIn: false, offline: false, email: null, osoba: null, sub: null, updatedAt: null, blocked: null, ...NO_COMPANIES, ...NO_TASKS });
    this.clearFiles();
  }

  /**
   * Shows a task after it changed elsewhere (e.g. state set in Claude).
   *
   * Call: `await controller.focusTask(id)` for a `cognifly://` link.
   * Expects: an id already checked by `taskFromAppLink`.
   * Output: none; the inbox is fetched first, the task's unread
   * notifications are marked read (failures only logged), then the
   * main window opens on it with the task highlighted. Before setup
   * is finished the setup screen is shown instead.
   */
  async focusTask(id: string): Promise<void> {
    if (!this.view.loggedIn || !this.config.workFolder) {
      await this.ports.showScreen('login');
      return;
    }
    await this.pollFresh();
    await this.markTaskRead(id).catch((e: unknown) => this.ports.log?.(`mark read failed: ${errorCode(e)}`));
    await this.ports.showScreen('inbox', id);
  }

  /**
   * Current view (for the tray and windows).
   *
   * Call: `controller.current()`.
   * Expects: nothing.
   * Output: the last rendered view.
   */
  current(): InboxView {
    return this.view;
  }

  /**
   * Rpc handlers served to UI windows.
   *
   * Call: `rpcServer(bus, controller.handlers(), errorCode)`.
   * Expects: params from untrusted-by-default windows; each handler
   * validates its input.
   * Output: one handler per method of `Methods`.
   */
  handlers(): Record<keyof Methods, Handler> {
    const all = this.baseHandlers();
    // Whatever changes skills, rules or the person's company makes the cached lists wrong: they are read again.
    for (const name of Object.keys(all) as (keyof Methods)[]) {
      if (!/^(skills|learning)\./.test(name) || name.endsWith('.list') || name === 'learning.review') continue;
      const run = all[name];
      all[name] = async (p) => { try { return await run(p); } finally { this.reads.clear(); } };
    }
    for (const name of ['config.setCompany', 'session.logout', 'login.confirm'] as const) {
      const run = all[name];
      all[name] = async (p) => { try { return await run(p); } finally { this.reads.clear(); } };
    }
    return all;
  }

  /**
   * A slow list read through the short cache, keyed by person and company.
   *
   * Call: `this.cachedRead('skills', read, force)`. Output: the list; `force` (Odśwież) reads again.
   */
  private cachedRead<T>(name: string, read: () => Promise<T>, force = false): Promise<T> {
    return this.reads.get(`${this.view.sub ?? ''}|${this.config.company}|${name}`, read, force);
  }

  /**
   * Starts the slow lists before the person opens their screens, so the first click finds them ready.
   *
   * Call: after a poll that found the person logged in with a company. Output: none (never throws).
   */
  private warmReads(): void {
    const key = `${this.view.sub ?? ''}|${this.config.company}`;
    if (!this.ports.prefetch || !this.view.loggedIn || this.view.blocked || this.warmedFor === key) return;
    this.warmedFor = key;
    const h = this.baseHandlers();
    for (const name of ['skills.list', 'learning.list'] as const) void h[name]({}).catch(() => {});
  }

  /** The handlers before the cache rules of `handlers()`. */
  private baseHandlers(): Record<keyof Methods, Handler> {
    return {
      'learning.list': (p) => this.cachedRead('learning', () => this.guarded(() => readLearning(() => this.cdcClient(), this.isAdmin(), this.view.sub)), field(p, 'force') === true),
      'learning.decide': (p) => this.guarded(() => decide(this.learningDeps(), decisionParam(p), numberParam(p, 'id'))),
      'learning.deleteRule': (p) => this.guarded(() => deleteRule(this.learningDeps(), numberParam(p, 'id'))),
      'learning.undoRule': (p) => this.guarded(() => undoRuleVersion(this.learningDeps(), numberParam(p, 'id'), field(p, 'n') === undefined ? undefined : numberParam(p, 'n'))),
      'learning.undoItem': (p) => this.guarded(() => undoItemRelease(this.learningDeps(), itemKindParam(p), handleParam(p), field(p, 'n') === undefined ? undefined : numberParam(p, 'n'))),
      'learning.review': () => this.guarded(() => this.openInCompanyFolder(learnLink)),
      'account.get': async () => ({
        email: this.view.email, osoba: this.view.osoba, company: this.config.company, companies: this.me?.companies ?? [],
        files: await this.companyFolders(),
      }),
      'config.setCompany': async (p) => {
        if (text(p, 'company') !== this.config.company) await this.guardUnsent(p);
        return this.setCompany(text(p, 'company'));
      },
      'company.status': async (p) => {
        await this.refreshLicences(field(p, 'force') === true);
        return { ok: true as const };
      },
      'login.sendCode': (p) => this.sendCode(text(p, 'email')),
      'login.confirm': (p) => this.confirm(text(p, 'code')),
      'inbox.get': async () => this.view,
      'inbox.refresh': () => this.poll(),
      ...this.taskHandlers(),
      'task.openInClaude': (p) => this.guarded(() => this.openInClaude(taskIdParam(p), field(p, 'newThread') === true, titleParam(p), optionalText(p, 'agent'))),
      'config.pickFolder': (p) => this.pickFolder(text(p, 'current')),
      'config.setWorkFolder': (p) => this.setWorkFolder(text(p, 'path')),
      'heartwood.setting': (p) => this.changeSetting(text(p, 'name'), field(p, 'mins')),
      'people.list': async () => ({ people: await this.api().people() }),
      'people.allowed': (p) => this.peopleAllowed(taskIdParam(p), field(p, 'purpose') === 'acceptors' ? 'acceptors' : 'candidates'),
      'session.logout': async (p) => {
        await this.guardUnsent(p);
        await this.logout();
        return { ok: true };
      },
      ...this.fileHandlers(),
      ...this.skillHandlers(),
    };
  }

  /**
   * Rpc handlers that change tasks in CDC or read their notifications.
   *
   * Call: spread into `handlers()`.
   * Expects: params from the main window; ids, people and reasons are
   * checked before anything is sent (local refusals carry dictionary
   * codes and texts).
   * Output: one handler per task method; each sends the version of
   * the task from the last fetched view (`If-Match`).
   */
  private taskHandlers(): Pick<Record<keyof Methods, Handler>, TaskMethod> {
    return {
      'inbox.take': async (p) => this.taskChange(taskIdParam(p), 'w_trakcie', async (c, t) => {
        await c.take(t.id, t.version);
        this.takenHere.add(t.id);
      }),
      'task.release': async (p) => {
        const body = releaseBody(p);
        return this.taskChange(taskIdParam(p), undefined, (c, t) => c.release(t.id, body, t.version));
      },
      'task.setCandidates': async (p) => {
        const candidates = candidatesParam(p);
        return this.taskChange(taskIdParam(p), undefined, (c, t) => c.patch(t.id, { candidates }, t.version));
      },
      'task.submit': async (p) => this.submit(taskIdParam(p), optionalText(p, 'result')?.trim() ?? '', optionalText(p, 'acceptor')),
      'task.finish': async (p) => this.setState(taskIdParam(p), 'zrobione'),
      'task.accept': async (p) => this.setState(taskIdParam(p), 'zrobione'),
      'task.sendBack': async (p) => this.setState(taskIdParam(p), 'w_trakcie', reasonParam(p, 'reason')),
      'task.cancel': async (p) => this.setState(taskIdParam(p), 'anulowane', optionalText(p, 'note')?.trim() || undefined),
      'task.opened': async (p) => {
        await this.markTaskRead(taskIdParam(p));
        return { ok: true };
      },
      'notifications.readAll': async () => {
        await this.markRead(this.view.notifications.map((n) => n.id));
        return { ok: true };
      },
      'notifications.read': async (p) => {
        const ids = field(p, 'ids');
        const known = Array.isArray(ids) ? this.view.notifications.filter((n) => ids.includes(n.id)).map((n) => n.id) : [];
        await this.markRead(known);
        return { ok: true };
      },
    };
  }

  /**
   * Handlers of the skills and agents screen and of the agent choice.
   *
   * Call: spread into `handlers()`.
   * Expects: nothing; each handler checks its params.
   * Output: one handler per `skills.*` method.
   */
  private skillHandlers(): Pick<Record<keyof Methods, Handler>, SkillMethod> {
    return {
      'skills.list': (p) => this.cachedRead('skills', () => this.guarded(() => this.skills().view()), field(p, 'force') === true),
      'skills.choices': () => this.guarded(() => this.skills().choices()),
      'skills.update': (p) => this.guarded(() => this.skills().update(skillNameParam(p))),
      'skills.agentStatus': (p) => this.guarded(async () => {
        const status = field(p, 'status');
        if (status !== 'aktywny' && status !== 'wylaczony') throw new AppError('BAD_REQUEST');
        await this.skills().setAgentStatus(text(p, 'id'), status);
        return { ok: true };
      }),
      'skills.setDefaultAgent': async (p) => {
        const name = field(p, 'name');
        if (name !== null && !(typeof name === 'string' && AGENT_NAME_PATTERN.test(name))) throw new AppError('BAD_REQUEST');
        this.skills().setDefaultAgent(name);
        return { ok: true };
      },
      'skills.sendChanges': (p) => this.guarded(() => this.skills().sendChanges(releaseTargetParam(p))),
      'skills.preview': (p) => this.guarded(() => this.skills().preview(releaseTargetParam(p))),
      'skills.release': (p) => this.guarded(() => this.skills().release(releaseTargetParam(field(p, 'target')), releaseFilesParam(field(p, 'files')), optionalText(p, 'note'))),
      'skills.setOff': (p) => this.guarded(() => {
        const off = field(p, 'off');
        if (typeof off !== 'boolean') throw new AppError('BAD_REQUEST');
        return this.skills().setOff(itemTargetParam(p), off);
      }),
      'skills.text': (p) => this.guarded(() => this.skills().text(itemKindParam(p), itemNameParam(p))),
      'skills.openAgent': (p) => this.guarded(() => this.openAgent(itemNameParam(p))),
      'skills.install': (p) => this.guarded(() => this.skills().installForFirm(catalogTargetParam(p))),
      'skills.upgrade': (p) => this.guarded(() => this.skills().upgradeForFirm(catalogTargetParam(p))),
      'skills.uninstall': (p) => this.guarded(() => this.skills().uninstallForFirm(itemTargetParam(p))),
      'skills.requestAccess': (p) => this.guarded(() => {
        const key = field(p, 'key');
        if (typeof key !== 'string' || !CATALOG_KEY_RE.test(key)) throw new AppError('BAD_REQUEST');
        return this.openExternal(requestPageUrl(this.config.identityUrl, this.config.company, key));
      }),
      'skills.openOrigin': (p) => this.guarded(() => {
        const url = field(p, 'url');
        if (!isOriginLink(url)) throw new AppError('BAD_REQUEST');
        return this.openExternal(url);
      }),
      'skills.requestFinding': (p) => this.guarded(() => {
        const { source, path } = findingParam(p);
        return this.skills().requestFinding(source, path);
      }),
    };
  }

  /**
   * Rpc handlers of the files feature.
   *
   * Call: spread into `handlers()`.
   * Expects: params from the main window; paths are checked against
   * the Heartwood root before reaching the daemon.
   * Output: one handler per `files.*` / `task.*Files` method. Daemon
   * refusals reject with their code (the UI shows `hwMessage`).
   */
  private fileHandlers(): Pick<Record<keyof Methods, Handler>, FileMethod> {
    return {
      'files.get': async () => this.view.files,
      'files.refresh': () => this.refreshFiles(this.session.epoch()),
      'files.history': async (p) => {
        const target = await this.fileTarget(p, true);
        const r = await this.fileAction({ cmd: 'history', ...target });
        return { versions: parseVersions(r.versions), path: target.path };
      },
      'files.download': async (p) => {
        const r = await this.fileAction({ cmd: 'download', ...(await this.fileTarget(p)), version: versionParam(p) });
        if (typeof r.copy !== 'string') throw new AppError('BAD_RESPONSE');
        return { copy: r.copy };
      },
      'files.restore': async (p) => {
        await this.fileAction({ cmd: 'restore', path: await this.underRoot(text(p, 'path')), version: versionParam(p) });
        return { ok: true };
      },
      'files.select': async (p) => {
        await this.fileAction({ cmd: 'select', ...scopeParams(p) });
        return { ok: true };
      },
      'files.unselect': async (p) => {
        await this.fileAction({ cmd: 'unselect', ...scopeParams(p), yes: field(p, 'yes') === true });
        return { ok: true };
      },
      'files.send': async (p) => this.sendNow(p),
      'files.revert': async (p) => {
        await this.fileAction({ cmd: 'revert', ...revertParams(p) });
        return { ok: true };
      },
      'files.pickPath': () => this.pickPath(),
      'files.tree': async (p) => this.tree(treeParams(p)),
      'files.lockFor': async (p) => {
        const workId = workIdFor(taskIdParam(p, 'taskId'));
        const folder = field(p, 'folder') === true ? { folder: true } : {};
        const { space, path } = spacePathParams(p);
        await this.fileAction({ cmd: 'lock', space, workId, paths: [path], ...folder });
        return { ok: true };
      },
      'files.requestRelease': async (p) => {
        await this.fileAction({ cmd: 'request-release', ...spacePathParams(p) });
        return { ok: true };
      },
      'files.revealRoot': async () => this.revealRoot(),
      'files.reveal': async (p) => this.reveal(treeParams(p)),
      'files.adopt': async (p) => this.adopt(taskIdParam(p, 'taskId'), field(p, 'paths')),
      'files.resolve': async (p) => {
        await this.fileAction({ cmd: 'resolve', ...(await this.resolveTarget(p)) });
        return { ok: true };
      },
      'files.revealCopy': async (p) => this.revealCopy(field(p, 'copyPath')),
      'task.focus': async (p) => {
        await this.focusTask(taskIdParam(p));
        return { ok: true };
      },
      'task.lockFiles': async (p) => this.lockFiles(taskIdParam(p)),
      'task.releaseFiles': async (p) => this.releaseFiles(taskIdParam(p), p),
      'task.files': async (p) => this.taskFiles(taskIdParam(p)),
      'task.history': async (p) => this.taskHistory(taskIdParam(p)),
    };
  }

  /**
   * One poll: check access, fetch tasks, sync files, render.
   *
   * Call: only via `poll()`.
   * Expects: nothing.
   * Output: the new view (never throws). Access is checked when due,
   * and at every poll while work is stopped (so it resumes at once);
   * stopped work skips the task fetch. A result that arrives after
   * a logout is dropped, so old tasks never come back.
   */
  /** The person and company whose slow lists were already started (`warmReads`). */
  private warmedFor = '';

  /** Short cache of the slow lists. */
  private readonly reads: ReadCache;

  private async runPoll(): Promise<InboxView> {
    if (!this.view.loggedIn) return this.view;
    const epoch = this.session.epoch();
    await this.checkAccessIfDue(this.isBlocked());
    if (!this.isCurrent(epoch)) return this.view;
    if (!this.isBlocked()) await this.fetchTasks(epoch);
    await this.syncFiles(epoch);
    this.warmReads();
    return this.view;
  }

  /**
   * Fetches tasks and notifications from CDC and notifies new ones.
   *
   * Call: `await this.fetchTasks(epoch)` from `runPoll`.
   * Expects: the epoch the poll started with. A company switch after
   * the access was settled (not the one the identity read itself
   * makes) drops the answer read for the old company.
   * Output: none (never throws). Notifications of finished tasks are dropped from the view and marked read. Outside mode `cdc` (or with a
   * refused CDC address) the view says why and no CDC call is made;
   * in `cdc` tasks, notifications and saved-state labels are read
   * (reads retried once when CDC does not answer), plus the local
   * threads and autosave status. Failures go to `pollFailed`.
   */
  private async fetchTasks(epoch: number): Promise<void> {
    let gen: number | null = null; // known once the access (and with it the company) is settled
    const live = () => this.isCurrent(epoch) && (gen === null || gen === this.companyGen);
    try {
      const access = await this.withLicenceRetry(() => this.currentAccess(true));
      if (!live()) return;
      gen = this.companyGen;
      if (access.kind !== 'cdc') return this.showNoTasks(access);
      const [tasks, inbox, work, local] = await Promise.all([
        readWithRetry(() => access.client.mine()), readWithRetry(() => access.client.notifications()),
        this.savedWork(access.client), this.localWork(access.org),
      ]);
      if (!live()) return; // logged out or company changed meanwhile
      const stale = inbox.items.filter((n) => n.taskId !== undefined && tasks.some((t) => t.id === n.taskId && isFinished(t)));
      const items = inbox.items.filter((n) => !stale.includes(n));
      const unread = Math.max(0, inbox.unread - stale.length);
      if (stale.length > 0) access.client.markRead(stale.map((n) => n.id)).catch((e: unknown) => this.ports.log?.(`mark finished read failed: ${String(e)}`));
      const fresh = await this.announce(items);
      this.ports.log?.(`poll ok: tasks=${tasks.length} unread=${unread} new=${fresh}`);
      await this.showBadge(unread);
      this.update({
        offline: false, tasks, taskMode: 'cdc', tasksNote: null, unread: badgeCount(unread), notifications: items,
        savedState: savedStateLabels(work.items), savedWork: savedWorkRows(work.items), ...local, takenHere: [...this.takenHere], updatedAt: new Date(this.time()).toISOString(),
      });
    } catch (e) {
      if (gen === null || gen === this.companyGen) await this.pollFailed(cdcFailure(e), epoch);
    }
  }

  /**
   * Shows why tasks are not listed (switching to CDC, bad address).
   *
   * Call: `this.showNoTasks(access)` from `fetchTasks`.
   * Expects: access that is not `cdc`.
   * Output: none; tasks and notifications cleared, the reason in
   * `tasksNote`, the icon number cleared.
   */
  private async showNoTasks(access: Exclude<TaskAccess, { kind: 'cdc' }>): Promise<void> {
    await this.showBadge(0);
    this.update({
      ...NO_TASKS, offline: false, taskMode: access.kind === 'switching' ? access.mode : 'cdc', tasksNote: access.note,
      updatedAt: new Date(this.time()).toISOString(),
    });
  }

  /**
   * How tasks of the current company are reached now.
   *
   * Call: `await this.currentAccess(refresh)`.
   * Expects: a session; `refresh` = the poll: it re-reads `GET /ja`
   * every time, so a switch to `cdc` and a rollback to `stare` or
   * `przerwa` both take effect at the next poll (actions use the mode
   * of the last poll).
   * Output: the access of `taskAccess`.
   * Throws: errors of `loadIdentity`; `AppError('BLOCKED')` when the
   * person must choose a company.
   */
  private async currentAccess(refresh = false): Promise<TaskAccess> {
    if (!this.me || refresh) {
      if ((await this.loadIdentity()) === 'choose') throw new AppError('BLOCKED');
    }
    return taskAccess(this.me!, this.config.company, { cdcHost: this.config.cdcHost, session: this.session, fetchFn: this.ports.fetch });
  }

  /**
   * The CDC client for a task action.
   *
   * Call: `await this.cdcClient()` in `taskChange`.
   * Expects: a session.
   * Output: the client of the current company.
   * Throws: a `RefusalError` with the reason (switching, refused
   * address) when tasks are not in CDC: nothing is sent.
   */
  private async cdcClient(): Promise<CdcClient> {
    const access = await this.currentAccess();
    if (access.kind === 'cdc') return access.client;
    throw new RefusalError(access.kind === 'switching' && access.mode === 'przerwa' ? 'PRZERWA' : 'ZADANIA_POZA_CDC', access.note);
  }

  /**
   * Saved work states from CDC.
   *
   * Call: `await this.savedWork(client)`.
   * Expects: the client of the current company.
   * Output: the context metadata (`{ items }`); `{ items: [] }` when CDC
   * has no context routes (404/501) or the list fails (logged, never an
   * error for the poll).
   */
  private async savedWork(client: CdcClient): Promise<{ items: ContextMeta[] }> {
    try {
      return { items: (await client.contextList()).items };
    } catch (e) {
      this.ports.log?.(`context list failed: ${errorCode(cdcFailure(e))}`);
      return { items: [] };
    }
  }

  /**
   * Local threads and the autosave indicator.
   *
   * Call: `await this.localWork(org)`.
   * Expects: the current company.
   * Output: `{ threads, autosave, autosaveFailed }`; a missing port, a
   * read error or an odd file gives no threads / no indicator.
   */
  private async localWork(org: string): Promise<Pick<InboxView, 'threads' | 'autosave' | 'autosaveFailed'>> {
    const read = (port?: () => Promise<string>) => (port ? port().catch(() => '') : Promise.resolve(''));
    const [threads, autosave] = await Promise.all([read(this.ports.readThreads), read(this.ports.readAutosaveStatus)]);
    const status = parseAutosave(autosave);
    return { threads: parseThreads(threads, org), autosave: autosaveText(status), autosaveFailed: autosaveFailed(status) };
  }

  /**
   * Shows the unread count on the app icon.
   *
   * Call: `await this.showBadge(unread)`.
   * Expects: the full unread count from CDC.
   * Output: none; failures (e.g. no Rust command yet) are logged.
   */
  private async showBadge(unread: number): Promise<void> {
    await this.ports.setBadge?.(badgeCount(unread)).catch((e: unknown) => this.ports.log?.(`badge failed: ${String(e)}`));
  }

  /**
   * Forgets what this app run remembered about tasks.
   *
   * Call: `this.forgetTasks()` on logout, revocation, company change.
   * Expects: nothing.
   * Output: none; sent results and "taken here" are dropped.
   */
  private forgetTasks(): void {
    this.sentResults.clear();
    this.takenHere.clear();
  }

  /**
   * Forgets access state of the ending session.
   *
   * Call: `this.forgetAccess()` on logout, login and revocation.
   * Expects: nothing.
   * Output: none; the next poll checks access and does not share
   * a check started for the old session.
   */
  private forgetAccess(): void {
    this.accessCheckedAt = null;
    this.accessCheck = null;
  }

  /**
   * Forgets the licence results of the ending session.
   *
   * Call: `this.forgetLicences()` on logout, login and revocation (not
   * on a company change: a licence is a fact about its own company).
   * Expects: nothing. Output: none.
   */
  private forgetLicences(): void {
    this.licenceAt.clear();
  }

  /**
   * Checks the licence of every company of the person.
   *
   * Call: `await this.refreshLicences(force)` from `company.status`.
   * Expects: a logged-in person with `GET /ja` loaded (else nothing).
   * Output: none (never throws). Companies without a fresh result
   * (`ACCESS_EVERY_MS`, or all with `force`) show `pending` at once,
   * then get `active`, `inactive` with the reason, or `unchecked` when
   * Identity did not answer within `LICENCE_TIMEOUT_MS`; each result
   * reaches the view as it comes. A result of an ended session is
   * dropped; a revoked token ends the session like in a poll.
   */
  private async refreshLicences(force: boolean): Promise<void> {
    const me = this.me;
    if (!me || !this.view.loggedIn) return;
    const epoch = this.session.epoch();
    const due = me.companies.map((m) => m.firma).filter((f) => force || !this.licenceFresh(f));
    if (due.length === 0) return;
    const pending = Object.fromEntries(due.map((f) => [f, { state: 'pending' } as Licence]));
    this.update({ licences: { ...this.view.licences, ...pending } });
    await Promise.all(due.map(async (firma) => {
      let result: Licence;
      try {
        const token = await this.session.accessToken();
        const access = await checkAccess(this.ports.fetch, this.config.identityUrl, token, firma, LICENCE_TIMEOUT_MS);
        result = access.active ? { state: 'active' } : { state: 'inactive', reason: access.reason };
      } catch (e) {
        if (e instanceof LoginRequiredError) {
          if (await this.sessionEnded(epoch)) await this.sessionRevoked();
          return;
        }
        this.ports.log?.(`licence check failed: ${errorCode(e)}`);
        result = { state: 'unchecked' };
      }
      if (!this.isCurrent(epoch)) return;
      if (result.state !== 'unchecked') this.licenceAt.set(firma, this.time());
      this.update({ licences: { ...this.view.licences, [firma]: result } });
    }));
  }

  /**
   * Tells whether a company has a licence result younger than `ACCESS_EVERY_MS`.
   *
   * Call: `this.licenceFresh(firma)`. Output: boolean.
   */
  private licenceFresh(firma: string): boolean {
    const at = this.licenceAt.get(firma);
    return at !== undefined && this.time() - at < ACCESS_EVERY_MS;
  }

  /**
   * Tells whether a `LoginRequiredError` really ends the session.
   *
   * Call: `await this.sessionEnded(epoch)` in catch blocks.
   * Expects: the epoch read before the failed call.
   * Output: true when the session is gone (revoked refresh) or the
   * failure belongs to the live session; false for a stale failure
   * of an earlier login while a new session exists.
   */
  private async sessionEnded(epoch: number): Promise<boolean> {
    if (!this.view.loggedIn) return false;
    if (this.session.epoch() === epoch) return true;
    return !(await this.session.current().catch(() => null));
  }
  /**
   * Tells whether an access check is due.
   *
   * Call: `this.accessDue()` in `checkAccessIfDue`.
   * Expects: nothing.
   * Output: true when no check succeeded yet in this session or the
   * last one is `ACCESS_EVERY_MS` old.
   */
  private accessDue(): boolean {
    return this.accessCheckedAt === null || this.time() - this.accessCheckedAt >= ACCESS_EVERY_MS;
  }

  /**
   * One access check with Identity.
   *
   * Call: only via `checkAccessIfDue`.
   * Expects: a logged-in view.
   * Output: none (never throws). Uses the ACCESS token of the
   * session. A network error or odd answer is logged and changes
   * nothing (the next poll retries); a revoked session ends like
   * in a poll; a result arriving after a logout or a company change
   * is dropped. `NOT_MEMBER` for a stored company the person left
   * moves to their only company and checks once more (`retry`), or
   * stops work until they choose one (see `fitCompany`).
   */
  private async runAccessCheck(retry = true): Promise<void> {
    const epoch = this.session.epoch();
    const company = this.config.company;
    if (company === '') {
      // Nothing chosen yet (fresh install): there is no company to ask Identity about;
      // `GET /ja` says which companies the person has and `fitCompany` settles it.
      const fit = await this.companyAfterNotMember({ active: false, reason: 'NOT_MEMBER' });
      if (fit === 'switched') return this.runAccessCheck(false);
      return;
    }
    let access: Access;
    try {
      const token = await this.session.accessToken();
      access = await checkAccess(this.ports.fetch, this.config.identityUrl, token, company);
    } catch (e) {
      this.ports.log?.(`access check failed: ${errorCode(e)}`);
      if (e instanceof LoginRequiredError && (await this.sessionEnded(epoch))) await this.sessionRevoked();
      return;
    }
    if (!this.isCurrent(epoch) || this.config.company !== company) return;
    const fit = retry ? await this.companyAfterNotMember(access) : 'member';
    if (fit === 'switched') return this.runAccessCheck(false);
    this.accessCheckedAt = this.time();
    if (fit === 'member') await this.applyAccess(access);
  }

  /**
   * Checks the stored company with `GET /ja` after `NOT_MEMBER`.
   *
   * Call: `await this.companyAfterNotMember(access)` in
   * `runAccessCheck`.
   * Expects: an answer of Identity for the stored company.
   * Output: the fit of `fitCompany`; `member` for any other answer
   * and when `/ja` fails (the answer is then applied as is).
   */
  private async companyAfterNotMember(access: Access): Promise<CompanyFit> {
    if (access.active || access.reason !== 'NOT_MEMBER') return 'member';
    try {
      return await this.loadIdentity();
    } catch (e) {
      this.ports.log?.(`companies after NOT_MEMBER: ${errorCode(e)}`);
      return 'member';
    }
  }

  /**
   * Applies the answer of Identity to the session and the view.
   *
   * Call: `await this.applyAccess(access)` after a check.
   * Expects: a fresh answer for the live session.
   * Output: none. Active clears `blocked` (after refreshing the
   * token, so the API sees the new licence claim); a reason of
   * `LOGOUT_REASONS` logs out and shows it on the login screen; any
   * other reason stops work with its Polish text in `blocked`.
   */
  private async applyAccess(access: Access): Promise<void> {
    if (access.active) {
      if (this.view.blocked) await this.unblock();
      return;
    }
    this.ports.log?.(`access inactive: ${access.reason}`);
    const message = accessMessage(access.reason);
    if (LOGOUT_REASONS.includes(access.reason)) await this.logoutFor(message);
    else this.block(message);
  }

  /**
   * Resumes work after access came back.
   *
   * Call: `await this.unblock()` from `applyAccess`.
   * Expects: a blocked, logged-in view.
   * Output: none; the token is refreshed first (a failure is only
   * logged: the API call retries it), then `blocked` is cleared.
   */
  private async unblock(): Promise<void> {
    await this.session.forceRefresh().catch((e: unknown) => this.ports.log?.(`refresh after unblock: ${errorCode(e)}`));
    this.update({ blocked: null });
  }

  /**
   * Stops work with a reason.
   *
   * Call: `this.block(message)`.
   * Expects: the Polish reason.
   * Output: none; `blocked` set and `offline` cleared (the reason
   * replaces the connection note).
   */
  private block(message: string): void {
    this.update({ blocked: message, offline: false });
  }

  /**
   * Ends the session because access was taken away.
   *
   * Call: `await this.logoutFor(message)`.
   * Expects: the Polish reason.
   * Output: none; logged out like `logout()`, the reason kept in
   * `blocked` for the login screen, which is opened.
   */
  private async logoutFor(message: string): Promise<void> {
    await this.logout();
    this.update({ blocked: message });
    await this.ports.showScreen('login');
  }

  /**
   * Tells whether work is stopped for the logged-in user.
   *
   * Call: `this.isBlocked()`.
   * Expects: nothing.
   * Output: true when logged in and `blocked` is set.
   */
  private isBlocked(): boolean {
    return this.view.loggedIn && this.view.blocked !== null;
  }

  /**
   * Narrows who a task can go to, using CDC.
   *
   * Call: rpc `people.allowed` with `{ id, purpose }`.
   * Expects: a task of the view.
   * Output: `{ subs }`: for `acceptors` the people CDC lists as able to
   * accept the task; for `candidates` the members of the task's space.
   * `subs` is `null` when nothing narrows it (task without a space,
   * unknown task, CDC refuses or does not answer): the caller then shows
   * the whole company list, and CDC still decides on the send.
   * Throws: `LoginRequiredError` when the session ended.
   */
  private async peopleAllowed(id: string, purpose: 'acceptors' | 'candidates'): Promise<{ subs: string[] | null }> {
    const task = this.view.tasks.find((t) => t.id === id);
    if (!task || (purpose === 'candidates' && !task.spaceId)) return { subs: null };
    try {
      const client = await this.cdcClient();
      const subs = purpose === 'acceptors' ? await client.acceptors(id) : await client.spaceMembers(task.spaceId!);
      return { subs: subs.length > 0 ? subs : null };
    } catch (e) {
      if (e instanceof LoginRequiredError) throw e;
      return { subs: null };
    }
  }

  /**
   * Runs a task action unless work is stopped.
   *
   * Call: `this.guarded(() => this.take(id))` from rpc handlers.
   * Expects: an action that changes or opens a task.
   * Output: the action's result.
   * Throws: `AppError('BLOCKED')` while work is stopped (nothing is
   * sent); otherwise the errors of `withLicenceRetry`.
   */
  private async guarded<T>(op: () => Promise<T>): Promise<T> {
    if (this.isBlocked()) throw new AppError('BLOCKED');
    return this.withLicenceRetry(op);
  }

  /**
   * Runs an API call; a licence refusal gets one more chance.
   *
   * Call: `await this.withLicenceRetry(() => api.inbox())`.
   * Expects: a call that may be repeated.
   * Output: the call's result.
   * Throws: the call's errors. On `BRAK_LICENCJI` /
   * `LICENCJA_WYGASLA` access is checked first (it may stop work or
   * log out: the refusal is rethrown); when Identity says active,
   * the token claim is stale, so it is refreshed and the call
   * retried once; a second refusal stops work with its text.
   */
  private async withLicenceRetry<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e) {
      if (!isLicenceError(e)) throw e;
      await this.checkAccessIfDue(true);
      if (!this.view.loggedIn || this.view.blocked) throw e;
    }
    await this.session.forceRefresh();
    try {
      return await op();
    } catch (again) {
      if (isLicenceError(again)) this.block(licenceMessage(again.code));
      throw again;
    }
  }

  /**
   * Tells whether a session epoch is still the live, logged-in one.
   *
   * Call: `this.isCurrent(epoch)` after an await.
   * Expects: an epoch read before the await.
   * Output: false after a logout or a new login meanwhile.
   */
  private isCurrent(epoch: number): boolean {
    return this.session.epoch() === epoch && this.view.loggedIn;
  }

  /**
   * Reads the service state and status of the active company's folder.
   *
   * Call: `await this.syncFiles(epoch)` at the end of each poll.
   * Expects: the epoch the poll started with.
   * Output: none (never throws); nothing before the company is known
   * (`GET /ja`) or while the stored company is not one of the
   * person's companies. The app starts nothing: the Heartwood
   * service syncs the folder of `heartwood init`.
   */
  private async syncFiles(epoch: number): Promise<void> {
    if (!this.me?.companies.some((m) => m.firma === this.config.company) || this.view.chooseCompany) return;
    await this.refreshFiles(epoch);
  }

  /**
   * Forgets the files view of the previous company or session.
   *
   * Call: `this.clearFiles()` on logout, a revoked session or a
   * company or folder change.
   * Expects: nothing.
   * Output: none; old state, status and counts are gone at once and
   * the next poll reads them for the folder now in use. Nothing is
   * stopped: the Heartwood service keeps syncing whatever folders it has.
   */
  private clearFiles(): void {
    this.update({ files: filesView(NO_INFO, null) });
  }

  /**
   * Refuses a step that would leave unsent file changes behind.
   *
   * Call: `await this.guardUnsent(params)` before logout, a company
   * change or a change of the active company's folder.
   * Expects: rpc params; `yes: true` is the person's confirmation.
   * Output: none; nothing when the service does not run, its status
   * cannot be read or nothing waits to be sent.
   * Throws: `AppError('UNSENT_FILES')` when `status` shows unsent
   * changes: they would stay in a folder this app no longer watches.
   */
  private async guardUnsent(params: unknown): Promise<void> {
    if (field(params, 'yes') === true || this.view.files.info.state !== 'running') return;
    const { status } = await this.readStatus();
    if (status && fileCounts(status).unsent > 0) throw new AppError('UNSENT_FILES');
  }

  /**
   * Logs out from the tray unless unsent file changes would be left behind.
   *
   * Call: `await controller.logoutFromTray()` from the tray menu.
   * Expects: nothing.
   * Output: `true` after the logout; `false` (nothing done) when unsent
   * file changes wait: the caller shows the files screen instead.
   */
  async logoutFromTray(): Promise<boolean> {
    try {
      await this.guardUnsent({});
    } catch (e) {
      if (e instanceof AppError && e.code === 'UNSENT_FILES') return false;
      throw e;
    }
    await this.logout();
    return true;
  }

  /**
   * Reads the service state and, when it runs, the daemon status.
   *
   * Call: `await this.refreshFiles(epoch)` from polls, rpc
   * `files.refresh` and after each file action.
   * Expects: the epoch read before the call.
   * Output: the files view (never throws); unchanged when logged
   * out or when the company or its folder changed meanwhile; status
   * `null` when the service does not run or fails.
   */
  private async refreshFiles(epoch: number): Promise<FilesView> {
    if (!this.isCurrent(epoch)) return this.view.files;
    const gen = this.companyGen;
    const key = this.filesKey();
    const same = () => this.isCurrent(epoch) && gen === this.companyGen && key === this.filesKey();
    const info = await this.hwInfo();
    if (!same()) return this.view.files;
    const read = info.state === 'running' ? await this.readStatus(info.root) : null;
    if (same()) this.update({ files: filesView(info, read?.status ?? null, read?.error, new Date(this.time())) });
    return this.view.files;
  }

  /**
   * What the files view is for: the company and the folder chosen for it.
   *
   * Call: `this.filesKey()` before and after an await.
   * Expects: nothing.
   * Output: the active company; a change means the answer belongs to another company.
   */
  private filesKey(): string {
    return this.config.company;
  }

  /**
   * Folder of every company as the Heartwood daemon knows it.
   *
   * Call: `await this.companyFolders()`.
   * Expects: nothing.
   * Output: one row per company (`fileRows`) whose folder is the one the
   * daemon registered (not a guess) and whose `exists` is false when the
   * company has no folder yet; a failed lookup keeps the guess.
   */
  private async companyFolders(): Promise<ReturnType<typeof fileRows>> {
    const rows = fileRows(this.me?.companies ?? [], this.config.region);
    return Promise.all(rows.map(async (row) => {
      const info = await this.ports.heartwood.info(row.firma).catch(() => null);
      return info === null ? row : { ...row, folder: info.root || row.folder, exists: info.state !== 'no_folder' };
    }));
  }

  /**
   * State of the Heartwood service for the active company.
   *
   * Call: `await this.hwInfo()`.
   * Expects: nothing.
   * Output: the info, or the last known one if the call fails.
   */
  private async hwInfo(): Promise<HwInfo> {
    return this.ports.heartwood.info(this.config.company).catch(() => this.view.files.info);
  }

  /**
   * Asks the daemon for its status.
   *
   * Call: `await this.readStatus(folder?)`.
   * Expects: a running service; `folder` defaults to the folder in the view.
   * Output: the parsed status, or its absence with the code of why:
   * the call's error code, or `BAD_STATUS` for an unreadable reply
   * (failures are logged).
   */
  private async readStatus(folder = this.view.files.info.root): Promise<{ status: HwStatus | null; error?: string }> {
    try {
      const status = parseStatus(await this.hwCall({ cmd: 'status' }, folder));
      return status ? { status } : { status: null, error: 'BAD_STATUS' };
    } catch (e) {
      const error = errorCode(e);
      this.ports.log?.(`heartwood status: ${error}`);
      return { status: null, error };
    }
  }

  /**
   * One local API call with refusals turned into errors.
   *
   * Call: `await this.hwCall(request, folder?)`.
   * Expects: a request built from checked params; `folder` defaults to
   * the company folder in the view (never taken from a window).
   * Output: the `ok: true` reply.
   * Throws: `AppError(code)` for transport failures and refusals,
   * `NOT_RUNNING` before a folder is known.
   */
  private async hwCall(req: HwRequest, folder = this.view.files.info.root): Promise<HwReply> {
    if (folder === '') throw new AppError('NOT_RUNNING');
    let reply: HwReply;
    try {
      reply = await this.ports.heartwood.call(folder, req);
    } catch (e) {
      throw hwError(e);
    }
    checkReply(reply);
    return reply;
  }

  /**
   * Sends the changes waiting in the person's folder now ("Wyślij teraz").
   *
   * Call: rpc `files.send`.
   * Expects: `space` + `path` for one file, or nothing for every change
   * the daemon lists as unsent (read fresh, so a file sent meanwhile is not sent twice).
   * Output: how many files were handed to the daemon; the locks stay.
   * Throws: `BAD_REQUEST` for a bad space or path, else like `hwCall`
   * (the daemon refuses what it cannot send, e.g. a file open in a program).
   */
  private async sendNow(params: unknown): Promise<{ sent: number }> {
    const one = field(params, 'path') !== undefined || field(params, 'space') !== undefined ? spacePathParams(params) : null;
    const targets = one ? [one] : (parseStatus(await this.hwCall({ cmd: 'status' }))?.unsent ?? []).filter((u) => isName(u.space) && isSpacePath(u.path));
    const bySpace = new Map<string, string[]>();
    for (const t of targets) bySpace.set(t.space, [...(bySpace.get(t.space) ?? []), t.path]);
    let sent = 0;
    try {
      for (const [space, paths] of bySpace) {
        for (const batch of inBatches(paths)) {
          await this.hwCall({ cmd: 'send', space, paths: batch, keepLock: true });
          sent += batch.length;
        }
      }
    } finally {
      void this.refreshFiles(this.session.epoch());
    }
    return { sent };
  }

  /**
   * A file action followed by a status refresh.
   *
   * Call: `await this.fileAction(request)` from rpc handlers.
   * Expects: a request built from checked params.
   * Output: the reply; the files view refreshes in the background.
   * Throws: like `hwCall`.
   */
  private async fileAction(req: HwRequest): Promise<HwReply> {
    const reply = await this.hwCall(req);
    void this.refreshFiles(this.session.epoch());
    return reply;
  }

  /**
   * Company folder of a usable files feature.
   *
   * Call: `await this.filesRoot()` before picking or checking paths.
   * Expects: nothing.
   * Output: the folder of `heartwood init` (or the one the person chose).
   * Throws: `AppError('NOT_INSTALLED')` / `AppError('NO_FOLDER')`
   * when files cannot work on this computer yet.
   */
  private async filesRoot(): Promise<string> {
    const info = this.view.files.info.root ? this.view.files.info : await this.hwInfo();
    if (info.state === 'not_installed') throw new AppError('NOT_INSTALLED');
    if (info.state === 'no_folder') throw new AppError('NO_FOLDER');
    return info.root;
  }

  /**
   * Checks that a path from a window is inside the Heartwood root.
   *
   * Call: `await this.underRoot(path)`.
   * Expects: any string.
   * Output: the same path.
   * Throws: `AppError('OUTSIDE')`, or the errors of `filesRoot`.
   */
  private async underRoot(path: string): Promise<string> {
    if (!isUnderRoot(path, await this.filesRoot())) throw new AppError('OUTSIDE');
    return path;
  }

  /**
   * Reads where a file action points: a local path or a space path.
   *
   * Call: `await this.fileTarget(params, folderOk?)`.
   * Expects: rpc params with `path` and optionally `space`;
   * `folderOk` allows a space folder (`history`).
   * Output: `{ path }` under the root, or `{ space, path }`.
   * Throws: `OUTSIDE` / `BAD_REQUEST` before any daemon call.
   */
  private async fileTarget(params: unknown, folderOk = false): Promise<{ path: string; space?: string }> {
    if (field(params, 'space') !== undefined) return spacePathParams(params, folderOk);
    return { path: await this.underRoot(text(params, 'path')) };
  }

  /**
   * Reads one folder level of a space.
   *
   * Call: rpc `files.tree`.
   * Expects: params checked by `treeParams`.
   * Output: the parsed level.
   * Throws: the daemon's code, or `BAD_RESPONSE` for a reply that
   * does not parse.
   */
  private async tree(params: { space: string; folder?: string }): Promise<HwBrowse> {
    const level = parseBrowse(await this.hwCall({ cmd: 'files', ...params }));
    if (!level) throw new AppError('BAD_RESPONSE');
    return level;
  }

  /**
   * Changes one setting of the Heartwood client for the active company's folder.
   *
   * Call: rpc `heartwood.setting`.
   * Expects: `name` `edit-prompt-delay` or `lock-release-after`, `mins` a
   * whole number of minutes (the client clamps; the app only passes
   * what is in range).
   * Output: the files view read again (the daemon's answer now carries the value).
   * Throws: `BAD_REQUEST` for an unknown name or a number out of range,
   * `NO_ROOT` before the folder is known, `SETTING_FAILED` when the client refuses.
   */
  private async changeSetting(name: string, mins: unknown): Promise<FilesView> {
    const range = SETTING_RANGES[name];
    if (!range || typeof mins !== 'number' || !Number.isInteger(mins) || mins < range[0] || mins > range[1]) throw new AppError('BAD_REQUEST');
    const root = this.view.files.info.root;
    if (root === '') throw new AppError('NO_ROOT');
    const done = await this.ports.heartwood.setting(root, name as HwSettingName, mins).catch(() => ({ code: 1, stdout: '' }));
    if (done.code !== 0) throw new AppError('SETTING_FAILED');
    return this.refreshFiles(this.session.epoch());
  }

  /**
   * Shows the active company's files folder in Finder.
   *
   * Call: rpc `files.revealRoot`.
   * Expects: nothing (the folder comes from the service info, never
   * from the window).
   * Output: `{ ok: true }`.
   * Throws: `NO_ROOT` before the folder is known, `OPEN_FAILED`
   * when the OS refuses (e.g. `heartwood init` did not make it yet).
   */
  private async revealRoot(): Promise<{ ok: true }> {
    const root = this.view.files.info.root;
    if (root === '') throw new AppError('NO_ROOT');
    await this.ports.revealFolder(root).catch(() => {
      throw new AppError('OPEN_FAILED');
    });
    return { ok: true };
  }

  /**
   * Shows a folder of a selected space in Finder.
   *
   * Call: rpc `files.reveal`.
   * Expects: params checked by `treeParams` (`folder` in the space,
   * `''` or missing = the space root).
   * Output: `{ ok: true }`; the space's local folder comes from a
   * fresh status, never from the window; Finder only shows it
   * (a bundle folder like `X.app` is not launched).
   * Throws: the daemon's code (`TIMEOUT`, `NOT_RUNNING`) when it
   * cannot be asked, `NOT_LOCAL` for a space not on this computer,
   * `OUTSIDE` for a folder outside the Heartwood root,
   * `OPEN_FAILED` when the OS (or the opener scope) refuses.
   */
  private async reveal(params: { space: string; folder?: string }): Promise<{ ok: true }> {
    const status = parseStatus(await this.hwCall({ cmd: 'status' }));
    const base = status?.spaces.find((s) => s.space === params.space)?.folder;
    if (!base) throw new AppError('NOT_LOCAL');
    const sub = (params.folder ?? '').replace(/\/$/, '');
    const path = sub ? `${base}/${sub}` : base;
    if (!isUnderRoot(path, await this.filesRoot())) throw new AppError('OUTSIDE');
    await this.ports.revealFolder(path).catch(() => {
      throw new AppError('OPEN_FAILED');
    });
    return { ok: true };
  }

  /**
   * Moves untracked files into a task's folder (`adopt`).
   *
   * Call: rpc `files.adopt`.
   * Expects: a task id the user chose (never guessed here) and the
   * absolute local paths of files in one `ws:` space.
   * Output: the task folder and the moved files.
   * Throws: `TASK_NOT_LOCKABLE` for a task the user cannot lock
   * files for, `BAD_REQUEST`/`OUTSIDE`/`NOT_LOCAL` for bad paths
   * (all before any daemon call but `status`), the daemon's code,
   * `BAD_RESPONSE` for an odd reply.
   */
  private async adopt(taskId: string, rawPaths: unknown): Promise<HwAdopted> {
    const task = this.view.tasks.find((t) => t.id === taskId);
    if (!task || !canLockFiles(task, this.view.sub, this.view.files.info.state)) throw new AppError('TASK_NOT_LOCKABLE');
    const paths = await this.adoptPaths(rawPaths);
    const space = await this.workspaceOf(paths[0]!);
    const taskFolder = (await this.existingFolder(space, taskId)) ?? taskFolderName(task);
    const reply = await this.fileAction({ cmd: 'adopt', paths, workId: workIdFor(taskId), taskFolder });
    const adopted = parseAdopt(reply);
    if (!adopted) throw new AppError('BAD_RESPONSE');
    return adopted;
  }

  /**
   * Checks the paths of `files.adopt`.
   *
   * Call: `await this.adoptPaths(params.paths)`.
   * Expects: anything.
   * Output: the paths, all under the root and in one space folder.
   * Throws: `BAD_REQUEST` for no list, an empty or too long list or
   * several spaces; `OUTSIDE` for a path outside the root.
   */
  private async adoptPaths(v: unknown): Promise<string[]> {
    if (!Array.isArray(v) || v.length === 0 || v.length > MAX_ADOPT_PATHS) throw new AppError('BAD_REQUEST');
    const root = await this.filesRoot();
    if (!v.every((p) => typeof p === 'string' && isUnderRoot(p, root))) throw new AppError('OUTSIDE');
    const paths = v as string[];
    if (groupBySpace(paths, root).length !== 1) throw new AppError('BAD_REQUEST');
    return paths;
  }

  /**
   * The workspace a local path belongs to.
   *
   * Call: `await this.workspaceOf(path)`.
   * Expects: a path checked by `isUnderRoot`.
   * Output: the `ws:` id whose local folder (fresh `status`)
   * holds the path.
   * Throws: `NOT_LOCAL` when no selected space holds it,
   * `BAD_REQUEST` for a private space (no tasks there).
   */
  private async workspaceOf(path: string): Promise<string> {
    const status = parseStatus(await this.hwCall({ cmd: 'status' }));
    const space = status?.spaces.find((s) => path.startsWith(inSpaceFolder(s.folder, '')))?.space;
    if (!space) throw new AppError('NOT_LOCAL');
    if (!space.startsWith('ws:')) throw new AppError('BAD_REQUEST');
    return space;
  }

  /**
   * Name of the task's folder already in `Zadania`.
   *
   * Call: `await this.existingFolder(space, taskId)`.
   * Expects: a `ws:` space id and a checked task id.
   * Output: the folder name ending with `(<id>)`, or `null` when
   * there is none (also when `Zadania` does not exist yet).
   * Throws: other daemon codes and `BAD_RESPONSE`.
   */
  private async existingFolder(space: string, taskId: string): Promise<string | null> {
    try {
      return existingTaskFolder(await this.tree({ space, folder: TASKS_TOPIC }), taskId);
    } catch (e) {
      if (e instanceof AppError && e.code === 'NOT_FOUND') return null;
      throw e;
    }
  }

  /**
   * Reads what `files.resolve` clears.
   *
   * Call: `await this.resolveTarget(params)`.
   * Expects: exactly one of `copyPath` (one copy) or `space` +
   * `path` (every conflict of the file).
   * Output: `{ copyPath }` or `{ space, path }`.
   * Throws: `BAD_REQUEST` for none, both or a bad space path;
   * `OUTSIDE` for a copy path outside the root, `NOT_COPY` for one the
   * daemon did not report as a conflict copy.
   */
  private async resolveTarget(params: unknown): Promise<{ copyPath: string } | { space: string; path: string }> {
    const copyPath = field(params, 'copyPath');
    const byFile = field(params, 'space') !== undefined || field(params, 'path') !== undefined;
    if ((copyPath === undefined) === !byFile) throw new AppError('BAD_REQUEST');
    if (byFile) return spacePathParams(params);
    await this.requireReportedCopy(copyPath);
    return { copyPath: copyPath as string };
  }

  /**
   * Checks that a path is a conflict copy the daemon reported.
   *
   * Call: `await this.requireReportedCopy(copyPath)`.
   * Expects: anything from a window.
   * Output: none.
   * Throws: `OUTSIDE` when it is not a path under the Heartwood root,
   * `NOT_COPY` when a fresh `status` of the daemon does not list it.
   */
  private async requireReportedCopy(copyPath: unknown): Promise<void> {
    const root = await this.filesRoot();
    if (typeof copyPath !== 'string' || !isUnderRoot(copyPath, root)) throw new AppError('OUTSIDE');
    if (!conflictCopyPaths(parseStatus(await this.hwCall({ cmd: 'status' }))).has(copyPath)) throw new AppError('NOT_COPY');
  }

  /**
   * Shows one conflict copy in Finder.
   *
   * Call: rpc `files.revealCopy`.
   * Expects: anything as the copy path.
   * Output: `{ ok: true }`; Finder only selects the file.
   * Throws: `OUTSIDE` for a path outside the root, `NOT_COPY` for
   * one the daemon did not report as a conflict copy, `OPEN_FAILED`
   * when the OS refuses.
   */
  private async revealCopy(copyPath: unknown): Promise<{ ok: true }> {
    await this.requireReportedCopy(copyPath);
    await this.ports.revealFolder(copyPath as string).catch(() => {
      throw new AppError('OPEN_FAILED');
    });
    return { ok: true };
  }

  /**
   * Files of a task's work with the user's `sub`.
   *
   * Call: rpc `task.files`.
   * Expects: a checked task id.
   * Output: `{ id, files, me }`; `id` lets the window drop a reply
   * for a task it no longer shows.
   * Throws: like `workFiles`.
   */
  private async taskFiles(taskId: string): Promise<Methods['task.files']['result']> {
    const files = await this.workFiles(taskId);
    return { id: taskId, files, me: await this.mySub() };
  }

  /**
   * History and handed-in results of a task.
   *
   * Call: rpc `task.history`.
   * Expects: a checked task id.
   * Output: `{ id, history }`; a part CDC cannot give (no route, error)
   * is empty and named in `history.missing`.
   * Throws: a `RefusalError` when tasks are not in CDC.
   */
  private async taskHistory(taskId: string): Promise<Methods['task.history']['result']> {
    const client = await this.cdcClient();
    const [events, results] = await Promise.allSettled([client.events(taskId), client.results(taskId)]);
    const missing = [...(events.status === 'rejected' ? ['historia'] : []), ...(results.status === 'rejected' ? ['wyniki'] : [])];
    return { id: taskId, history: buildTaskHistory(events.status === 'fulfilled' ? events.value : [], results.status === 'fulfilled' ? results.value : [], missing) };
  }

  /**
   * Reads all pages of a task's work files.
   *
   * Call: `await this.workFiles(taskId)`.
   * Expects: a checked task id.
   * Output: the first page with the versions of up to
   * `MAX_WORK_PAGES` pages appended; `cursor` is kept only when
   * pages were left unread.
   * Throws: like `workFilesPage`.
   */
  private async workFiles(taskId: string): Promise<HwWorkFiles> {
    const workId = workIdFor(taskId);
    const first = await this.workFilesPage(workId);
    const versions = [...first.versions];
    let cursor = first.cursor;
    for (let page = 1; cursor && page < MAX_WORK_PAGES; page++) {
      const next = await this.workFilesPage(workId, cursor);
      versions.push(...next.versions);
      cursor = next.cursor;
    }
    const { writer, closed, locks, hiddenLocks } = first;
    return { writer, closed, locks, hiddenLocks, versions, ...(cursor ? { cursor } : {}) };
  }

  /**
   * Reads one page of a work's files.
   *
   * Call: `await this.workFilesPage(workId, cursor?)`.
   * Expects: a work id; the cursor of the previous page, if any.
   * Output: the parsed page.
   * Throws: the daemon's code, or `BAD_RESPONSE` for a reply that
   * does not parse.
   */
  private async workFilesPage(workId: string, cursor?: string): Promise<HwWorkFiles> {
    const page = parseWorkFiles(await this.hwCall({ cmd: 'work-files', workId, ...(cursor ? { cursor } : {}) }));
    if (!page) throw new AppError('BAD_RESPONSE');
    return page;
  }

  /**
   * The user's `sub` (compared with a work's `writer`).
   *
   * Call: `await this.mySub()`.
   * Expects: nothing.
   * Output: `sub` of the stored access token, `null` without a
   * session, when the keychain refuses or for an odd token.
   */
  private async mySub(): Promise<string | null> {
    const s = await this.session.current().catch(() => null);
    return s ? subOf(s.accessToken) : null;
  }

  /**
   * Lets the user pick files under the root.
   *
   * Call: `await this.pickUnderRoot()`.
   * Expects: nothing.
   * Output: the root and the picked paths (`[]` when cancelled).
   * Throws: `AppError('OUTSIDE')` when any path is outside the root.
   */
  private async pickUnderRoot(): Promise<{ root: string; paths: string[] }> {
    const root = await this.filesRoot();
    const paths = await this.ports.heartwood.pickFiles(root);
    if (!paths.every((p) => isUnderRoot(p, root))) throw new AppError('OUTSIDE');
    return { root, paths };
  }

  /**
   * Picks one file for its history.
   *
   * Call: rpc `files.pickPath`.
   * Expects: nothing.
   * Output: `{ path }` of the first picked file, `null` if cancelled.
   */
  private async pickPath(): Promise<{ path: string | null }> {
    return { path: (await this.pickUnderRoot()).paths[0] ?? null };
  }

  /**
   * Locks files the user picks for a task (D11).
   *
   * Call: rpc `task.lockFiles`.
   * Expects: a checked task id.
   * Output: `{ paths }` = the picked paths; one `lock` per space.
   * Throws: `OUTSIDE` before any call, or the daemon's code (spaces
   * locked before it stay locked).
   */
  private async lockFiles(taskId: string): Promise<{ paths: string[] }> {
    const { root, paths } = await this.pickUnderRoot();
    for (const group of groupBySpace(paths, root)) {
      for (const batch of inBatches(group)) {
        await this.fileAction({ cmd: 'lock', workId: workIdFor(taskId), paths: batch });
      }
    }
    return { paths };
  }

  /**
   * Releases one lock or every visible lock of a task.
   *
   * Call: rpc `task.releaseFiles`.
   * Expects: a checked task id; params with `space` + `path` name
   * one lock, without them the locks of `work-files` are released.
   * Output: `{ paths }` released (space paths); one `release` per
   * space.
   * Throws: `BAD_REQUEST` for a bad space path, or the daemon's
   * code (spaces released before it stay released).
   */
  private async releaseFiles(taskId: string, params: unknown): Promise<{ paths: string[] }> {
    if (field(params, 'space') !== undefined || field(params, 'path') !== undefined) {
      const { space, path } = spacePathParams(params);
      await this.fileAction({ cmd: 'release', space, paths: [path] });
      return { paths: [path] };
    }
    const groups = locksBySpace((await this.workFilesPage(workIdFor(taskId))).locks);
    for (const { space, paths } of groups) {
      for (const batch of inBatches(paths)) await this.fileAction({ cmd: 'release', space, paths: batch });
    }
    return { paths: groups.flatMap((g) => g.paths) };
  }

  /**
   * Handles a failed poll.
   *
   * Call: from `fetchInbox`'s catch.
   * Expects: the thrown value and the epoch of the poll.
   * Output: none. Login required (also a second 401 from CDC) →
   * `sessionRevoked` when the session really ended; stopped work (a
   * licence refusal already handled by `withLicenceRetry`) keeps its
   * reason; a CDC refusal shows its text in `tasksNote` (tasks and
   * notifications are cleared when CDC is not on v2, refuses the
   * company or does not accept the CogniFly login, else kept;
   * CDC not answering also marks `offline`); anything else (network,
   * server error) → `offline`, tasks kept; the service refusing the
   * person (403 `BRAK_DOSTEPU` from `GET /ja`) → not offline, its
   * text in `tasksNote`, tasks cleared.
   */
  private async pollFailed(e: unknown, epoch: number): Promise<void> {
    this.ports.log?.(`poll failed: ${errorCode(e)}`);
    if (e instanceof LoginRequiredError) {
      if (await this.sessionEnded(epoch)) await this.sessionRevoked();
      return;
    }
    if (!this.view.loggedIn || this.view.blocked || this.view.chooseCompany || !this.isCurrent(epoch)) return;
    if (e instanceof RefusalError) {
      const drop = e.code === 'CDC_NIEZGODNE' || e.code === 'BRAK_DOSTEPU_FIRMY' || e.code === CDC_LOGIN_REFUSED;
      const cleared = drop ? { tasks: [], notifications: [], unread: 0 } : {};
      this.update({ offline: e.code === 'CDC_NIEDOSTEPNE', tasksNote: e.text ?? null, ...cleared });
      if (drop) await this.showBadge(0);
      return;
    }
    if (e instanceof ApiError && e.status === 403 && e.code === 'BRAK_DOSTEPU') {
      this.update({ offline: false, tasksNote: NO_ACCOUNT_TEXT, tasks: [], notifications: [], unread: 0 });
      await this.showBadge(0);
      return;
    }
    this.update({ offline: true });
  }

  /**
   * Ends a session that Cognito no longer accepts.
   *
   * Call: `await this.sessionRevoked()` on `LoginRequiredError`.
   * Expects: nothing.
   * Output: none; logged-out view, who the person was and the
   * notification memory forgotten, daemon stopped, login screen
   * opened.
   */
  private async sessionRevoked(): Promise<void> {
    clearSeen(this.ports.store);
    this.me = null;
    this.pickedCompany = null;
    this.forgetAccess();
    this.forgetLicences();
    this.forgetTasks();
    await this.showBadge(0);
    this.update({ loggedIn: false, offline: false, osoba: null, sub: null, blocked: null, ...NO_COMPANIES, ...NO_TASKS });
    this.clearFiles();
    await this.ports.showScreen('login');
  }

  /**
   * Shows system notifications for inbox entries not seen before.
   *
   * Call: `await this.announce(items)` after each successful fetch.
   * Expects: the unread entries from CDC.
   * Output: number of new entries; only each entry's `title` (one
   * short line) is shown; a failed notification is logged and
   * skipped (the icon number still counts it); seen ids saved. The
   * first poll of an app run only remembers, even with a stored
   * memory: entries that came while the app was closed do not burst
   * out at start (they are in the list and the icon number).
   */
  private async announce(items: CdcNotification[]): Promise<number> {
    const { fresh, seen } = pickNewNotifications(items, this.announcedInRun ? loadSeen(this.ports.store) : null);
    this.announcedInRun = true;
    saveSeen(this.ports.store, seen);
    for (const n of fresh) {
      await this.ports.notify(NOTIFICATION_TITLE, notificationBody(n.title))
        .catch((e: unknown) => this.ports.log?.(`notify failed: ${String(e)}`));
    }
    return fresh.length;
  }

  /**
   * Marks read every unread notification of a task.
   *
   * Call: `await this.markTaskRead(id)` when the person opens a task.
   * Expects: a checked task id.
   * Output: none; nothing is sent when the task has no unread entry.
   * Flags of the task stay (they follow the task, not the inbox).
   * Throws: like `markRead`.
   */
  private async markTaskRead(id: string): Promise<void> {
    await this.markRead(this.view.notifications.filter((n) => n.taskId === id).map((n) => n.id));
  }

  /**
   * Marks notifications read in CDC and drops them from the view.
   *
   * Call: `await this.markRead(ids)`.
   * Expects: ids taken from the view.
   * Output: none; the unread count and the icon number go down.
   * Throws: the refusal of CDC (`cdcFailure`), `BLOCKED` while work
   * is stopped.
   */
  private async markRead(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const client = await this.guarded(() => this.cdcClient());
    try {
      await client.markRead(ids);
    } catch (e) {
      throw cdcFailure(e);
    }
    const notifications = this.view.notifications.filter((n) => !ids.includes(n.id));
    const unread = Math.max(0, this.view.unread - ids.length);
    await this.showBadge(unread);
    this.update({ notifications, unread });
  }

  /**
   * Loads who the user is and settles the company.
   *
   * Call: `await this.loadIdentity()` before the first inbox fetch of
   * a session (the inbox needs the company header).
   * Expects: a session.
   * Output: the fit of the stored company (`fitCompany`); `me`,
   * `view.osoba`, `view.sub` and `view.taskMode` are set.
   * Throws: errors of `ApiClient.me` (handled like a failed poll);
   * `LoginRequiredError` when the session ended or changed while
   * `GET /ja` was in flight (nothing of the late answer is kept).
   */
  private async loadIdentity(): Promise<CompanyFit> {
    const epoch = this.session.epoch();
    const me = await this.api().me();
    if (!this.isCurrent(epoch)) throw new LoginRequiredError(); // answer of an ended session: keep nothing
    this.me = me;
    const stored = this.config.company;
    const settled = await this.fitCompany(me.companies);
    // The person may have picked a company while the choice was being settled: their pick wins.
    const fit = settled === 'choose' && this.config.company !== stored ? 'member' : settled;
    const member = me.companies.find((m) => m.firma === this.config.company);
    this.update({
      osoba: member?.osoba ?? null, sub: me.sub || null, taskMode: member?.tryb ?? null,
      companies: me.companies, company: this.config.company, chooseCompany: fit === 'choose',
    });
    return fit;
  }

  /**
   * Settles a stored company the person does not belong to.
   *
   * Call: `await this.fitCompany(list)` in `loadIdentity`.
   * Expects: the person's companies from `GET /ja`.
   * Output: `member` when the stored company is on the list and is
   * in CDC, or the person picked it themselves in this login (or the
   * list is empty); `switched` when the person has exactly one
   * company: it becomes the stored one like a manual change, with a
   * notification and a log line; `choose` when they have several:
   * work stops (no logout) and the files daemon is stopped until
   * they pick one in the settings.
   */
  private async fitCompany(list: readonly Membership[]): Promise<CompanyFit> {
    const stale = this.config.company;
    if (list.length === 0) return 'member';
    const stored = list.find((m) => m.firma === stale);
    if (stored) {
      if (stored.tryb === 'cdc' || list.length === 1 || this.pickedCompany === stale) return 'member';
      this.ports.log?.(`company ${stale} not in CDC; choice needed among ${list.length}`);
      this.update({ ...NO_TASKS });
      this.clearFiles();
      return 'choose';
    }
    const only = list.length === 1 ? list[0] : undefined;
    if (!only) {
      this.ports.log?.(`company ${stale || '(none)'} left; choice needed among ${list.length}`);
      this.update({ ...NO_TASKS });
      if (stale !== '') this.block(companyChoiceMessage(stale)); // a fresh install left nothing: the panel just asks to choose
      this.clearFiles();
      return 'choose';
    }
    await this.switchCompany(only);
    this.ports.log?.(`company changed: ${stale || '(none)'} -> ${only.firma} (not a member)`);
    if (stale !== '') {
      await this.ports.notify('CogniFly — zmiana firmy', companySwitchedMessage(stale, only.firma))
        .catch((e: unknown) => this.ports.log?.(`notify failed: ${String(e)}`));
    }
    return 'switched';
  }

  /**
   * Makes another company of the person the current one.
   *
   * Call: `await this.switchCompany(member)` from `setCompany` and
   * `fitCompany`.
   * Expects: one of the person's companies.
   * Output: none; the company stored, a stop reason (`blocked`), the
   * access check and notification memory forgotten, tasks and notifications cleared, the old
   * company's daemon stopped (the next poll checks access and starts
   * it for the new one).
   */
  private async switchCompany(member: Membership): Promise<void> {
    this.companyGen += 1;
    this.applyChoices({ company: member.firma });
    this.forgetAccess();
    this.forgetTasks();
    clearSeen(this.ports.store);
    this.update({ osoba: member.osoba, ...NO_TASKS, taskMode: member.tryb, company: member.firma, chooseCompany: false, blocked: null });
    this.clearFiles();
  }

  /**
   * Switches to another company of the user.
   *
   * Call: rpc `config.setCompany`.
   * Expects: one of the companies from `GET /ja`.
   * Output: `{ ok: true }`; tasks and notification memory reset, the
   * old company's daemon stopped (its status cleared) and a poll for
   * the new company starts (it checks access for that company and
   * starts the daemon again).
   * Throws: `AppError('BAD_COMPANY')` for any other value.
   */
  private async setCompany(company: string): Promise<{ ok: true }> {
    const member = this.me?.companies.find((m) => m.firma === company);
    if (!member) throw new AppError('BAD_COMPANY');
    this.pickedCompany = company;
    await this.switchCompany(member);
    void this.pollFresh();
    return { ok: true };
  }

  /**
   * Login step 1: e-mail the code.
   *
   * Call: rpc `login.sendCode`.
   * Expects: an e-mail address.
   * Output: the normalised address; the pending login stays in memory
   * of this window only.
   */
  private async sendCode(email: string): Promise<{ email: string }> {
    this.pending = await startEmailLogin(this.cognito(), email);
    return { email: this.pending.email };
  }

  /**
   * Login step 2: check the code, store tokens, poll.
   *
   * Call: rpc `login.confirm`.
   * Expects: a pending login.
   * Output: the logged-in e-mail; an old stop reason, who the
   * previous person was and their tasks are cleared, and the poll
   * checks access first (due for a new session).
   * Throws: `CognitoError('NO_PENDING_LOGIN')`; `WRONG_CODE` keeps the
   * pending login for a retry, other errors drop it.
   */
  private async confirm(code: string): Promise<{ email: string }> {
    const pending = this.pending;
    if (!pending) throw new CognitoError('NO_PENDING_LOGIN');
    try {
      await this.session.start(pending.email, await confirmEmailCode(this.cognito(), pending, code));
    } catch (e) {
      if (!(e instanceof CognitoError && e.code === 'WRONG_CODE')) this.pending = null;
      throw e;
    }
    this.pending = null;
    this.me = null; // the next poll reads /ja of the person now logged in
    this.pickedCompany = null;
    this.forgetAccess();
    this.forgetLicences();
    this.forgetTasks();
    this.update({ loggedIn: true, offline: false, email: pending.email, osoba: null, sub: null, blocked: null, ...NO_COMPANIES, ...NO_TASKS });
    void this.pollFresh();
    return { email: pending.email };
  }

  /**
   * Runs one change of a task in CDC and refreshes the inbox.
   *
   * Call: `this.taskChange(id, 'zrobione', (client, task) => ...)`.
   * Expects: a checked id of a task in the view (its `version` goes
   * to `If-Match`); `cel` = the target state for the `ZLY_STAN` text.
   * Output: `{ ok: true }`; the inbox is fetched again.
   * Throws: `BLOCKED` while work is stopped; a `RefusalError` when
   * tasks are not in CDC, the task is not in the view
   * (`NIE_ZNALEZIONO`) or CDC refuses (dictionary code and text; a
   * refusal that shows the view is out of date, `STALE_CODES`, also
   * refreshes the list); `LOGIN_REQUIRED`.
   */
  private taskChange(id: string, cel: string | undefined, op: (client: CdcClient, task: Task) => Promise<unknown>): Promise<{ ok: true }> {
    // One change of a task at a time: a repeated call (double click, a retry after a timeout) waits for the first.
    const run = (this.taskLocks.get(id) ?? Promise.resolve()).then(() => this.runTaskChange(id, cel, op));
    const settled = run.then(() => undefined, () => undefined);
    this.taskLocks.set(id, settled);
    void settled.then(() => { if (this.taskLocks.get(id) === settled) this.taskLocks.delete(id); });
    return run;
  }

  /**
   * Does one change of a task (see `taskChange`, which queues it).
   *
   * Call: `this.runTaskChange(id, cel, op)`.
   * Expects: as `taskChange`.
   * Output and errors: as `taskChange`; a refusal that says the view is
   * out of date (`STALE_CODES`) also refreshes the list.
   */
  private async runTaskChange(id: string, cel: string | undefined, op: (client: CdcClient, task: Task) => Promise<unknown>): Promise<{ ok: true }> {
    await this.guarded(async () => {
      const client = await this.cdcClient();
      const task = this.view.tasks.find((t) => t.id === id);
      if (!task) throw refusal('NIE_ZNALEZIONO');
      try {
        await op(client, task);
      } catch (e) {
        const failure = cdcFailure(e, cel);
        if (failure instanceof RefusalError && STALE_CODES.includes(failure.code)) void this.pollFresh();
        throw failure;
      }
    });
    void this.pollFresh();
    return { ok: true };
  }

  /**
   * Changes the state of a task.
   *
   * Call: `this.setState(id, 'zrobione', note?)`.
   * Expects: a checked id; a note where the state needs one.
   * Output: like `taskChange`.
   */
  private setState(id: string, state: TaskState, note?: string): Promise<{ ok: true }> {
    return this.taskChange(id, state, (c, t) => c.state(t.id, { state, ...(note ? { note } : {}) }, t.version));
  }

  /**
   * "Oddaj do akceptacji": the result once, then the state.
   *
   * Call: rpc `task.submit` with `{ id, result?, acceptor? }`.
   * Expects: the result text (may be empty) and optionally the `sub`
   * of the acceptor (without one CDC picks the default).
   * Output: like `taskChange`. A result is sent only when this text
   * was not sent yet for an unfinished submit of the task, so a retry
   * after a refusal (e.g. `ZLY_AKCEPTUJACY`, then a chosen person)
   * does not add it twice; it is forgotten once the state is set.
   * Throws: a local `ZLY_AKCEPTUJACY` for a malformed acceptor
   * (nothing sent); otherwise like `taskChange`.
   */
  private submit(id: string, result: string, acceptor: string | undefined): Promise<{ ok: true }> {
    if (acceptor !== undefined && !SUB_PATTERN.test(acceptor)) throw refusal('ZLY_AKCEPTUJACY', 'acceptor');
    return this.taskChange(id, 'do_akceptacji', async (c, t) => {
      if (result && this.sentResults.get(t.id) !== result) {
        await c.addResult(t.id, { text: result });
        this.sentResults.set(t.id, result);
      }
      await c.state(t.id, { state: 'do_akceptacji', ...(acceptor ? { acceptor } : {}) }, t.version);
      this.sentResults.delete(t.id);
    });
  }

  /**
   * Stores the work folder chosen in the guided setup.
   *
   * Call: rpc `config.setWorkFolder`.
   * Expects: a path from the folder picker.
   * Output: `{ ok: true }`; the view's `workFolder` is updated.
   * Throws: `AppError('BAD_FOLDER')` for an unsafe or empty path.
   */
  private async setWorkFolder(path: string): Promise<{ ok: true }> {
    if (!isSafeFolder(path)) throw new AppError('BAD_FOLDER');
    this.applyChoices({ workFolder: path });
    return { ok: true };
  }

  /**
   * Stores changed user choices and reflects them in the view.
   *
   * Call: `this.applyChoices({ workFolder })` or `({ company })`.
   * Expects: values already checked by the caller.
   * Output: none; stored, kept in memory, folder rendered.
   * Throws: `AppError('BAD_CHOICE')` if validation still fails.
   */
  private applyChoices(change: Partial<UserChoices>): void {
    const check = saveChoices(this.ports.store, { company: this.config.company, workFolder: this.config.workFolder, ...change }, this.builtIn);
    if (!check.ok) throw new AppError('BAD_CHOICE');
    this.config = check.config;
    this.update({ workFolder: check.config.workFolder });
  }

  /**
   * Lets the user pick the work folder in the OS dialog.
   *
   * Call: rpc `config.pickFolder` from the settings screen.
   * Expects: the folder currently in the form (dialog starts there
   * when it is a safe path).
   * Output: `{ path }` (not saved yet — the form saves it), or
   * `{ path: null }` when cancelled.
   * Throws: `AppError('BAD_FOLDER')` for a path the config would
   * refuse (e.g. a network volume with `..`).
   */
  private async pickFolder(current: string): Promise<{ path: string | null }> {
    const path = await this.ports.pickFolder(isSafeFolder(current) ? current : '');
    if (path === null) return { path: null };
    if (!isSafeFolder(path)) throw new AppError('BAD_FOLDER');
    return { path };
  }

  /**
   * Opens Claude Code for a task: the remembered thread, or a new one.
   *
   * Call: rpc `task.openInClaude` (`newThread: true` forces a new one;
   * `title` names a new session; `agent` starts it as that agent).
   * Expects: a task id; a new-session link holds only the id, the
   * folder, the cleaned title and a checked agent name; a thread comes
   * from `watki.json` of this computer (read at each poll) and must be
   * a Claude Desktop session id. A new session opens in the company's
   * folder (where its skills and agents are) when it runs and has its
   * files here, else in the work folder.
   * Output: `{ ok: true }` once the OS accepted the link.
   * Throws: `AppError('NO_WORK_FOLDER')` before setup is finished,
   * `AppError('BAD_TASK_ID')`, `AppError('BAD_AGENT')`,
   * `RefusalError('NOT_READY')` for an agent while the company's folder
   * does not run, `AppError('CLAUDE_NOT_FOUND')` when no app handles
   * `claude://` (the cause is logged).
   */
  private async openInClaude(id: string, newThread: boolean, title?: string, agent?: string): Promise<{ ok: true }> {
    if (!this.config.workFolder) {
      await this.ports.showScreen('login');
      throw new AppError('NO_WORK_FOLDER');
    }
    const thread = newThread ? undefined : this.view.threads[id];
    let link: string;
    if (thread && THREAD_PATTERN.test(thread)) {
      link = threadLink(thread);
    } else {
      const folder = await this.companySessionFolder();
      if (agent && folder === '') throw new RefusalError('NOT_READY', NOT_READY_NOTE);
      link = claudeLink(id, folder || this.config.workFolder, title, agent);
    }
    try {
      await this.ports.openUrl(link);
    } catch (e) {
      this.ports.log?.(`open claude failed: ${String(e)}`);
      throw new AppError('CLAUDE_NOT_FOUND');
    }
    return { ok: true };
  }

  /**
   * Opens a page in the person's browser.
   *
   * Call: rpc `skills.requestAccess`, `skills.openOrigin`.
   * Expects: an address built or checked here (never one the window made
   * up): the Platforma panel of the company, or an origin on GitHub.
   * Output: `{ ok: true }` once the OS accepted it.
   * Throws: `AppError('BAD_REQUEST')` for a company or an address that is
   * not https; `AppError('OPEN_FAILED')` when the OS refuses.
   */
  private async openExternal(url: string): Promise<{ ok: true }> {
    if (!this.config.company || !url.startsWith('https://')) throw new AppError('BAD_REQUEST');
    try {
      await this.ports.openUrl(url);
    } catch (e) {
      this.ports.log?.(`open url failed: ${String(e)}`);
      throw new AppError('OPEN_FAILED');
    }
    return { ok: true };
  }

  /**
   * Opens Claude Code in the company folder with an agent.
   *
   * Call: rpc `skills.openAgent`.
   * Expects: an agent name on disk.
   * Output: `{ ok: true }` once the OS accepted the link.
   * Throws: `RefusalError('NOT_READY')` while the company's folder does
   * not run (the agent is only there), `AppError('CLAUDE_NOT_FOUND')`
   * when no app handles `claude://`.
   */
  private openAgent(name: string): Promise<{ ok: true }> {
    return this.openInCompanyFolder((folder) => agentLink(folder, name));
  }

  /**
   * Opens a new Claude Code session in the company folder.
   *
   * Call: rpc `skills.openAgent`, `learning.review`.
   * Expects: a builder of the `claude://` link for the folder.
   * Output: `{ ok: true }` once the OS accepted the link.
   * Throws: `RefusalError('NOT_READY')` while the company's folder does
   * not run, the builder's `AppError`, `AppError('CLAUDE_NOT_FOUND')`
   * when no app handles `claude://`.
   */
  private async openInCompanyFolder(link: (folder: string) => string): Promise<{ ok: true }> {
    const folder = await this.companySessionFolder();
    if (folder === '') throw new RefusalError('NOT_READY', NOT_READY_NOTE);
    try {
      await this.ports.openUrl(link(folder));
    } catch (e) {
      if (e instanceof AppError) throw e;
      this.ports.log?.(`open claude failed: ${String(e)}`);
      throw new AppError('CLAUDE_NOT_FOUND');
    }
    return { ok: true };
  }

  /**
   * Folder where a new session sees the company's skills and agents.
   *
   * Call: `await this.companySessionFolder()`.
   * Expects: nothing.
   * Output: the company's Heartwood folder when the service answers for
   * it (the folder exists then); else `''`.
   */
  private async companySessionFolder(): Promise<string> {
    const info = await this.hwInfo();
    return companyFolderReady(info) ? info.root : '';
  }

  /**
   * Tells whether the person is the active company's admin.
   *
   * Call: `this.isAdmin()`.
   * Output: true when the Platforma's `GET /me` gives the role `admin`.
   */
  private isAdmin(): boolean {
    return this.me?.companies.find((m) => m.firma === this.config.company)?.rola === 'admin';
  }

  /**
   * What learning decisions need, bound to the active company.
   *
   * Call: `decide(this.learningDeps(), …)`.
   * Output: the CDC client, the company's Heartwood folder (`''` while
   * it does not run) and the Heartwood client's release, memory
   * cleanup, list and download in that folder, and the source of a
   * private item (read and write) for its undo.
   */
  private learningDeps(): DecisionDeps {
    return {
      cdc: () => this.cdcClient(),
      folder: () => this.companySessionFolder(),
      release: (folder, handle, kind, note) => this.ports.heartwood.release(folder, handle, kind, note),
      forget: (folder, file) => this.ports.heartwood.forgetMemory(folder, file),
      me: () => this.view.sub,
      update: async (name) => this.ports.heartwood.skills(await this.companySessionFolder(), name),
      list: async () => this.ports.heartwood.skills(await this.companySessionFolder(), null),
      readSource: (folder, kind, handle) => this.ports.heartwood.readItemSource(folder, kind, handle),
      writeSource: (folder, kind, handle, files, remove) => this.ports.heartwood.writeItemSource(folder, kind, handle, files, remove),
      log: (line) => this.ports.log?.(line),
    };
  }

  /**
   * The skills and agents service of the active company.
   *
   * Call: `this.skills().view()`.
   * Expects: nothing; the dependencies read the current company and
   * session at each call.
   * Output: the service.
   */
  private skills(): SkillsService {
    return new SkillsService({
      store: this.ports.store,
      company: () => this.config.company,
      sub: () => this.view.sub ?? '',
      info: () => this.hwInfo(),
      status: async () => (await this.readStatus()).status,
      hwCall: (req) => this.hwCall(req),
      runSkills: async (update) => this.ports.heartwood.skills((await this.hwInfo()).root, update),
      readItem: async (kind, name) => this.ports.heartwood.itemText((await this.hwInfo()).root, kind, name),
      cdc: () => this.cdcClient(),
      catalog: () => this.api().catalog(this.config.company),
      findings: () => this.api().findings(this.config.company),
      requestFinding: (source, path) => this.api().requestFinding(this.config.company, source, path),
      platformRole: () => this.me?.companies.find((m) => m.firma === this.config.company)?.rola ?? null,
      log: (line) => this.ports.log?.(line),
    });
  }

  /**
   * Merges a change into the view and renders it.
   *
   * Call: `this.update({ ... })`.
   * Expects: a partial view.
   * Output: none; `ports.render` gets the full view.
   */
  private update(change: Partial<InboxView>): void {
    this.view = { ...this.view, ...change };
    this.ports.render(this.view);
  }

  /**
   * Cognito context for the current config.
   *
   * Call: `this.cognito()`.
   * Expects: nothing.
   * Output: region, client id, fetch and clock.
   */
  private cognito(): CognitoContext {
    return { fetch: this.ports.fetch, region: this.config.region, clientId: this.config.clientId, now: this.ports.now };
  }

  /**
   * API client for the current config.
   *
   * Call: `this.api()`.
   * Expects: nothing.
   * Output: a client bound to the current config and session.
   */
  private api(): ApiClient {
    return new ApiClient(this.config, this.session, this.ports.fetch);
  }

  /**
   * Current time.
   *
   * Call: `this.time()`.
   * Expects: nothing.
   * Output: epoch ms from the injected clock or `Date.now`.
   */
  private time(): number {
    return (this.ports.now ?? Date.now)();
  }
}

/**
 * Builds a local refusal of the shared dictionary.
 *
 * Call: `throw refusal('WYMAGA_POWODU', 'note')`.
 * Expects: a dictionary code and optionally the field it is about.
 * Output: a `RefusalError` with the Polish text (nothing was sent).
 */
function refusal(kod: ErrorCode, pole?: string): RefusalError {
  return new RefusalError(kod, komunikat({ kod, ...(pole ? { pole } : {}) }));
}

/**
 * Reads a required reason (note) param.
 *
 * Call: `reasonParam(params, 'reason')`.
 * Expects: anything as params.
 * Output: the trimmed text.
 * Throws: a local `WYMAGA_POWODU` for a missing or blank text.
 */
function reasonParam(params: unknown, name: string): string {
  const reason = text(params, name).trim();
  if (!reason) throw refusal('WYMAGA_POWODU', name);
  return reason;
}

/**
 * Reads the body of "Przekaż…" / "Nie mogę".
 *
 * Call: `releaseBody(params)`.
 * Expects: `to` (a `sub`) to hand over, or a `note` to give up.
 * Output: `{ to, note? }` or `{ note }`.
 * Throws: a local `ZLY_ADRESAT` for a malformed `to`, a local
 * `WYMAGA_POWODU` when giving up without a reason.
 */
function releaseBody(params: unknown): { to?: string; note?: string } {
  const to = optionalText(params, 'to');
  const note = optionalText(params, 'note')?.trim();
  if (to === undefined) return { note: reasonParam(params, 'note') };
  if (!SUB_PATTERN.test(to)) throw refusal('ZLY_ADRESAT', 'to');
  return note ? { to, note } : { to };
}

/**
 * Reads the candidates of "Zmień kandydatów".
 *
 * Call: `candidatesParam(params)`.
 * Expects: `candidates` = a list of `sub`s.
 * Output: the list without repeats.
 * Throws: a local `ZLY_ADRESAT` for an empty, too long or malformed
 * list.
 */
function candidatesParam(params: unknown): string[] {
  const v = field(params, 'candidates');
  const ok = Array.isArray(v) && v.length > 0 && v.length <= MAX_CANDIDATES && v.every((s) => typeof s === 'string' && SUB_PATTERN.test(s));
  if (!ok) throw refusal('ZLY_ADRESAT', 'candidates');
  return [...new Set(v as string[])];
}

/**
 * Reads the optional session title of `task.openInClaude`.
 *
 * Call: `titleParam(params)`. Expects: the rpc params.
 * Output: the title text, or `undefined` when none was sent.
 * Throws: `AppError('BAD_TITLE')` when it is not a string.
 */
function titleParam(params: unknown): string | undefined {
  const t = field(params, 'title');
  if (t === undefined) return undefined;
  if (typeof t !== 'string') throw new AppError('BAD_TITLE');
  return t;
}

/**
 * Reads a field of rpc params.
 *
 * Call: `field(params, 'config')`.
 * Expects: anything as params.
 * Output: the field value or `undefined`.
 */
function field(params: unknown, name: string): unknown {
  return typeof params === 'object' && params !== null ? (params as Record<string, unknown>)[name] : undefined;
}

/**
 * Reads an optional string field of rpc params.
 *
 * Call: `optionalText(params, 'acceptor')`.
 * Expects: anything as params.
 * Output: the string, or undefined when missing or not a string.
 */
function optionalText(params: unknown, name: string): string | undefined {
  const v = field(params, name);
  return typeof v === 'string' ? v : undefined;
}

/**
 * Reads a string field of rpc params.
 *
 * Call: `text(params, 'email')`.
 * Expects: anything as params.
 * Output: the string, or `''` when missing or not a string (the
 * callee then rejects it).
 */
function text(params: unknown, name: string): string {
  const v = field(params, name);
  return typeof v === 'string' ? v : '';
}

/** Methods served by `taskHandlers`. */
type TaskMethod = 'inbox.take' | 'task.release' | 'task.setCandidates' | 'task.submit' | 'task.finish' | 'task.accept'
  | 'task.sendBack' | 'task.cancel' | 'task.opened' | 'notifications.read' | 'notifications.readAll';

/** Methods served by `skillHandlers`. */
type SkillMethod = Extract<keyof Methods, `skills.${string}`>;

/** Methods served by `fileHandlers`. */
type FileMethod = Extract<keyof Methods, `files.${string}` | 'task.lockFiles' | 'task.releaseFiles' | 'task.files' | 'task.history' | 'task.focus'>;

/**
 * Reads the name of an item on disk from rpc params.
 *
 * Call: `skillNameParam(params)`.
 * Expects: the rpc params of `skills.update`.
 * Output: `''` (everything) or a valid name.
 * Throws: `AppError('BAD_REQUEST')` for any other value.
 */
function skillNameParam(params: unknown): string {
  const name = field(params, 'name');
  if (name === '' || (typeof name === 'string' && AGENT_NAME_PATTERN.test(name))) return name;
  throw new AppError('BAD_REQUEST');
}

/**
 * Reads the kind of an item from rpc params.
 *
 * Call: `itemKindParam(params)`.
 * Output: `skill` or `agent`.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function itemKindParam(params: unknown): 'skill' | 'agent' {
  const kind = field(params, 'kind');
  if (kind !== 'skill' && kind !== 'agent') throw new AppError('BAD_REQUEST');
  return kind;
}

/**
 * Reads the name on disk of one item from rpc params.
 *
 * Call: `itemNameParam(params)`.
 * Output: a valid name (`AGENT_NAME_PATTERN`, the rule of names on disk).
 * Throws: `AppError('BAD_REQUEST')` otherwise (also for `''`).
 */
function itemNameParam(params: unknown): string {
  const name = field(params, 'name');
  if (typeof name === 'string' && AGENT_NAME_PATTERN.test(name)) return name;
  throw new AppError('BAD_REQUEST');
}

/**
 * Reads a positive whole number (a proposal or rule number) from rpc params.
 *
 * Call: `numberParam(params, 'id')`.
 * Output: the number.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function numberParam(params: unknown, name: string): number {
  const v = field(params, name);
  if (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1e9) return v;
  throw new AppError('BAD_REQUEST');
}

/**
 * Reads a learning decision from rpc params.
 *
 * Call: `decisionParam(params)`.
 * Output: `przyjmij` or `odrzuc`.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function decisionParam(params: unknown): 'przyjmij' | 'odrzuc' {
  const v = field(params, 'decision');
  if (v === 'przyjmij' || v === 'odrzuc') return v;
  throw new AppError('BAD_REQUEST');
}

/** A handle of a private item without `moj-` (as CDC names it). */
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Reads the handle of a private skill or agent from rpc params.
 *
 * Call: `handleParam(params)`.
 * Output: the handle (no `moj-`, which is only the name on disk).
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function handleParam(params: unknown): string {
  const v = field(params, 'handle');
  if (typeof v === 'string' && HANDLE_RE.test(v) && !v.startsWith('moj-')) return v;
  throw new AppError('BAD_REQUEST');
}

/** A catalog key as the rpc takes it (also with a `-vN` ending). */
const CATALOG_KEY_RE = /^[a-z][a-z0-9-]{2,63}$/;

/**
 * Reads a catalog item from rpc params.
 *
 * Call: `catalogTargetParam(params)`.
 * Expects: `{ kind, key }` with a catalog key.
 * Output: the target.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function catalogTargetParam(params: unknown): CatalogTarget {
  const kind = field(params, 'kind');
  const key = field(params, 'key');
  if ((kind !== 'skill' && kind !== 'agent') || typeof key !== 'string' || !CATALOG_KEY_RE.test(key)) throw new AppError('BAD_REQUEST');
  return { kind, key };
}

/**
 * Reads a finding of "Do zamówienia" from rpc params.
 *
 * Call: `findingParam(params)`.
 * Expects: `{ source, path }`: an MCS source id and a folder of the
 * repository (`''` = its root; no `..`, `\`, control characters).
 * Output: both values.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function findingParam(params: unknown): { source: string; path: string } {
  const source = field(params, 'source');
  const path = repoPath(field(params, 'path'));
  if (typeof source !== 'string' || !FINDING_SOURCE_RE.test(source) || path === null) throw new AppError('BAD_REQUEST');
  return { source, path };
}

/**
 * Reads an installed item from rpc params.
 *
 * Call: `itemTargetParam(params)`.
 * Expects: `{ kind, id, name }` with a CDC id and a name on disk.
 * Output: the target.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function itemTargetParam(params: unknown): OffTarget {
  const id = field(params, 'id');
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(id)) throw new AppError('BAD_REQUEST');
  return { kind: itemKindParam(params), id, name: itemNameParam(params) };
}

/**
 * Reads a skill or agent source from rpc params.
 *
 * Call: `releaseTargetParam(params)`.
 * Expects: `{ kind, scope, handle }`.
 * Output: the target with a valid handle.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function releaseTargetParam(params: unknown): ReleaseTarget {
  const kind = field(params, 'kind');
  const scope = field(params, 'scope');
  const handle = field(params, 'handle');
  if ((kind !== 'skill' && kind !== 'agent') || (scope !== 'firma' && scope !== 'osoba')) throw new AppError('BAD_REQUEST');
  if (typeof handle !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(handle)) throw new AppError('BAD_REQUEST');
  return { kind, scope, handle };
}

/**
 * Reads the files of a release from rpc params.
 *
 * Call: `releaseFilesParam(value)`.
 * Expects: the files exactly as the preview gave them.
 * Output: the list (at most 500 entries, each with a path, version and
 * checksum).
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function releaseFilesParam(value: unknown): ReleaseFile[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) throw new AppError('BAD_REQUEST');
  return value.map((f) => {
    const path = field(f, 'path');
    const versionId = field(f, 'versionId');
    const sha256 = field(f, 'sha256');
    if (typeof path !== 'string' || typeof versionId !== 'string' || typeof sha256 !== 'string') throw new AppError('BAD_REQUEST');
    const size = field(f, 'size');
    const author = field(f, 'author');
    return { path, versionId, sha256, ...(typeof size === 'number' ? { size } : {}), ...(typeof author === 'string' ? { author } : {}) };
  });
}

/**
 * Reads a task id param.
 *
 * Call: `taskIdParam(params)`; `taskIdParam(params, 'taskId')`.
 * Expects: anything as params; the field name defaults to `id`.
 * Output: the id.
 * Throws: `AppError('BAD_TASK_ID')` unless it matches the pattern.
 */
function taskIdParam(params: unknown, name = 'id'): string {
  const id = text(params, name);
  if (!TASK_ID_PATTERN.test(id)) throw new AppError('BAD_TASK_ID');
  return id;
}

/**
 * Reads a version number param.
 *
 * Call: `versionParam(params)`.
 * Expects: anything as params.
 * Output: the version (`seq`), an integer ≥ 0.
 * Throws: `AppError('BAD_REQUEST')` otherwise.
 */
function versionParam(params: unknown): number {
  const v = field(params, 'version');
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw new AppError('BAD_REQUEST');
  return v as number;
}

/**
 * Reads the space and optional topics of select/unselect.
 *
 * Call: `scopeParams(params)`.
 * Expects: anything as params.
 * Output: `{ space }` plus `topics` when given.
 * Throws: `AppError('BAD_REQUEST')` for an empty or long space, or
 * topics that are not a list of such names.
 */
function scopeParams(params: unknown): { space: string; topics?: string[] } {
  const space = text(params, 'space');
  const topics = field(params, 'topics');
  if (!isName(space)) throw new AppError('BAD_REQUEST');
  if (topics === undefined) return { space };
  if (!Array.isArray(topics) || !topics.every(isName)) throw new AppError('BAD_REQUEST');
  return { space, topics };
}

/**
 * Reads a space and a path inside it.
 *
 * Call: `spacePathParams(params)`; `(params, true)` for `history`.
 * Expects: anything as params; `folderOk` allows a folder path
 * (`''` or a trailing `/`).
 * Output: `{ space, path }`.
 * Throws: `AppError('BAD_REQUEST')` for a bad name or path (an
 * absolute local path, `..`, empty segments, control characters).
 */
function spacePathParams(params: unknown, folderOk = false): { space: string; path: string } {
  const space = text(params, 'space');
  const path = field(params, 'path');
  if (!isName(space) || typeof path !== 'string' || !isSpacePath(path, folderOk)) throw new AppError('BAD_REQUEST');
  return { space, path };
}

/**
 * Reads the params of `files.revert`: one file, never "all".
 *
 * Call: `revertParams(params)`.
 * Expects: anything as params.
 * Output: `{ space, paths: [path] }` as the daemon's `revert` takes it.
 * Throws: `AppError('BAD_REQUEST')` for a bad space or path, or a folder.
 */
function revertParams(params: unknown): { space: string; paths: string[] } {
  const { space, path } = spacePathParams(params);
  if (path === '' || path.endsWith('/')) throw new AppError('BAD_REQUEST');
  return { space, paths: [path] };
}

/**
 * Reads the params of `files.tree`.
 *
 * Call: `treeParams(params)`.
 * Expects: anything as params.
 * Output: `{ space }` plus `folder` when given (`''` = root).
 * Throws: `AppError('BAD_REQUEST')` for a bad space or folder.
 */
function treeParams(params: unknown): { space: string; folder?: string } {
  const space = text(params, 'space');
  const folder = field(params, 'folder');
  if (!isName(space)) throw new AppError('BAD_REQUEST');
  if (folder === undefined) return { space };
  if (typeof folder !== 'string' || !isSpacePath(folder, true)) throw new AppError('BAD_REQUEST');
  return { space, folder };
}

/**
 * Checks a space or topic name before it reaches the daemon.
 *
 * Call: `isName(v)`.
 * Expects: anything.
 * Output: true for a non-empty string of at most `MAX_NAME` chars.
 */
function isName(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_NAME;
}
