import { fileURLToPath } from 'node:url';
import { Annotations, ArnFormat, CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import { CfnSchedule, CfnScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { Alarm, ComparisonOperator, TreatMissingData } from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { AccountRecovery, FeaturePlan, UserPool, UserPoolEmail, UserPoolClient } from 'aws-cdk-lib/aws-cognito';
import { AttributeType, BillingMode, StreamViewType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { EventBus, Match, Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { HttpApi, HttpMethod, CorsHttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Effect, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime, StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource, SqsDlq } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { FilterPattern, LogGroup, MetricFilter, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { Trigger } from 'aws-cdk-lib/triggers';
import type { Construct } from 'constructs';

const PREFIKS = 'cognifly-test';
const NAZWA_TABELI = `${PREFIKS}-dane`;
const NAZWA_SZYNY = PREFIKS;
const NAZWA_GRUPY = `${PREFIKS}-eskalacje`;
/** Platforma stage whose shared resources (pool, hub) CogniFly uses. */
const ETAP = 'test';

/**
 * Reads a Platforma SSM parameter at deploy time.
 *
 * Call: `ssm(scope, 'hub/arn')`.
 * Expects: a parameter name relative to `/platforma/<ETAP>/`.
 * Output: a token resolved by CloudFormation from SSM (a stack
 *   parameter of type `AWS::SSM::Parameter::Value<String>`), so synth
 *   needs no AWS access; deploy fails if the parameter is missing.
 */
export function ssm(scope: Construct, nazwa: string): string {
  return StringParameter.valueForStringParameter(scope, `/platforma/${ETAP}/${nazwa}`);
}

/** Expected shapes of looked-up values; anything else counts as "not there". */
const KSZTALT = {
  https: /^https:\/\/\S+$/,
  szynaArn: /^arn:aws[a-z-]*:events:[a-z0-9-]+:\d{12}:event-bus\/\S+$/,
  apiArn: /^arn:aws[a-z-]*:execute-api:[a-z0-9-]+:\d{12}:[A-Za-z0-9]+(\/\S*)?$/,
};

/**
 * Reads an SSM parameter of the CDC or Platforma at synth time.
 *
 * Call: `odczytaj(this, '/cdc/test/api-url', KSZTALT.https)`.
 * Expects: a stack with explicit account and region, and the shape the
 *   value must have.
 * Output: the parameter value, or '' when it is missing. A missing
 *   parameter does NOT come back as '': CDK substitutes
 *   `dummy-value-for-<name>` until the lookup is resolved, so only a value
 *   of the expected shape counts. The wiring that depends on it (env value,
 *   IAM statement) is then left out, never built from junk.
 */
function odczytaj(scope: Construct, nazwa: string, ksztalt: RegExp): string {
  const wartosc = StringParameter.valueFromLookup(scope, nazwa, '');
  return ksztalt.test(wartosc) ? wartosc : '';
}

/**
 * Reads the CDC API address of this stage at synth time.
 *
 * Call: `adresCdc(this)`.
 * Output: the value of SSM `/cdc/<ETAP>/api-url`; '' when the parameter
 *   is missing (clients then see no CDC address). The `/int` routes live
 *   on the same HTTP API (stage `$default`, IAM authorizer), so this is
 *   also the `/int` base: CDC publishes no separate `int-url`.
 */
function adresCdc(scope: Construct): string {
  return odczytaj(scope, `/cdc/${ETAP}/api-url`, KSZTALT.https);
}

/**
 * Turns the SSM value of the CDC `/int` API into the API's own ARN.
 *
 * Call: `bazaArnApi('arn:aws:execute-api:r:a:abc123/*\/*\/int/*')`.
 * Expects: an execute-api ARN, with or without a `/stage/method/path` tail.
 * Output: `arn:aws:execute-api:r:a:abc123` (everything before the first
 *   `/`); '' for an empty value.
 */
export function bazaArnApi(wartosc: string): string {
  return wartosc.split('/')[0] ?? '';
}

/**
 * Resource patterns of the CDC task routes the Lambdas may invoke.
 *
 * Call: `zasobyTrasZadan('arn:aws:execute-api:r:a:abc123')`.
 * Output: patterns for `POST|GET /int/orgs/*\/tasks` and
 *   `GET|PATCH /int/orgs/*\/tasks/*` on every stage. There is no
 *   `POST .../tasks/import`, no `POST .../tasks/<id>` and no settings
 *   route; the import and the company settings belong to the operator's own
 *   role (scripts), never to a Lambda (spec 3.8, N2).
 */
export function zasobyTrasZadan(baza: string): string[] {
  return [
    `${baza}/*/POST/int/orgs/*/tasks`,
    `${baza}/*/GET/int/orgs/*/tasks`,
    `${baza}/*/GET/int/orgs/*/tasks/*`,
    `${baza}/*/PATCH/int/orgs/*/tasks/*`,
  ];
}

/** Detail types of Identity events handled by `TozsamoscZdarzenia`. */
const TYPY_TOZSAMOSCI = ['person.added', 'person.role_changed', 'person.removed'];

const serwer = (sciezka: string) => fileURLToPath(new URL(`../../serwer/src/${sciezka}`, import.meta.url));
const korzen = (sciezka: string) => fileURLToPath(new URL(`../../${sciezka}`, import.meta.url));

function kontekst(scope: Construct, klucz: string): string {
  const w = scope.node.tryGetContext(klucz);
  if (typeof w !== 'string' || w.trim() === '') {
    throw new Error(`Brak kontekstu CDK "${klucz}". Podaj go w wywołaniu: cdk synth -c ${klucz}=<wartość> (albo -c nadawca=... -c emailAlarmow=...).`);
  }
  return w.trim();
}

/** Detail types of Heartwood events handled by `HeartwoodZdarzenia`. */
const TYPY_HEARTWOOD = ['lock.release_requested', 'change.rejected', 'lock.broken', 'quota.near', 'quota.exceeded'];

/** One company's Heartwood in the `heartwood` CDK context. */
export interface SerwerHeartwood { intUrl: string; intApiArn: string }

/** Value of the optional `heartwood` CDK context: company id -> its Heartwood. */
export type KontekstHeartwood = Record<string, SerwerHeartwood>;

/**
 * Reads the optional `heartwood` context (a JSON string).
 *
 * Call: `kontekstHeartwood(scope)`.
 * Expects: absent/empty, or JSON
 *   `{"<firma>":{"intUrl":"https://...","intApiArn":"arn:..."}, ...}`
 *   with at least one company (each company has its own Heartwood).
 * Output: the parsed context, or `undefined` when absent; throws a
 *   Polish error on invalid JSON, an empty map, an unsafe company id
 *   or missing fields.
 */
export function kontekstHeartwood(scope: Construct): KontekstHeartwood | undefined {
  const w = scope.node.tryGetContext('heartwood');
  if (w === undefined || w === null || (typeof w === 'string' && w.trim() === '')) return undefined;
  const blad = () => new Error('Zły kontekst CDK "heartwood": oczekiwano JSON {"<firma>":{"intUrl":"https://...","intApiArn":"arn:aws:execute-api:..."}, ...} z co najmniej jedną firmą (np. -c heartwood=\'{...}\').');
  let o: unknown;
  try { o = typeof w === 'string' ? JSON.parse(w) : w; } catch { throw blad(); }
  if (typeof o !== 'object' || o === null || Array.isArray(o)) throw blad();
  const wpisy = Object.entries(o as Record<string, unknown>);
  if (wpisy.length === 0) throw blad();
  const wynik: KontekstHeartwood = {};
  for (const [firma, v] of wpisy) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(firma) || typeof v !== 'object' || v === null) throw blad();
    const { intUrl, intApiArn } = v as Record<string, unknown>;
    if (typeof intUrl !== 'string' || !intUrl.trim().startsWith('https://') || typeof intApiArn !== 'string' || intApiArn.trim() === '') throw blad();
    wynik[firma] = { intUrl: intUrl.trim(), intApiArn: intApiArn.trim() };
  }
  return wynik;
}

/** The env value `HEARTWOOD_INT`: JSON map company -> its `/int` address. */
const adresyInt = (k: KontekstHeartwood): string =>
  JSON.stringify(Object.fromEntries(Object.entries(k).map(([firma, h]) => [firma, h.intUrl])));

/** `Nazwa <adres@x>` -> `adres@x` (tożsamość SES to sam adres). */
const adresNadawcy = (nadawca: string) => /<([^>]+)>/.exec(nadawca)?.[1] ?? nadawca;

export class StosCogniFly extends Stack {
  constructor(scope: Construct, id: string, props: StackProps = {}) {
    super(scope, id, props);
    const nadawca = kontekst(this, 'nadawca');
    const emailAlarmow = kontekst(this, 'emailAlarmow');
    const domenaSesRaw = this.node.tryGetContext('domenaSes');
    const heartwood = kontekstHeartwood(this);
    const domenaSes = typeof domenaSesRaw === 'string' && domenaSesRaw.trim() !== '' ? domenaSesRaw.trim() : undefined;

    // --- Dane (odzwierciedla definicjaTabeli() z serwer/src/dane/tabela.ts) ---
    const tabela = new Table(this, 'Tabela', {
      tableName: NAZWA_TABELI,
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      sortKey: { name: 'sk', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'wygasa',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN, // dane przeżywają usunięcie stosu
      ...(heartwood ? { stream: StreamViewType.NEW_AND_OLD_IMAGES } : {}),
    });
    tabela.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'gsi1pk', type: AttributeType.STRING },
      sortKey: { name: 'gsi1sk', type: AttributeType.STRING },
    });

    // --- Szyna zdarzeń ---
    const szyna = new EventBus(this, 'Szyna', { eventBusName: NAZWA_SZYNY });
    szyna.archive('Archiwum', {
      archiveName: `${PREFIKS}-archiwum`,
      description: 'Archiwum wszystkich zdarzeń szyny cognifly-test (30 dni)',
      eventPattern: { account: [this.account] },
      retention: Duration.days(30),
    });

    // --- DLQ: błędy wywołań asynchronicznych (EventBridge i Scheduler wołają Lambdy async) ---
    const dlq = new Queue(this, 'Dlq', {
      queueName: `${PREFIKS}-przetwarzanie-dlq`,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const dlqEskalacji = new Queue(this, 'DlqEskalacji', {
      queueName: `${PREFIKS}-eskalacja-dlq`,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // --- Funkcje ---
    /**
     * Builds a Node 22 ARM Lambda with its own 14-day log group.
     *
     * Call: `wspolne('Api', 'api/index.ts', env, dlq?, timeout?)`.
     * Expects: construct id `nazwa` (also gives function and log group
     *   name `cognifly-test-<nazwa lowercased>`), entry path under
     *   serwer/src, environment variables, an optional async-invoke DLQ
     *   and an optional timeout (default 30 s).
     * Output: the NodejsFunction (ESM bundle with source maps).
     */
    const wspolne = (nazwa: string, wejscie: string, env: Record<string, string>, deadLetterQueue?: Queue, timeout = Duration.seconds(30)) => {
      const logi = new LogGroup(this, `${nazwa}Logi`, {
        logGroupName: `/aws/lambda/${PREFIKS}-${nazwa.toLowerCase()}`,
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      });
      return new NodejsFunction(this, nazwa, {
        functionName: `${PREFIKS}-${nazwa.toLowerCase()}`,
        entry: serwer(wejscie),
        handler: 'handler',
        projectRoot: korzen(''),
        depsLockFilePath: korzen('package-lock.json'),
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        memorySize: 256,
        timeout,
        logGroup: logi,
        environment: env,
        ...(deadLetterQueue ? { deadLetterQueue } : {}),
        bundling: {
          format: OutputFormat.ESM,
          target: 'node22',
          minify: false,
          sourceMap: true,
          forceDockerBundling: false,
          mainFields: ['module', 'main'],
          banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
        },
      });
    };

    // Addresses of CDC: `CDC_URL` (the person's API, also returned by `GET /ja`)
    // and `CDC_INT_URL` (the system `/int` routes of the connector): the same
    // HTTP API, so the same address. '' while the parameter is missing; the
    // server then fails closed (serwer/src/cdc/system.ts).
    const adresApiCdc = adresCdc(this);
    const srodowiskoCdc = { CDC_URL: adresApiCdc, CDC_INT_URL: adresApiCdc };
    // ARN of the Platforma hub: the webhook publishes GitHub events there (spec 3.8).
    const szynaPlatformy = odczytaj(this, `/platforma/${ETAP}/hub/arn`, KSZTALT.szynaArn);
    // ARN of the CDC `/int` API, to scope `execute-api:Invoke` to the task routes.
    // '' when missing: then NO statement is added (see `odczytaj`).
    const bazaCdcInt = bazaArnApi(odczytaj(this, `/cdc/${ETAP}/int-invoke-arn`, KSZTALT.apiArn));

    /**
     * Gives a Lambda the task mode: env and IAM together, never one of them.
     *
     * The code (`taskMode` in serwer/src/cdc/mode.ts) reads the SSM parameter
     * `/cognifly/<etap>/zadania-w-cdc/<firma>` for every Lambda that touches
     * tasks. The parameter is NOT created by this stack: `ustaw-tryb` is the
     * only writer, and a missing parameter means `stare`. So the stack neither
     * creates nor sets it, and the Lambdas may only read it. The env without
     * the right would break the Lambda even in `stare`.
     */
    const zTrybem = <F extends NodejsFunction>(f: F): F => {
      f.addEnvironment('COGNIFLY_ETAP', ETAP);
      f.addToRolePolicy(new PolicyStatement({
        actions: ['ssm:GetParameter'],
        resources: [this.formatArn({
          service: 'ssm', resource: 'parameter', resourceName: `cognifly/${ETAP}/zadania-w-cdc/*`, arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
        })],
      }));
      return f;
    };
    // `PLIKI_ODWOLANIA` is deliberately NOT set on any Lambda: `POST /zadania/{id}/pliki`
    // stays off (503 PLIKI_WYLACZONE) in EVERY mode (stare, cdc; przerwa answers 503 PRZERWA)
    // until Heartwood adds an acting-as check on /int refs.
    // Timeouts: files routes keep a 25 s budget inside the 30 s Lambda limit; API Gateway cuts at 29 s.

    const webhook = zTrybem(wspolne('Webhook', 'wejscie/github.ts', {
      COGNIFLY_SZYNA: NAZWA_SZYNY, ...(szynaPlatformy ? { PLATFORMA_SZYNA: szynaPlatformy } : {}),
    }));
    // Same-account hub: PutEvents is allowed on exactly this bus.
    if (szynaPlatformy) webhook.addToRolePolicy(new PolicyStatement({ actions: ['events:PutEvents'], resources: [szynaPlatformy] }));
    const eskalacja = zTrybem(wspolne('Eskalacja', 'eskalacja/obsluz.ts', {
      COGNIFLY_TABELA: NAZWA_TABELI, COGNIFLY_NADAWCA: nadawca,
    }, dlqEskalacji));
    // Platforma Identity: licence checks of the API (`GET /access`) and reconciliation.
    const adresTozsamosci = ssm(this, 'tozsamosc/api-url');
    const api = zTrybem(wspolne('Api', 'api/index.ts', {
      COGNIFLY_TABELA: NAZWA_TABELI, TOZSAMOSC_URL: adresTozsamosci,
      ...srodowiskoCdc,
      ...(heartwood ? { HEARTWOOD_INT: adresyInt(heartwood) } : {}),
    }));
    // `GET /ja` hands out each company's file server (Heartwood) from SSM
    // `/cognifly/<etap>/heartwood/<firma>` (serwer/src/heartwood/adres.ts). Read-only, and
    // only for the Api: the parameters are written by the operator, never by the stack.
    api.addToRolePolicy(new PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [this.formatArn({
        service: 'ssm', resource: 'parameter', resourceName: `cognifly/${ETAP}/heartwood/*`, arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
      })],
    }));
    // Nasłuch dostarczeń: ocenia zaakceptowane PR (tylko odczyt GitHuba) i tworzy zadania „Dostarcz”.
    const dostarczenia = zTrybem(wspolne('Dostarczenia', 'dostarczenia/obsluz.ts', { COGNIFLY_TABELA: NAZWA_TABELI, ...srodowiskoCdc }));
    // System tasks in CDC (delivery tasks, review tasks) go through `/int`, SigV4: only the task
    // routes, never `POST .../tasks/import` or the settings (those are the operator's).
    if (bazaCdcInt) {
      for (const f of [api, dostarczenia]) {
        f.addToRolePolicy(new PolicyStatement({ actions: ['execute-api:Invoke'], resources: zasobyTrasZadan(bazaCdcInt) }));
      }
    }

    // Scheduler: grupa + rola, która może wyłącznie wywołać Lambdę eskalacji.
    const grupa = new CfnScheduleGroup(this, 'GrupaEskalacji', { name: NAZWA_GRUPY });
    const schedulerRola = new Role(this, 'SchedulerRola', {
      roleName: `${PREFIKS}-scheduler`,
      assumedBy: new ServicePrincipal('scheduler.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    });
    eskalacja.grantInvoke(schedulerRola);

    const przetwarzanie = zTrybem(wspolne('Przetwarzanie', 'przetwarzanie/obsluz.ts', {
      COGNIFLY_SZYNA: NAZWA_SZYNY,
      COGNIFLY_TABELA: NAZWA_TABELI,
      COGNIFLY_NADAWCA: nadawca,
      COGNIFLY_GRUPA_ESKALACJI: NAZWA_GRUPY,
      COGNIFLY_ESKALACJA_ARN: eskalacja.functionArn,
      COGNIFLY_SCHEDULER_ROLA_ARN: schedulerRola.roleArn,
    }, dlq));

    // --- Uprawnienia (least privilege) ---
    const odczytSekretow = (rodzaj: 'github' | 'discord' | 'github-odczyt') => new PolicyStatement({
      actions: ['secretsmanager:GetSecretValue'],
      resources: [this.formatArn({ service: 'secretsmanager', resource: 'secret', resourceName: `${PREFIKS}/${rodzaj}/*`, arnFormat: ArnFormat.COLON_RESOURCE_NAME })],
    });
    const wysylkaSes = new PolicyStatement({
      actions: ['ses:SendEmail'],
      // Tożsamość odbiorcy też bywa autoryzowana (sandbox SES), a nadawcą może być domena: zawężamy warunkiem From.
      resources: [this.formatArn({ service: 'ses', resource: 'identity', resourceName: '*', arnFormat: ArnFormat.SLASH_RESOURCE_NAME })],
      conditions: { StringEquals: { 'ses:FromAddress': adresNadawcy(nadawca) } },
    });

    szyna.grantPutEventsTo(webhook);
    webhook.addToRolePolicy(odczytSekretow('github')); // sekret podpisu cognifly-test/github/<firma>

    // The webhook records each event in the history before it publishes to the bus (wejscie/github.ts).
    for (const f of [webhook, przetwarzanie, eskalacja, api, dostarczenia]) tabela.grantReadWriteData(f);
    // Token GitHuba tylko do odczytu per firma: cognifly-test/github-odczyt/<firma> (wartość wpisuje admin).
    for (const f of [api, dostarczenia]) f.addToRolePolicy(odczytSekretow('github-odczyt'));
    for (const f of [przetwarzanie, eskalacja]) {
      f.addToRolePolicy(odczytSekretow('discord')); // webhooki Discorda cognifly-test/discord/*
      f.addToRolePolicy(wysylkaSes);
    }
    przetwarzanie.addToRolePolicy(new PolicyStatement({
      actions: ['scheduler:CreateSchedule'],
      resources: [this.formatArn({ service: 'scheduler', resource: 'schedule', resourceName: `${NAZWA_GRUPY}/*`, arnFormat: ArnFormat.SLASH_RESOURCE_NAME })],
    }));
    przetwarzanie.addToRolePolicy(new PolicyStatement({
      effect: Effect.ALLOW, actions: ['iam:PassRole'], resources: [schedulerRola.roleArn],
      conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
    }));
    przetwarzanie.node.addDependency(grupa);

    // --- Platforma: hub zdarzeń (wspólny) i Tożsamość ---
    const hub = EventBus.fromEventBusArn(this, 'Hub', ssm(this, 'hub/arn'));
    const envTozsamosci = { COGNIFLY_TABELA: NAZWA_TABELI, TOZSAMOSC_URL: adresTozsamosci };
    const tozsamoscZdarzenia = wspolne('TozsamoscZdarzenia', 'tozsamosc/zdarzenia.ts', envTozsamosci);
    const uzgodnij = wspolne('TozsamoscUzgodnij', 'tozsamosc/uzgodnij.ts', envTozsamosci, undefined, Duration.minutes(5));
    for (const f of [tozsamoscZdarzenia, uzgodnij]) tabela.grantReadWriteData(f);
    uzgodnij.addToRolePolicy(new PolicyStatement({
      // Wartość SSM to już pełny wzorzec zasobu .../*/*/int/*.
      actions: ['execute-api:Invoke'], resources: [ssm(this, 'tozsamosc/int-invoke-arn')],
    }));
    const dlqTozsamosci = new Queue(this, 'DlqTozsamosci', {
      queueName: `${PREFIKS}-tozsamosc-dlq`,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const regulaTozsamosci = new Rule(this, 'RegulaTozsamosci', {
      ruleName: `${PREFIKS}-tozsamosc`,
      eventBus: hub,
      eventPattern: { source: ['tozsamosc'], detailType: TYPY_TOZSAMOSCI },
      targets: [new LambdaFunction(tozsamoscZdarzenia, { deadLetterQueue: dlqTozsamosci, retryAttempts: 4 })],
    });
    // Uzgadnianie: co godzinę (szyna domyślna) i po wdrożeniu, gdy zmieni się funkcja.
    new Rule(this, 'RegulaUzgodnij', {
      ruleName: `${PREFIKS}-uzgodnij`,
      schedule: Schedule.rate(Duration.hours(1)),
      targets: [new LambdaFunction(uzgodnij, { retryAttempts: 2 })],
    });
    // Runs as late as possible: more dependencies are added after the API.
    const wyzwalacz = new Trigger(this, 'UzgodnijPoWdrozeniu', {
      handler: uzgodnij,
      executeAfter: [tabela],
      timeout: Duration.minutes(5),
    });
    // Reguła woła funkcję bez kwalifikatora; wyzwalacz woła wersję przez IAM (`:*`).
    Annotations.of(uzgodnij).acknowledgeWarning('@aws-cdk/aws-lambda:addPermissionsToVersionOrAlias',
      'Version is invoked only by the trigger provider, whose role allows <fn>:*');

    // --- Heartwood (tylko z kontekstem `heartwood`):
    //     praca -> rejestr, zdarzenia -> zadania ---
    // Funkcje i kolejka Heartwood trafiają niżej do pętli alarmów.
    const funkcjeHeartwood: Record<string, NodejsFunction> = {};
    const kolejkiHeartwood: Record<string, Queue> = {};
    const regulyHeartwood: Rule[] = [];
    if (heartwood) {
      const env = { HEARTWOOD_INT: adresyInt(heartwood), COGNIFLY_TABELA: NAZWA_TABELI };
      const praca = zTrybem(wspolne('HeartwoodPraca', 'heartwood/strumien.ts', env));
      const zdarzenia = zTrybem(wspolne('HeartwoodZdarzenia', 'heartwood/zdarzenia.ts', { ...env, COGNIFLY_NADAWCA: nadawca }));
      const dlqHeartwood = new Queue(this, 'DlqHeartwood', {
        queueName: `${PREFIKS}-heartwood-dlq`,
        retentionPeriod: Duration.days(14),
        enforceSSL: true,
      });
      Object.assign(funkcjeHeartwood, { HeartwoodPraca: praca, HeartwoodZdarzenia: zdarzenia });
      kolejkiHeartwood.Heartwood = dlqHeartwood;
      tabela.grantReadData(praca);
      tabela.grantReadWriteData(zdarzenia);
      zdarzenia.addToRolePolicy(odczytSekretow('discord'));
      zdarzenia.addToRolePolicy(wysylkaSes);
      const invokeInt = () => new PolicyStatement({
        actions: ['execute-api:Invoke'], resources: Object.values(heartwood).map((h) => `${h.intApiArn}/*/*/int/*`),
      });
      praca.addToRolePolicy(invokeInt());
      api.addToRolePolicy(invokeInt()); // GET /zadania/{id}/pliki reads work files
      praca.addEventSource(new DynamoEventSource(tabela, {
        startingPosition: StartingPosition.TRIM_HORIZON,
        reportBatchItemFailures: true, retryAttempts: 10, bisectBatchOnError: true,
        onFailure: new SqsDlq(dlqHeartwood),
      }));
      // New id and name: moving the rule to the hub replaces it, and
      // CloudFormation cannot replace a custom-named resource in place.
      regulyHeartwood.push(new Rule(this, 'RegulaHeartwoodHub', {
        ruleName: `${PREFIKS}-heartwood-hub`,
        eventBus: hub,
        eventPattern: { source: ['heartwood'], detailType: TYPY_HEARTWOOD },
        targets: [new LambdaFunction(zdarzenia, { deadLetterQueue: dlqHeartwood, retryAttempts: 2 })],
      }));
    }

    // --- Reguła szyny -> przetwarzanie ---
    new Rule(this, 'RegulaPrzetwarzania', {
      ruleName: `${PREFIKS}-przetwarzanie`,
      eventBus: szyna,
      eventPattern: { source: Match.prefix('cognifly.') as unknown as string[] },
      targets: [new LambdaFunction(przetwarzanie, { deadLetterQueue: dlq, retryAttempts: 2 })],
    });

    // --- Dostarczenia: sygnały z webhooka (osobne źródło, poza potokiem zdarzeń) + przegląd co 10 min ---
    new Rule(this, 'RegulaDostarczen', {
      ruleName: `${PREFIKS}-dostarczenia`,
      eventBus: szyna,
      eventPattern: { source: ['dostarczenia.github'] },
      targets: [new LambdaFunction(dostarczenia, { retryAttempts: 2 })],
    });
    const rolaPrzegladu = new Role(this, 'PrzegladDostarczenRola', {
      assumedBy: new ServicePrincipal('scheduler.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } }),
    });
    dostarczenia.grantInvoke(rolaPrzegladu);
    new CfnSchedule(this, 'PrzegladDostarczen', {
      name: `${PREFIKS}-dostarczenia`,
      scheduleExpression: 'rate(10 minutes)',
      flexibleTimeWindow: { mode: 'OFF' },
      target: { arn: dostarczenia.functionArn, roleArn: rolaPrzegladu.roleArn, input: '{}' },
    });

    // --- Cognito (stara pula) ---
    // Do usunięcia po przepięciu: logowanie idzie przez pulę Platformy,
    // pula i klient zostają tylko do sprzątania po udanym oknie.
    const pula = new UserPool(this, 'Pula', {
      userPoolName: `${PREFIKS}-uzytkownicy`,
      featurePlan: FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      // EMAIL_OTP wymaga wysyłki przez SES (DEVELOPER); nadawca z kontekstu, ta sama tożsamość SES co powiadomienia.
      email: UserPoolEmail.withSES({
        fromEmail: adresNadawcy(nadawca),
        sesRegion: 'eu-central-1',
        ...(domenaSes ? { sesVerifiedDomain: domenaSes } : {}),
      }),
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      autoVerify: { email: true },
      signInPolicy: { allowedFirstAuthFactors: { password: true, emailOtp: true } },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const klient = new UserPoolClient(this, 'Klient', {
      userPool: pula,
      userPoolClientName: `${PREFIKS}-klient`,
      generateSecret: false,
      disableOAuth: true,
      authFlows: { user: true }, // ALLOW_USER_AUTH (+ ALLOW_REFRESH_TOKEN_AUTH dodawany zawsze)
      preventUserExistenceErrors: true,
    });

    // --- HTTP API ---
    const wydawca = ssm(this, 'tozsamosc/issuer');
    const klientCognifly = ssm(this, 'tozsamosc/client-id/cognifly');
    const autoryzator = new HttpJwtAuthorizer('Autoryzator', wydawca, {
      jwtAudience: [klientCognifly],
      identitySource: ['$request.header.Authorization'],
    });
    const httpApi = new HttpApi(this, 'HttpApi', {
      apiName: `${PREFIKS}-api`,
      corsPreflight: {
        allowOrigins: ['*'],
        allowHeaders: ['authorization', 'content-type'],
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST],
      },
    });
    httpApi.addRoutes({
      path: '/webhook/github/{firma}',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('WebhookIntegracja', webhook),
    });
    const apiIntegracja = new HttpLambdaIntegration('ApiIntegracja', api);
    for (const [metoda, sciezka] of [
      [HttpMethod.GET, '/zdarzenia'], [HttpMethod.GET, '/zdarzenia/{id}'], [HttpMethod.GET, '/skrzynka'], [HttpMethod.GET, '/zadania/{id}'],
      [HttpMethod.GET, '/zadania/{id}/pliki'], [HttpMethod.POST, '/zadania/{id}/pliki'],
      [HttpMethod.POST, '/zadania/{id}/biore'], [HttpMethod.POST, '/zadania/{id}/przekaz'], [HttpMethod.POST, '/zadania/{id}/stan'],
      [HttpMethod.POST, '/zadania/{id}/odrzuc'], [HttpMethod.POST, '/zadania/{id}/usun'], [HttpMethod.POST, '/zadania/{id}/watek'],
      [HttpMethod.POST, '/zadania/{id}/akceptuj'], [HttpMethod.POST, '/zadania/{id}/do-poprawy'],
      [HttpMethod.GET, '/podsumowanie'], [HttpMethod.GET, '/ja'],
      [HttpMethod.POST, '/dostarczenia'], [HttpMethod.GET, '/dostarczenia/ocena'],
      [HttpMethod.GET, '/osoby'], [HttpMethod.POST, '/recenzje'],
    ] as const) {
      httpApi.addRoutes({ path: sciezka, methods: [metoda], integration: apiIntegracja, authorizer: autoryzator });
    }
    // Reconcile only once the new API, authorizer and hub rules exist:
    // its writes are the last step of the deploy.
    wyzwalacz.executeAfter(httpApi, regulaTozsamosci, ...regulyHeartwood);

    // --- Alarmy ---
    const alarmy = new Topic(this, 'Alarmy', { topicName: `${PREFIKS}-alarmy` });
    alarmy.addSubscription(new EmailSubscription(emailAlarmow));
    for (const [nazwa, f] of Object.entries({ Webhook: webhook, Przetwarzanie: przetwarzanie, Eskalacja: eskalacja, Api: api, Dostarczenia: dostarczenia,
      TozsamoscZdarzenia: tozsamoscZdarzenia, TozsamoscUzgodnij: uzgodnij, ...funkcjeHeartwood })) {
      new Alarm(this, `Alarm${nazwa}`, {
        alarmName: `${PREFIKS}-${nazwa.toLowerCase()}-bledy`,
        metric: f.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }),
        threshold: 0,
        evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new SnsAction(alarmy));
    }

    // Platforma Identity answered the API's licence check in a way that
    // points at a misconfiguration (handled 503, so the error alarm above
    // does not see it). Marker: ZLA_ODPOWIEDZ in serwer/src/api/dostepPlatformy.ts.
    const zlaOdpowiedz = new MetricFilter(this, 'FiltrTozsamoscZlaOdpowiedz', {
      logGroup: api.logGroup,
      filterPattern: FilterPattern.literal('"DOSTEP_ZLA_ODPOWIEDZ"'),
      metricNamespace: 'CogniFly',
      metricName: `${PREFIKS}-tozsamosc-zla-odpowiedz`,
      metricValue: '1',
    });
    new Alarm(this, 'AlarmTozsamoscZlaOdpowiedz', {
      alarmName: `${PREFIKS}-api-tozsamosc-zla-odpowiedz`,
      metric: zlaOdpowiedz.metric({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new SnsAction(alarmy));

    for (const [nazwa, q] of Object.entries({ Przetwarzanie: dlq, Eskalacja: dlqEskalacji, Tozsamosc: dlqTozsamosci, ...kolejkiHeartwood })) {
      new Alarm(this, `AlarmDlq${nazwa}`, {
        alarmName: `${PREFIKS}-${nazwa.toLowerCase()}-dlq`,
        metric: q.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5), statistic: 'Maximum' }),
        threshold: 0,
        evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new SnsAction(alarmy));
    }

    // --- Wyjścia ---
    const adresApi = httpApi.apiEndpoint;
    new CfnOutput(this, 'AdresApi', { value: adresApi });
    new CfnOutput(this, 'AdresWebhookGithub', { value: `${adresApi}/webhook/github/{firma}` });
    new CfnOutput(this, 'Region', { value: this.region });
    new CfnOutput(this, 'PulaCognito', { value: pula.userPoolId });
    new CfnOutput(this, 'KlientCognito', { value: klient.userPoolClientId });
    new CfnOutput(this, 'Wydawca', { value: wydawca });
    new CfnOutput(this, 'KlientCognifly', { value: klientCognifly });
    new CfnOutput(this, 'NazwaSzyny', { value: szyna.eventBusName });

    Tags.of(this).add('Project', 'cognifly');
  }
}
