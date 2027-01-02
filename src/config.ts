import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isDevice, unknownDeviceMessage } from './runner/device.js';
import { parseYamlOrExplain } from './yaml.js';

export const CONFIG_RELATIVE_PATH = path.join('.blastproof', 'config.yaml');

/**
 * Header names `llm.headers` may not set, compared in lower case (design
 * send-the-headers-a-gateway-requires, D2): the key's header, the Anthropic API
 * version the SDK's request format depends on, the request's own framing, and
 * the User-Agent the SDK replaces on every call.
 */
export const RESERVED_LLM_HEADERS: readonly string[] = [
  'authorization',
  'x-api-key',
  'anthropic-version',
  'content-type',
  'content-length',
  'host',
  // The SDK's calls send their own and it wins, so a value here would never be sent.
  'user-agent',
];

const llmSchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'ollama']).default('anthropic'),
  model: z.string().min(1).optional(),
  api_key_env: z.string().min(1).optional(),
  base_url: z.string().url().optional(),
  /**
   * Seconds a single model call may take before it is aborted and the run stops
   * (design bound-every-model-call, D2). Optional: undefined takes the provider's
   * default from `DEFAULT_TIMEOUT_SECONDS`, because only the user knows how fast
   * their local hardware is. Coerced, since `BLASTPROOF_LLM_TIMEOUT_S` is text.
   */
  timeout_s: z.coerce.number().positive().optional(),
  /**
   * Fields merged into every request body for an OpenAI-compatible endpoint
   * (design route-a-gateway-from-the-config, D1): a gateway's own extensions,
   * such as OpenRouter's `provider` routing, which the SDK does not know. The
   * fields blastproof sets always win (D2). Opaque on purpose: its keys are the
   * gateway's API, not ours.
   */
  extra_body: z.record(z.unknown()).optional(),
  /**
   * Headers sent with every model request, for a gateway that requires its own
   * (design send-the-headers-a-gateway-requires, D1). A value may hold
   * `{{env.VAR}}`, substituted in `createModel` (D3). Opaque like `extra_body`,
   * except for the names in `RESERVED_LLM_HEADERS` (D2).
   */
  headers: z.record(z.string().min(1), z.string()).optional(),
}).superRefine((llm, ctx) => {
  // design send-the-headers-a-gateway-requires, D2: the SDK spreads these after
  // its own, so a reserved name would replace the key or the request's framing.
  const seen = new Map<string, string>();
  for (const name of Object.keys(llm.headers ?? {})) {
    // The SDK lowercases names, so the last of two spellings would win unseen.
    const earlier = seen.get(name.toLowerCase());
    if (earlier !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['headers', name],
        message: `the header "${name}" is also set as "${earlier}"; header names ignore letter case. Keep one.`,
      });
    }
    seen.set(name.toLowerCase(), name);
    if (RESERVED_LLM_HEADERS.includes(name.toLowerCase())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['headers', name],
        message:
          `the header "${name}" cannot be set here: blastproof sets it. ` +
          (/^(authorization|x-api-key)$/i.test(name)
            ? llm.provider === 'ollama'
              ? 'provider: ollama sends no key; for a gateway that needs one, use provider: openai with llm.base_url ' +
                'and point llm.api_key_env at its token.'
              : 'The credential is the variable llm.api_key_env names; point it at the token the gateway expects' +
                (llm.provider === 'anthropic' ? ' (sent as x-api-key), or use provider: openai to send it as a bearer token.' : '.')
            : name.toLowerCase() === 'user-agent'
              ? 'The AI SDK sets its own on every request, so a value here would never be sent. Remove it from llm.headers.'
              : 'Remove it from llm.headers.'),
      });
    }
  }
  // design route-a-gateway-from-the-config, D3: the Anthropic API rejects unknown
  // fields, so this would fail on the first call; say so when the file loads.
  if (llm.extra_body !== undefined && llm.provider === 'anthropic') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['extra_body'],
      message:
        'applies only to the OpenAI-compatible providers (openai, ollama); the Anthropic API rejects unknown fields. ' +
        'Remove llm.extra_body, or reach the model through a gateway with provider: openai and llm.base_url.',
    });
  }
});

