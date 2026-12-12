import { describe, expect, test } from 'vitest';
import { ERROR_CODES, komunikat, type Refusal } from '../src/odpowiedzi.js';

describe('komunikat', () => {
  test('zajete_names_the_owner', () => {
    expect(komunikat({ kod: 'ZAJETE', wlasciciel: 'Anna' })).toBe('Anna już to wzięła/wziął.');
  });

  test('zly_stan_names_state_and_target', () => {
    const r: Refusal = { kod: 'ZLY_STAN', stan: 'wolne', dozwolone: ['w_trakcie'] };
    expect(komunikat(r, 'do_akceptacji')).toBe(
      'Zadanie jest teraz «wolne», z tego stanu nie przejdzie do «do_akceptacji».',
    );
  });

  test('zly_stan_without_target_still_names_state', () => {
    expect(komunikat({ kod: 'ZLY_STAN', stan: 'zrobione' })).toContain('«zrobione»');
  });

  test('zly_stan_without_state_reads_grammatical_polish', () => {
    expect(komunikat({ kod: 'ZLY_STAN' }, 'zrobione')).toBe(
      'Zadanie jest w innym stanie, nie przejdzie do «zrobione».',
    );
    expect(komunikat({ kod: 'ZLY_STAN' })).toBe('Zadanie jest w innym stanie. Ta zmiana nie jest teraz możliwa.');
  });

  test('zly_stan_with_state_and_no_target_says_change_not_possible', () => {
    expect(komunikat({ kod: 'ZLY_STAN', stan: 'zrobione' })).toBe(
      'Zadanie jest teraz «zrobione». Ta zmiana nie jest teraz możliwa.',
    );
  });

  test('nie_kandydat_and_tylko_osoba_have_fixed_texts', () => {
    expect(komunikat({ kod: 'NIE_KANDYDAT' })).toBe('To zadanie jest przypisane do innych osób.');
    expect(komunikat({ kod: 'TYLKO_OSOBA' })).toBe(
      'Maszyna może tylko wziąć zadanie, pracować i oddać do akceptacji.',
    );
  });

  test('brak_uprawnien_names_role', () => {
    expect(komunikat({ kod: 'BRAK_UPRAWNIEN', wymagana_rola: 'admin' })).toBe('Tego może dokonać: admin.');
  });

  test('zly_akceptujacy_matches_the_enforced_rule_any_member_but_the_owner', () => {
    const text = komunikat({ kod: 'ZLY_AKCEPTUJACY' });
    expect(text).toContain('dowolny członek firmy');
    expect(text).toContain('poza właścicielem');
    expect(text).toContain('Wskaż, kto ma zaakceptować.');
    expect(text).not.toMatch(/admin|prowadzący|zlecający/);
  });

  test('server_error_codes_have_their_own_text_not_the_generic_one', () => {
    const kody = ['BRAK_NADAWCY', 'ZLY_POWOD', 'BRAK_OSOBY', 'INNY_PR', 'ZLE_ZADANIE', 'ZLI_RECENZENCI', 'ZLY_PR', 'ZLE_REPO', 'ZLY_SHA', 'BRAK_PR', 'PR_ZAMKNIETY', 'ZLY_WATEK'] as const;
    for (const kod of kody) {
      expect(ERROR_CODES).toContain(kod);
      expect(komunikat({ kod })).not.toBe(komunikat({ kod: 'BLAD' }));
    }
  });

  test('zly_adresat_and_nieaktualne_have_fixed_texts', () => {
    expect(komunikat({ kod: 'ZLY_ADRESAT' })).toBe('Przekazać można tylko osobie.');
    expect(komunikat({ kod: 'NIEAKTUALNE', wersja: 4 })).toBe('Ktoś to zmienił; odśwież.');
  });

  test('wymaga_powodu', () => {
    expect(komunikat({ kod: 'WYMAGA_POWODU', pole: 'note' })).toBe('Podaj powód.');
  });

  test('wymaga_zgody_asks_to_show_intent_and_repeat_with_consent', () => {
    const text = komunikat({ kod: 'WYMAGA_ZGODY' });
    expect(text).toContain('zgod');
    expect(text).toContain('powtórz');
  });

  test('unknown_kod_falls_back_to_blad_text', () => {
    const blad = komunikat({ kod: 'BLAD' });
    expect(blad.length).toBeGreaterThan(0);
    expect(komunikat({ kod: 'NIE_MA_TAKIEGO' } as unknown as Refusal)).toBe(blad);
    expect(komunikat({ kod: 'toString' } as unknown as Refusal)).toBe(blad);
  });

  test('blad_mentions_http_status_when_known', () => {
    expect(komunikat({ kod: 'BLAD', status: 502 })).toContain('502');
  });

  test('przerwa_and_wymaga_aktualizacji_have_texts', () => {
    expect(komunikat({ kod: 'PRZERWA' })).toMatch(/przerw|wstrzyman/i);
    expect(komunikat({ kod: 'WYMAGA_AKTUALIZACJI' })).toMatch(/zaktualizuj/i);
  });

  test('cdc_niezgodne_says_server_not_v2', () => {
    expect(komunikat({ kod: 'CDC_NIEZGODNE' })).toBe('Serwer CDC jeszcze nie na v2.');
  });

  test('every_code_has_a_distinct_non_empty_polish_text', () => {
    const texts = ERROR_CODES.map((kod) => komunikat({ kod }, 'zrobione'));
    for (const t of texts) expect(t.trim().length).toBeGreaterThan(5);
    expect(new Set(texts).size).toBe(texts.length);
    expect(new Set(texts).has(komunikat({ kod: 'BLAD' }))).toBe(false);
  });
});
