// Contract between UI windows and the background window: method names,
// window labels and pushed events. Shared by both sides.
import type { Mode, Person, Task } from '@cognifly/wspolne/api';
import type { CdcNotification, ReleaseFile, ReleasePreview, ReleaseTarget } from '@cognifly/wspolne/cdc';
import type { Membership } from '../logic/api.js';
import type { Licence } from '../logic/company-rows.js';
import type { ActionResult, LearningView } from '../logic/learning.js';
import type { ChoicesView, FirmInstallResult, ItemText, SkillsView } from '../logic/skills-service.js';
import type { TaskHistory } from '../logic/task-history.js';
import type { SavedWork } from '../logic/work-context.js';
import type { FilesView, HwAdopted, HwBrowse, HwSettingName, HwVersion, HwWorkFiles } from '../logic/heartwood.js';

/** Window labels (must match tauri.conf.json and capabilities). */
export const WINDOWS = { background: 'background', main: 'main' } as const;

/** Screens of the main window. */
export type Screen = 'login' | 'inbox' | 'files' | 'skills' | 'learning' | 'settings';

/** Event pushed to the main window after every view change. */
export const INBOX_EVENT = 'cognifly://inbox';
/** Event asking the main window to switch screen. */
export const SCREEN_EVENT = 'cognifly://screen';

/** Snapshot of the session and inbox shown by the main window. */
export interface InboxView {
  loggedIn: boolean;
  offline: boolean;
  email: string | null;
  /** The person's id in the current company (from `GET /ja`). */
  osoba: string | null;
  /** The person's id in CDC (`GET /ja`); roles of tasks compare it. */
  sub: string | null;
  /** The person's CDC tasks (`mine=1`), all in one of the five states. */
  tasks: Task[];
  /** Task mode of the current company; `null` before `GET /ja`. */
  taskMode: Mode | null;
  /**
   * Why tasks are not shown (Polish): switching to CDC, CDC not on
   * v2, CDC unreachable, a refused CDC address; else `null`.
   */
  tasksNote: string | null;
  /** The person's companies (`GET /ja`); empty before it is loaded. */
  companies: Membership[];
  /** The active company (the stored choice); `''` while logged out. */
  company: string;
  /** Licence check result per company (`company.status`). */
  licences: Record<string, Licence>;
  /** The app does not know which company to work in: the person must choose one. */
  chooseCompany: boolean;
  /** Unread notifications in CDC (full count; the icon number). */
  unread: number;
  /** Unread notifications (first page); titles are data. */
  notifications: CdcNotification[];
  /** Task id → Claude session id recorded on this computer. */
  threads: Record<string, string>;
  /** Ids of tasks taken in this app run ("Biorę" here). */
  takenHere: string[];
  /** Task id → "Zapisany stan pracy: …" from CDC's context list. */
  savedState: Record<string, string>;
  /** Autosave indicator text, `null` when autosave is off. */
  autosave: string | null;
  /** The last autosave try failed (the indicator then ends with the error). */
  autosaveFailed: boolean;
  /** Newest saved work state of each task, newest first (CDC contexts). */
  savedWork: SavedWork[];
  /** ISO time of the last successful poll, or `null`. */
  updatedAt: string | null;
  /** Work folder for Claude; `''` means setup is not finished. */
  workFolder: string;
  /** Heartwood state, last status and counts (files screen, tray). */
  files: FilesView;
  /**
   * Why work is stopped (Polish, from `accessMessage`), else `null`.
   * Logged in: access is inactive, tasks are read-only (banner).
   * Logged out: why the session was ended (login screen).
   */
  blocked: string | null;
}

