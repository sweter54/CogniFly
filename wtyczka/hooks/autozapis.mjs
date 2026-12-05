#!/usr/bin/env node
// Hook Stop / PreCompact / SessionEnd: autosave of the work context.
// Silent by design: it prints nothing (hook output can reach the model),
// always exits 0 and stops after 3 s. Bundled to `hooks/dist/autozapis.mjs`
// (the installed plugin has no node_modules); the logic is in
// `cli/lib/autosave.mjs`, errors go only to the session's state file.
import { kontekst, sessionDeps } from '../cli/lib/api.mjs';
import { DEADLINE_MS, runAutosave } from '../cli/lib/autosave.mjs';
import { readStdin } from '../cli/lib/work.mjs';

/** Hard stop: the hook must never keep Claude Code waiting. */
const HARD_LIMIT_MS = 3_000;

/**
 * Parses the hook input read from stdin.
 *
 * Call: `parseInput(text)`.
 * Output: the object (`session_id`, `transcript_path`,
 * `hook_event_name`, `cwd`); `{}` when it is not a JSON object.
 */
function parseInput(text) {
  try {
    const input = JSON.parse(text);
    return input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  } catch { return {}; }
}

setTimeout(() => process.exit(0), HARD_LIMIT_MS);
try {
  const env = process.env;
  const input = parseInput(await readStdin(process.stdin));
  const makeDeps = (firma) => sessionDeps(kontekst(env, { firma }, AbortSignal.timeout(DEADLINE_MS)));
  await runAutosave({ input, env, makeDeps });
} catch { /* silent */ }
process.exit(0);
