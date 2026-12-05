import { describe, expect, test } from 'vitest';
import { intUrlOf } from '../../src/heartwood/klient.js';
import { klientHeartwood } from '../../src/api/pliki.js';

const MAPA = JSON.stringify({ pilot: 'https://a.execute-api.eu-central-1.amazonaws.com/prod', druga: 'https://b.execute-api.eu-central-1.amazonaws.com' });

describe('intUrlOf', () => {
  test('each_company_gets_its_own_int_address', () => {
    expect(intUrlOf('pilot', MAPA)).toBe('https://a.execute-api.eu-central-1.amazonaws.com/prod');
    expect(intUrlOf('druga', MAPA)).toBe('https://b.execute-api.eu-central-1.amazonaws.com');
  });

  test('a_company_not_in_the_map_has_none_and_never_gets_another_ones', () => {
    expect(intUrlOf('trzecia', MAPA)).toBeNull();
    expect(intUrlOf('__proto__', MAPA)).toBeNull();
    expect(intUrlOf('toString', MAPA)).toBeNull();
  });

  test.each([undefined, '', '{nie json', '[]', '"x"', 'null', JSON.stringify({ pilot: 5 }), JSON.stringify({ pilot: 'http://x' }), JSON.stringify({ pilot: '' })])(
    'a_missing_or_malformed_map_means_none (%j)', (raw) => {
      expect(intUrlOf('pilot', raw as string | undefined)).toBeNull();
    });
});

describe('klientHeartwood', () => {
  test('is_built_per_company_from_the_environment', () => {
    process.env.HEARTWOOD_INT = MAPA;
    try {
      expect(klientHeartwood('pilot')).not.toBeNull();
      expect(klientHeartwood('trzecia')).toBeNull();
    } finally {
      delete process.env.HEARTWOOD_INT;
    }
    expect(klientHeartwood('pilot')).toBeNull();
  });
});
