import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Zdarzenie, Zrodlo } from '@cognifly/wspolne';
import { klient, nazwaTabeli, transakcja } from './tabela.js';

const pkHist = (firma: string) => `FIRMA#${firma}#HIST`;
const pkEvt = (firma: string) => `FIRMA#${firma}#EVT`;
const skHist = (z: Zdarzenie) => `${new Date(z.czas).toISOString()}#${z.id}`;

/**
 * Idempotentny zapis: znacznik EVT (attribute_not_exists) + wpis historii w jednej transakcji.
 * `opublikowano` (tylko tryby `przerwa` i `cdc`): czy zdarzenie poszło na szynę Platformy;
 * bez niego wpis nie ma tego pola (tryb `stare`).
 */
export async function zapiszZdarzenie(z: Zdarzenie, dniRetencji = 90, opublikowano?: boolean): Promise<'NOWE' | 'DUPLIKAT'> {
  const wygasa = Math.floor(Date.now() / 1000) + dniRetencji * 86400;
  const T = nazwaTabeli();
  const wynik = await transakcja([
    {
      Put: {
        TableName: T,
        Item: { pk: pkEvt(z.firma), sk: z.id, wygasa, czas: new Date(z.czas).toISOString() },
        ConditionExpression: 'attribute_not_exists(sk)',
      },
    },
    {
      // sk z znormalizowanego ISO (zawsze z ms), by kolejność leksykalna zgadzała się z granicami z toISOString()
      Put: {
        TableName: T,
        Item: {
          pk: pkHist(z.firma), sk: skHist(z), zrodlo: z.zrodlo, typ: z.typ, zdarzenie: z, wygasa,
          ...(opublikowano === undefined ? {} : { opublikowano }),
        },
      },
    },
  ]);
  return wynik === 'OK' ? 'NOWE' : 'DUPLIKAT';
}

/**
 * Marks a history entry as published on the Platforma bus.
 *
 * Call: `await oznaczOpublikowane(zdarzenie)` after a successful publish.
 * Expects: an event already written by `zapiszZdarzenie`.
 * Output: the entry has `opublikowano: true`; a missing entry is not
 * created (the condition fails and the error is thrown).
 */
export async function oznaczOpublikowane(z: Zdarzenie): Promise<void> {
  await klient().send(new UpdateCommand({
    TableName: nazwaTabeli(),
    Key: { pk: pkHist(z.firma), sk: skHist(z) },
    UpdateExpression: 'SET opublikowano = :t',
    ConditionExpression: 'attribute_exists(sk)',
    ExpressionAttributeValues: { ':t': true },
  }));
}

/**
 * The stored copy of an event whose history entry still waits for publishing.
 *
 * Call: `await czekajacaPublikacja(zdarzenie)` for a duplicate delivery.
 * Expects: an event id already written by `zapiszZdarzenie` (a redelivery
 * has a new `czas`, so the entry is found through the `EVT` marker).
 * Output: the stored event (with its original `czas`) when the entry has
 * an explicit `opublikowano: false`; null when it is published, has no
 * such field, or the marker (older ones lack `czas`) or entry is missing.
 */
export async function czekajacaPublikacja(z: Zdarzenie): Promise<Zdarzenie | null> {
  const T = nazwaTabeli();
  const marker = await klient().send(new GetCommand({ TableName: T, Key: { pk: pkEvt(z.firma), sk: z.id }, ConsistentRead: true }));
  if (typeof marker.Item?.czas !== 'string') return null;
  const wpis = await klient().send(new GetCommand({
    TableName: T, Key: { pk: pkHist(z.firma), sk: `${marker.Item.czas}#${z.id}` }, ConsistentRead: true,
  }));
  return wpis.Item?.opublikowano === false ? (wpis.Item.zdarzenie as Zdarzenie) : null;
}

/**
 * History entries a replay has to publish.
 *
 * Call: `await nieopublikowane('pilot', new Date('2026-12-01T10:00:00Z'))`.
 * Expects: a company id and the earliest event time.
 * Output: events at or after `od` whose entry has an explicit
 * `opublikowano: false`, oldest first; entries without the field (mode
 * `stare`) and published ones are left out. Reads all pages.
 */
export async function nieopublikowane(firma: string, od: Date): Promise<Zdarzenie[]> {
  const wynik: Zdarzenie[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await klient().send(new QueryCommand({
      TableName: nazwaTabeli(),
      KeyConditionExpression: 'pk = :pk AND sk >= :od',
      FilterExpression: 'opublikowano = :nie',
      ExpressionAttributeValues: { ':pk': pkHist(firma), ':od': od.toISOString(), ':nie': false },
      ScanIndexForward: true, ExclusiveStartKey: start,
    }));
    for (const it of r.Items ?? []) wynik.push(it.zdarzenie as Zdarzenie);
    start = r.LastEvaluatedKey;
  } while (start);
  return wynik;
}

