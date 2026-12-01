import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { modeParameterName, retiredRoutes, taskMode } from '../../src/cdc/mode.js';

const ssm = mockClient(SSMClient);
const name = (firma: string) => `/cognifly/dev/zadania-w-cdc/${firma}`;

/** Makes the fake parameter of a company hold `value`. */
function setParam(firma: string, value: string): void {
  ssm.on(GetParameterCommand, { Name: name(firma) }).resolves({ Parameter: { Value: value } });
}

beforeEach(() => {
  ssm.reset();
  process.env.COGNIFLY_ETAP = 'dev';
});

describe('taskMode', () => {
  test('missing_parameter_means_stare', async () => {
    ssm.on(GetParameterCommand, { Name: name('brak') }).rejects(Object.assign(new Error('x'), { name: 'ParameterNotFound' }));
    expect(await taskMode('brak')).toBe('stare');
  });

  test('reads the value of the company parameter, per company', async () => {
    setParam('pilot', 'cdc');
    setParam('inna', 'przerwa');
    expect(await taskMode('pilot')).toBe('cdc');
    expect(await taskMode('inna')).toBe('przerwa');
    expect(await taskMode('trzecia')).toBe('stare');
  });

  test('caches_for_30_seconds', async () => {
    setParam('cache', 'przerwa');
    const t0 = 1_000_000;
    expect(await taskMode('cache', t0)).toBe('przerwa');
    setParam('cache', 'cdc');
    expect(await taskMode('cache', t0 + 30_000)).toBe('przerwa'); // exactly 30 s: still fresh
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(1);
    expect(await taskMode('cache', t0 + 30_001)).toBe('cdc'); // older than 30 s: read again
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(2);
  });

  test('the cache does not mix companies', async () => {
    setParam('a', 'cdc');
    expect(await taskMode('a', 5)).toBe('cdc');
    expect(await taskMode('b', 5)).toBe('stare');
  });

  test.each(['CDC', 'cdc ', '', 'nowe', 'true'])('invalid_value_means_stare (%j)', async (v) => {
    setParam('zla', v);
    expect(await taskMode('zla')).toBe('stare');
  });

  test('a company id that is not a safe parameter segment means stare without asking SSM', async () => {
    expect(await taskMode('../zla/x')).toBe('stare');
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(0);
  });

  test('without COGNIFLY_ETAP there is no flag to read: stare, no SSM call', async () => {
    delete process.env.COGNIFLY_ETAP;
    expect(await taskMode('bez-etapu')).toBe('stare');
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(0);
  });

  test('an SSM failure keeps the last known value, and fails loudly when there is none', async () => {
    setParam('awaria', 'cdc');
    expect(await taskMode('awaria', 0)).toBe('cdc');
    ssm.on(GetParameterCommand, { Name: name('awaria') }).rejects(Object.assign(new Error('x'), { name: 'ThrottlingException' }));
    expect(await taskMode('awaria', 60_000)).toBe('cdc');
    ssm.on(GetParameterCommand, { Name: name('nowa') }).rejects(Object.assign(new Error('x'), { name: 'AccessDeniedException' }));
    await expect(taskMode('nowa')).rejects.toThrow();
  });
});

describe('taskMode back-off after an SSM failure', () => {
  afterEach(() => { vi.useRealTimers(); });

  test('a stale value is kept but SSM is asked again only after 5 s, then the new value wins', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    setParam('wolno', 'przerwa');
    expect(await taskMode('wolno')).toBe('przerwa');
    ssm.on(GetParameterCommand, { Name: name('wolno') }).rejects(Object.assign(new Error('x'), { name: 'ThrottlingException' }));
    vi.advanceTimersByTime(31_000);
    expect(await taskMode('wolno')).toBe('przerwa'); // stale, SSM failed (call 2)
    vi.advanceTimersByTime(4_000);
    expect(await taskMode('wolno')).toBe('przerwa'); // within the back-off: no SSM call
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(2);
    setParam('wolno', 'cdc');
    vi.advanceTimersByTime(1_001);
    expect(await taskMode('wolno')).toBe('cdc'); // back-off over: read again
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(3);
  });
});

describe('retiredRoutes', () => {
  test('lists exactly the routes of spec 3.2', () => {
    expect([...retiredRoutes].sort()).toEqual([
      'GET /podsumowanie', 'GET /skrzynka', 'GET /zadania/{id}',
      'POST /zadania/{id}/akceptuj', 'POST /zadania/{id}/biore', 'POST /zadania/{id}/do-poprawy',
      'POST /zadania/{id}/odrzuc', 'POST /zadania/{id}/przekaz', 'POST /zadania/{id}/stan',
      'POST /zadania/{id}/usun', 'POST /zadania/{id}/watek',
    ]);
  });
});

describe('modeParameterName', () => {
  test('builds_the_per_company_parameter_and_refuses_unsafe_input', () => {
    expect(modeParameterName('test', 'pilot')).toBe('/cognifly/test/zadania-w-cdc/pilot');
    expect(modeParameterName('', 'pilot')).toBeNull();
    expect(modeParameterName('test', '../x')).toBeNull();
  });
});
