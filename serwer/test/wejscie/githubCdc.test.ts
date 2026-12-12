import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { ustawTabeleTestowa } from '../dane/pomocnik.js';

vi.mock('../../src/cdc/mode.js', () => ({ taskMode: async () => 'cdc' }));
const { handler, wyczyscCache } = await import('../../src/wejscie/github.js');
const { nieopublikowane } = await import('../../src/dane/historia.js');

const tabela = ustawTabeleTestowa('cognifly-test-github-cdc');
beforeAll(() => tabela.utworz());
afterAll(() => tabela.usun());

const eb = mockClient(EventBridgeClient);
const sm = mockClient(SecretsManagerClient);
const body = readFileSync(new URL('../fixtures/github/push.json', import.meta.url), 'utf8');
const podpisz = (s: string) => 'sha256=' + createHmac('sha256', s).update(body).digest('hex');
const zadanie = (delivery: string, sekret = 'tajny') => ({
  pathParameters: { firma: 'fcdc' },
  headers: { 'x-github-event': 'push', 'x-github-delivery': delivery, 'x-hub-signature-256': podpisz(sekret) },
  body, isBase64Encoded: false,
}) as never;

beforeEach(() => {
  eb.reset(); sm.reset(); wyczyscCache();
  process.env.PLATFORMA_SZYNA = 'szyna-platformy';
  sm.on(GetSecretValueCommand).resolves({ SecretString: 'tajny' });
});

describe('webhook w trybie cdc', () => {
  test('redelivery after a failed publish publishes the event again (DUPLIKAT, opublikowano=false)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    eb.on(PutEventsCommand).resolves({ FailedEntryCount: 1, Entries: [{ ErrorCode: 'x' }] });
    expect((await handler(zadanie('d-retry'))).statusCode).toBe(500);
    expect(await nieopublikowane('fcdc', new Date('2020-01-01'))).toHaveLength(1);

    eb.reset(); eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: '1' }] });
    expect((await handler(zadanie('d-retry'))).statusCode).toBe(202);
    expect(eb.commandCalls(PutEventsCommand)).toHaveLength(1);
    expect(await nieopublikowane('fcdc', new Date('2020-01-01'))).toHaveLength(0);

    // a third delivery of an already published event publishes nothing
    expect((await handler(zadanie('d-retry'))).statusCode).toBe(202);
    expect(eb.commandCalls(PutEventsCommand)).toHaveLength(1);
  });
});

describe('sekret webhooka w pamięci podręcznej', () => {
  test('after a rotation the stale cached secret is dropped and the signature is checked again', async () => {
    eb.on(PutEventsCommand).resolves({ FailedEntryCount: 0, Entries: [{ EventId: '1' }] });
    expect((await handler(zadanie('d-rot-1'))).statusCode).toBe(202); // caches 'tajny'
    sm.reset(); sm.on(GetSecretValueCommand).resolves({ SecretString: 'nowy' });
    expect((await handler(zadanie('d-rot-2', 'nowy'))).statusCode).toBe(202);
    // a really wrong signature is still refused
    expect((await handler(zadanie('d-rot-3', 'zly'))).statusCode).toBe(401);
  });
});
