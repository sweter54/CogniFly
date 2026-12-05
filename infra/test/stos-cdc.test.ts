import { readFileSync } from 'node:fs';
import { describe, expect, test, beforeAll } from 'vitest';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { StosCogniFly, bazaArnApi, zasobyTrasZadan } from '../lib/stos.js';

/** Context key of a synth-time SSM lookup (see `StringParameter.valueFromLookup`). */
const ssmKlucz = (nazwa: string) => `ssm:account=167702900577:parameterName=${nazwa}:region=eu-central-1`;

const CDC_URL = 'https://cdc.example.test';
const CDC_INT_ARN = 'arn:aws:execute-api:eu-central-1:111122223333:cdcint123/*/*/int/*';
const SZYNA_PLATFORMY = 'arn:aws:events:eu-central-1:111122223333:event-bus/platforma-hub';
const HW = JSON.stringify({ pilot: { intUrl: 'https://hw.example.com/prod', intApiArn: 'arn:aws:execute-api:eu-west-1:111122223333:abc123' } });

const BAZA: Record<string, string> = {
  nadawca: 'nadawca@example.com', emailAlarmow: 'alarmy@example.com',
  [ssmKlucz('/cdc/test/api-url')]: CDC_URL,
  [ssmKlucz('/cdc/test/int-invoke-arn')]: CDC_INT_ARN,
  [ssmKlucz('/platforma/test/hub/arn')]: SZYNA_PLATFORMY,
};
/** Builds the stack; `bez` removes lookup keys, as when the SSM parameter does not exist. */
const zbuduj = (kontekst: Record<string, string> = {}, bez: string[] = []) =>
  Template.fromStack(new StosCogniFly(new App({ context: Object.fromEntries(Object.entries({ ...BAZA, ...kontekst }).filter(([k]) => !bez.includes(k))) }), 'cognifly-test', {
    env: { account: '167702900577', region: 'eu-central-1' },
  })).toJSON() as Record<string, any>;

/** Resources of a type as `[logicalId, resource]`. */
const zasoby = (j: Record<string, any>, typ: string) => Object.entries<any>(j.Resources).filter(([, r]) => r.Type === typ);
/** Own (named) Lambdas as `[logicalId, resource]`. */
const lambdy = (j: Record<string, any>) => zasoby(j, 'AWS::Lambda::Function').filter(([, r]) => r.Properties.FunctionName);
const lambda = (j: Record<string, any>, nazwa: string) => lambdy(j).find(([, r]) => r.Properties.FunctionName === `cognifly-test-${nazwa.toLowerCase()}`)!;
/** All IAM statements granted to the role of a Lambda. */
const wyciagi = (j: Record<string, any>, f: any): any[] => {
  const rola = f.Properties.Role['Fn::GetAtt'][0];
  return zasoby(j, 'AWS::IAM::Policy')
    .filter(([, p]) => (p.Properties.Roles as any[]).some((r) => r.Ref === rola))
    .flatMap(([, p]) => p.Properties.PolicyDocument.Statement as any[]);
};
const maAkcje = (s: any, akcja: string) => ([] as string[]).concat(s.Action).includes(akcja);
const zasobyWyciagu = (s: any): string[] => ([] as string[]).concat(s.Resource);

/**
 * Simple IAM-like glob: `*` matches any characters INCLUDING `/`, `?` one
 * character; everything else is literal; the whole text must match.
 */