/** A name from Playwright's device registry, checked at load time (design a-test-names-its-device, D2). */
export const deviceSchema = z.string().superRefine((name, ctx) => {
  if (!isDevice(name)) ctx.addIssue({ code: 'custom', message: unknownDeviceMessage(name) });
});

const browserSchema = z.object({
  headless: z.boolean().default(true),
  /**
   * Bounds every wait: resolving a target element on the accessibility tree, and
   * navigating. An explicit per-call Playwright timeout always overrides
   * `page.setDefaultTimeout()`, so this must be threaded through the action
   * context rather than relied on ambiently (design D2, runner/actions.ts).
   */
  timeout_ms: z.number().int().positive().default(30_000),
  /**
   * Caps accessibility-tree lines sent to the model per snapshot. Optional:
   * undefined lets `runner/snapshot.ts`'s own default (200) apply, so a config
   * that never mentions this behaves exactly as before it existed.
   */
  max_snapshot_lines: z.number().int().positive().optional(),
  /**
   * The device every test runs as unless its file names its own (spec
   * device-emulation). Optional: undefined is Playwright's desktop default, so a
   * config that never mentions it behaves exactly as before it existed.
   */
  device: deviceSchema.optional(),
});

/**
 * A run's budget and deadline (spec run-budget). Every field is optional and
 * independent; an absent field never binds, so a run with no `budget:` section
 * at all behaves exactly as it does today (design: inert by default). Coerced
 * from strings too, since an env override (`BLASTPROOF_MAX_*`) arrives as text.
 */
const budgetSchema = z.object({
  max_llm_calls: z.coerce.number().int().positive().optional(),
  max_tokens: z.coerce.number().int().positive().optional(),
  /** Seconds, not milliseconds, to match how a human would set a deadline. */
  max_duration_s: z.coerce.number().positive().optional(),
});

/**
 * An opt-in decision model asked before the LLM judge (design
 * a-decision-model-judges-first, D1). Its own section rather than a field of
 * `llm:`, whose every field describes the one LLM provider: a decision model has
 * its own endpoint, key and API, and inherits neither `llm.base_url` nor
 * `extra_body`. `model` has no default: the measured models sit on an `alpha`
 * endpoint, and a name that may be retired is better written by the user. Coerced,
 * since `BLASTPROOF_FIRST_JUDGE_THRESHOLD` is text.
 */
const firstJudgeSchema = z.object({
  model: z.string().min(1),
  api_key_env: z.string().min(1).default('OPENROUTER_API_KEY'),
  threshold: z.coerce
    .number()
    .gt(0, 'must be a probability above 0')
    .lt(1, 'must be a probability below 1')
    .default(0.7),
});

const cookieSchema = z.object({
  name: z.string().min(1),
  value: z.string(),
  domain: z.string().optional(),
  path: z.string().optional(),
  url: z.string().optional(),
});

/** One way to sign in. */
const authRecipeFields = z.object({
  steps: z.array(z.string().min(1)).min(1).optional(),
  storage_state: z.string().min(1).optional(),
  headers: z.record(z.string()).optional(),
  cookies: z.array(cookieSchema).min(1).optional(),
  verify: z.string().min(1).optional(),
  /**
   * The page a session with no login journey is verified on (design
   * judge-verify-for-every-session, D2). A path, so it cannot name another origin.
   */
  verify_at: z.string().startsWith('/', 'must be a path of the application, such as /account').optional(),
  cache: z.boolean().default(false),
});

/** The strategies a recipe configures; one is right, and `headers` with `cookies` is one. */
export function authStrategies(value: Partial<z.infer<typeof authRecipeFields>>): string[] {
  const present: string[] = [];
  if (value.steps) present.push('steps');
  if (value.storage_state) present.push('storage_state');
  if (value.headers || value.cookies) {
    present.push([value.headers && 'headers', value.cookies && 'cookies'].filter(Boolean).join('+'));
  }
  return present;
}

