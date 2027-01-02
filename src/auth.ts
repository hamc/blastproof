import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { authStrategies, type AuthConfig, type AuthRecipe } from './config.js';
import type { AgentBrain } from './llm/brain.js';
import type { AssertJudgment } from './llm/schemas.js';
import { allowedOriginsFor, describeBoundary, isOriginAllowed, type PageLike } from './runner/actions.js';
import { RunStoppedError } from './runner/budget.js';
import { SecretsMask, substituteEnv } from './runner/env.js';
import { defaultSnapshot, executeTest, waitForSettled, type ExecutorEvent } from './runner/executor.js';
import { withoutRefs } from './runner/snapshot.js';
import { deviceOptions } from './runner/device.js';
import {
  captureSession,
  isSessionStorageSeed,
  seedSessionStorageInto,
  type EvaluatingPage,
  type SeedableContext,
  type SessionStorageSeed,
  type StorageState,
} from './session-capture.js';

export type { StorageState } from './session-capture.js';

/** Where a captured session is cached when `auth.cache` is enabled (design D9). */
export const AUTH_STATE_RELATIVE_PATH = path.join('.blastproof', '.auth-state.json');

/** A role under `auth.roles`, or `undefined` for the default session. */
export type Role = string | undefined;

/** Which session a test asks for: `false` is none (design sign-in-as-a-named-role, D2). */
export function roleOf(test: { auth: boolean | string }): Role | false {
  return test.auth === true ? undefined : test.auth;
}

/** The recipe a role signs in with, or `undefined` when none is configured for it. */
export function recipeOf(auth: AuthConfig | undefined, role: Role): AuthRecipe | undefined {
  if (!auth) return undefined;
  if (role !== undefined) return Object.hasOwn(auth.roles ?? {}, role) ? auth.roles![role] : undefined;
  return authStrategies(auth).length > 0 ? auth : undefined;
}

/** Every recipe configured, the default's and each role's, for the run's mask. */
export function allRecipes(auth: AuthConfig | undefined): { role: Role; recipe: AuthRecipe }[] {
  if (!auth) return [];
  const named = Object.entries(auth.roles ?? {}).map(([role, recipe]) => ({ role, recipe }));
  return [{ role: undefined, recipe: auth }, ...named];
}

/**
 * The sessions a selection needs, each once: a role no selected test names is
 * not signed in as (designs skip-a-login-nothing-selected-needs D1,
 * sign-in-as-a-named-role D3).
 */
export function rolesNeeded(auth: AuthConfig | undefined, tests: { auth: boolean | string }[]): Role[] {
  const roles = new Set(tests.map(roleOf).filter((role): role is Role => role !== false));
  return [...roles].filter((role) => recipeOf(auth, role) !== undefined);
}

