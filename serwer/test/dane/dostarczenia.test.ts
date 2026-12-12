import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BatchWriteCommand } from '@aws-sdk/lib-dynamodb';
import { klient, nazwaTabeli } from '../../src/dane/tabela.js';
import { companiesWithWatches, saveWatch, updateWatch, watchOf, type Watch } from '../../src/dane/dostarczenia.js';
import { ustawTabeleTestowa } from './pomocnik.js';

const tabela = ustawTabeleTestowa('cognifly-test-dane-dostarczenia');
beforeAll(() => tabela.utworz());
afterAll(() => tabela.usun());

const watch = (over: Partial<Watch> = {}): Watch => ({
  firma: 'f1', repo: 'o/r', pr: 1, reviewTaskId: 'zad_000000000001', reviewer: 'michal',
  acceptedSha: 'a'.repeat(40), acceptedAt: '2026-01-01T00:00:00.000Z', status: 'waiting', reasons: [], ...over,
});
const patch = { status: 'ready' as const, reasons: [], checkedAt: '2026-01-02T00:00:00.000Z' };

describe('updateWatch', () => {
  test('updates the watch the assessment was made for', async () => {
    await saveWatch(watch({ pr: 1 }));
    await updateWatch('f1', 'o/r', 1, patch, 'a'.repeat(40));
    expect((await watchOf('f1', 'o/r', 1))?.status).toBe('ready');
  });
  test('a late assessment of an older acceptance does not overwrite the restarted watch', async () => {
    await saveWatch(watch({ pr: 2, acceptedSha: 'b'.repeat(40) })); // restarted by a new acceptance
    await expect(updateWatch('f1', 'o/r', 2, patch, 'a'.repeat(40))).resolves.toBeUndefined();
    expect(await watchOf('f1', 'o/r', 2)).toMatchObject({ status: 'waiting', acceptedSha: 'b'.repeat(40) });
  });
});

describe('companiesWithWatches', () => {
  test('reads every page of the registry', async () => {
    const long = 'c'.repeat(900); // ~1.2 MB of keys exceeds one 1 MB Query page
    const ids = Array.from({ length: 1400 }, (_, i) => `${i.toString().padStart(5, '0')}${long}`);
    for (let i = 0; i < ids.length; i += 25) {
      await klient().send(new BatchWriteCommand({
        RequestItems: { [nazwaTabeli()]: ids.slice(i, i + 25).map((sk) => ({ PutRequest: { Item: { pk: 'REJESTR#DOSTARCZENIA', sk } } })) },
      }));
    }
    const all = await companiesWithWatches();
    expect(all).toHaveLength(ids.length + 1); // + f1 from the tests above
    expect(all).toContain(ids[ids.length - 1]);
  });
});