/**
 * Exactly one strategy. None is accepted only where named roles stand alone, so
 * not beside a `verify` or a `cache`: those say a default session was meant, and
 * without its strategy every test that names no role would run signed out.
 */
function checkStrategies(value: z.infer<typeof authRecipeFields>, ctx: z.RefinementCtx, hasRoles = false): void {
  const present = authStrategies(value);
  if (present.length === 0 && !(hasRoles && value.verify === undefined && !value.cache)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'configure one auth strategy: steps (login journey), storage_state (captured session), or headers/cookies',
    });
  }
  if (present.length > 1) {
    // Silently preferring one would make a typo look like it worked.
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `configure exactly one auth strategy, found ${present.join(' and ')}`,
    });
  }
  if (value.verify_at !== undefined && (value.steps || value.verify === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['verify_at'],
      message: value.steps
        ? 'does not apply to a login journey (steps), which is verified on the page it ends on; remove it'
        : 'names the page verify is judged on, and there is no verify; add one, or remove it',
    });
  }
}

const authRecipeSchema = authRecipeFields.superRefine((value, ctx) => checkStrategies(value, ctx));

/**
 * Authentication. The recipe at the top is the default session, chosen by which
 * field is present (design D2): a plain-English login journey, a previously
 * captured storage state, or static headers/cookies. All three converge on one
 * authenticated session (D1). `roles` names others a test can ask for (design
 * sign-in-as-a-named-role, D1), and may stand alone.
 */
const authSchema = authRecipeFields
  .extend({ roles: z.record(z.string().min(1), authRecipeSchema).optional() })
  .superRefine((value, ctx) => checkStrategies(value, ctx, Object.keys(value.roles ?? {}).length > 0));

/**
 * A route as a URL path: a leading slash and no glob metacharacter. `routes:`
 * globs are repository-relative (`src/cart/**`), so the leading slash is what
 * tells the two shapes apart.
 */
const ROUTE_SHAPED = /^\/[^*?]*$/;

/**
 * A source path, or a glob over one: a wildcard, or any file extension.
 *
 * Deliberately not a list of known extensions. The first version of this check
 * enumerated `.ts`, `.vue`, `.py` and a dozen more, and missed the very first
 * real config it was pointed at — this repository's own, whose sources are
 * `.html`. Enumerating the world's file types is a losing game; a trailing
 * extension is the property that actually distinguishes a file from a route.
 */
const FILE_SHAPED = /[*?]|\.[a-z0-9]{1,8}$/i;

/** One `routes:` entry that reads as written the other way round. */
export interface InvertedRouteEntry {
  /** The key, which reads as a route rather than as a file glob. */
  key: string;
  /** The first value under it reading as a source path — the correction's other half. */
  file: string;
}

/**
 * Finds `routes:` entries written the other way round — a route mapped to the
 * files behind it, rather than a file glob mapped to the routes it can reach.
 *
 * The inverted form type-checks perfectly: both halves are still a string keying
 * a list of strings, so it parses, and then every changed file matches nothing.
 * The whole diff is reported as unclassified, `--impacted` selects no tests, and
 * the run is green having exercised nothing — the failure looks exactly like a
 * diff that affected no page. Nor is writing it inverted carelessness: the key
 * is named `routes`, and a test file's own `routes:` genuinely *is* a list of
 * routes (`runner/testfile.ts`), so the two meanings sit one file apart.
 *
 * Both halves must look wrong before this accuses. A route may legitimately hold
 * a wildcard (`/products/*`), and that on its own proves nothing.
 */
