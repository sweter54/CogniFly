import { describe, expect, it } from 'vitest';
import { fileRows, fileServerFor } from '../src/logic/file-server.js';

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
    ['backslash that another parser reads as user info', { ...OK, url: 'https://abc.execute-api.eu-central-1.amazonaws.com\\@evil.com/' }],
    ['at sign in the path', { ...OK, wsUrl: 'wss://def.execute-api.eu-central-1.amazonaws.com/@evil.com' }],
    ['percent escape', { ...OK, url: 'https://abc.execute-api.eu-central-1.amazonaws.com/%2f%2fevil.com' }],
    ['bare api host', { ...OK, url: 'https://execute-api.eu-central-1.amazonaws.com' }],
  ])('refuses_%s', (_n, value) => {
    expect(fileServerFor(value as never, 'eu-central-1')).toBeNull();
  });

  it('trailing_slashes_are_stripped_from_the_rest_address', () => {
    expect(fileServerFor({ ...OK, url: `${OK.url}/` }, 'eu-central-1')).toEqual(OK);
  });
});

describe('fileRows', () => {
  const m = (firma: string, heartwood?: unknown) => ({ firma, osoba: 'x', tryb: 'cdc' as const, ...(heartwood ? { heartwood: heartwood as never } : {}) });

  it('lists_every_company_with_its_server_host_and_its_own_local_folder_sorted_by_name', () => {
    expect(fileRows([m('zeta', OK), m('alfa')], 'eu-central-1', '/Users/m/Praca', {})).toEqual([
      { firma: 'alfa', server: null, folder: '/Users/m/Praca/Pliki/alfa', custom: false },
      { firma: 'zeta', server: 'abc123.execute-api.eu-central-1.amazonaws.com', folder: '/Users/m/Praca/Pliki/zeta', custom: false },
    ]);
  });

  it('an_untrusted_address_shows_no_server', () => {
    expect(fileRows([m('a', { ...OK, url: 'https://evil.example.com' })], 'eu-central-1', '/w', {})[0]!.server).toBeNull();
  });

  it('without_a_work_folder_there_is_no_folder', () => {
    expect(fileRows([m('a', OK)], 'eu-central-1', '', {})[0]!.folder).toBeNull();
  });

  it('a_company_with_a_folder_of_its_own_shows_it_and_says_so', () => {
    const rows = fileRows([m('a', OK), m('b', OK)], 'eu-central-1', '/w', { b: '/Volumes/Dane/b' });
    expect(rows.map((r) => [r.firma, r.folder, r.custom])).toEqual([['a', '/w/Pliki/a', false], ['b', '/Volumes/Dane/b', true]]);
  });
});