/** Zdarzenia firmy w [od, doCzasu], malejąco po czasie, maks. 200. */
export async function historia(
  firma: string,
  od: Date,
  doCzasu: Date,
  filtr?: { zrodlo?: Zrodlo; typ?: string },
): Promise<Zdarzenie[]> {
  const wartosci: Record<string, unknown> = {
    ':pk': pkHist(firma),
    ':od': od.toISOString(),
    ':do': `${doCzasu.toISOString()}~`, // '~' > znaki id: obejmuje wszystkie wpisy z czasem == doCzasu
  };
  const warunki: string[] = [];
  const nazwy: Record<string, string> = {};
  if (filtr?.zrodlo) { warunki.push('#zr = :zr'); nazwy['#zr'] = 'zrodlo'; wartosci[':zr'] = filtr.zrodlo; }
  if (filtr?.typ) { warunki.push('#ty = :ty'); nazwy['#ty'] = 'typ'; wartosci[':ty'] = filtr.typ; }

  const wynik: Zdarzenie[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await klient().send(
      new QueryCommand({
        TableName: nazwaTabeli(),
        KeyConditionExpression: 'pk = :pk AND sk BETWEEN :od AND :do',
        ...(warunki.length ? { FilterExpression: warunki.join(' AND '), ExpressionAttributeNames: nazwy } : {}),
        ExpressionAttributeValues: wartosci,
        ScanIndexForward: false,
        ExclusiveStartKey: start,
      }),
    );
    for (const it of r.Items ?? []) {
      wynik.push(it.zdarzenie as Zdarzenie);
      if (wynik.length >= 200) return wynik;
    }
    start = r.LastEvaluatedKey;
  } while (start);
  return wynik;
}

/** Okno szukania zdarzenia zadania: zdarzenie zapisane jest tuż przed utworzeniem zadania. */
const PRZED_ZADANIEM_MS = 15 * 60_000;
const PO_ZADANIU_MS = 60_000;

/**
 * Zdarzenie, z którego powstało zadanie (marker EVT nie przechowuje czasu, więc szukamy w historii
 * w oknie [utworzono − 15 min, utworzono + 1 min] po id). null, gdy wygasło (TTL) lub go nie ma.
 */
export async function zdarzenieZadania(firma: string, zdarzenieId: string, utworzono: string): Promise<Zdarzenie | null> {
  const t = new Date(utworzono).getTime();
  if (Number.isNaN(t)) return null;
  let start: Record<string, unknown> | undefined;
  do {
    const r = await klient().send(
      new QueryCommand({
        TableName: nazwaTabeli(),
        KeyConditionExpression: 'pk = :pk AND sk BETWEEN :od AND :do',
        FilterExpression: '#z.#id = :id',
        ExpressionAttributeNames: { '#z': 'zdarzenie', '#id': 'id' },
        ExpressionAttributeValues: {
          ':pk': pkHist(firma),
          ':od': new Date(t - PRZED_ZADANIEM_MS).toISOString(),
          ':do': `${new Date(t + PO_ZADANIU_MS).toISOString()}~`,
          ':id': zdarzenieId,
        },
        ExclusiveStartKey: start,
      }),
    );
    const it = r.Items?.[0];
    if (it) return it.zdarzenie as Zdarzenie;
    start = r.LastEvaluatedKey;
  } while (start);
  return null;
}

/**
 * One event of a company by its id, wherever it lies in the history.
 *
 * Call: `await zdarzeniePoId('pilot', 'evt_…')`.
 * Expects: a company id and an event id. The history key starts with
 * the event time, which a caller holding only the id does not know, so
 * the company's history (retention 90 days) is read with a filter.
 * Output: the event, or null when it is not there (or has expired).
 */
export async function zdarzeniePoId(firma: string, id: string): Promise<Zdarzenie | null> {
  let start: Record<string, unknown> | undefined;
  do {
    const r = await klient().send(
      new QueryCommand({
        TableName: nazwaTabeli(),
        KeyConditionExpression: 'pk = :pk',
        FilterExpression: '#z.#id = :id',
        ExpressionAttributeNames: { '#z': 'zdarzenie', '#id': 'id' },
        ExpressionAttributeValues: { ':pk': pkHist(firma), ':id': id },
        ExclusiveStartKey: start,
      }),
    );
    const it = r.Items?.[0];
    if (it) return it.zdarzenie as Zdarzenie;
    start = r.LastEvaluatedKey;
  } while (start);
  return null;
}
