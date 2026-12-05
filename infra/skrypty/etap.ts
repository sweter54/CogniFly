/**
 * The only stage the operator scripts know.
 *
 * The schedule names (`cognifly-test-esk-<id>`) and the DynamoDB table are
 * hard-coded to stage `test` in the server and in the stack, so a script run
 * with another stage would silently find nothing. Call `knownStage(value)`
 * on every `--etap` / `COGNIFLY_ETAP` value.
 */

/** The single supported stage. */
export const KNOWN_STAGE = 'test';

/**
 * Checks a stage name.
 *
 * Call: `knownStage('test')`.
 * Output: the stage; throws a Polish error for any other value.
 */
export function knownStage(etap: string): string {
  if (etap !== KNOWN_STAGE) {
    throw new Error(`Nieznany etap "${etap}": skrypty znają tylko "${KNOWN_STAGE}" (nazwy harmonogramów i tabela są na stałe w serwerze i stosie).`);
  }
  return etap;
}