/** Methods served by the background window: params → result. */
export interface Methods {
  'account.get': {
    params: Record<string, never>;
    result: {
      email: string | null; osoba: string | null; company: string; companies: { firma: string; osoba: string; tryb: Mode }[];
      /** Per company: its file server (host), its local folder (as the daemon knows it) and whether it exists. */
      files: { firma: string; server: string | null; folder: string; exists: boolean }[];
    };
  };
  'config.setCompany': { params: { company: string; yes?: boolean }; result: { ok: true } };
  /** Checks the licence of every company (cached 5 min; `force` skips the cache); results arrive in the view. */
  'company.status': { params: { force?: boolean }; result: { ok: true } };
  'login.sendCode': { params: { email: string }; result: { email: string } };
  'login.confirm': { params: { code: string }; result: { email: string } };
  'inbox.get': { params: Record<string, never>; result: InboxView };
  'inbox.refresh': { params: Record<string, never>; result: InboxView };
  /** "Biorę" (`take` with the version of the view). */
  'inbox.take': { params: { id: string }; result: { ok: true } };
  /** "Przekaż…" (`to` = a `sub`) or "Nie mogę" (`note` required). */
  'task.release': { params: { id: string; note?: string; to?: string }; result: { ok: true } };
  /** "Zmień kandydatów" (`sub`s). */
  'task.setCandidates': { params: { id: string; candidates: string[] }; result: { ok: true } };
  /** "Oddaj do akceptacji": the result once, then the state. */
  'task.submit': { params: { id: string; result?: string; acceptor?: string }; result: { ok: true } };
  /** "Zakończ sam". */
  'task.finish': { params: { id: string }; result: { ok: true } };
  'task.accept': { params: { id: string }; result: { ok: true } };
  /** "Do poprawy" (`reason` required). */
  'task.sendBack': { params: { id: string; reason: string }; result: { ok: true } };
  'task.cancel': { params: { id: string; note?: string }; result: { ok: true } };
  'session.logout': { params: { yes?: boolean }; result: { ok: true } };
  /** `title` names a new session (Claude is asked to do it in the prompt). */
  /** `agent` (a name on disk) starts the prompt with `@agent-<name>`; a bad one is refused. */
  'task.openInClaude': { params: { id: string; newThread?: boolean; title?: string; agent?: string }; result: { ok: true } };
  /** The whole skills and agents screen of the active company. */
  'skills.list': { params: Record<string, never>; result: SkillsView };
  /** The agents to choose from at a task (from the Heartwood client, no CDC call). */
  'skills.choices': { params: Record<string, never>; result: ChoicesView };
  /** Downloads one item (`name`) or everything (`''`) with the Heartwood client. */
  'skills.update': { params: { name: string }; result: { ok: boolean; report: string[] } };
  'skills.agentStatus': { params: { id: string; status: 'aktywny' | 'wylaczony' }; result: { ok: true } };
  /** Remembers (or with `null` clears) the agent chosen for the active company. */
  'skills.setDefaultAgent': { params: { name: string | null }; result: { ok: true } };
  'skills.sendChanges': { params: ReleaseTarget; result: { sent: number } };
  'skills.preview': { params: ReleaseTarget; result: { preview: ReleasePreview; unsent: boolean } };
  'skills.release': { params: { target: ReleaseTarget; files: ReleaseFile[]; note?: string }; result: { n: number } };
  /** "U mnie": turns a company or MCS item off (or on) for the person in CDC, then `skille aktualizuj <name>`. */
  'skills.setOff': { params: { kind: 'skill' | 'agent'; id: string; name: string; off: boolean }; result: { ok: boolean; report: string[] } };
  /** "Podgląd": the text of an installed item (without its header) and the files of a skill. */
  'skills.text': { params: { kind: 'skill' | 'agent'; name: string }; result: ItemText };
  /** "Pracuj w Claude z tym agentem": a new session in the company folder that starts with `@agent-<name>`. */
  'skills.openAgent': { params: { name: string }; result: { ok: true } };
  /** "Nauka z poprawek": proposals waiting for the person and the rules in force, read from CDC (nothing is changed). */
  'learning.list': { params: Record<string, never>; result: LearningView };
  /** "Przyjmij" / "Odrzuć" a proposal (confirmed by the person): as `/cognifly:naucz-przyjmij|odrzuc`, then the note leaves Claude's memory. */
  'learning.decide': { params: { id: number; decision: 'przyjmij' | 'odrzuc' }; result: ActionResult };
  /** "Usuń" a rule (as `/cognifly:naucz-usun`). */
  'learning.deleteRule': { params: { id: number }; result: ActionResult };
  /** "Cofnij" a rule to its previous version, or pin version `n` (as `/cognifly:naucz-cofnij regula <id> [n]`). */
  'learning.undoRule': { params: { id: number; n?: number }; result: ActionResult };
  /** "Cofnij" a private skill or agent to its previous release, or pin release `n` ("Przywróć wydanie"), then download it (as `/cognifly:naucz-cofnij skill <name> [n]`). */
  'learning.undoItem': { params: { kind: 'skill' | 'agent'; handle: string; n?: number }; result: ActionResult };
  /** "Przejrzyj w Claude": a new session in the company folder with `/cognifly:naucz` typed in. */
  'learning.review': { params: Record<string, never>; result: { ok: true } };
  /** "Zainstaluj dla firmy" (admin): CDC installs the catalog item, then `skille aktualizuj`. */
  'skills.install': { params: { kind: 'skill' | 'agent'; key: string }; result: FirmInstallResult };
  /** "Aktualizuj dla firmy" (admin): the catalog's latest version for the company, then `skille aktualizuj`. */
  'skills.upgrade': { params: { kind: 'skill' | 'agent'; key: string }; result: FirmInstallResult };
  /** "Usuń z firmy" (admin): CDC deletes the company's catalog item for good, then `skille aktualizuj`. */
  'skills.uninstall': { params: { kind: 'skill' | 'agent'; id: string; name: string }; result: { ok: boolean; report: string[] } };
  /** "Poproś MCS o udostępnienie": opens the company's page in the Platforma panel. */
  'skills.requestAccess': { params: { key: string }; result: { ok: true } };
  /** "Otwórz w GitHubie": the origin of an external item (only a GitHub tree link of a commit). */
  'skills.openOrigin': { params: { url: string }; result: { ok: true } };
  /** "Poproś MCS o przyjęcie" (admin): asks MCS to accept a finding of "Do zamówienia" for the company (`POST /catalog/requests`). */
  'skills.requestFinding': { params: { source: string; path: string }; result: { ok: true } };
  /** The person opened a task: its unread notifications become read. */
  'task.opened': { params: { id: string }; result: { ok: true } };
  /** Marks notifications read (ids from the view). */
  'notifications.read': { params: { ids: string[] }; result: { ok: true } };
  /** Marks every notification of the page in the view read (the next page shows after the refresh). */
  'notifications.readAll': { params: Record<string, never>; result: { ok: true } };
  'config.pickFolder': { params: { current: string }; result: { path: string | null } };
  'config.setWorkFolder': { params: { path: string }; result: { ok: true } };
  'heartwood.setting': { params: { name: HwSettingName; mins: number }; result: FilesView };
  'people.list': { params: Record<string, never>; result: { people: Person[] } };
  /** Who the task may go to: `subs` of the allowed people, or `null` when CDC does not narrow it (the whole company list applies). */
  'people.allowed': { params: { id: string; purpose: 'acceptors' | 'candidates' }; result: { subs: string[] | null } };
  'files.get': { params: Record<string, never>; result: FilesView };
  'files.refresh': { params: Record<string, never>; result: FilesView };
  /** `path` is local, or in `space` when given (`''`/trailing `/` = folder). */
  'files.history': { params: { path: string; space?: string }; result: { versions: HwVersion[]; path: string } };
  /** `path` is local, or in `space` when given. */
  'files.download': { params: { path: string; space?: string; version: number }; result: { copy: string } };
  'files.restore': { params: { path: string; version: number }; result: { ok: true } };
  'files.select': { params: { space: string; topics?: string[] }; result: { ok: true } };
  'files.unselect': { params: { space: string; topics?: string[]; yes: boolean }; result: { ok: true } };
  /** With `space` + `path` one file, else every change waiting to be sent; `sent` counts the files. */
  'files.send': { params: { space?: string; path?: string }; result: { sent: number } };
  /** Throws away the unsent change of one file: it returns to the server's version (the lock stays). */
  'files.revert': { params: { space: string; path: string }; result: { ok: true } };
  'files.pickPath': { params: Record<string, never>; result: { path: string | null } };
  'task.lockFiles': { params: { id: string }; result: { paths: string[] } };
  /** With `space` + `path` one lock, else every visible lock. */
  'task.releaseFiles': { params: { id: string; space?: string; path?: string }; result: { paths: string[] } };
  /** Locks and versions of the task's work; `me` is the user's `sub`. */
  /** Newest-first history and results of a task. */
  'task.history': { params: { id: string }; result: { id: string; history: TaskHistory } };
  'task.files': { params: { id: string }; result: { id: string; files: HwWorkFiles; me: string | null } };
  /** One folder level of a space (`folder` omitted = root). */
  'files.tree': { params: { space: string; folder?: string }; result: HwBrowse };
  /** Locks a path in a space for a task (`folder` = a folder lock). */
  'files.lockFor': { params: { taskId: string; space: string; path: string; folder?: boolean }; result: { ok: true } };
  'files.requestRelease': { params: { space: string; path: string }; result: { ok: true } };
  /** Opens the active company's folder (`<work folder>/Pliki/<company>`) in Finder. */
  'files.revealRoot': { params: Record<string, never>; result: { ok: true } };
  /** Opens a folder of a selected space in Finder (`''` = its root). */
  'files.reveal': { params: { space: string; folder: string }; result: { ok: true } };
  /** Moves untracked local files (one `ws:` space) into a task's folder. */
  'files.adopt': { params: { paths: string[]; taskId: string }; result: HwAdopted };
  /** Clears one conflict copy, or every conflict of a file. */
  'files.resolve': { params: { copyPath: string } | { space: string; path: string }; result: { ok: true } };
  /** Shows a conflict copy (under the root, in `Kopie konfliktów`). */
  'files.revealCopy': { params: { copyPath: string }; result: { ok: true } };
  /** Shows a task in the inbox (like a `cognifly://` link). */
  'task.focus': { params: { id: string }; result: { ok: true } };
}
export type Method = keyof Methods;
