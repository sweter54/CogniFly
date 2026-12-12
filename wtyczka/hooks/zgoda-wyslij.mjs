#!/usr/bin/env node
// UserPromptSubmit hook: when the human types /cognifly:wyslij-komentarz,
// leaves a one-time consent that `cr.mjs wyslij` requires (see
// cli/lib/zgoda.mjs). Silent; never blocks the prompt.
import { readFileSync } from 'node:fs';
import { katalog } from '../cli/lib/sesja.mjs';
import { jestKomendaWyslij, wystawZgode } from '../cli/lib/zgoda.mjs';

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  if (jestKomendaWyslij(input?.prompt)) wystawZgode(katalog());
} catch { /* no consent is the safe outcome */ }