export function findInvertedRouteEntries(routes: Record<string, string[]>): InvertedRouteEntry[] {
  const inverted: InvertedRouteEntry[] = [];
  for (const [key, values] of Object.entries(routes)) {
    if (!ROUTE_SHAPED.test(key)) continue;
    const file = values.find((value) => FILE_SHAPED.test(value));
    if (file !== undefined) inverted.push({ key, file });
  }
  return inverted;
}

/**
 * One named place the suite can run (design name-the-environments-a-suite-runs-in,
 * D1): the settings that differ between a local server, a preview and staging.
 * Each one given replaces the top-level setting whole, and one left out keeps it.
 */
const environmentSchema = z.object({
  base_url: z.string().url(),
  allowed_origins: z.array(z.string().url()).optional(),
  auth: authSchema.optional(),
});

const configSchema = z.object({
  base_url: z.string().url(),
  llm: llmSchema.default({}),
  browser: browserSchema.default({}),
  routes: z
    .record(z.array(z.string()))
    .superRefine((value, ctx) => {
      const inverted = findInvertedRouteEntries(value);
      const first = inverted[0];
      if (!first) return;
      // Refusing is the point: accepting it produces a green run that selected no
      // tests, which reads as "nothing was affected" rather than as a broken map.
      const others = inverted.length > 1 ? ` (and ${inverted.length - 1} more)` : '';
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          `is the wrong way round${others} — the key is the file glob, the value is the routes it affects.\n` +
          `      found:    "${first.key}": ["${first.file}"]\n` +
          `      expected: "${first.file}": ["${first.key}"]`,
      });
    })
    .optional(),
  /** Globs for files knowingly irrelevant to any route (docs, CI config, licences). */
  ignore: z.array(z.string()).optional(),
  /**
   * Origins the agent may navigate to besides `base_url`'s own — a separate auth
   * host, a payment provider. Crossing to a third party during a test is a real
   * decision and belongs in a reviewed file, not in a model's choice (design D1).
   */
  allowed_origins: z.array(z.string().url()).optional(),
  auth: authSchema.optional(),
  max_retries_per_step: z.number().int().min(1).default(3),
  /**
   * How many tests may run at once (design tests-in-parallel, D1). Defaults to
   * 1 — tests are journeys driven against one running application, and whether
   * two of them can run at the same time is a property of that application and
   * those tests, not of the runner. Opted into by the person who knows.
   */
  concurrency: z.number().int().min(1, 'concurrency must be at least 1').default(1),
  /**
   * Replays the actions of a step that passed instead of asking the model again
   * (design replay-the-actions-of-a-passing-step, D8). Off by default: a gate
   * must not start deciding differently on an upgrade. `BLASTPROOF_REPLAY` is
   * text, so the two words a boolean is written with are read as one.
   */
  replay: z
    .preprocess((value) => (value === 'true' ? true : value === 'false' ? false : value), z.boolean())
    .default(false),
  budget: budgetSchema.optional(),
  first_judge: firstJudgeSchema.optional(),
  /** Named environments, one of them selected per run by `--environment` (design D1). */
  environments: z.record(z.string().min(1), environmentSchema).optional(),
});

export type BlastproofConfig = z.infer<typeof configSchema> & {
  /**
   * The name of the environment this configuration was resolved for. Set by
   * `loadConfig`, never read from the file.
   */
  environment?: string;
};
export type LlmConfig = BlastproofConfig['llm'];
export type BrowserConfig = BlastproofConfig['browser'];
export type AuthConfig = NonNullable<BlastproofConfig['auth']>;
/** One way to sign in: the default session's, or a role's. */
export type AuthRecipe = Omit<AuthConfig, 'roles'>;
export type BudgetConfig = NonNullable<BlastproofConfig['budget']>;
export type FirstJudgeConfig = NonNullable<BlastproofConfig['first_judge']>;

/**
 * Environment overrides, one entry per settable field (design D2). `base_url` (the
 * app under test) and `llm.base_url` (the provider endpoint) are deliberately kept
 * apart by name: silently overriding the wrong one would point the browser at an
 * LLM gateway, and that failure is baffling to debug.
 */
