import type { PutEventsRequestEntry } from '@aws-sdk/client-eventbridge';
import type { Zdarzenie } from '@cognifly/wspolne';

/** Subject fields that never leave CogniFly (branch names are free text). */
const DROPPED_SUBJECT_FIELDS = ['galaz'];

/**
 * Builds the Platforma bus entry of a connector event.
 *
 * Call: `platformEntry(zdarzenie, process.env.PLATFORMA_SZYNA!)`.
 * Expects: a validated event and the ARN of the Platforma bus.
 * Output: `Source cognifly.github`, `DetailType` = event type and
 * `Detail` = `{org: firma, id, opis, ...flat subject fields}`. The
 * free-form `dane` and the branch (`galaz`) are left out; `org`, `id`
 * and `opis` cannot be overridden by a subject field.
 */
export function platformEntry(z: Zdarzenie, bus: string): PutEventsRequestEntry {
  const subject = Object.fromEntries(Object.entries(z.podmiot).filter(([k]) => !DROPPED_SUBJECT_FIELDS.includes(k)));
  return {
    EventBusName: bus,
    Source: 'cognifly.github',
    DetailType: z.typ,
    Detail: JSON.stringify({ ...subject, org: z.firma, id: z.id, opis: z.opis }),
  };
}
