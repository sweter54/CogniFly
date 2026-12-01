// Frozen v1 contract of the CogniFly server (own task queue). Moved here
// mechanically from `api.ts` so the old code keeps working until a
// follow-up plan removes it. New code uses the v2 types in `api.ts`.
import type { Kanal } from './reguly.js';
import type { EventSummary } from './api.js';

/** Lifecycle state of a task, as stored by the server (v1). */
export type TaskStateV1 =
  | 'nowe' | 'wziete' | 'w_trakcie' | 'do_akceptacji' | 'zrobione' | 'eskalowane'
  | 'odrzucone' | 'usuniete';

/** States a user may set via `POST /zadania/{id}/stan` (v1). */
export const USER_SETTABLE_STATES_V1 = ['w_trakcie', 'do_akceptacji', 'zrobione'] as const;
export type UserSettableStateV1 = (typeof USER_SETTABLE_STATES_V1)[number];

/** States that mean "waiting for someone to take it" (v1). */
export const WAITING_STATES_V1 = ['nowe', 'eskalowane'] as const;

/** States that need the sender's decision (a rejected task came back; v1). */
export const RETURNED_STATES_V1 = ['odrzucone'] as const;

/** Who rejected a task and why (the reason is a person's free text: data). */
export interface RejectionV1 { osoba: string; powod: string; /** When it was written (ISO). */ czas?: string }

/** Escalation target of a task (v1). */
export interface EscalationV1 { osoba: string; kanaly: Kanal[] }

/** Task as returned by `/skrzynka`, `/biore` and `/stan` (v1). */
export interface TaskV1 {
  id: string;
  firma: string;
  zdarzenieId: string;
  kandydaci: string[];
  wlasciciel?: string;
  stan: TaskStateV1;
  utworzono: string;
  postep?: string;
  /** Server-built, structured description; the only text shown to users. */
  opis: string;
  eskalujDo?: EscalationV1[];
  /** Who handed the task over or asked for it; only such tasks can be rejected. */
  nadawca?: string;
  /** Set while the task is `odrzucone`. */
  odrzucenie?: RejectionV1;
  /** Who should accept the task while it is `do_akceptacji`. */
  akceptujacy?: string;
  /** When the task was last handed for acceptance (ISO). */
  oddano?: string;
  /** Last "send back for fixes" from the acceptor (a person's text: data). */
  uwagi?: RejectionV1;
  /** The caller's own Claude Desktop thread for this task (inbox only). */
  watek?: string;
}

/** `GET /skrzynka` → 200 (v1) */
export interface InboxResponseV1 { zadania: TaskV1[] }
/** `POST /zadania/{id}/biore|stan` → 200 (v1) */
export interface TaskResponseV1 { zadanie: TaskV1 }
/** `GET /zadania/{id}` → 200; `zdarzenie` is null once history expired (v1). */
export interface TaskDetailsResponseV1 { zadanie: TaskV1; zdarzenie: EventSummary | null }

/** `GET /ja` → 200 (v1): the person's id in each company they belong to. */
export interface MeResponseV1 { firmy: { firma: string; osoba: string }[] }
