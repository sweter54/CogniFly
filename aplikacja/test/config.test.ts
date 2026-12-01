import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig, saveChoices, validateConfig } from '../src/logic/config.js';
import { memoryStore } from '../src/logic/storage.js';

describe('config', () => {
  it('defaults to the pilot stack', () => {
    expect(loadConfig(memoryStore())).toEqual({
      apiUrl: 'https://td5k44easl.execute-api.eu-central-1.amazonaws.com',
      clientId: '130crcifqe1l4uggfap3p7kiml',
      region: 'eu-central-1',
      company: 'pilot',
      workFolder: '',
      heartwoodUrl: 'https://eohqtq0t3j.execute-api.eu-central-1.amazonaws.com',
      heartwoodWsUrl: 'wss://s0ulscfugh.execute-api.eu-central-1.amazonaws.com/prod',
      identityUrl: 'https://wrnzaptvv6.execute-api.eu-central-1.amazonaws.com',
      cdcHost: 'a2hjmzbju3.execute-api.eu-central-1.amazonaws.com',
    });
  });

  it('cdc host: empty or a plain host (lowercased); a URL or credentials are refused', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, cdcHost: ' CDC.Example.TEST ' })).toEqual({ ok: true, config: { ...DEFAULT_CONFIG, cdcHost: 'cdc.example.test' } });
    expect(validateConfig({ ...DEFAULT_CONFIG, cdcHost: 'cdc.example.test:8443' }).ok).toBe(true);
    for (const bad of ['https://cdc.example.test', 'u:p@cdc.example.test', 'cdc.example.test/x', 'localhost']) {
      expect(validateConfig({ ...DEFAULT_CONFIG, cdcHost: bad })).toEqual({ ok: false, field: 'cdcHost' });
    }
  });

  it('a built-in connection can be passed in (other builds, tests)', () => {
    const builtIn = { ...DEFAULT_CONFIG, cdcHost: 'cdc.example.test' };
    expect(loadConfig(memoryStore(), builtIn).cdcHost).toBe('cdc.example.test');
    const store = memoryStore();
    expect(saveChoices(store, { company: 'acme', workFolder: '' }, builtIn)).toMatchObject({ ok: true, config: { cdcHost: 'cdc.example.test', company: 'acme' } });
  });

  it('default_client_is_platforma_cognifly', () => {
    expect(DEFAULT_CONFIG.clientId).toBe('130crcifqe1l4uggfap3p7kiml');
  });

  it('accepts an absolute work folder and strips its trailing slash', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, workFolder: ' /Users/m/repo/ ' })).toEqual({ ok: true, config: { ...DEFAULT_CONFIG, workFolder: '/Users/m/repo' } });
  });

  it('accepts empty Heartwood addresses (files disabled) and wss for the socket', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, heartwoodUrl: '', heartwoodWsUrl: '' }).ok).toBe(true);
    const r = validateConfig({ ...DEFAULT_CONFIG, heartwoodUrl: 'https://hw.example.com/', heartwoodWsUrl: 'wss://ws.example.com' });
    expect(r).toEqual({ ok: true, config: { ...DEFAULT_CONFIG, heartwoodUrl: 'https://hw.example.com', heartwoodWsUrl: 'wss://ws.example.com' } });
  });

  it('accepts an empty Identity address and strips its trailing slash', () => {
    expect(validateConfig({ ...DEFAULT_CONFIG, identityUrl: '' }).ok).toBe(true);
    const r = validateConfig({ ...DEFAULT_CONFIG, identityUrl: 'https://id.example.com/' });
    expect(r).toEqual({ ok: true, config: { ...DEFAULT_CONFIG, identityUrl: 'https://id.example.com' } });
  });

  it('trims values and strips trailing slashes', () => {
    const r = validateConfig({ ...DEFAULT_CONFIG, apiUrl: ' https://a.example.com/// ', company: ' pilot ' });
    expect(r).toEqual({ ok: true, config: { ...DEFAULT_CONFIG, apiUrl: 'https://a.example.com' } });
  });

  it.each([
    ['apiUrl', 'http://insecure.example.com'],
    ['apiUrl', 'https://user:pw@a.example.com'],
    ['apiUrl', 'https://a.example.com/?q=1'],
    ['heartwoodUrl', 'http://hw.example.com'],
    ['identityUrl', 'http://id.example.com'],
    ['heartwoodWsUrl', 'ws://hw.example.com'],
    ['clientId', 'abc-def'],
    ['region', 'Frankfurt'],
    ['company', 'Pilot!'],
    ['workFolder', 'repo/wzgledny'],
    ['workFolder', '/Users/m/../etc'],
    ['workFolder', '/Users/m/\u0007'],
  ])('rejects bad %s %s', (field, value) => {
    expect(validateConfig({ ...DEFAULT_CONFIG, [field]: value })).toEqual({ ok: false, field });
  });

  it('stores only the user choices; connection always comes from the build', () => {
    const store = memoryStore();
    expect(saveChoices(store, { company: 'Zla!', workFolder: '' }).ok).toBe(false);
    expect(loadConfig(store)).toEqual(DEFAULT_CONFIG);
    saveChoices(store, { company: 'inna', workFolder: '/Users/m/repo' });
    expect(JSON.parse(store.getItem('cognifly.config')!)).toEqual({ company: 'inna', workFolder: '/Users/m/repo' });
    expect(loadConfig(store)).toEqual({ ...DEFAULT_CONFIG, company: 'inna', workFolder: '/Users/m/repo' });
  });

  it('ignores connection values stored by older versions', () => {
    const store = memoryStore();
    store.setItem('cognifly.config', JSON.stringify({ apiUrl: 'https://evil.example.com', region: 'us-east-1', company: 'pilot', workFolder: '/Users/m' }));
    expect(loadConfig(store)).toEqual({ ...DEFAULT_CONFIG, workFolder: '/Users/m' });
  });

  it('ignores corrupt stored data', () => {
    const store = memoryStore();
    store.setItem('cognifly.config', '{not json');
    expect(loadConfig(store)).toEqual(DEFAULT_CONFIG);
  });
});
