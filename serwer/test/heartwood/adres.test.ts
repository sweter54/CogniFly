import { beforeEach, describe, expect, test, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { fileServerParameterName, fileServer } from '../../src/heartwood/adres.js';

const ssm = mockClient(SSMClient);
const name = (firma: string) => `/cognifly/dev/heartwood/${firma}`;
const VALID = { url: 'https://a.execute-api.eu-central-1.amazonaws.com', wsUrl: 'wss://b.execute-api.eu-central-1.amazonaws.com/prod' };

/** Makes the fake parameter of a company hold `value`. */
function setParam(firma: string, value: string): void {
  ssm.on(GetParameterCommand, { Name: name(firma) }).resolves({ Parameter: { Value: value } });
}

beforeEach(() => {
  ssm.reset();
  process.env.COGNIFLY_ETAP = 'dev';
  vi.restoreAllMocks();
});

describe('fileServer', () => {
  test('reads_the_address_of_the_company_and_keeps_only_url_and_wsUrl', async () => {
    setParam('a1', JSON.stringify({ ...VALID, tajne: 'x' }));
    expect(await fileServer('a1')).toEqual(VALID);
  });

  test('a_missing_parameter_means_no_address_and_no_log', async () => {
    ssm.on(GetParameterCommand, { Name: name('brak') }).rejects(Object.assign(new Error('x'), { name: 'ParameterNotFound' }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await fileServer('brak')).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
  });

  test.each([
    ['bad json', '{nie json'],
    ['not an object', '"https://x"'],
    ['url without https', JSON.stringify({ ...VALID, url: 'http://a.test' })],
    ['wsUrl without wss', JSON.stringify({ ...VALID, wsUrl: 'https://b.test' })],
    ['missing wsUrl', JSON.stringify({ url: VALID.url })],
    ['empty url', JSON.stringify({ ...VALID, url: '' })],
  ])('a_malformed_value_means_no_address_and_a_log_without_the_value (%s)', async (n, value) => {
    const zla = `zla-${n.replaceAll(' ', '-')}`; // the cache is per company: one company per case
    setParam(zla, value);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await fileServer(zla)).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('a.test');
    expect(JSON.stringify(log.mock.calls)).toContain(zla);
  });

  test('caches_for_30_seconds_per_company', async () => {
    setParam('c', JSON.stringify(VALID));
    const t0 = 1_000_000;
    expect(await fileServer('c', t0)).toEqual(VALID);
    ssm.on(GetParameterCommand, { Name: name('c') }).rejects(Object.assign(new Error('x'), { name: 'ParameterNotFound' }));
    expect(await fileServer('c', t0 + 30_000)).toEqual(VALID);
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(1);
    expect(await fileServer('c', t0 + 30_001)).toBeUndefined();
    expect(await fileServer('inna', t0)).toBeUndefined();
  });

  test('an_ssm_failure_keeps_the_known_value_or_gives_none_and_never_throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    ssm.on(GetParameterCommand, { Name: name('f1') }).rejects(new Error('SSM niedostępne'));
    expect(await fileServer('f1', 10)).toBeUndefined();
    setParam('f2', JSON.stringify(VALID));
    expect(await fileServer('f2', 10)).toEqual(VALID);
    ssm.on(GetParameterCommand, { Name: name('f2') }).rejects(new Error('SSM niedostępne'));
    expect(await fileServer('f2', 10 + 30_001)).toEqual(VALID);
    expect(log).toHaveBeenCalled();
  });

  test('an_unsafe_company_id_or_no_stage_means_none_without_asking_ssm', async () => {
    expect(await fileServer('../zla')).toBeUndefined();
    delete process.env.COGNIFLY_ETAP;
    expect(await fileServer('pilot')).toBeUndefined();
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(0);
  });
});

describe('fileServerParameterName', () => {
  test('builds_the_parameter_path_next_to_the_mode_flag', () => {
    expect(fileServerParameterName('test', 'pilot')).toBe('/cognifly/test/heartwood/pilot');
    expect(fileServerParameterName('', 'pilot')).toBeNull();
    expect(fileServerParameterName('test', 'a/b')).toBeNull();
  });
});
