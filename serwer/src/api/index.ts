import { komunikat } from '@cognifly/wspolne/odpowiedzi';
import { retiredRoutes, taskMode, type TaskMode } from '../cdc/mode.js';
import { kontekst, HttpBlad, type Odpowiedz, type ZdarzenieApi } from './kontekst.js';
import { podsumowanie, skrzynkaOsoby } from './skrzynka.js';
import { ocena, rozpocznij } from './dostarczenia.js';
import { ja } from './ja.js';
import { klientHeartwood, pliki, plikiZmien } from './pliki.js';
import { osoby, zglos } from './recenzje.js';
import { akceptuj, biore, doPoprawy, odrzuc, przekaz, stan, szczegoly, usun, watek } from './zadania.js';
import { zdarzenia, zdarzenie } from './zdarzenia.js';

const NAGLOWKI = { 'content-type': 'application/json' };
const odp = (o: Odpowiedz) => ({ statusCode: o.status, headers: NAGLOWKI, body: JSON.stringify(o.body) });

function tresc(e: ZdarzenieApi): string | null | undefined {
  return e.isBase64Encoded && e.body ? Buffer.from(e.body, 'base64').toString('utf8') : e.body;
}

/**
 * Stops a retired task route according to the company's mode.
 *
 * Call: `odmowaTrybu(await taskMode(firma), event.routeKey)`.
 * Expects: a mode and the key of a retired route.
 * Output: none in `stare`, and in `przerwa` for a read route.
 * Throws: 426 `WYMAGA_AKTUALIZACJI` in `cdc`; 503 `PRZERWA` for a
 * write (POST) route in `przerwa`; both with a Polish `komunikat`.
 */
function odmowaTrybu(tryb: TaskMode, routeKey: string): void {
  if (tryb === 'cdc') {
    throw new HttpBlad(426, 'WYMAGA_AKTUALIZACJI', { komunikat: komunikat({ kod: 'WYMAGA_AKTUALIZACJI' }) });
  }
  if (tryb === 'przerwa' && routeKey.startsWith('POST ')) {
    throw new HttpBlad(503, 'PRZERWA', { komunikat: komunikat({ kod: 'PRZERWA' }) });
  }
}

export async function handler(event: ZdarzenieApi) {
  try {
    const trasy: Record<string, (k: Awaited<ReturnType<typeof kontekst>>) => Promise<Odpowiedz>> = {
      'GET /zdarzenia': (k) => zdarzenia(k, event.queryStringParameters),
      'GET /zdarzenia/{id}': (k) => zdarzenie(k, event.pathParameters?.id),
      'GET /skrzynka': (k) => skrzynkaOsoby(k),
      'GET /zadania/{id}': (k) => szczegoly(k, event.pathParameters?.id),
      'GET /zadania/{id}/pliki': (k) => pliki(k, event.pathParameters?.id, klientHeartwood(k.firma)),
      'POST /zadania/{id}/pliki': (k) => plikiZmien(k, event.pathParameters?.id, tresc(event), klientHeartwood(k.firma)),
      'POST /zadania/{id}/biore': (k) => biore(k, event.pathParameters?.id),
      'POST /zadania/{id}/stan': (k) => stan(k, event.pathParameters?.id, tresc(event)),
      'POST /zadania/{id}/przekaz': (k) => przekaz(k, event.pathParameters?.id, tresc(event)),
      'POST /zadania/{id}/odrzuc': (k) => odrzuc(k, event.pathParameters?.id, tresc(event)),
      'POST /zadania/{id}/usun': (k) => usun(k, event.pathParameters?.id),
      'POST /zadania/{id}/akceptuj': (k) => akceptuj(k, event.pathParameters?.id),
      'POST /zadania/{id}/do-poprawy': (k) => doPoprawy(k, event.pathParameters?.id, tresc(event)),
      'POST /zadania/{id}/watek': (k) => watek(k, event.pathParameters?.id, tresc(event)),
      'GET /podsumowanie': (k) => podsumowanie(k),
      'POST /dostarczenia': (k) => rozpocznij(k, tresc(event)),
      'GET /osoby': (k) => osoby(k),
      'POST /recenzje': (k) => zglos(k, tresc(event)),
      'GET /dostarczenia/ocena': (k) => ocena(k, event.queryStringParameters),
    };
    if (event.routeKey === 'GET /ja') return odp(await ja(event)); // bez kontekstu firmy
    const trasa = Object.hasOwn(trasy, event.routeKey) ? trasy[event.routeKey] : undefined;
    if (!trasa) return odp({ status: 404, body: { kod: 'NIE_ZNALEZIONO' } });
    const k = await kontekst(event);
    if (retiredRoutes.includes(event.routeKey)) odmowaTrybu(await taskMode(k.firma), event.routeKey);
    return odp(await trasa(k));
  } catch (e) {
    if (e instanceof HttpBlad) return odp({ status: e.status, body: { kod: e.kod, ...e.dodatkowe } });
    console.error('Błąd API', e); // szczegóły tylko w logu, nigdy w odpowiedzi
    return odp({ status: 500, body: { kod: 'BLAD' } });
  }
}
