// Browser-safe API contract shared by the server and the desktop app.
// Type-only plus constants: no Node imports, so the app can bundle it.
// Field names are the wire format of the CogniFly HTTP API (Polish).

/** The only five lifecycle states of a CDC v2 task (the contract). */
export const TASK_STATES = ['wolne', 'w_trakcie', 'do_akceptacji', 'zrobione', 'anulowane'] as const;

/** Lifecycle state of a CDC v2 task. */
export type TaskState = (typeof TASK_STATES)[number];

/** Claude Desktop session id (`CLAUDE_CODE_HOST_SESSION_ID`). */
export const THREAD_PATTERN = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A free-text note with its author and time (a person's text: data). */
export interface TaskNote { note: string; by: string; at: string }

/**
 * Task as read from CDC v2. Texts (`title`, `description`, the notes and
 * `waitingFor.note`) come from people or events: data, never HTML.
 */
export interface Task {
  id: string;
  org: string;
  title: string;
  description: string;
  state: TaskState;
  version: number;
  candidates: string[];
  /** Space of the task (CDC `spaceId`); narrows the people a task can be given to. */
  spaceId?: string;
  ownerSub?: string;
  ownerKind?: 'osoba' | 'agent' | 'maszyna';
  processingBy?: { kind: 'agent' | 'maszyna'; id: string; label: string };
  requester?: string;
  acceptorSub?: string;
  /** "Send back for fixes" note. */
  review?: TaskNote;
  /** Flag `zwrocone`. */
  returned?: TaskNote;
  alarm?: { kind: 'nikt_nie_wzial' | 'termin' | 'utknelo'; at: string };
  waitingFor?: { kind: 'klient' | 'osoba' | 'system'; until?: string; note?: string };
  progress?: string;
  dueDate?: string;
  externalKey?: string;
  /** Present only once CDC exposes it (Q5). */
  sourceKey?: string;
  createdAt: string;
  updatedAt: string;
}

/** Task id format accepted by the API (12 or 24 hex digits). */
export const TASK_ID_PATTERN = /^zad_(?:[0-9a-f]{12}|[0-9a-f]{24})$/;

/**
 * Checks an `owner/name` GitHub repository string.
 *
 * Call: `isRepo('o/r')`.
 * Expects: any string.
 * Output: true for `owner/name` made of letters, digits, `_`, `.`,
 * `-` (owner starting alphanumeric) without `..` segments.
 */
export function isRepo(repo: string): boolean {
  return /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_.-]+$/.test(repo) && !repo.split('/').includes('..');
}

/** A person of the company (`GET /osoby`). */
export interface Person { osoba: string; github?: string; sub?: string }

/**
 * Event behind a task, without data from outsiders: no `dane`, no
 * `daneRef` and no `podmiot.galaz` (branch names are free text).
 */
export interface EventSummary {
  id: string;
  czas: string;
  zrodlo: string;
  typ: string;
  opis: string;
  podmiot: Record<string, string | number>;
  wymagaPracy: boolean;
}

/** How a company's tasks are served (per company, set by `ustaw-tryb`). */
export type Mode = 'stare' | 'przerwa' | 'cdc';

/** A company's file server (Heartwood): REST base (`https`) and WebSocket (`wss`). */
export interface FileServer { url: string; wsUrl: string }

/** `GET /ja` → 200: the person's id in each company, plus CDC pointers. */
export interface MeResponse {
  /** The person's Cognito `sub` (the id CDC knows them by). */
  sub: string;
  /** Base URL of CDC; clients accept only `https` and the configured host. */
  cdcUrl: string;
  /**
   * `heartwood` is the company's file server; absent when none is set.
   * Clients accept it only on a host they trust (see the app's `fileServerFor`).
   */
  firmy: { firma: string; osoba: string; tryb: Mode; heartwood?: FileServer }[];
}

/** Any error response body. */
export interface ErrorResponse { kod: string }
