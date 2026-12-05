import type { MeResponse } from '@cognifly/wspolne/api';
import { taskMode, type TaskMode } from '../cdc/mode.js';
import { fileServer } from '../heartwood/adres.js';
import { firmyZTokenu, type Odpowiedz, type ZdarzenieApi } from './kontekst.js';

/**
 * Mode of one company for `GET /ja`, never failing.
 *
 * Call: `await trybFirmy('pilot')`.
 * Expects: a company id.
 * Output: the task mode; `stare` when the flag cannot be read (the
 * reason goes to the log, without values), so one company's SSM
 * failure does not take down the first call every client makes.
 */
async function trybFirmy(firma: string): Promise<TaskMode> {
  try {
    return await taskMode(firma);
  } catch (e) {
    console.error('Tryb zadań nieczytelny, przyjęto stare', firma, e instanceof Error ? e.name : 'blad');
    return 'stare';
  }
}

/**
 * GET /ja: kim jest zalogowana osoba — lista firm z jej identyfikatorem
 * i trybem zadań w każdej (oraz adresem serwera plików firmy, gdy jest
 * ustawiony), `sub` osoby i adres CDC (`CDC_URL`, '' gdy
 * nieustawiony). Nie wymaga nagłówka firmy (służy właśnie do jej wyboru).
 */
export async function ja(event: ZdarzenieApi): Promise<Odpowiedz> {
  const { sub, firmy } = await firmyZTokenu(event);
  const nazwy = Object.keys(firmy).sort((a, b) => a.localeCompare(b));
  const [tryby, serwery] = await Promise.all([Promise.all(nazwy.map(trybFirmy)), Promise.all(nazwy.map((f) => fileServer(f)))]);
  const body: MeResponse = {
    sub,
    cdcUrl: process.env.CDC_URL ?? '',
    firmy: nazwy.map((firma, i) => ({
      firma, osoba: firmy[firma]!, tryb: tryby[i]!, ...(serwery[i] ? { heartwood: serwery[i] } : {}),
    })),
  };
  return { status: 200, body };
}