export const ENV_OVERRIDES: Record<string, readonly [string] | readonly [string, string]> = {
  BLASTPROOF_BASE_URL: ['base_url'],
  BLASTPROOF_LLM_PROVIDER: ['llm', 'provider'],
  BLASTPROOF_LLM_MODEL: ['llm', 'model'],
  BLASTPROOF_LLM_BASE_URL: ['llm', 'base_url'],
  BLASTPROOF_LLM_API_KEY_ENV: ['llm', 'api_key_env'],
  BLASTPROOF_LLM_TIMEOUT_S: ['llm', 'timeout_s'],
  BLASTPROOF_MAX_LLM_CALLS: ['budget', 'max_llm_calls'],
  BLASTPROOF_MAX_TOKENS: ['budget', 'max_tokens'],
  BLASTPROOF_MAX_DURATION_S: ['budget', 'max_duration_s'],
  BLASTPROOF_FIRST_JUDGE_MODEL: ['first_judge', 'model'],
  BLASTPROOF_FIRST_JUDGE_THRESHOLD: ['first_judge', 'threshold'],
  BLASTPROOF_BROWSER_DEVICE: ['browser', 'device'],
  BLASTPROOF_REPLAY: ['replay'],
};

export interface OverrideResult {
  /** Parsed config with environment values merged in, before validation. */
  data: Record<string, unknown>;
  /** Names of the variables that actually contributed, for error attribution. */
  applied: string[];
}

/**
 * Merges environment overrides into the parsed YAML *before* zod runs (design D4),
 * so an invalid override fails with the same actionable error as an invalid file
 * and per-field defaulting still applies. Pure; `env` is injectable for tests.
 * An empty string counts as unset, so `FOO=` in a CI matrix never blanks a value.
 */
export function applyEnvOverrides(
  data: unknown,
  env: Record<string, string | undefined> = process.env,
): OverrideResult {
  const merged: Record<string, unknown> =
    data && typeof data === 'object' ? { ...(data as Record<string, unknown>) } : {};
  const applied: string[] = [];

  for (const [variable, keyPath] of Object.entries(ENV_OVERRIDES)) {
    const value = env[variable];
    if (value === undefined || value === '') continue;

    if (keyPath.length === 1) {
      merged[keyPath[0]!] = value;
    } else {
      const [section, field] = keyPath as [string, string];
      const current = merged[section];
      merged[section] = {
        ...(current && typeof current === 'object' ? (current as Record<string, unknown>) : {}),
        [field]: value,
      };
    }
    applied.push(variable);
  }

  // design send-the-headers-a-gateway-requires, D4: a JSON object, replacing
  // the map rather than merging into it, as every other override replaces.
  const headers = env[LLM_HEADERS_VARIABLE];
  if (headers !== undefined && headers !== '') {
    const llm = merged.llm;
    merged.llm = {
      ...(llm && typeof llm === 'object' ? (llm as Record<string, unknown>) : {}),
      headers: parseHeadersOverride(headers),
    };
    applied.push(LLM_HEADERS_VARIABLE);
  }

  return { data: merged, applied };
}

/** Selects a named environment; the `--environment` flag wins over it (design D2). */
export const ENVIRONMENT_VARIABLE = 'BLASTPROOF_ENVIRONMENT';

/**
 * Lays the named environment's settings over the parsed file, before the
 * `BLASTPROOF_*` overrides, which win over the file whatever part of it a value
 * came from (design D2). An unknown name is an error: falling back to the
 * top-level settings would run the suite against the wrong application.
 */
