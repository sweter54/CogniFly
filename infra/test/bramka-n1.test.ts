import { describe, expect, test, vi } from 'vitest';
import { BRAK, checkGate, gateDeps, OSTRZEZENIE_KONTEKST, type GateDeps } from '../skrypty/bramka-n1.js';

const HEALTH_OK = { kontrakt: 2, notifications: true, channels: true, context: true };

/** Fake CDC readers; each answer can be replaced per test. */
const deps = (health: unknown = HEALTH_OK, settings: unknown = { external_channels: true }): GateDeps => ({
  health: vi.fn(async () => health),
  settings: vi.fn(async () => settings),
});

describe('checkGate', () => {
  test('gate_ok_when_all_met', async () => {
    expect(await checkGate('pilot', deps())).toEqual({ ok: true, brak: [], ostrzezenia: [] });
  });

  test('gate_fails_without_notifications_capability', async () => {
    const r = await checkGate('pilot', deps({ kontrakt: 2, channels: true, context: true }));
    expect(r.ok).toBe(false);
    expect(r.brak).toEqual([BRAK.skrzynka]);
  });

  test('gate_fails_when_channel_adapters_missing', async () => {
    for (const channels of [false, undefined, 'true']) {
      const r = await checkGate('pilot', deps({ ...HEALTH_OK, channels }));
      expect(r.ok).toBe(false);
      expect(r.brak).toEqual([BRAK.adaptery]);
    }
  });

  test('gate_fails_when_external_channels_off', async () => {
    for (const settings of [{ external_channels: false }, {}, null, 'x']) {
      const r = await checkGate('pilot', deps(HEALTH_OK, settings));
      expect(r.ok).toBe(false);
      expect(r.brak).toEqual([BRAK.kanaly]);
    }
  });

  test('gate_fails_with_old_contract', async () => {
    for (const kontrakt of [1, undefined, '2']) {
      const r = await checkGate('pilot', deps({ ...HEALTH_OK, kontrakt }));
      expect(r.ok).toBe(false);
      expect(r.brak).toEqual([BRAK.kontrakt]);
    }
  });

  test('gate_warns_but_does_not_block_without_context_capability', async () => {
    const r = await checkGate('pilot', deps({ kontrakt: 2, notifications: true, channels: true }));
    expect(r.ok).toBe(true);
    expect(r.brak).toEqual([]);
    expect(r.ostrzezenia).toEqual([OSTRZEZENIE_KONTEKST]);
    expect(OSTRZEZENIE_KONTEKST).toContain('brak me/context');
  });

  test('lists_every_unmet_item_and_asks_settings_for_the_company', async () => {
    const d = deps({ kontrakt: 1 }, { external_channels: false });
    const r = await checkGate('inna', d);
    expect(r.brak).toEqual([BRAK.kontrakt, BRAK.skrzynka, BRAK.adaptery, BRAK.kanaly]);
    expect(d.settings).toHaveBeenCalledWith('inna');
  });

  test('an_unreachable_cdc_is_an_unmet_item_not_an_exception', async () => {
    const d: GateDeps = {
      health: async () => { throw new Error('timeout'); },
      settings: async () => { throw new Error('HTTP 404'); },
    };
    const r = await checkGate('pilot', d);
    expect(r.ok).toBe(false);
    expect(r.brak).toHaveLength(2);
    expect(r.brak[0]).toContain('timeout');
    expect(r.brak[1]).toContain('HTTP 404');
  });
});

describe('gateDeps (fake fetch, no network)', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  test('reads_health_from_cdc_url_and_signed_settings_from_the_int_url', async () => {
    const calls: { url: string; method?: string }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      return url.endsWith('/health') ? json(HEALTH_OK) : json({ external_channels: true });
    }) as unknown as typeof fetch;
    const sign = vi.fn(async () => ({ authorization: 'sig' }));
    const d = gateDeps({ cdcUrl: 'https://cdc.example.test/', cdcIntUrl: 'https://int.example.test', region: 'eu-central-1' }, { fetch: fetchFn, sign });
    expect(await checkGate('pilot', d)).toMatchObject({ ok: true });
    expect(calls.map((c) => c.url)).toEqual(['https://cdc.example.test/health', 'https://int.example.test/int/orgs/pilot/settings']);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  test('refuses_http_addresses_and_non_2xx_answers', async () => {
    const fetchFn = (async () => json({}, 404)) as unknown as typeof fetch;
    const insecure = gateDeps({ cdcUrl: 'http://cdc.example.test', cdcIntUrl: 'http://int.example.test', region: 'eu-central-1' }, { fetch: fetchFn });
    expect((await checkGate('pilot', insecure)).ok).toBe(false);
    const missing = gateDeps({ cdcUrl: 'https://cdc.example.test', cdcIntUrl: 'https://int.example.test', region: 'eu-central-1' },
      { fetch: fetchFn, sign: async () => ({}) });
    const r = await checkGate('pilot', missing);
    expect(r.ok).toBe(false);
    expect(r.brak.join(' ')).toContain('HTTP 404');
  });
});
