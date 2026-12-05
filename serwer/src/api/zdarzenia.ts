import { ZRODLA, type Zrodlo } from '@cognifly/wspolne';
import { historia, zdarzeniePoId } from '../dane/historia.js';
import { odchudzZdarzenie } from './zadania.js';
import { HttpBlad, type Kontekst, type Odpowiedz } from './kontekst.js';

const DOBA = 86_400_000;
const MAKS_PRZEDZIAL = 31 * DOBA;

function data(v: string, nazwa: string): Date {
  const d = new Date(v);
  if (v.length > 40 || Number.isNaN(d.getTime())) throw new HttpBlad(400, 'ZLY_PRZEDZIAL', { pole: nazwa });
  return d;
}

export async function zdarzenia(
  k: Kontekst,
  q: Record<string, string | undefined> = {},
  teraz: Date = new Date(),
): Promise<Odpowiedz> {
  const doCzasu = q.do ? data(q.do, 'do') : teraz;
  const od = q.od ? data(q.od, 'od') : new Date(doCzasu.getTime() - DOBA);
  if (od.getTime() > doCzasu.getTime() || doCzasu.getTime() - od.getTime() > MAKS_PRZEDZIAL) {
    throw new HttpBlad(400, 'ZLY_PRZEDZIAL');
  }
  let zrodlo: Zrodlo | undefined;
  if (q.zrodlo) {
    if (!(ZRODLA as readonly string[]).includes(q.zrodlo)) throw new HttpBlad(400, 'ZLE_ZRODLO');
    zrodlo = q.zrodlo as Zrodlo;
  }
  if (q.typ !== undefined && q.typ.length > 100) throw new HttpBlad(400, 'ZLY_TYP');
  const lista = await historia(k.firma, od, doCzasu, {
    ...(zrodlo ? { zrodlo } : {}),
    ...(q.typ ? { typ: q.typ } : {}),
  });
  return { status: 200, body: { zdarzenia: lista } };
}

/** Identifier of an event: `evt_` and 24 lowercase hex digits. */
const ID_ZDARZENIA = /^evt_[0-9a-f]{24}$/;

/**
 * GET /zdarzenia/{id}: summary of one event of the caller's company.
 *
 * Call: `await zdarzenie(k, event.pathParameters?.id)`.
 * Expects: an `evt_…` id (the last segment of a task's `sourceKey`).
 * Output: 200 with the summary (no `dane`, `daneRef`, `podmiot.galaz`).
 * Throws: 404 `NIE_ZNALEZIONO` for a malformed id or no such event.
 */
export async function zdarzenie(k: Kontekst, id: string | undefined): Promise<Odpowiedz> {
  if (id === undefined || !ID_ZDARZENIA.test(id)) throw new HttpBlad(404, 'NIE_ZNALEZIONO');
  const z = await zdarzeniePoId(k.firma, id);
  if (!z) throw new HttpBlad(404, 'NIE_ZNALEZIONO');
  return { status: 200, body: odchudzZdarzenie(z) };
}