function applyEnvironment(data: unknown, name: string, from: string): Record<string, unknown> {
  const file = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const declared =
    file.environments && typeof file.environments === 'object' && !Array.isArray(file.environments)
      ? (file.environments as Record<string, unknown>)
      : {};
  if (!Object.hasOwn(declared, name)) {
    const names = Object.keys(declared);
    throw new ConfigError(
      `Unknown environment "${name}" (from ${from}). ` +
        (names.length > 0
          ? `${CONFIG_RELATIVE_PATH} defines: ${names.join(', ')}.`
          : `${CONFIG_RELATIVE_PATH} defines none; add it under environments:, with a base_url.`),
    );
  }
  const chosen = declared[name];
  // Anything but a map is the schema's to report, with the path of the entry.
  if (!chosen || typeof chosen !== 'object' || Array.isArray(chosen)) return file;
  const merged = { ...file };
  for (const key of Object.keys(environmentSchema.shape)) {
    const value = (chosen as Record<string, unknown>)[key];
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** The override for `llm.headers`, set apart from `ENV_OVERRIDES` because its value is JSON, not text. */
export const LLM_HEADERS_VARIABLE = 'BLASTPROOF_LLM_HEADERS';

function parseHeadersOverride(raw: string): Record<string, string> {
  const invalid = (why: string) =>
    new ConfigError(
      `Invalid ${LLM_HEADERS_VARIABLE}: ${why}. Set it to a JSON object of header names to text values, ` +
        `e.g. ${LLM_HEADERS_VARIABLE}='{"x-gateway-session":"ci"}'.`,
    );
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // The text may hold a credential, so the parser's message, which can quote it, is not repeated.
    throw invalid('it is not valid JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('it is not a JSON object');
  }
  const names = Object.entries(value).filter(([, v]) => typeof v !== 'string').map(([k]) => k);
  if (names.length > 0) throw invalid(`the value of ${names.map((n) => `"${n}"`).join(', ')} is not text`);
  return value as Record<string, string>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
}

/** Unwraps `.optional()`, `.default()` and `.superRefine()` (which `authSchema`
 *  uses) down to the plain object schema underneath, or `undefined` when the
 *  field isn't an object at all (a string, a record, an array — nothing to
 *  recurse into). */
function unwrapToObjectSchema(schema: z.ZodTypeAny): z.ZodObject<z.ZodRawShape> | undefined {
  let current: z.ZodTypeAny = schema;
  for (;;) {
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
      current = current.unwrap();
    } else if (current instanceof z.ZodDefault) {
      current = current.removeDefault();
    } else if (current instanceof z.ZodEffects) {
      current = current.innerType();
    } else {
      break;
    }
  }
  return current instanceof z.ZodObject ? current : undefined;
}

/**
 * The section schema under each name when `schema` is a map of names to
 * sections (`environments:`, `auth.roles:`), or `undefined`.
 */
function sectionsOf(schema: z.ZodTypeAny): z.ZodTypeAny | undefined {
  const inner = schema instanceof z.ZodOptional ? schema.unwrap() : schema;
  return inner instanceof z.ZodRecord && unwrapToObjectSchema(inner.valueSchema) ? inner.valueSchema : undefined;
}

/**
 * Finds keys present in `data` that `schema` does not recognise, recursing into
 * nested sections (`llm`, `browser`, `budget`, `auth`, `first_judge` — design task 3.2) so a key
 * misplaced inside one of them is caught too. `routes:` is a `z.record` (behind a
 * refinement), not a `z.object`, so its keys (route globs, not schema fields) are
 * deliberately never flagged: `unwrapToObjectSchema` unwraps the refinement and
 * then only recurses into an actual object schema.
 */
export function findUnknownConfigKeys(
  data: unknown,
  schema: z.ZodTypeAny = configSchema,
  path: string[] = [],
): string[] {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return [];
  // In a map of names to sections a name is the user's, and a key inside is ours.
  const section = sectionsOf(schema);
  if (section) {
    return Object.entries(data).flatMap(([name, value]) => findUnknownConfigKeys(value, section, [...path, name]));
  }
  const object = unwrapToObjectSchema(schema);
  if (!object) return [];

  const shape = object.shape;
  const warnings: string[] = [];
  for (const key of Object.keys(data as Record<string, unknown>)) {
    const fieldPath = [...path, key];
    const fieldSchema = shape[key];
    if (!fieldSchema) {
      warnings.push(fieldPath.join('.'));
      continue;
    }
    warnings.push(...findUnknownConfigKeys((data as Record<string, unknown>)[key], fieldSchema, fieldPath));
  }
  return warnings;
}

/** The sentences of an `auth` recipe, the default one's or a role's, in any environment. */
function isAuthSentence(keys: readonly string[]): boolean {
  const own = keys[0] === 'environments' ? keys.slice(2) : keys;
  const field = own[1] === 'roles' ? own.slice(3) : own.slice(1);
  return own[0] === 'auth' && field.length === 1 && (field[0] === 'steps' || field[0] === 'verify');
}

/**
 * Loads and validates `.blastproof/config.yaml` from `cwd`.
 * Throws ConfigError with an actionable message on any problem.
 */
export async function loadConfig(
  cwd: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  /** `--environment`; absent, `BLASTPROOF_ENVIRONMENT` decides (design D2). */
  environmentFlag?: string,
): Promise<BlastproofConfig> {
  const configPath = path.join(cwd, CONFIG_RELATIVE_PATH);

  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch {
    throw new ConfigError(
      `No config found at ${CONFIG_RELATIVE_PATH}. Run \`blastproof init\` to scaffold one.`,
    );
  }

  let data: unknown;
  try {
    const parsed = parseYamlOrExplain(raw, CONFIG_RELATIVE_PATH, isAuthSentence);
    data = parsed.data;
    for (const warning of parsed.warnings) console.warn(`warning: ${warning}`);
    // Located and not quoted, as every message about this file is (#224): a
    // login step can hold a literal password.
    for (const { field, line, column } of parsed.cuts) {
      console.warn(
        `warning: ${CONFIG_RELATIVE_PATH} at line ${line}, column ${column}: " #" starts a comment in YAML, so the ` +
          `"${field}" text before it is cut short there. Quote the whole value to keep the rest.`,
      );
    }
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }

  // An empty variable counts as unset, as it does for every override; an empty
  // flag was typed, so it is an unknown name.
  const environment = environmentFlag ?? (env[ENVIRONMENT_VARIABLE] || undefined);
  if (environment !== undefined) {
    data = applyEnvironment(
      data,
      environment,
      environmentFlag !== undefined ? '--environment' : ENVIRONMENT_VARIABLE,
    );
  }

  const { data: merged, applied } = applyEnvOverrides(data ?? {}, env);

  if (environment === undefined && Object.hasOwn(merged, 'environment')) {
    console.warn(
      `warning: ${CONFIG_RELATIVE_PATH} cannot choose its own environment, so 'environment:' has no effect. ` +
        `Name one per run with --environment or ${ENVIRONMENT_VARIABLE}.`,
    );
    delete merged.environment;
  }

  const parts = [
    ...(environment !== undefined ? [`environment "${environment}"`] : []),
    ...(applied.length > 0 ? [`with overrides from ${applied.join(', ')}`] : []),
  ];
  const source = parts.length > 0 ? `${CONFIG_RELATIVE_PATH} (${parts.join(', ')})` : CONFIG_RELATIVE_PATH;

  const result = configSchema.safeParse(merged);
  if (!result.success) {
    // The file may be perfectly valid and an override the culprit; saying only
    // "invalid config.yaml" would send the user hunting through a correct file.
    throw new ConfigError(`Invalid ${source}:\n${formatIssues(result.error)}`);
  }

  // An unknown key is silently discarded by a plain z.object (design D5, spec
  // preflight): a config written for a newer blastproof must still run on an
  // older one, so this warns and keeps going rather than failing.
  for (const key of findUnknownConfigKeys(merged)) {
    console.warn(
      `warning: unknown config key '${key}' in ${source} — this version of blastproof does not ` +
        'recognise it, so it has no effect.',
    );
  }

  return environment === undefined ? result.data : { ...result.data, environment };
}
