import { describe, expect, it } from 'vitest';
import { RpcError } from '../src/logic/rpc.js';
import { planLimitText } from '../src/logic/errors.js';
import { messageFor } from '../src/windows/ui.js';

describe('messageFor', () => {
  it('speaks Polish for the codes the windows can reach', () => {
    for (const code of ['TRANSPORT', 'BAD_REQUEST', 'BAD_RESPONSE', 'IDENTITY_OFF', 'TIMEOUT']) {
      const text = messageFor(new RpcError(code));
      expect(text, code).not.toMatch(/Coś poszło nie tak/);
      expect(text, code).not.toContain(code);
    }
  });

  it('turns any HTTP_<status> into a sentence with the status', () => {
    expect(messageFor(new RpcError('HTTP_503'))).toBe('Serwer odpowiedział błędem 503. Spróbuj ponownie za chwilę.');
  });

  it('keeps the generic text for an unknown code and the text a refusal carries', () => {
    expect(messageFor(new RpcError('NOWY_KOD'))).toBe('Coś poszło nie tak (NOWY_KOD).');
    expect(messageFor(new RpcError('ZAJETE', 'Ania już to wzięła.'))).toBe('Ania już to wzięła.');
  });
});

describe('planLimitText', () => {
  it('names the limit only when CDC sent a number', () => {
    expect(planLimitText(3)).toBe('Osiągnięto limit planu firmy (3). Zmienia go administrator firmy w Platformie.');
    expect(planLimitText('x')).toBe('Osiągnięto limit planu firmy. Zmienia go administrator firmy w Platformie.');
  });
});