const glob = (wzorzec: string, tekst: string): boolean =>
  new RegExp(`^${wzorzec.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(tekst);
/** Does any resource of the statements allow `METHOD /path` on the CDC `/int` API? */
const pozwala = (zasobyIam: string[], metoda: string, sciezka: string): boolean =>
  zasobyIam.some((z) => glob(z, `arn:aws:execute-api:eu-central-1:111122223333:cdcint123/prod/${metoda}${sciezka}`));

let j: Record<string, any>;
let jHw: Record<string, any>;
beforeAll(() => {
  j = zbuduj();
  jHw = zbuduj({ heartwood: HW });
}, 120_000);

const REGULA_TRYBU = ':parameter/cognifly/test/zadania-w-cdc/*';

describe('flaga trybu zadań', () => {
  test('missing_flag_means_stare_documented', () => {
    // The stack creates no SSM parameter at all: the flag appears with `ustaw-tryb`.
    expect(zasoby(j, 'AWS::SSM::Parameter')).toHaveLength(0);
    expect(JSON.stringify(j.Resources)).not.toContain('"Name":"/cognifly/');
    const zrodlo = readFileSync(new URL('../lib/stos.ts', import.meta.url), 'utf8');
    expect(zrodlo).toMatch(/NOT created by this stack/);
    expect(zrodlo).toMatch(/missing parameter means `stare`/);
  });

  test('flag_parameter_defaults_to_stare', () => {
    // Only the operator script writes the flag: no Lambda may write SSM.
    for (const tpl of [j, jHw]) {
      for (const [, f] of lambdy(tpl)) {
        for (const s of wyciagi(tpl, f)) {
          expect(maAkcje(s, 'ssm:PutParameter'), f.Properties.FunctionName).toBe(false);
          expect(maAkcje(s, 'ssm:DeleteParameter'), f.Properties.FunctionName).toBe(false);
        }
      }
    }
  });

  test('every_lambda_with_cogniflyetap_can_read_the_mode_parameter', () => {
    for (const [nazwa, tpl] of [['bez Heartwood', j], ['z Heartwood', jHw]] as const) {
      const zEtapem = lambdy(tpl).filter(([, f]) => f.Properties.Environment?.Variables?.COGNIFLY_ETAP !== undefined);
      // Every Lambda of the task path has the stage; the Identity ones do not touch tasks.
      const oczekiwane = ['Webhook', 'Przetwarzanie', 'Eskalacja', 'Dostarczenia', 'Api', ...(tpl === jHw ? ['HeartwoodPraca', 'HeartwoodZdarzenia'] : [])];
      expect(zEtapem.map(([, f]) => f.Properties.FunctionName).sort(), nazwa)
        .toEqual(oczekiwane.map((n) => `cognifly-test-${n.toLowerCase()}`).sort());
      for (const [, f] of zEtapem) {
        expect(f.Properties.Environment.Variables.COGNIFLY_ETAP).toBe('test');
        const czytaTryb = wyciagi(tpl, f).filter((s) => maAkcje(s, 'ssm:GetParameter') && JSON.stringify(s.Resource).includes('zadania-w-cdc'));
        expect(czytaTryb, f.Properties.FunctionName).toHaveLength(1);
        expect(czytaTryb[0].Action).toBe('ssm:GetParameter');
        expect(JSON.stringify(czytaTryb[0].Resource)).toContain(REGULA_TRYBU);
      }
    }
  });

  test('only_the_api_lambda_reads_the_file_server_parameters', () => {
    const REGULA_PLIKOW = ':parameter/cognifly/test/heartwood/*';
    for (const [nazwa, f] of lambdy(jHw)) {
      const czytaPliki = wyciagi(jHw, f).filter((s) => maAkcje(s, 'ssm:GetParameter') && JSON.stringify(s.Resource).includes('/heartwood/'));
      if (f.Properties.FunctionName === 'cognifly-test-api') {
        expect(czytaPliki, nazwa).toHaveLength(1);
        expect(czytaPliki[0].Action).toBe('ssm:GetParameter');
        expect(JSON.stringify(czytaPliki[0].Resource)).toContain(REGULA_PLIKOW);
      } else {
        expect(czytaPliki, f.Properties.FunctionName).toHaveLength(0);
      }
    }
  });

  test('pliki_odwolania_flag_is_not_set_on_any_lambda', () => {
    for (const [, f] of lambdy(jHw)) {
      expect(f.Properties.Environment?.Variables ?? {}, f.Properties.FunctionName).not.toHaveProperty('PLIKI_ODWOLANIA');
    }
    expect(readFileSync(new URL('../lib/stos.ts', import.meta.url), 'utf8')).toMatch(/PLIKI_ODWOLANIA.*NOT set/s);
  });
});

describe('adresy CDC i uprawnienia /int', () => {
  test('cdc_addresses_on_api_and_dostarczenia_only', () => {
    for (const n of ['Api', 'Dostarczenia']) {
      expect(lambda(j, n)[1].Properties.Environment.Variables, n).toMatchObject({ CDC_URL, CDC_INT_URL: CDC_URL });
    }
    for (const n of ['Webhook', 'Przetwarzanie', 'Eskalacja']) {
      const env = lambda(j, n)[1].Properties.Environment.Variables;
      expect(env, n).not.toHaveProperty('CDC_URL');
      expect(env, n).not.toHaveProperty('CDC_INT_URL');
    }
  });

  test('webhook_can_put_events_on_platform_bus', () => {
    const [, w] = lambda(j, 'Webhook');
    expect(w.Properties.Environment.Variables).toMatchObject({ PLATFORMA_SZYNA: SZYNA_PLATFORMY, COGNIFLY_SZYNA: 'cognifly-test' });
    const naSzynie = wyciagi(j, w).filter((s) => maAkcje(s, 'events:PutEvents') && JSON.stringify(s.Resource).includes('platforma-hub'));
    expect(naSzynie).toEqual([{ Action: 'events:PutEvents', Effect: 'Allow', Resource: SZYNA_PLATFORMY }]);
    // No other Lambda may publish on the Platforma bus.
    for (const [, f] of lambdy(j)) {
      if (f === w) continue;
      expect(wyciagi(j, f).some((s) => zasobyWyciagu(s).includes(SZYNA_PLATFORMY) && maAkcje(s, 'events:PutEvents')), f.Properties.FunctionName).toBe(false);
    }
  });

  test('webhook_without_platform_bus_has_no_env_and_no_grant', () => {
    // No context key at all: the real "parameter missing" case (CDK would give a dummy value).
    const j2 = zbuduj({}, [ssmKlucz('/platforma/test/hub/arn')]);
    const [, w] = lambda(j2, 'Webhook');
    expect(w.Properties.Environment.Variables).not.toHaveProperty('PLATFORMA_SZYNA');
    expect(JSON.stringify(j2)).not.toContain('dummy-value-for');
    for (const [, f] of lambdy(j2)) expect(wyciagi(j2, f).filter((s) => maAkcje(s, 'events:PutEvents') && !JSON.stringify(s.Resource).includes('Szyna')), f.Properties.FunctionName).toHaveLength(0);
  });

  test('platform_bus_value_of_the_wrong_shape_counts_as_missing', () => {
    const j2 = zbuduj({ [ssmKlucz('/platforma/test/hub/arn')]: 'not-an-arn' });
    expect(lambda(j2, 'Webhook')[1].Properties.Environment.Variables).not.toHaveProperty('PLATFORMA_SZYNA');
    expect(JSON.stringify(j2)).not.toContain('not-an-arn');
  });

  test('missing_cdc_parameters_give_empty_env_and_no_statements', () => {
    const j2 = zbuduj({}, [ssmKlucz('/cdc/test/api-url'), ssmKlucz('/cdc/test/int-invoke-arn'), ssmKlucz('/platforma/test/hub/arn')]);
    expect(JSON.stringify(j2)).not.toContain('dummy-value-for');
    for (const n of ['Api', 'Dostarczenia']) expect(lambda(j2, n)[1].Properties.Environment.Variables, n).toMatchObject({ CDC_URL: '', CDC_INT_URL: '' });
    for (const [, f] of lambdy(j2)) {
      const n = f.Properties.FunctionName as string;
      expect(wyciagi(j2, f).filter((s) => maAkcje(s, 'execute-api:Invoke') && JSON.stringify(s.Resource).includes('/int/orgs')), n).toHaveLength(0);
      expect(f.Properties.Environment?.Variables ?? {}, n).not.toHaveProperty('PLATFORMA_SZYNA');
    }
  });

  /** The `/int` statements of a Lambda that name the CDC `/int` API. */
  const invokeCdc = (tpl: Record<string, any>, f: any) =>
    wyciagi(tpl, f).filter((s) => maAkcje(s, 'execute-api:Invoke') && JSON.stringify(s.Resource).includes('cdcint123'));

  test('invoke_policy_limited_to_task_routes_not_import', () => {
    for (const n of ['Api', 'Dostarczenia']) {
      const stm = invokeCdc(j, lambda(j, n)[1]);
      expect(stm, n).toHaveLength(1);
      // Nothing else may be invokable from this role (no other `execute-api:Invoke` at all).
      expect(wyciagi(j, lambda(j, n)[1]).filter((s) => maAkcje(s, 'execute-api:Invoke')), n).toEqual(stm);
      expect(stm[0].Action).toBe('execute-api:Invoke');
      expect(stm[0].Effect).toBe('Allow');
      const zasobyIam: string[] = zasobyWyciagu(stm[0]);
      expect([...zasobyIam].sort()).toEqual([...zasobyTrasZadan('arn:aws:execute-api:eu-central-1:111122223333:cdcint123')].sort());
      // POST only on `.../tasks` (create), never on `tasks/*`; GET and PATCH on `tasks/*`.
      expect(zasobyIam.filter((z) => z.includes('/POST/'))).toEqual([expect.stringMatching(/\/POST\/int\/orgs\/\*\/tasks$/)]);
      expect(zasobyIam.some((z) => z.includes('/PATCH/int/orgs/*/tasks/*'))).toBe(true);
      expect(zasobyIam.some((z) => z.includes('/GET/int/orgs/*/tasks/*'))).toBe(true);
      expect(zasobyIam.some((z) => /settings|import/.test(z))).toBe(false);
    }
  });

  test('iam_glob_does_not_match_import_or_settings', () => {
    const zasobyIam = zasobyWyciagu(invokeCdc(j, lambda(j, 'Api')[1])[0]);
    expect(pozwala(zasobyIam, 'POST', '/int/orgs/pilot/tasks/import')).toBe(false);
    expect(pozwala(zasobyIam, 'PUT', '/int/orgs/pilot/settings')).toBe(false);
    expect(pozwala(zasobyIam, 'GET', '/int/orgs/pilot/settings')).toBe(false);
    expect(pozwala(zasobyIam, 'POST', '/int/orgs/pilot/tasks/zad_x')).toBe(false);
    expect(pozwala(zasobyIam, 'DELETE', '/int/orgs/pilot/tasks/zad_x')).toBe(false);
    expect(pozwala(zasobyIam, 'POST', '/int/orgs/pilot/tasks')).toBe(true);
    expect(pozwala(zasobyIam, 'GET', '/int/orgs/pilot/tasks')).toBe(true);
    expect(pozwala(zasobyIam, 'GET', '/int/orgs/pilot/tasks/zad_x')).toBe(true);
    expect(pozwala(zasobyIam, 'PATCH', '/int/orgs/pilot/tasks/zad_x')).toBe(true);
  });

  test('invoke_on_cdc_int_only_for_api_and_dostarczenia', () => {
    for (const [, f] of lambdy(jHw)) {
      const n = f.Properties.FunctionName as string;
      const ma = invokeCdc(jHw, f).length > 0;
      expect(ma, n).toBe(n === 'cognifly-test-api' || n === 'cognifly-test-dostarczenia');
    }
  });

  test('without_cdc_int_arn_no_invoke_is_granted', () => {
    const j2 = zbuduj({}, [ssmKlucz('/cdc/test/int-invoke-arn')]);
    // The Identity reconcile Lambda keeps its own (CloudFormation-parameter) Invoke; no other role has one.
    for (const [, f] of lambdy(j2)) {
      const n = f.Properties.FunctionName as string;
      expect(wyciagi(j2, f).filter((s) => maAkcje(s, 'execute-api:Invoke')), n).toHaveLength(n === 'cognifly-test-tozsamoscuzgodnij' ? 1 : 0);
    }
    expect(JSON.stringify(j2)).not.toContain('dummy-value-for');
  });

  test('bazaArnApi_takes_the_api_arn_from_a_pattern_or_a_plain_arn', () => {
    expect(bazaArnApi(CDC_INT_ARN)).toBe('arn:aws:execute-api:eu-central-1:111122223333:cdcint123');
    expect(bazaArnApi('arn:aws:execute-api:eu-central-1:111122223333:cdcint123')).toBe('arn:aws:execute-api:eu-central-1:111122223333:cdcint123');
    expect(bazaArnApi('')).toBe('');
  });
});

describe('trasy', () => {
  test('new_routes_exist', () => {
    const trasy = zasoby(j, 'AWS::ApiGatewayV2::Route').map(([, r]) => r.Properties);
    for (const k of ['GET /zdarzenia/{id}', 'POST /zadania/{id}/pliki']) {
      const r = trasy.find((x) => x.RouteKey === k);
      expect(r, k).toBeDefined();
      expect(r.AuthorizationType, k).toBe('JWT');
      expect(JSON.stringify(r.Target), k).toContain('ApiIntegracja');
    }
  });
});