/** Why a test's `auth:` cannot be satisfied, or `undefined`. Checked when the test loads (D2). */
export function unknownRole(
  auth: AuthConfig | undefined,
  test: { auth: boolean | string },
  environment?: string,
): string | undefined {
  const role = roleOf(test);
  if (role === false || role === undefined || recipeOf(auth, role)) return undefined;
  const names = Object.keys(auth?.roles ?? {});
  // An environment's `auth` replaces the top-level one, roles included.
  const where = environment === undefined ? '' : ` in environment ${environment}`;
  return (
    `auth: names the role "${role}", ` +
    (names.length > 0
      ? `and the config's auth.roles defines${where}: ${names.join(', ')}.`
      : `and the config defines no auth.roles${where}.`)
  );
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

/**
 * The single internal contract every strategy produces (design D1). Consumers seed
 * a browser context with it and never learn how the session was obtained.
 */
export interface AuthSession {
  storageState?: StorageState;
  extraHTTPHeaders?: Record<string, string>;
  /**
   * Session storage of the origin the login ended on. Playwright's storage state
   * has no place for it, so it is seeded by {@link seedContext} instead
   * (design carry-the-whole-session, D3).
   */
  sessionStorage?: SessionStorageSeed;
  /**
   * The page the login ended on, where a cached session is judged again: a path
   * on `base_url`'s origin, or a whole address on another (design
   * judge-verify-for-every-session, D2).
   */
  endedOn?: string;
  /**
   * The origin of `base_url` at the login, kept when {@link endedOn} is a whole
   * address: that page says nothing about an application that has moved since.
   */
  signedInFor?: string;
}

/** Narrow Playwright subset the authenticator needs; real objects are compatible. */
export interface ContextLike extends SeedableContext {
  newPage(): Promise<PageLike & EvaluatingPage>;
  storageState(options?: { indexedDB?: boolean }): Promise<StorageState>;
  close(): Promise<void>;
}

export interface BrowserLike {
  newContext(options?: Record<string, unknown>): Promise<ContextLike>;
}

export interface AuthenticateOptions {
  auth: AuthRecipe;
  /**
   * The role this recipe is for, `undefined` for the default session. Required
   * for the reason `environment` is: left out at one caller, an admin's session
   * would be cached as the default one, and every other test would run as admin.
   */
  role: Role;
  cwd: string;
  /**
   * The environment the run is for, when one was named. A cached session is
   * reused only for the environment it was captured in (design
   * name-the-environments-a-suite-runs-in, D3). Required for the reason
   * `timeoutMs` is: left unset at one caller, staging's cookies would be cached
   * as nobody's and seed a local run.
   */
  environment: string | undefined;
  baseUrl: string;
  browser: BrowserLike;
  brain: AgentBrain;
  maxRetries?: number;
  /** Extra origins the login journey may reach (an external identity provider). */
  allowedOrigins?: string[];
  /** Told the origin of each frame a snapshot left out (design show-frames-from-declared-origins, D3). */
  onHiddenFrame?: (origin: string) => void;
  /** Told the origin of each native dialog dismissed unseen (design answer-native-dialogs, D5). */
  onHiddenDialog?: (origin: string | undefined) => void;
  /**
   * The run's mask. The credential typed here stays dangerous for the whole run —
   * an authenticated page can echo it during any later test — so it must be
   * registered where every prompt can see it, not in a mask discarded at login.
   */
  mask: SecretsMask;
  /** Injectable snapshotter, mirroring the executor, so tests need no browser. */
  snapshot?: (page: PageLike) => Promise<string>;
  /**
   * The configured `browser.timeout_ms` (design D1/D2, browser-patience): bounds
   * resolving a target element and navigation during the login journey, exactly as
   * for any other test. A login page is the worst place for this gap to survive —
   * a slow hydration here fails the whole run (exit 2), not one test.
   *
   * Required, not optional — same reasoning as {@link AuthenticateOptions.mask}
   * and as `budget` on `createBrain`/`createPlanner` (spec run-budget): this is
   * the second time an optional field meant to close a gap discovered at one call
   * site was silently left unset at another (`plan`'s budget, then here). Unlike
   * `budget`, there is no meaningful "unset" value for a wait — every real caller
   * already has one (`config.browser.timeout_ms`, itself always defaulted), so
   * nothing is lost by the compiler requiring it.
   */
  timeoutMs: number;
  /**
   * Caps accessibility-tree lines sent to the model during the login journey
   * (mirrors the executor's option of the same name). Only applies to the default
   * snapshotter; an injected `snapshot` fully replaces it.
   */
  maxSnapshotLines?: number;
  /** The run's `browser.device`: an app whose login differs on a phone is logged into as its tests use it (design D4). */
  device?: string;
  /**
   * Progress reporter for the login journey. Without it authentication is a black
   * box, and a failing login is the moment you most need to see what happened.
   */
  onEvent?: (event: ExecutorEvent) => void;
  /**
   * Told why a cached session was dropped, before the login runs in its place
   * (design judge-verify-for-every-session, D3). Required: a cache that never
   * works looks, without it, like one that does.
   */
  onStaleSession: (why: string) => void;
}

function isStorageState(value: unknown): value is StorageState {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as StorageState).cookies) &&
    Array.isArray((value as StorageState).origins)
  );
}

