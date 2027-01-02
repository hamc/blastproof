import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authenticate,
  AuthError,
  AUTH_STATE_RELATIVE_PATH,
  contextOptions,
  seedContext,
  type BrowserLike,
  type StorageState,
} from '../src/auth.js';
import { SESSION_SEEDED_MARKER } from '../src/session-capture.js';
import type { AuthConfig } from '../src/config.js';
import type { AgentBrain } from '../src/llm/brain.js';
import type { AssertJudgment } from '../src/llm/schemas.js';
import type { LocatorLike, PageLike } from '../src/runner/actions.js';
import { BudgetExhaustedError, ProviderRefusedError } from '../src/runner/budget.js';
import { SecretsMask } from '../src/runner/env.js';

const CAPTURED: StorageState = { cookies: [{ name: 'session', value: 'abc' }], origins: [] };
/** As the cache keeps it: beside the page every double's login ends on. */
const CACHED = { ...CAPTURED, endedOn: '/account' };

/**
 * A page's `evaluate` as a capture calls it: the falsy-record read finds an empty
 * IndexedDB, the session storage read finds `sessionItems`. Dispatched on the page
 * function's name, the one thing a double can know about it.
 */
function fakeEvaluate(sessionItems: { name: string; value: string }[] = []) {
  return async (fn: { name: string }) =>
    fn.name === 'readFalsyRecords'
      ? { origin: 'http://localhost:4173', databases: [] }
      : { origin: 'http://localhost:4173', items: sessionItems };
}

/** Browser double: one context whose page records navigation and actions. */
function fakeBrowser(overrides: { fail?: boolean } = {}): {
  browser: BrowserLike;
  contexts: Record<string, unknown>[];
} {
  const contexts: Record<string, unknown>[] = [];
  const browser: BrowserLike = {
    async newContext(options = {}) {
      contexts.push(options);
      return {
        async newPage() {
          return {
            goto: async () => undefined,
            // Port included, as a real page URL always is: the executor now
            // compares this against the boundary before every snapshot, and
            // `http://localhost` is a different origin from `http://localhost:4173`.
            url: () => 'http://localhost:4173/account',
            waitForLoadState: async () => {},
            keyboard: { press: async () => {} },
            screenshot: async () => undefined,
            evaluate: fakeEvaluate(),
          } as never;
        },
        async storageState() {
          if (overrides.fail) throw new Error('no state');
          return CAPTURED;
        },
        async addInitScript() {},
        async close() {},
      };
    },
  };
  return { browser, contexts };
}

/**
 * A page whose one named element resolves only if the requested `waitFor` timeout
 * meets or exceeds `thresholdMs` — a logical stand-in for a real wait, used to
 * prove the configured `browser.timeout_ms` actually reaches the login journey's
 * element resolution (browser-patience), not just that `authenticate()` accepts
 * the option. Mirrors the fakes in `executor.test.ts`.
 */
function splitKey(key: string): string[] {
  return [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
}

function delayedElementPage(delayedKey: string, thresholdMs: number): { page: PageLike; calls: string[] } {
  const calls: string[] = [];
  let currentUrl = 'about:blank';

  const locatorFor = (kind: string, query: string): LocatorLike => {
    const key = `${kind}:${query}`;
    const locator: LocatorLike = {
      count: async () => (key === delayedKey ? 1 : 0),
      async waitFor(options?: { timeout?: number }) {
        if (key !== delayedKey || (options?.timeout ?? 0) < thresholdMs) {
          throw new Error(`not visible: ${key}`);
        }
      },
      async click() {
        calls.push(`click ${key}`);
      },
      async scrollIntoViewIfNeeded() {
        calls.push(`scroll ${key}`);
      },
      async hover() {
        calls.push(`hover ${key}`);
      },
      async fill(value: string) {
        calls.push(`fill ${key}=${value}`);
      },
      async press(k: string) {
        calls.push(`press ${k} on ${key}`);
      },
      async selectOption(option: { label: string }) {
        calls.push(`select ${key}=${option.label}`);
        return [option.label];
      },
    };
    return locator;
  };

  const page: PageLike = {
    async goto(url: string) {
      calls.push(`goto ${url}`);
      currentUrl = url;
      return undefined;
    },
    // The one element this page has is printed as ref e1 (see `clickThenDoneBrain`).
    locator: (selector: string) =>
      selector === 'aria-ref=e1' ? locatorFor(...(splitKey(delayedKey) as [string, string])) : locatorFor('none', selector),
    keyboard: {
      press: async (k: string) => {
        calls.push(`keyboard ${k}`);
      },
    },
    screenshot: async () => undefined,
    url: () => currentUrl,
    waitForLoadState: async () => {},
  };

  return { page, calls };
}

/**
 * A page whose accessibility tree is `rawYaml`, reachable only through the real
 * `defaultSnapshot`/`captureSnapshot` path (`page.locator('body').ariaSnapshot()`)
 * — used to prove `maxSnapshotLines` actually reaches the login journey's own
 * snapshot and the `auth.verify` judge call (DEF-003), not just that
 * `AuthenticateOptions` accepts the field. `fakeBrowser`'s page (and every other
 * fake in this file) always injects an explicit `snapshot` override, which
 * bypasses the default snapshotter entirely — exactly the gap that let the cap
 * silently do nothing here in the first place.
 */
function fakeSnapshotPage(rawYaml: string): PageLike {
  return {
    async goto() {
      return undefined;
    },
    keyboard: { press: async () => {} },
    screenshot: async () => undefined,
    url: () => 'http://localhost:4173/login',
    waitForLoadState: async () => {},
    // Not part of `PageLike`; only `defaultSnapshot`'s cast to a real `Page` uses it.
    locator: () => ({ ariaSnapshot: async () => rawYaml }),
  } as unknown as PageLike;
}

/** Wraps a single already-built page in the minimal browser double `authenticate` needs. */
function fakeBrowserWithPage(page: PageLike): BrowserLike {
  return {
    async newContext() {
      return {
        async newPage() {
          return Object.assign(page, { evaluate: fakeEvaluate() }) as never;
        },
        async storageState() {
          return CAPTURED;
        },
        async addInitScript() {},
        async close() {},
      };
    },
  };
}

/**
 * Brain that drives the login journey to completion, or fails it.
 *
 * Two turns per step — a navigation that succeeds, then `done` — rather than a
 * bare `done`. Since close-a-step-on-what-was-done the executor refuses to close
 * a step in which nothing succeeded, and a bare `done` was this double taking a
 * shortcut no real run may take. Deliberately an action and not an assertion, so
 * the judge-call counts these tests pin are unchanged; `navigate` rather than a
 * click because this file's page double has no locator to resolve against.
 */
function stubBrain(opts: { succeed?: boolean; verifyPasses?: boolean } = {}): AgentBrain {
  const { succeed = true, verifyPasses = true } = opts;
  let turn = 0;
  return {
    async nextAction() {
      if (!succeed) return { action: 'fail' as const, reasoning: 'credentials rejected' };
      return turn++ % 2 === 0
        ? { action: 'navigate' as const, value: '/login', reasoning: 'act' }
        : { action: 'done' as const, reasoning: 'signed in' };
    },
    async judge() {
      return { pass: verifyPasses, reason: verifyPasses ? 'indicator visible' : 'still on login' };
    },
  };
}

/**
 * Brain whose first turn is an assert that judges pass, and whose second turn —
 * reachable only if the executor still `continue`s past a passing assertion —
 * fails the step. Used to prove `authenticate()` inherits the fix (task 3.1).
 */
function assertThenFailBrain(): AgentBrain {
  let calls = 0;
  return {
    async nextAction() {
      calls++;
      if (calls === 1) return { action: 'assert' as const, reasoning: 'check', expectation: 'signed in' };
      return { action: 'fail' as const, reasoning: 'should never be requested' };
    },
    async judge() {
      return { pass: true, reason: 'signed-in indicator visible' };
    },
  };
}

/** Clicks the named target once, then completes the step. */
function clickThenDoneBrain(name: string): AgentBrain {
  let calls = 0;
  return {
    async nextAction() {
      calls++;
      if (calls === 1) return { action: 'click' as const, target: { ref: 'e1', role: 'button', name }, reasoning: 'click' };
      return { action: 'done' as const, reasoning: 'signed in' };
    },
    async judge() {
      return { pass: true, reason: 'n/a' };
    },
  };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-auth-'));
  await mkdir(path.join(dir, '.blastproof'), { recursive: true });
  process.env.BLASTPROOF_AUTH_TOKEN = 'super-secret-token';
  process.env.BLASTPROOF_AUTH_PASSWORD = 'hunter2';
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.BLASTPROOF_AUTH_TOKEN;
  delete process.env.BLASTPROOF_AUTH_PASSWORD;
  await rm(dir, { recursive: true, force: true });
});

