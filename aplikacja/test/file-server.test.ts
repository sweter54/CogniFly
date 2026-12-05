import { describe, expect, it } from 'vitest';
import { fileServerFor } from '../src/logic/file-server.js';

const OK = { url: 'https://abc123.execute-api.eu-central-1.amazonaws.com', wsUrl: 'wss://def456.execute-api.eu-central-1.amazonaws.com/prod' };

describe('fileServerFor', () => {
  it('accepts_an_address_on_the_api_gateway_of_the_build_region', () => {
    expect(fileServerFor(OK, 'eu-central-1')).toEqual(OK);
  });

  it('url_and_wsUrl_may_live_on_different_gateways', () => {
    expect(fileServerFor({ ...OK, wsUrl: 'wss://zzz9.execute-api.eu-central-1.amazonaws.com' }, 'eu-central-1')).not.toBeNull();
  });

  it('no_address_means_files_are_off', () => {
    expect(fileServerFor(undefined, 'eu-central-1')).toBeNull();
  });

  it.each([
    ['other host', { ...OK, url: 'https://evil.example.com' }],
    ['look-alike suffix', { ...OK, url: 'https://abc.execute-api.eu-central-1.amazonaws.com.evil.io' }],
    ['look-alike prefix', { ...OK, url: 'https://evil.com/.execute-api.eu-central-1.amazonaws.com' }],
    ['other region', { ...OK, url: 'https://abc.execute-api.us-east-1.amazonaws.com' }],
    ['http', { ...OK, url: 'http://abc.execute-api.eu-central-1.amazonaws.com' }],
    ['ws without tls', { ...OK, wsUrl: 'ws://def.execute-api.eu-central-1.amazonaws.com/prod' }],
    ['credentials', { ...OK, url: 'https://u:p@abc.execute-api.eu-central-1.amazonaws.com' }],
    ['query', { ...OK, wsUrl: 'wss://def.execute-api.eu-central-1.amazonaws.com/prod?x=1' }],
    ['port', { ...OK, url: 'https://abc.execute-api.eu-central-1.amazonaws.com:8443' }],
    ['not a string', { url: 5, wsUrl: OK.wsUrl }],
    ['bare api host', { ...OK, url: 'https://execute-api.eu-central-1.amazonaws.com' }],
  ])('refuses_%s', (_n, value) => {
    expect(fileServerFor(value as never, 'eu-central-1')).toBeNull();
  });

  it('trailing_slashes_are_stripped_from_the_rest_address', () => {
    expect(fileServerFor({ ...OK, url: `${OK.url}/` }, 'eu-central-1')).toEqual(OK);
  });
});