/** Reads a previously captured state, failing with the path when unusable. */
async function fromStorageState(file: string): Promise<AuthSession> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    throw new AuthError(
      `Cannot read auth.storage_state at ${file}. Capture a session first, or switch to an auth.steps recipe.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AuthError(`Invalid JSON in auth.storage_state at ${file}.`);
  }
  const session = sessionFrom(parsed);
  if (!session) {
    throw new AuthError(
      `Invalid storage state at ${file}: expected an object with "cookies" and "origins" arrays.`,
    );
  }
  return session;
}

/** The session a parsed state holds, or `undefined` when it is not one. */
function sessionFrom(parsed: unknown): AuthSession | undefined {
  if (!isStorageState(parsed)) return undefined;
  // The cache keeps fields of ours beside Playwright's (designs
  // carry-the-whole-session D5, name-the-environments-a-suite-runs-in D3,
  // sign-in-as-a-named-role D4); Playwright must not be handed them.
  const { sessionStorage, endedOn, signedInFor, environment: _environment, roles: _roles, ...storageState } = parsed as StorageState & {
    sessionStorage?: unknown;
    endedOn?: unknown;
    signedInFor?: unknown;
    environment?: unknown;
    roles?: unknown;
  };
  return {
    storageState,
    ...(isSessionStorageSeed(sessionStorage) ? { sessionStorage } : {}),
    ...(typeof endedOn === 'string' ? { endedOn } : {}),
    ...(typeof signedInFor === 'string' ? { signedInFor } : {}),
  };
}

/**
 * Builds a session from static values (design D2). `{{env.*}}` placeholders are
 * substituted here, so a token never has to be written into the config file.
 */
function fromStatic(auth: AuthRecipe, mask: SecretsMask): AuthSession {
  const session: AuthSession = {};

  if (auth.headers) {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(auth.headers)) {
      mask.registerFrom(value);
      headers[name] = substituteEnv(value);
    }
    session.extraHTTPHeaders = headers;
  }

  if (auth.cookies) {
    const cookies = auth.cookies.map((cookie) => {
      mask.registerFrom(cookie.value);
      return { ...cookie, value: substituteEnv(cookie.value) };
    });
    session.storageState = { cookies, origins: [] };
  }

  return session;
}

/** Runs the journey, converting any thrown error into an AuthError. */
async function runJourney(
  ...args: Parameters<typeof executeTest>
): ReturnType<typeof executeTest> {
  try {
    return await executeTest(...args);
  } catch (error) {
    // A stop during login — the budget, or a provider refusing to answer (#125) —
    // is not a broken auth recipe (design D3): the run must end as incomplete, not
    // be reported as a configuration failure. Let the caller (runCommand) handle it.
    if (error instanceof RunStoppedError) throw error;
    throw new AuthError(
      `Authentication could not run: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The `auth.verify` judgment, asked again on a malformed answer (design
 * count-a-malformed-judgment-as-an-attempt, D2). A malformed answer says nothing
 * about the login, so it is retried up to the same budget a step has, each time
 * on a fresh snapshot. A stop of the run propagates at once. Every attempt
 * malformed is a login that could not be verified.
 */
async function verifyJudgment(
  brain: AgentBrain,
  verify: string,
  snapshot: () => Promise<string>,
  maskText: (text: string) => string,
  maxRetries = 3,
): Promise<AssertJudgment> {
  let lastError = '';
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await brain.judge(verify, verify, await snapshot());
    } catch (error) {
      if (error instanceof RunStoppedError) throw error;
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  throw new AuthError(`Authentication could not be verified: ${maskText(lastError)}`);
}

/** How the login, and every check of a session, reads a page. */
function snapshotterOf(options: AuthenticateOptions): (page: PageLike) => Promise<string> {
  // Same wiring as the executor (browser-patience design D1/D2): defaulting
  // `snapshot` straight to `defaultSnapshot` — as this used to — bypasses
  // `maxSnapshotLines` entirely, since an already-defined `snapshot` short-circuits
  // executeTest's own cap-aware default. Building the fallback here instead means
  // the cap actually reaches the page render; an injected `snapshot` (tests) still
  // fully replaces it, same contract as the executor.
  const { snapshot, baseUrl, allowedOrigins, maxSnapshotLines, onHiddenFrame } = options;
  const frames = { allowed: allowedOriginsFor(baseUrl, allowedOrigins), onHidden: onHiddenFrame };
  return snapshot ?? ((page: PageLike) => defaultSnapshot(page, maxSnapshotLines, frames));
}

/**
 * Runs the login journey once in an empty context and captures the resulting
 * session (design D2/D3). Reuses the agentic executor, so a login is described in
 * exactly the same plain English as a test.
 */
async function fromSteps(options: AuthenticateOptions): Promise<AuthSession> {
  const { auth, baseUrl, browser, brain, maxRetries, timeoutMs, onEvent, mask } = options;
  const steps = auth.steps!;
  const takeSnapshot = snapshotterOf(options);

  const context = await browser.newContext(deviceOptions(options.device));
  try {
    const page = await context.newPage();
    // The executor's opening navigation happens outside its per-step error handling,
    // so an unreachable app throws raw here. Every failure in this function must
    // surface as an AuthError with an actionable message (design D6).
    const result = await runJourney(
      page,
      {
        path: '<auth>',
        summary: options.role === undefined ? 'authentication' : `authentication as ${options.role}`,
        steps,
        priority: 'P0',
        tags: [],
        routes: [],
        auth: false,
      },
      {
        brain,
        sessionDir: path.join(options.cwd, '.blastproof', 'reports', 'auth'),
        baseUrl,
        allowedOrigins: options.allowedOrigins,
        resolveValue: (value) => substituteEnv(value),
        maxRetries,
        timeoutMs,
        mask: (text) => mask.mask(text),
        snapshot: takeSnapshot,
        onEvent,
        onHiddenDialog: options.onHiddenDialog,
      },
    );

    if (result.status === 'failed') {
      throw new AuthError(
        `Authentication failed at step "${result.failedStep ?? 'unknown'}": ${result.reason ?? 'no reason given'}` +
          (result.browserReported ? `\n${['the browser reported:', ...result.browserReported].join('\n  ')}` : ''),
      );
    }

    // Optional post-login check: turns N mysterious test failures into one message (D5).
    if (auth.verify) {
      // `auth.verify` is passed as BOTH the step and the expectation here — this
      // is deliberate, not a copy-paste mistake (design judge-the-step, task 2.4).
      //
      // An earlier version built the step from the login journey's own action
      // list ("complete the login journey: navigate to /login; fill username;
      // fill password; submit"), keeping `auth.verify` as the expectation. Against
      // a real model that inverted the fix: anchored on that step, the judge went
      // looking for evidence the *actions* had happened — but a successful login
      // navigates away from /login, so the very steps ("navigate to /login, fill
      // username, ...") describe a page the judge is no longer looking at, and it
      // correctly (by its new instructions) refused to call unverifiable actions
      // verified. `auth.verify` is not a transcript of actions; it is already
      // written as the outcome to check ("a signed-in indicator is visible") —
      // exactly what the step is supposed to be everywhere else in this design.
      // There is no separate model-generated claim here the way an executor
      // `assert` has one, so there is nothing to hold apart from it: the
      // configured text is both the question and the claim offered for it.
      const judgment = await verifyJudgment(
        brain,
        auth.verify,
        // The judge reads the page without refs (design act-on-the-element-the-model-read, D3).
        async () => withoutRefs(mask.mask(await takeSnapshot(page))),
        (text) => mask.mask(text),
        maxRetries,
      );
      if (!judgment.pass) {
        throw new AuthError(`Authentication could not be verified: ${mask.mask(judgment.reason)}`);
      }
    }

    let session: AuthSession;
    try {
      session = await captureSession(context, page);
    } catch (error) {
      throw new AuthError(
        `Signed in, but the session could not be captured: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const endedOn = page.url();
    if (auth.verify) {
      // The first judgment passed on this page, so a failure here is about the
      // session (design carry-the-whole-session, D4; #59).
      const why = await whyNotSignedIn(options, session, auth.verify, endedOn);
      if (why) throw new AuthError(lostOnCapture(why));
    }
    return { ...session, ...placeOf(endedOn, baseUrl) };
  } finally {
    await context.close();
  }
}

/** Where a page is, kept so it follows `base_url` when that changes (design judge-verify-for-every-session, D2). */
function placeOf(address: string, baseUrl: string): Pick<AuthSession, 'endedOn' | 'signedInFor'> {
  const { origin } = new URL(baseUrl);
  return address.startsWith(`${origin}/`)
    ? { endedOn: address.slice(origin.length) }
    : { endedOn: address, signedInFor: origin };
}

/** The address of a page kept by {@link placeOf}. Joined, not resolved: `//host/` is a path here. */
function addressOf(place: string, baseUrl: string): string {
  return place.startsWith('/') ? new URL(baseUrl).origin + place : place;
}

/** Why a session does not satisfy `verify`. `reason` is masked. */
interface NotSignedIn {
  problem: 'restore' | 'open' | 'outside' | 'verify';
  reason: string;
}

/**
 * Judges `verify` where tests consume the session: on `address`, in a new context
 * seeded with the session and nothing else. Every session goes through here,
 * whichever strategy it came from (design judge-verify-for-every-session, D1).
 *
 * A negative answer is asked once more on a freshly settled page (D4), and no page
 * outside the allowed origins is read (D5). At most `maxRetries + 1` judgments,
 * which the dry run's ceiling counts on.
 */
async function whyNotSignedIn(
  options: AuthenticateOptions,
  session: AuthSession,
  verify: string,
  address: string,
): Promise<NotSignedIn | undefined> {
  const { browser, brain, mask, timeoutMs, maxRetries = 3 } = options;
  const allowed = allowedOriginsFor(options.baseUrl, options.allowedOrigins);
  const takeSnapshot = snapshotterOf(options);
  const messageOf = (error: unknown) => mask.mask(error instanceof Error ? error.message : String(error));
  // The origin alone: the address of an identity provider carries tokens.
  const outside = (at: string): NotSignedIn => ({
    problem: 'outside',
    reason: `it led to ${originOf(at)}, which is outside ${describeBoundary(allowed)} and was not read`,
  });

  let context: ContextLike;
  try {
    context = await browser.newContext(contextOptions(session, options.device));
  } catch (error) {
    return { problem: 'restore', reason: withoutQueries(messageOf(error)) };
  }
  try {
    await seedContext(context, session);
    const page = await context.newPage();
    try {
      await page.goto(address, { timeout: timeoutMs });
    } catch (error) {
      return { problem: 'open', reason: withoutQueries(messageOf(error)) };
    }
    await waitForSettled(page);

    let malformed = 0;
    let refused: NotSignedIn | undefined;
    for (;;) {
      if (!isOriginAllowed(page.url(), allowed)) return outside(page.url());
      try {
        // The judge reads the page without refs (design act-on-the-element-the-model-read, D3).
        const seen = withoutRefs(mask.mask(await takeSnapshot(page)));
        // Again, before anything is sent: an application that asks its server who the
        // user is redirects at any moment, the one the snapshot is taken in included.
        if (!isOriginAllowed(page.url(), allowed)) return outside(page.url());
        const judgment = await brain.judge(verify, verify, seen);
        if (judgment.pass) return undefined;
        const again = refused !== undefined;
        refused = { problem: 'verify', reason: mask.mask(judgment.reason) };
        if (again) return refused;
      } catch (error) {
        if (error instanceof RunStoppedError) throw error;
        malformed++;
        if (malformed >= maxRetries) {
          if (refused) return refused;
          throw new AuthError(`Authentication could not be verified: ${withoutQueries(messageOf(error))}`);
        }
      }
      await waitForSettled(page);
    }
  } finally {
    await context.close();
  }
}

/**
 * A browser's error on one line, without its call log and with its addresses cut at
 * the query: one where a login ended, or was sent on, can carry a token, and no mask
 * knows it. Every line before the log is kept, since a state that does not restore
 * has its cause on the second. Called on text already masked.
 */
function withoutQueries(message: string): string {
  const said = message.split(/\n\s*Call log:/)[0]!.trim().replace(/\s*\n\s*/g, ' ');
  return said.replace(/(\bhttps?:\/\/[^\s?#]*)[?#]\S*/gi, '$1');
}

function originOf(address: string): string {
  try {
    const { origin, protocol } = new URL(address);
    return origin === 'null' ? protocol : origin;
  } catch {
    return 'an address that cannot be read';
  }
}

/** The failure of a session its own login has just captured. */
function lostOnCapture({ problem, reason }: NotSignedIn): string {
  if (problem === 'restore') {
    return `Signed in, but the captured session cannot be restored into a new browser context: ${reason}`;
  }
  if (problem === 'open') {
    return `Signed in, but the page the login ended on did not open in a new browser context seeded with the session: ${reason}`;
  }
  return (
    'Signed in, but the captured session does not keep the sign-in: a new browser context seeded with it ' +
    `is not signed in (${reason}). The app may keep its session where a storage state ` +
    'cannot hold it, such as memory or a service worker. Tests would start signed out, so none were run.'
  );
}

/** What went wrong, as a clause for a session no login of this run produced. */
function clauseFor({ problem, reason }: NotSignedIn, place: string): string {
  if (problem === 'restore') return `it cannot be restored into a browser context: ${reason}`;
  if (problem === 'open') return `${place} did not open with it: ${reason}`;
  return `on ${place}, ${reason}`;
}

/**
 * With `verify`, checks a session no login journey produced (design
 * judge-verify-for-every-session, D2/D3). There is nothing to fall back to, and
 * the page is as likely to be wrong as the session, so the message names both.
 */
async function checkGiven(options: AuthenticateOptions, session: AuthSession, from: string): Promise<AuthSession> {
  const { verify, verify_at: at } = options.auth;
  if (!verify) return session;
  const address = at ? addressOf(at, options.baseUrl) : options.baseUrl;
  const why = await whyNotSignedIn(options, session, verify, address);
  if (!why) return session;
  if (why.problem === 'restore') {
    throw new AuthError(`The session from auth ${from} cannot be used: ${clauseFor(why, address)}\nNo test was run.`);
  }
  throw new AuthError(
    `The session from auth ${from} does not satisfy verify: ${clauseFor(why, at ?? address)}\n` +
      "The session may have expired or be another user's. If it is good and another page shows what verify names, " +
      'set verify_at to that page. No test was run.',
  );
}

/** What both commands print when a cached session is dropped. */
export function staleSessionLine(why: string): string {
  return `  The cached session was not used: ${why.replace(/\.$/, '')}. Signing in again.`;
}

/** Why a cached session cannot be used, or `undefined` when it can (design judge-verify-for-every-session, D3). */
async function whyStale(options: AuthenticateOptions, cached: AuthSession): Promise<string | undefined> {
  const { verify } = options.auth;
  if (!verify) return undefined;
  if (cached.endedOn === undefined) return 'it does not say which page to verify it on';
  const { origin } = new URL(options.baseUrl);
  if (!cached.endedOn.startsWith('/') && cached.signedInFor !== origin) {
    return `it was not captured for ${origin}`;
  }
  try {
    const why = await whyNotSignedIn(options, cached, verify, addressOf(cached.endedOn, options.baseUrl));
    // The path alone: where a login ended can carry a token in its query.
    return why && clauseFor(why, cached.endedOn.replace(/[?#].*$/s, ''));
  } catch (error) {
    // The judge never answered. The login asks it again, and says so if it must.
    if (error instanceof AuthError) return error.message;
    throw error;
  }
}

/** The cache file's content when it is this environment's, or an empty one. */
async function readCache(cwd: string, environment: string | undefined): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(cwd, AUTH_STATE_RELATIVE_PATH), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const content = parsed as Record<string, unknown>;
    return content.environment === environment ? content : {};
  } catch {
    return {};
  }
}

/** The roles' sessions in a cache file, kept beside the default one (design sign-in-as-a-named-role, D4). */
function cachedRoles(content: Record<string, unknown>): Record<string, unknown> {
  const { roles } = content;
  return typeof roles === 'object' && roles !== null && !Array.isArray(roles) ? (roles as Record<string, unknown>) : {};
}

/** Reads the cached session, or undefined when absent, unusable, or another environment's or role's. */
async function readCached({ cwd, environment, role }: AuthenticateOptions): Promise<AuthSession | undefined> {
  const content = await readCache(cwd, environment);
  if (role === undefined) return sessionFrom(content);
  const roles = cachedRoles(content);
  return Object.hasOwn(roles, role) ? sessionFrom(roles[role]) : undefined;
}

/**
 * Persists the captured session, keeping the other sessions of the same
 * environment. Never logged: it is a live credential (design D7).
 */
async function writeCached({ cwd, environment, role }: AuthenticateOptions, session: AuthSession): Promise<void> {
  if (!session.storageState) return;
  const file = path.join(cwd, AUTH_STATE_RELATIVE_PATH);
  const state = {
    ...session.storageState,
    ...(session.sessionStorage ? { sessionStorage: session.sessionStorage } : {}),
    ...(session.endedOn !== undefined ? { endedOn: session.endedOn } : {}),
    ...(session.signedInFor !== undefined ? { signedInFor: session.signedInFor } : {}),
  };
  const before = await readCache(cwd, environment);
  const roles = cachedRoles(before);
  const content =
    role === undefined
      ? { ...state, ...(Object.keys(roles).length > 0 ? { roles } : {}) }
      : { ...before, roles: { ...roles, [role]: state } };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify({ ...content, ...(environment !== undefined ? { environment } : {}) }),
    'utf8',
  );
}

/**
 * Produces the authenticated session for a run, at most once (design D3).
 * Throws {@link AuthError} with an actionable message; callers abort before
 * executing any test, since a failed login is a configuration problem and must
 * not be reported as failing tests (design D6).
 */
export async function authenticate(options: AuthenticateOptions): Promise<AuthSession> {
  const { auth, cwd } = options;

  if (auth.storage_state) {
    return checkGiven(options, await fromStorageState(path.resolve(cwd, auth.storage_state)), 'storage_state');
  }

  if (auth.headers || auth.cookies) {
    return checkGiven(options, fromStatic(auth, options.mask), authStrategies(auth)[0]!);
  }

  // Only a login journey writes the cache, so only one reads it (design
  // judge-verify-for-every-session, D7).
  if (auth.cache) {
    const cached = await readCached(options);
    if (cached) {
      const why = await whyStale(options, cached);
      if (why === undefined) return cached;
      options.onStaleSession(why);
    }
  }

  const session = await fromSteps(options);
  if (auth.cache) await writeCached(options, session);
  return session;
}

/**
 * Context options that seed a browser context with the session, if any, as the
 * device, if any. A session is cookies and storage, which do not depend on the
 * viewport, so it seeds a context on any device (design a-test-names-its-device, D4).
 */
export function contextOptions(session: AuthSession | undefined, device?: string): Record<string, unknown> {
  if (!session) return deviceOptions(device);
  return {
    ...deviceOptions(device),
    ...(session.storageState ? { storageState: session.storageState } : {}),
    ...(session.extraHTTPHeaders ? { extraHTTPHeaders: session.extraHTTPHeaders } : {}),
  };
}

/**
 * Gives a context seeded by {@link contextOptions} the part of the session a
 * storage state cannot hold: the session storage of the origin the login ended
 * on (design carry-the-whole-session, D3). Called right after every `newContext`
 * that receives the session.
 */
export async function seedContext(context: SeedableContext, session: AuthSession | undefined): Promise<void> {
  if (session?.sessionStorage) await seedSessionStorageInto(context, session.sessionStorage);
}