function options(auth: AuthConfig, brain: AgentBrain = stubBrain(), browser?: BrowserLike) {
  return {
    auth,
    cwd: dir,
    environment: undefined,
    role: undefined as string | undefined,
    baseUrl: 'http://localhost:4173',
    browser: browser ?? fakeBrowser().browser,
    brain,
    // The run's mask: the credential typed here stays live for the whole run.
    mask: new SecretsMask(),
    snapshot: async () => '- heading "Welcome"',
    // `timeoutMs` is required on `AuthenticateOptions` (browser-patience): centralising
    // the default here, rather than at each of the ~15 call sites below, is exactly
    // what keeps that requirement cheap. Tests that care about a specific value
    // override it by spreading `...options(...)` and setting `timeoutMs` after.
    timeoutMs: 30_000,
    onStaleSession: (_why: string) => {},
  };
}

describe('authenticate: steps strategy', () => {
  it('runs the journey once and captures the session', async () => {
    const { browser, contexts } = fakeBrowser();
    const session = await authenticate(
      options({ steps: ['navigate to /login', 'sign in'], cache: false }, stubBrain(), browser),
    );

    expect(session.storageState).toEqual(CAPTURED);
    expect(contexts).toHaveLength(1);
  });

  it('raises AuthError when the journey fails', async () => {
    await expect(
      authenticate(options({ steps: ['sign in'], cache: false }, stubBrain({ succeed: false }))),
    ).rejects.toThrow(AuthError);
  });

  it('raises AuthError when verify does not hold', async () => {
    await expect(
      authenticate(
        options(
          { steps: ['sign in'], verify: 'a signed-in indicator is visible', cache: false },
          stubBrain({ verifyPasses: false }),
        ),
      ),
    ).rejects.toThrow(/could not be verified/);
  });

  // design judge-the-step, task 2.4: `auth.verify` is already written as an
  // outcome ("a signed-in indicator is visible"), so it is passed as BOTH the
  // step and the expectation — not paired with a manufactured transcript of
  // the login steps. An earlier version built the step from the joined
  // action list ("complete the login journey: navigate to /login; fill
  // username; ..."); against a real model that inverted the fix: anchored on
  // a step describing *actions on the login page*, the judge correctly
  // refused to call them verified once a successful login had navigated away
  // from that page. `auth.verify` never describes actions, so there is
  // nothing to hold apart from it here the way an executor `assert` holds its
  // step apart from the model's own expectation.
  it('passes auth.verify as both the step and the expectation (task 2.4)', async () => {
    let seenStep = '';
    let seenExpectation = '';
    // Two turns: an action that succeeds, then `done`. A step in which nothing
    // succeeded is refused (close-a-step-on-what-was-done), so a brain that only
    // ever answers `done` can no longer drive a journey to completion.
    let turn = 0;
    const brain: AgentBrain = {
      async nextAction() {
        return turn++ % 2 === 0
          ? { action: 'navigate' as const, value: '/login', reasoning: 'act' }
          : { action: 'done' as const, reasoning: 'signed in' };
      },
      async judge(step: string, expectation: string) {
        seenStep = step;
        seenExpectation = expectation;
        return { pass: true, reason: 'signed in' };
      },
    };

    await authenticate(
      options(
        { steps: ['navigate to /login', 'fill username', 'submit'], verify: 'a signed-in indicator is visible', cache: false },
        brain,
      ),
    );

    expect(seenStep).toBe('a signed-in indicator is visible');
    expect(seenExpectation).toBe('a signed-in indicator is visible');
  });

  // Regression for the defect above, confirmed against a real model: a judge
  // fake that decides from the STEP (as anchoring is supposed to make
  // possible) rather than the expectation, evaluated against a snapshot that
  // has already navigated away from the login page — exactly what a
  // successful login produces. The old transcript-shaped step named actions
  // on a page the judge is no longer looking at ("navigate to /login, fill
  // username, ...") and a step-anchored judge correctly failed it; the fixed
  // step (`auth.verify` itself) describes the outcome that snapshot actually
  // shows, so a step-anchored judge must pass it. This test is the one that
  // would have caught the regression: the earlier `auth.test.ts` only ever
  // exercised a judge deciding from the expectation, which stayed green while
  // the real model failed.
  it('a step-anchored judge still passes a successful login, on a post-login snapshot that no longer shows the login page', async () => {
    const postLoginSnapshot = '- main:\n  - heading "Good afternoon, evaluser"\n  - list "Projects":\n    - listitem: Inbox';
    const page = fakeSnapshotPage(postLoginSnapshot);
    const browser = fakeBrowserWithPage(page);
    let turn = 0;
    const brain: AgentBrain = {
      async nextAction() {
        return turn++ % 2 === 0
          ? { action: 'navigate' as const, value: '/login', reasoning: 'act' }
          : { action: 'done' as const, reasoning: 'signed in' };
      },
      // Decides from the STEP, not the expectation — the anchoring the fix
      // enables. If `step` names actions on the login page (the regression:
      // a transcript-shaped step), it fails regardless of what the snapshot
      // shows, exactly like the real model did — a post-login snapshot has
      // navigated away from /login, so "navigate to /login, fill username,
      // submit" cannot be evidenced there even though the outcome holds. Only
      // once the step IS the outcome (the fix) can this judge pass it.
      async judge(step: string, _expectation: string, snapshot: string) {
        const describesActionsOnLoginPage = /navigate to \/login|fill username|submit/.test(step);
        if (describesActionsOnLoginPage) {
          return { pass: false, reason: `step names login-page actions not evidenced in: ${snapshot}` };
        }
        const outcomeShown = snapshot.includes('Good afternoon');
        return { pass: outcomeShown, reason: outcomeShown ? 'signed-in heading visible' : 'no signed-in evidence' };
      },
    };

    const session = await authenticate({
      ...options(
        { steps: ['navigate to /login', 'fill username', 'submit'], verify: 'a signed-in indicator is visible', cache: false },
        brain,
        browser,
      ),
      snapshot: undefined, // exercise the real default snapshotter against postLoginSnapshot
    });

    expect(session.storageState).toEqual(CAPTURED);
  });

  it('does not abort with AuthError when the login journey ends on a passing assertion', async () => {
    // Single-step journey: if the executor still `continue`d past a passing
    // assertion, this step's second nextAction call would return `fail` and
    // authenticate() would raise AuthError, aborting the whole run before a
    // single test executes — no score, no report (blast radius per proposal).
    const session = await authenticate(
      options({ steps: ['assert a signed-in indicator is visible'], cache: false }, assertThenFailBrain()),
    );

    expect(session.storageState).toEqual(CAPTURED);
  });

  it('propagates a budget/deadline stop as itself, not as an AuthError (spec run-budget)', async () => {
    // A budget stop during login is a budget stop, not a broken auth recipe: the
    // run must end incomplete, not be reported as a configuration failure.
    const brain: AgentBrain = {
      nextAction: async () => {
        throw new BudgetExhaustedError('calls', 1, 1);
      },
      judge: async () => ({ pass: true, reason: 'n/a' }),
    };

    await expect(
      authenticate(options({ steps: ['sign in'], cache: false }, brain)),
    ).rejects.toThrow(BudgetExhaustedError);
  });

  describe('a malformed verify judgment (count-a-malformed-judgment-as-an-attempt, D2)', () => {
    function verifyBrain(judgments: Array<AssertJudgment | Error>): AgentBrain & { judgeCalls: number } {
      let judgeCalls = 0;
      return {
        get judgeCalls() {
          return judgeCalls;
        },
        nextAction: async () => ({ action: 'assert', reasoning: 'r', expectation: 'signed in' }),
        judge: async () => {
          const next = judgments[judgeCalls++];
          if (!next) throw new Error('judgment script exhausted');
          if (next instanceof Error) throw next;
          return next;
        },
      };
    }
    const ok = { pass: true, reason: 'signed in' };
    const bad = () => new Error('Invalid JSON response');

    it('asks again, and a login verified on the next answer is a login', async () => {
      // Journey: one passing judgment. Verify: malformed once, then answered.
      // Then verify again where the session is used (carry-the-whole-session, D4).
      const brain = verifyBrain([ok, bad(), ok, ok]);
      const session = await authenticate(options({ steps: ['sign in'], verify: 'signed in', cache: false }, brain));
      expect(session.storageState).toBeDefined();
      expect(brain.judgeCalls).toBe(4);
    });

    it('reports a login that could not be verified once every attempt was malformed', async () => {
      const brain = verifyBrain([ok, bad(), bad(), bad()]);
      await expect(
        authenticate(options({ steps: ['sign in'], verify: 'signed in', cache: false }, brain)),
      ).rejects.toThrow(/Authentication could not be verified: Invalid JSON response/);
    });

    it('lets a stop of the run through at once', async () => {
      const brain = verifyBrain([ok, new ProviderRefusedError(503, 'unavailable')]);
      await expect(
        authenticate(options({ steps: ['sign in'], verify: 'signed in', cache: false }, brain)),
      ).rejects.toThrow(ProviderRefusedError);
      expect(brain.judgeCalls).toBe(2);
    });
  });

  it('says what the browser reported when the sign-in fails', async () => {
    const context = new EventEmitter();
    const page = Object.assign(fakeSnapshotPage('- heading "Sign in"'), { context: () => context });
    const brain: AgentBrain = {
      ...stubBrain(),
      nextAction: async () => {
        const request = { url: () => 'http://localhost:4173/api/session', method: () => 'POST' };
        context.emit('response', { status: () => 503, request: () => request });
        return { action: 'fail', reasoning: 'nothing happened' };
      },
    };
    await expect(authenticate(options({ steps: ['sign in'], cache: false }, brain, fakeBrowserWithPage(page)))).rejects.toThrow(
      /nothing happened\nthe browser reported:\n {2}POST http:\/\/localhost:4173\/api\/session answered 503/,
    );
  }, 10_000);

  it('propagates a provider refusal as itself, not as an AuthError (#125)', async () => {
    // Reproduced: a 402 during the login journey read "Authentication failed at
    // step ...", and the auth recipe was blamed for an exhausted account.
    const brain: AgentBrain = {
      nextAction: async () => {
        throw new ProviderRefusedError(401, 'invalid key');
      },
      judge: async () => ({ pass: true, reason: 'n/a' }),
    };

    await expect(
      authenticate(options({ steps: ['sign in'], cache: false }, brain)),
    ).rejects.toThrow(ProviderRefusedError);
  });

  it('keeps a substituted password out of the error message', async () => {
    const error = await authenticate(
      options(
        { steps: ['fill the password field with {{env.BLASTPROOF_AUTH_PASSWORD}}'], cache: false },
        stubBrain({ succeed: false }),
      ),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AuthError);
    expect((error as Error).message).not.toContain('hunter2');
  });

  // Regression for the defect: `runJourney`'s call at auth.ts passed `brain`,
  // `sessionDir`, `baseUrl`, `allowedOrigins`, `resolveValue`, `maxRetries`, `mask`,
  // `snapshot` and `onEvent` — never `timeoutMs` — so a login page's own slow
  // element was bound by the old fixed 2s regardless of `browser.timeout_ms`. This
  // is the worst place for the gap to survive: a failed login aborts the whole run
  // with exit 2, not one test.
  it('resolves a login element visible only after the old fixed 2s once given the configured timeout, without needing a retry', async () => {
    const { page } = delayedElementPage('role:button|Sign in', 4_000);
    const browser = fakeBrowserWithPage(page);
    const brain = clickThenDoneBrain('Sign in');

    const session = await authenticate({
      ...options({ steps: ['click sign in'], cache: false }, brain, browser),
      // maxRetries: 1 means a single failed resolution attempt would already abort
      // the whole login — so succeeding here proves the element resolved on the
      // first attempt, not merely "eventually, within some retry budget".
      maxRetries: 1,
      snapshot: async () => '- button "Sign in" [ref=e1]',
      timeoutMs: 10_000,
    });

    expect(session.storageState).toEqual(CAPTURED);
  });

  it('fails the same login element when the configured timeout does not cover its wait', async () => {
    const { page } = delayedElementPage('role:button|Sign in', 4_000);
    const browser = fakeBrowserWithPage(page);
    const brain = clickThenDoneBrain('Sign in');

    await expect(
      authenticate({
        ...options({ steps: ['click sign in'], cache: false }, brain, browser),
        maxRetries: 1,
        snapshot: async () => '- button "Sign in" [ref=e1]',
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(AuthError);
  });

  // DEF-003: `fromSteps` used to default its own `snapshot` variable straight to
  // `defaultSnapshot`, so an already-defined value reached `executeTest` — which
  // meant its own `snapshot ?? defaultSnapshot(page, maxSnapshotLines)` fallback
  // never ran, and the cap silently never reached the page render. A test
  // asserting only that `AuthenticateOptions` accepts `maxSnapshotLines` would
  // pass against that bypass; these exercise the real default snapshotter.
  it('caps the login journey\'s own snapshot at the configured max_snapshot_lines (DEF-003)', async () => {
    const rawYaml = Array.from({ length: 50 }, (_, i) => `- text "line ${i}"`).join('\n');
    const page = fakeSnapshotPage(rawYaml);
    const browser = fakeBrowserWithPage(page);
    let seenSnapshot = '';
    let turn = 0;
    const brain: AgentBrain = {
      async nextAction(input) {
        seenSnapshot = input.snapshot;
        return turn++ % 2 === 0
          ? { action: 'navigate' as const, value: '/login', reasoning: 'act' }
          : { action: 'done' as const, reasoning: 'ok' };
      },
      async judge() {
        return { pass: true, reason: 'n/a' };
      },
    };

    await authenticate({
      ...options({ steps: ['open something'], cache: false }, brain, browser),
      snapshot: undefined, // let the real default snapshotter run, not the helper's stub
      maxSnapshotLines: 10,
    });

    expect(seenSnapshot).toContain('lines omitted: max_snapshot_lines is 10');
  });

  it('caps the snapshot passed to auth.verify\'s judge call too (DEF-003)', async () => {
    const rawYaml = Array.from({ length: 50 }, (_, i) => `- text "line ${i}"`).join('\n');
    const page = fakeSnapshotPage(rawYaml);
    const browser = fakeBrowserWithPage(page);
    let judgeSnapshot = '';
    let turn = 0;
    const brain: AgentBrain = {
      async nextAction() {
        return turn++ % 2 === 0
          ? { action: 'navigate' as const, value: '/login', reasoning: 'act' }
          : { action: 'done' as const, reasoning: 'ok' };
      },
      async judge(_step, _expectation, snapshot) {
        judgeSnapshot = snapshot;
        return { pass: true, reason: 'ok' };
      },
    };

    await authenticate({
      ...options(
        { steps: ['open something'], verify: 'a signed-in indicator is visible', cache: false },
        brain,
        browser,
      ),
      snapshot: undefined,
      maxSnapshotLines: 10,
    });

    expect(judgeSnapshot).toContain('lines omitted: max_snapshot_lines is 10');
  });
});

describe('authenticate: storage_state strategy', () => {
  it('reads a captured state without running a journey', async () => {
    const file = path.join(dir, '.blastproof', 'auth.json');
    await writeFile(file, JSON.stringify(CAPTURED));

    const session = await authenticate(options({ storage_state: file, cache: false }));

    expect(session.storageState).toEqual(CAPTURED);
  });

  it('fails with the path when the file is missing', async () => {
    await expect(
      authenticate(options({ storage_state: '.blastproof/nope.json', cache: false })),
    ).rejects.toThrow(/nope\.json/);
  });

  it('fails when the file is not a storage state', async () => {
    const file = path.join(dir, '.blastproof', 'auth.json');
    await writeFile(file, JSON.stringify({ hello: 'world' }));

    await expect(authenticate(options({ storage_state: file, cache: false }))).rejects.toThrow(
      /expected an object with "cookies" and "origins"/,
    );
  });
});

describe('authenticate: headers/cookies strategy', () => {
  it('substitutes env placeholders into headers, without a browser', async () => {
    const session = await authenticate(
      options({ headers: { Authorization: 'Bearer {{env.BLASTPROOF_AUTH_TOKEN}}' }, cache: false }),
    );

    expect(session.extraHTTPHeaders).toEqual({ Authorization: 'Bearer super-secret-token' });
    expect(session.storageState).toBeUndefined();
  });

  it('builds a storage state from cookies', async () => {
    const session = await authenticate(
      options({ cookies: [{ name: 'session', value: '{{env.BLASTPROOF_AUTH_TOKEN}}' }], cache: false }),
    );

    expect(session.storageState?.cookies).toEqual([
      { name: 'session', value: 'super-secret-token' },
    ]);
  });
});

describe('authenticate: caching', () => {
  it('re-authenticates by default even when a cached state exists', async () => {
    await writeFile(path.join(dir, AUTH_STATE_RELATIVE_PATH), JSON.stringify(CAPTURED));
    const { browser, contexts } = fakeBrowser();

    await authenticate(options({ steps: ['sign in'], cache: false }, stubBrain(), browser));

    expect(contexts).toHaveLength(1); // a login actually happened
  });

  it('reuses the cached state when caching is enabled', async () => {
    await writeFile(path.join(dir, AUTH_STATE_RELATIVE_PATH), JSON.stringify(CAPTURED));
    const { browser, contexts } = fakeBrowser();

    const session = await authenticate(
      options({ steps: ['sign in'], cache: true }, stubBrain(), browser),
    );

    expect(session.storageState).toEqual(CAPTURED);
    expect(contexts).toHaveLength(0); // no login journey ran
  });

  it('writes the captured state when caching is enabled', async () => {
    await authenticate(options({ steps: ['sign in'], cache: true }));

    const written = await readFile(path.join(dir, AUTH_STATE_RELATIVE_PATH), 'utf8');
    expect(JSON.parse(written)).toEqual(CACHED);
  });
});

describe('authenticate: a cached session belongs to its environment', () => {
  const file = () => path.join(dir, AUTH_STATE_RELATIVE_PATH);
  const cached = { steps: ['sign in'], cache: true };

  it('records the environment and reuses the session only there', async () => {
    await authenticate({ ...options(cached), environment: 'staging' });
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ ...CACHED, environment: 'staging' });

    const same = fakeBrowser();
    const session = await authenticate({ ...options(cached, stubBrain(), same.browser), environment: 'staging' });
    expect(same.contexts).toHaveLength(0);
    // Playwright must not be handed a field of ours.
    expect(session.storageState).toEqual(CAPTURED);

    const other = fakeBrowser();
    await authenticate({ ...options(cached, stubBrain(), other.browser), environment: 'preview' });
    expect(other.contexts).toHaveLength(1);
  });

  it('does not carry a named environment into a run that names none, or back', async () => {
    await authenticate({ ...options(cached), environment: 'staging' });
    const none = fakeBrowser();
    await authenticate(options(cached, stubBrain(), none.browser));
    expect(none.contexts).toHaveLength(1);
    const named = fakeBrowser();
    await authenticate({ ...options(cached, stubBrain(), named.browser), environment: 'staging' });
    expect(named.contexts).toHaveLength(1);
  });
});

describe('authenticate: cached sessions of several roles', () => {
  const cached = { steps: ['sign in'], cache: true };
  const signIn = async (extra: object) => {
    const { browser, contexts } = fakeBrowser();
    const session = await authenticate({ ...options(cached, stubBrain(), browser), ...extra });
    return { session, logins: contexts.length };
  };
  const cacheFile = async () => JSON.parse(await readFile(path.join(dir, AUTH_STATE_RELATIVE_PATH), 'utf8'));

  it('keeps one session per role in the one ignored file, and never gives one role another', async () => {
    expect((await signIn({ role: 'admin' })).logins).toBe(1);
    // Nothing of the admin's is the default's, or support's.
    expect((await signIn({})).logins).toBe(1);
    expect((await signIn({ role: 'support' })).logins).toBe(1);
    expect(await cacheFile()).toEqual({ ...CACHED, roles: { admin: CACHED, support: CACHED } });

    for (const extra of [{}, { role: 'admin' }, { role: 'support' }]) {
      const again = await signIn(extra);
      expect(again.logins).toBe(0);
      expect(again.session.storageState).toEqual(CAPTURED);
    }
  });

  it('drops every role when the environment changes', async () => {
    await signIn({ role: 'admin' });
    await signIn({ role: 'support', environment: 'staging' });
    expect(await cacheFile()).toEqual({ environment: 'staging', roles: { support: CACHED } });
    expect((await signIn({ role: 'admin', environment: 'staging' })).logins).toBe(1);
  });
});

describe('contextOptions', () => {
  it('is empty without a session', () => {
    expect(contextOptions(undefined)).toEqual({});
  });

  it('carries only the fields the session has', () => {
    expect(contextOptions({ storageState: CAPTURED })).toEqual({ storageState: CAPTURED });
    expect(contextOptions({ extraHTTPHeaders: { A: 'b' } })).toEqual({
      extraHTTPHeaders: { A: 'b' },
    });
  });
});

describe('the whole session (carry-the-whole-session)', () => {
  /** Contexts as created: their options, their init scripts, the URLs their pages opened. */
  function recordingBrowser(sessionItems: { name: string; value: string }[] = []) {
    const contexts: { options: Record<string, unknown>; seeds: unknown[]; visited: string[] }[] = [];
    const browser: BrowserLike = {
      async newContext(options = {}) {
        const record = { options, seeds: [] as unknown[], visited: [] as string[] };
        contexts.push(record);
        return {
          async newPage() {
            return {
              goto: async (url: string) => {
                record.visited.push(url);
              },
              url: () => 'http://localhost:4173/account',
              waitForLoadState: async () => {},
              keyboard: { press: async () => {} },
              screenshot: async () => undefined,
              evaluate: fakeEvaluate(sessionItems),
            } as never;
          },
          async storageState() {
            return CAPTURED;
          },
          async addInitScript(_script: unknown, arg: unknown) {
            record.seeds.push(arg);
          },
          async close() {},
        };
      },
    };
    return { browser, contexts };
  }

  /** Drives the journey like `stubBrain`, and answers the judgments in order. */
  function judgingBrain(verdicts: boolean[]): AgentBrain & { judged: number } {
    const inner = stubBrain();
    let judged = 0;
    return {
      nextAction: inner.nextAction,
      get judged() {
        return judged;
      },
      async judge() {
        const pass = verdicts[judged++] ?? true;
        return { pass, reason: pass ? 'account menu visible' : 'the sign-in form is shown' };
      },
    };
  }

  it('judges verify again in a new context seeded with the session, on the page the login ended on', async () => {
    const { browser, contexts } = recordingBrowser();
    const brain = judgingBrain([true, true]);

    await authenticate(options({ steps: ['sign in'], verify: 'signed in', cache: false }, brain, browser));

    expect(brain.judged).toBe(2);
    expect(contexts).toHaveLength(2);
    expect(contexts[1]!.options).toMatchObject({ storageState: CAPTURED });
    expect(contexts[1]!.visited).toEqual(['http://localhost:4173/account']);
  });

  it('stops with an AuthError when the seeded context is not signed in', async () => {
    const { browser } = recordingBrowser();

    const error = await authenticate(
      options({ steps: ['sign in'], verify: 'signed in', cache: false }, judgingBrain([true, false, false]), browser),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AuthError);
    expect((error as Error).message).toMatch(/^Signed in, but the captured session does not keep the sign-in/);
    expect((error as Error).message).toContain('(the sign-in form is shown)');
    expect((error as Error).message).toContain('Tests would start signed out, so none were run.');
  });

  it('opens no second context without verify', async () => {
    const { browser, contexts } = recordingBrowser();
    const brain = judgingBrain([]);

    await authenticate(options({ steps: ['sign in'], cache: false }, brain, browser));

    expect(contexts).toHaveLength(1);
    expect(brain.judged).toBe(0);
  });

  it('captures the session storage of the last page and seeds the second check with it', async () => {
    const { browser, contexts } = recordingBrowser([{ name: 'bid', value: '1' }]);

    const session = await authenticate(
      options({ steps: ['sign in'], verify: 'signed in', cache: false }, judgingBrain([true, true]), browser),
    );

    const seed = { origin: 'http://localhost:4173', items: [{ name: 'bid', value: '1' }] };
    expect(session.sessionStorage).toEqual(seed);
    // Never a Playwright option: it has no place for session storage.
    expect(contexts[1]!.options).not.toHaveProperty('sessionStorage');
    expect(contexts[1]!.seeds).toEqual([{ ...seed, marker: SESSION_SEEDED_MARKER }]);
  });

  it('seeds nothing when the last page had no session storage', async () => {
    const { browser, contexts } = recordingBrowser();

    const session = await authenticate(
      options({ steps: ['sign in'], verify: 'signed in', cache: false }, judgingBrain([true, true]), browser),
    );

    expect(session.sessionStorage).toBeUndefined();
    expect(contexts[1]!.seeds).toEqual([]);
  });

  it('caches session storage beside the state, and reads it back apart from it', async () => {
    const { browser } = recordingBrowser([{ name: 'bid', value: '1' }]);
    await authenticate(options({ steps: ['sign in'], cache: true }, stubBrain(), browser));

    const written = JSON.parse(await readFile(path.join(dir, AUTH_STATE_RELATIVE_PATH), 'utf8'));
    expect(written.sessionStorage).toEqual({ origin: 'http://localhost:4173', items: [{ name: 'bid', value: '1' }] });

    const cached = await authenticate(options({ steps: ['sign in'], cache: true }, stubBrain(), browser));
    expect(cached.storageState).toEqual(CAPTURED);
    expect(cached.sessionStorage).toEqual(written.sessionStorage);
  });

  it('reads a storage_state file without session storage as before', async () => {
    await writeFile(path.join(dir, 'state.json'), JSON.stringify(CAPTURED));

    const session = await authenticate(options({ storage_state: 'state.json', cache: false }));

    expect(session).toEqual({ storageState: CAPTURED });
  });
});

describe('seedContext', () => {
  it('adds the init script only for a session with session storage', async () => {
    const seeds: unknown[] = [];
    const context = {
      addInitScript: async (_script: unknown, arg: unknown) => {
        seeds.push(arg);
      },
    };
    const sessionStorage = { origin: 'http://localhost:4173', items: [{ name: 'bid', value: '1' }] };

    await seedContext(context, undefined);
    await seedContext(context, { storageState: CAPTURED });
    await seedContext(context, { storageState: CAPTURED, sessionStorage });

    expect(seeds).toEqual([{ ...sessionStorage, marker: SESSION_SEEDED_MARKER }]);
  });
});

describe('verify, for every session (judge-verify-for-every-session)', () => {
  const BASE = 'http://localhost:4173';
  const file = () => path.join(dir, AUTH_STATE_RELATIVE_PATH);

  /** Contexts as created, each page landing where `land` sends the address it opens. */
  function visitingBrowser(land: (url: string) => string = (url) => url, refuse: Partial<Record<'restore' | 'open', string>> = {}) {
    const contexts: { options: Record<string, unknown>; visited: string[]; closed: boolean }[] = [];
    /** What a test needs to change or count under a page already open. */
    const live = { go: (_url: string) => {}, settles: 0 };
    const browser: BrowserLike = {
      async newContext(options = {}) {
        const seeded = Object.keys(options).length > 0;
        if (seeded && refuse.restore) throw new Error(refuse.restore);
        const record = { options, visited: [] as string[], closed: false };
        contexts.push(record);
        let current = 'about:blank';
        live.go = (url) => {
          current = url;
        };
        return {
          async newPage() {
            return {
              goto: async (url: string) => {
                if (seeded && refuse.open) throw new Error(refuse.open);
                record.visited.push(url);
                // A login, in these doubles, ends on the account page.
                current = seeded ? land(url) : `${BASE}/account?welcome=1`;
              },
              url: () => current,
              waitForLoadState: async () => {
                live.settles++;
              },
              keyboard: { press: async () => {} },
              screenshot: async () => undefined,
              evaluate: fakeEvaluate(),
            } as never;
          },
          storageState: async () => CAPTURED,
          addInitScript: async () => {},
          async close() {
            record.closed = true;
          },
        };
      },
    };
    return { browser, contexts, live };
  }

  /** Answers the judgments in order, a string being a malformed one; drives a journey like `stubBrain`. */
  function judging(verdicts: (boolean | string | Error)[]) {
    const judged: string[] = [];
    const brain: AgentBrain = {
      nextAction: stubBrain().nextAction,
      async judge(_step, _claim, snapshot) {
        const verdict = verdicts[judged.length];
        judged.push(snapshot);
        if (verdict instanceof Error) throw verdict;
        if (typeof verdict !== 'boolean') throw new Error(verdict ?? 'judged more often than expected');
        return { pass: verdict, reason: verdict ? 'the account is shown' : 'the sign-in form is shown' };
      },
    };
    return { brain, judged };
  }

  const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error as Error);

  describe('a session with no login journey', () => {
    const headers = { headers: { Authorization: 'Bearer {{env.BLASTPROOF_AUTH_TOKEN}}' }, cache: false };

    it.each([
      ['headers', headers, { extraHTTPHeaders: { Authorization: 'Bearer super-secret-token' } }],
      ['storage_state', { storage_state: 'state.json', cache: false }, { storageState: CAPTURED }],
      ['cookies', { cookies: CAPTURED.cookies as { name: string; value: string }[], cache: false }, { storageState: CAPTURED }],
    ])('is judged in a context holding only it, on base_url: %s', async (_name, auth, seeded) => {
      await writeFile(path.join(dir, 'state.json'), JSON.stringify(CAPTURED));
      const { browser, contexts } = visitingBrowser();
      const { brain, judged } = judging([true]);

      await authenticate(options({ ...auth, verify: 'signed in' }, brain, browser));

      expect(contexts).toEqual([{ options: seeded, visited: [BASE], closed: true }]);
      expect(judged).toHaveLength(1);
    });

    it('opens no browser without verify', async () => {
      const { browser, contexts } = visitingBrowser();
      await authenticate(options(headers, judging([]).brain, browser));
      expect(contexts).toEqual([]);
    });

    it('is judged on verify_at, which never leaves the origin of base_url', async () => {
      const { browser, contexts } = visitingBrowser();
      for (const at of ['/account', '//evil.example/a', '/\\evil.example/a']) {
        await authenticate(options({ ...headers, verify: 'signed in', verify_at: at }, judging([true]).brain, browser));
      }
      const visited = contexts.flatMap((context) => context.visited);
      expect(visited[0]).toBe(`${BASE}/account`);
      expect(visited.map((url) => new URL(url).origin)).toEqual([BASE, BASE, BASE]);
    });

    it('stops the run when it is not signed in, naming the strategy, the page and the way out', async () => {
      const { browser, contexts } = visitingBrowser();
      const error = await failure(
        authenticate(options({ ...headers, verify: 'signed in', verify_at: '/account' }, judging([false, false]).brain, browser)),
      );
      expect(error).toBeInstanceOf(AuthError);
      expect(error!.message).toContain('The session from auth headers does not satisfy verify: on /account, the sign-in form is shown');
      expect(error!.message).toContain('verify_at');
      expect(contexts[0]!.closed).toBe(true);
    });

    it('looks once more before failing, on a page settled again, so one still rendering passes', async () => {
      const { browser, live } = visitingBrowser();
      const settledAt: number[] = [];
      const { brain, judged } = judging([false, true]);
      const snapshot = async () => {
        settledAt.push(live.settles);
        return '- heading "Welcome" [ref=e1]';
      };
      await authenticate({ ...options({ ...headers, verify: 'signed in' }, brain, browser), snapshot, device: 'Pixel 7' });
      expect(judged).toEqual(['- heading "Welcome"', '- heading "Welcome"']);
      expect(settledAt).toEqual([1, 2]);
    });

    it('is judged on the run\'s device', async () => {
      const { browser, contexts } = visitingBrowser();
      await authenticate({ ...options({ ...headers, verify: 'signed in' }, judging([true]).brain, browser), device: 'Pixel 7' });
      expect(contexts[0]!.options).toMatchObject({ isMobile: true });
    });

    it('asks as often as max_retries_per_step says', async () => {
      const { brain, judged } = judging(['bad', 'bad']);
      await failure(authenticate({ ...options({ ...headers, verify: 'signed in' }, brain, visitingBrowser().browser), maxRetries: 1 }));
      expect(judged).toHaveLength(1);
    });

    it('masks the reason of a refusal', async () => {
      const brain: AgentBrain = { ...stubBrain(), judge: async () => ({ pass: false, reason: 'saw super-secret-token' }) };
      const error = await failure(authenticate(options({ ...headers, verify: 'signed in' }, brain, visitingBrowser().browser)));
      expect(error!.message).toContain('saw [redacted BLASTPROOF_AUTH_TOKEN]');
    });

    it('says a session that cannot be restored is unusable, not expired', async () => {
      await writeFile(path.join(dir, 'state.json'), JSON.stringify(CAPTURED));
      const { browser } = visitingBrowser(undefined, { restore: 'browser.newContext: Error setting storage state:\nCookie should have a url or a domain/path pair' });
      const auth = { storage_state: 'state.json', verify: 'signed in', cache: false };
      const error = await failure(authenticate(options(auth, judging([]).brain, browser)));
      expect(error!.message).toContain(
        'cannot be restored into a browser context: browser.newContext: Error setting storage state: Cookie should have a url or a domain/path pair',
      );
      expect(error!.message).not.toContain('expired');
    });

    it.each([
      ['two malformed answers, then two refusals', ['bad', 'bad', false, false], 'the sign-in form is shown'],
      ['a refusal among malformed answers', ['bad', 'bad', false, 'bad'], 'the sign-in form is shown'],
      ['nothing but malformed answers', ['bad', 'bad', 'bad'], 'could not be verified: bad'],
    ])('never asks more than one time over the retry budget: %s', async (_name, verdicts, message) => {
      const { brain, judged } = judging(verdicts);
      const error = await failure(
        authenticate({ ...options({ ...headers, verify: 'signed in' }, brain, visitingBrowser().browser), maxRetries: 3 }),
      );
      expect(judged).toHaveLength(verdicts.length);
      expect(judged.length).toBeLessThanOrEqual(4);
      expect(error!.message).toContain(message);
    });

    it('never shows the judge a page outside the allowed origins, and names its origin alone', async () => {
      const { brain, judged } = judging([]);
      const { browser } = visitingBrowser(() => 'https://login.example.com/authorize?state=tok-1');
      const auth = { ...headers, verify: 'signed in' };
      const error = await failure(authenticate(options(auth, brain, browser)));
      expect(judged).toEqual([]);
      expect(error).toBeInstanceOf(AuthError);
      expect(error!.message).toContain('it led to https://login.example.com, which is outside http://localhost:4173');
      expect(error!.message).not.toContain('tok-1');

      // Gone while the snapshot was taken, and between the two looks.
      const during = visitingBrowser();
      const late = judging([true]);
      const snapshot = async () => {
        during.live.go('https://login.example.com/');
        return '- text: signed in';
      };
      expect(await failure(authenticate({ ...options(auth, late.brain, during.browser), snapshot }))).toBeInstanceOf(AuthError);
      expect(late.judged).toEqual([]);

      const between = visitingBrowser();
      let looks = 0;
      const refusing: AgentBrain = {
        ...stubBrain(),
        judge: async () => {
          between.live.go('https://login.example.com/');
          return { pass: false, reason: 'loading' };
        },
      };
      const counted = async () => `- text: ${++looks}`;
      await failure(authenticate({ ...options(auth, refusing, between.browser), snapshot: counted }));
      expect(looks).toBe(1);

      const declared = { ...options(auth, judging([true]).brain, browser), allowedOrigins: ['https://login.example.com'] };
      await authenticate(declared);
    });

    it('keeps the token out of the prompt and out of the message', async () => {
      const { browser } = visitingBrowser(undefined, { open: 'goto failed for Bearer super-secret-token' });
      const auth = { ...headers, verify: 'signed in' };
      const error = await failure(authenticate(options(auth, judging([]).brain, browser)));
      expect(error!.message).toContain('did not open with it: goto failed for Bearer [redacted BLASTPROOF_AUTH_TOKEN]');

      const { brain, judged } = judging([true]);
      await authenticate({
        ...options(auth, brain, visitingBrowser().browser),
        snapshot: async () => '- text: super-secret-token',
      });
      expect(judged).toEqual(['- text: "[redacted BLASTPROOF_AUTH_TOKEN]"'.replaceAll('"', '')]);
    });

    it('lets a stop of the run through as itself', async () => {
      const stop = new BudgetExhaustedError('calls', 1, 1);
      const { brain } = judging([stop]);
      expect(await failure(authenticate(options({ ...headers, verify: 'signed in' }, brain, visitingBrowser().browser)))).toBe(stop);
    });

    it('reads its own file, never what a login cached before', async () => {
      await writeFile(file(), JSON.stringify(CACHED));
      const own = { cookies: [{ name: 'session', value: 'mine' }], origins: [] };
      await writeFile(path.join(dir, 'state.json'), JSON.stringify(own));
      expect((await authenticate(options({ storage_state: 'state.json', cache: true }))).storageState).toEqual(own);
    });
  });

  describe('a cached session', () => {
    const auth = { steps: ['sign in'], verify: 'signed in', cache: true };

    async function run(verdicts: (boolean | string | Error)[], extra: object = {}, browser = visitingBrowser()) {
      const { brain, judged } = judging(verdicts);
      const stale: string[] = [];
      const result = authenticate({
        ...options(auth, brain, browser.browser),
        onStaleSession: (why: string) => stale.push(why),
        ...extra,
      });
      const error = await failure(result);
      const logins = browser.contexts.filter((context) => Object.keys(context.options).length === 0).length;
      return { error, judged, stale, logins, contexts: browser.contexts };
    }

    beforeEach(() => writeFile(file(), JSON.stringify({ ...CAPTURED, endedOn: '/account?welcome=1' })));

    it('is judged on the page its login ended on, and reused', async () => {
      const { logins, judged, stale, contexts } = await run([true]);
      expect([logins, judged.length, stale]).toEqual([0, 1, []]);
      expect(contexts).toEqual([
        { options: { storageState: CAPTURED }, visited: [`${BASE}/account?welcome=1`], closed: true },
      ]);
    });

    it('signs in again when it has expired, says why, and replaces it', async () => {
      await writeFile(file(), JSON.stringify({ cookies: [], origins: [], endedOn: '/old?code=tok-1' }));
      const { error, logins, stale } = await run([false, false, true, true]);
      expect(error).toBeUndefined();
      expect(logins).toBe(1);
      expect(stale).toEqual(['on /old, the sign-in form is shown']);
      expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ ...CAPTURED, endedOn: '/account?welcome=1' });
    });

    it('is judged on the address the run uses now, not the one it was cached at', async () => {
      const { contexts } = await run([true], { baseUrl: 'http://localhost:5000' });
      expect(contexts[0]!.visited).toEqual(['http://localhost:5000/account?welcome=1']);
    });

    it('keeps a page on another allowed origin whole', async () => {
      const kept = { ...CAPTURED, endedOn: 'https://app.example.com/home', signedInFor: BASE };
      await writeFile(file(), JSON.stringify(kept));
      const allowedOrigins = ['https://app.example.com'];
      const { contexts } = await run([true], { allowedOrigins });
      expect(contexts[0]!.visited).toEqual(['https://app.example.com/home']);
      // Playwright is handed nothing of ours.
      expect(contexts[0]!.options).toEqual({ storageState: CAPTURED });

      // That page says nothing about an application that has moved.
      const moved = await run([true, true], { allowedOrigins: [BASE], baseUrl: 'http://localhost:5000' });
      expect(moved.error).toBeUndefined();
      expect([moved.logins, moved.stale]).toEqual([1, ['it was not captured for http://localhost:5000']]);
      // That login ended on BASE, another origin for this run: kept whole, with whose it was.
      expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({
        ...CAPTURED,
        endedOn: `${BASE}/account?welcome=1`,
        signedInFor: 'http://localhost:5000',
      });
    });

    it.each([
      ['does not restore', { restore: 'bad state' }, 'it cannot be restored into a browser context: bad state'],
      [
        'does not open its page',
        { open: 'page.goto: ERR_X at http://localhost:4173/account?welcome=tok-1#tok-2\nCall log:\n  - http://a/?tok-3' },
        '/account did not open with it: page.goto: ERR_X at http://localhost:4173/account',
      ],
    ])('signs in again when it %s', async (_name, refuse, why) => {
      const { stale, logins } = await run([true], {}, visitingBrowser(undefined, refuse));
      expect(stale).toEqual([why]);
      expect(logins).toBe(1);
    });

    it('signs in again when the judge never answers, and when an earlier version kept no page', async () => {
      const silent = await run(['bad', 'bad', 'bad', true, true]);
      expect([silent.error, silent.logins]).toEqual([undefined, 1]);
      expect(silent.stale[0]).toContain('could not be verified: bad');

      await writeFile(file(), JSON.stringify(CAPTURED));
      const old = await run([true, true]);
      expect([old.error, old.logins, old.stale]).toEqual([undefined, 1, ['it does not say which page to verify it on']]);
    });

    it('does not sign in when the run was stopped while it was judged', async () => {
      const stop = new BudgetExhaustedError('calls', 1, 1);
      const { error, logins, stale } = await run([stop]);
      expect([error, logins, stale]).toEqual([stop, 0, []]);
    });
  });
});
