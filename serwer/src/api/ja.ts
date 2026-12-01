import type { MeResponse } from '@cognifly/wspolne/api';
import { taskMode } from '../cdc/mode.js';
import { firmyZTokenu, type Odpowiedz, type ZdarzenieApi } from './kontekst.js';

/**
 * GET /ja: kim jest zalogowana osoba — lista firm z jej identyfikatorem
 * i trybem zadań w każdej, `sub` osoby i adres CDC (`CDC_URL`, '' gdy
 * nieustawiony). Nie wymaga nagłówka firmy (służy właśnie do jej wyboru).
 */
export async function ja(event: ZdarzenieApi): Promise<Odpowiedz> {
  const { sub, firmy } = await firmyZTokenu(event);
  const nazwy = Object.keys(firmy).sort((a, b) => a.localeCompare(b));
  const tryby = await Promise.all(nazwy.map((firma) => taskMode(firma)));
  const body: MeResponse = {
    sub,
    cdcUrl: process.env.CDC_URL ?? '',
    firmy: nazwy.map((firma, i) => ({ firma, osoba: firmy[firma]!, tryb: tryby[i]! })),
  };
  return { status: 200, body };
}
