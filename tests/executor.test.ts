import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBrain } from '../src/llm/brain.js';
import type { AgentIterationInput } from '../src/llm/prompts.js';
import type { AgentAction, AssertJudgment } from '../src/llm/schemas.js';
import {
  allowedOriginsFor,
  isOriginAllowed,
  performAction,
  resolveTarget,
  type LocatorLike,
  type PageLike,
} from '../src/runner/actions.js';
import { BudgetExhaustedError, ProviderRefusedError } from '../src/runner/budget.js';
import { MalformedModelOutputError } from '../src/llm/brain.js';
import { SecretsMask } from '../src/runner/env.js';
import {
  executeTest as executeTestOnRefs,
  pageChangeNote,
  SETTLE_TIMEOUT_MS,
  type ExecutorEvent,
  type ExecutorOptions,
} from '../src/runner/executor.js';
import { describeAction, StepRecovery } from '../src/runner/recovery.js';
import { stepKey, type SavedStep } from '../src/runner/replay.js';
import { captureSnapshot, snapshotCutAt, trimSnapshot } from '../src/runner/snapshot.js';
import type { TestFile } from '../src/runner/testfile.js';

// --- fakes -----------------------------------------------------------------

/**
 * Refs for the fakes (design act-on-the-element-the-model-read). A real ref is
 * an opaque id the snapshot gives an element; here it encodes the element's
 * role and name, so `FakePage.locator('aria-ref=…')` can answer with the same
 * `role:<role>|<name>` key every test registers in `visible`, `intercepted` and
 * `delayedVisible`.
 */
const refFor = (role = '', name = ''): string => `r${Buffer.from(`${role}|${name}`).toString('hex')}`;

function keyOfRef(ref: string): string | undefined {
  if (!/^r[0-9a-f]*$/.test(ref)) return undefined;
  return `role:${Buffer.from(ref.slice(1), 'hex').toString()}`;
}

/** The action a scripted model would write: its target named by ref as well. */
function withRef(action: AgentAction): AgentAction {
  const target = action.target;
  if (!target || target.ref !== undefined || (!target.role && !target.name)) return action;
  return { ...action, target: { ...target, ref: refFor(target.role, target.name) } };
}

/** One snapshot line per element the fake page has, as AI mode prints it. */
function elementLines(page: PageLike): string {
  if (!(page instanceof FakePage)) return '';
  const keys = new Set([...page.present, ...page.visible, ...page.delayedVisible.keys(), ...page.intercepted]);
  return [...keys]
    .filter((key) => key.startsWith('role:'))
    .map((key) => {
      const [role, name] = key.slice('role:'.length).split('|') as [string, string];
      return `\n- ${role}${name ? ` ${JSON.stringify(name)}` : ''} [ref=${refFor(role, name)}]`;
    })
    .join('');
}

/**
 * The executor under test, with the scripted model's targets given refs and the
 * fake page's elements listed in its snapshot. Scripts keep naming elements by
 * role and name, as they did before refs existed; what resolution does with the
 * ref is tested where it lives, in the `resolveTarget` and `bindTarget` tests.
 */
function executeTest(page: PageLike, test: TestFile, options: ExecutorOptions): ReturnType<typeof executeTestOnRefs> {
  const brain = options.brain;
  const snapshot = options.snapshot;
  return executeTestOnRefs(page, test, {
    ...options,
    brain: {
      ...brain,
      nextAction: async (input) => withRef(await brain.nextAction(input)),
      judge: (...args) => brain.judge(...args),
    },
    snapshot: snapshot ? async (p) => (await snapshot(p)) + elementLines(p) : undefined,
  });
}

class FakeLocator implements LocatorLike {
  constructor(
    private readonly page: FakePage,
    readonly kind: string,
    readonly query: string,
  ) {}

  async count(): Promise<number> {
    const key = `${this.kind}:${this.query}`;
    const p = this.page;
    return p.present.has(key) || p.visible.has(key) || p.delayedVisible.has(key) || p.intercepted.has(key) ? 1 : 0;
  }

  private resolve(): void {
    const key = `${this.kind}:${this.query}`;
    // A key registered in `delayedVisible` is treated as visible for click/fill/etc:
    // by the time one of those runs, `waitFor` (below) has already blocked until it
    // appeared — this only matters for the browser-patience regression tests, which
    // always resolve through `waitFor` first.
    if (!this.page.visible.has(key) && !this.page.delayedVisible.has(key)) {
      throw new Error(`not visible: ${key}`);
    }
  }

  /**
   * `waitFor` alone honours a delayed appearance (browser-patience regression
   * tests, design D1/D2/D3): a key registered in `page.delayedVisible` only
   * resolves once the requested `timeout` is at least its threshold, simulating
   * an element that becomes visible after some real wait. This is a logical
   * stand-in for elapsed time — it asserts that the configured timeout value
   * actually reaches Playwright's wait, not that timing itself is accurate
   * (Playwright's own concern, not this codebase's).
   */
  async waitFor(options?: { timeout?: number }): Promise<void> {
    const key = `${this.kind}:${this.query}`;
    if (this.page.visible.has(key)) return;
    const threshold = this.page.delayedVisible.get(key);
    if (threshold !== undefined) {
      if ((options?.timeout ?? 0) >= threshold) return;
      throw new Error(`not visible within ${options?.timeout ?? 0}ms (appears after ${threshold}ms): ${key}`);
    }
    throw new Error(`not visible: ${key}`);
  }

  /**
   * A key in `page.intercepted` resolves and is actionable, and then something
   * on top of it takes the event (name-what-blocks-the-click). That ordering is
   * the whole point: `resolve()` runs first, so the fake reproduces the case the
   * translation exists for — a correct target, not a missing one.
   */
  private intercept(): void {
    const key = `${this.kind}:${this.query}`;
    if (!this.page.intercepted.has(key)) return;
    throw new Error(
      [
        'locator.click: Timeout 30000ms exceeded.',
        'Call log:',
        `  - waiting for ${key}`,
        '  -   element is visible, enabled and stable',
        '  -   <div class="overlay-backdrop"></div> intercepts pointer events',
        '  - retrying click action, attempt #1',
      ].join('\n'),
    );
  }

  async click(): Promise<void> {
    this.resolve();
    this.intercept();
    this.page.calls.push(`click ${this.kind}:${this.query}`);
    this.page.onClick?.(`${this.kind}:${this.query}`);
  }

  async hover(): Promise<void> {
    this.resolve();
    this.intercept();
    this.page.calls.push(`hover ${this.kind}:${this.query}`);
  }

  async scrollIntoViewIfNeeded(): Promise<void> {
    this.resolve();
    this.page.calls.push(`scroll ${this.kind}:${this.query}`);
  }

  async fill(value: string): Promise<void> {
    this.resolve();
    this.page.calls.push(`fill ${this.kind}:${this.query}=${value}`);
  }

  async press(key: string): Promise<void> {
    this.resolve();
    this.page.calls.push(`press ${key} on ${this.kind}:${this.query}`);
  }

  async selectOption(option: { label: string }): Promise<string[]> {
    this.resolve();
    this.page.calls.push(`select ${this.kind}:${this.query}=${option.label}`);
    return [option.label];
  }
}

class FakePage implements PageLike {
  calls: string[] = [];
  /** Keys in the snapshot whose element is not visible (yet). */
  present = new Set<string>();
  visible = new Set<string>();
  /** key ("role:button|Checkout") → ms the requested `waitFor` timeout must meet
   *  or exceed to resolve (browser-patience regression tests). */
  delayedVisible = new Map<string, number>();
  /** Keys that resolve and are actionable, but whose action another element takes
   *  (name-what-blocks-the-click). */
  intercepted = new Set<string>();
  /** Run after a successful click, so a test can model a dismissal that changes
   *  the page — the only way an overlay ever goes away here, since the runner
   *  never clears one itself (name-what-blocks-the-click, D5). */
  onClick: ((key: string) => void) | undefined = undefined;
  screenshots: string[] = [];
  currentUrl = 'about:blank';
  /** Every `timeout` passed to `goto`, in call order (browser-patience task 2.4). */
  gotoTimeouts: (number | undefined)[] = [];
  /**
   * Simulated ms this page would need to reach network idle
   * (trustworthy-verdicts design D1, tasks 5.1/5.2/5.5). Threshold-based, like
   * `delayedVisible` above: `waitForLoadState` resolves immediately once the
   * requested `timeout` is at least this value, and rejects immediately —
   * mirroring Playwright's own timeout error, not a real wait — when it is
   * not. `undefined` (default) settles immediately regardless of the
   * requested timeout, so it doesn't disturb any test that doesn't care.
   */
  settleThresholdMs: number | undefined = undefined;
  /** Every `waitForLoadState` call's requested timeout, in call order (task 5.2). */
  settleTimeouts: (number | undefined)[] = [];
  /** Raw aria snapshot returned by `locator('body').ariaSnapshot()`, for exercising
   *  the real `defaultSnapshot`/`captureSnapshot` cap-threading path (task 3.2/3.3). */
  snapshotYaml = '';

  keyboard = {
    press: async (key: string) => {
      this.calls.push(`keyboard ${key}`);
    },
  };

  async goto(url: string, options?: { timeout?: number }): Promise<void> {
    this.calls.push(`goto ${url}`);
    this.currentUrl = url;
    this.gotoTimeouts.push(options?.timeout);
  }

  async screenshot(options: { path: string }): Promise<void> {
    this.screenshots.push(options.path);
  }

  url(): string {
    return this.currentUrl;
  }

  async waitForLoadState(_state: 'networkidle', options?: { timeout?: number }): Promise<void> {
    this.calls.push('waitForLoadState');
    this.settleTimeouts.push(options?.timeout);
    if (this.settleThresholdMs !== undefined && (options?.timeout ?? 0) < this.settleThresholdMs) {
      throw new Error(`waitForLoadState: Timeout ${options?.timeout ?? 0}ms exceeded.`);
    }
  }

  /**
   * `aria-ref=…` answers with the element the ref encodes (see `refFor`);
   * `body` answers with `snapshotYaml`, for `defaultSnapshot`'s cast to a real
   * `Page`.
   */
  locator(selector: string): LocatorLike & { ariaSnapshot(): Promise<string> } {
    const key = selector.startsWith('aria-ref=') ? keyOfRef(selector.slice('aria-ref='.length)) : undefined;
    const [kind, query] = key ? [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)] : ['none', selector];
    return Object.assign(new FakeLocator(this, kind, query), { ariaSnapshot: async () => this.snapshotYaml });
  }
}

function scriptedBrain(script: Array<AgentAction | Error>, judgments?: AssertJudgment[]): AgentBrain & {
  calls: number;
  judgeCalls: number;
} {
  let calls = 0;
  let judgmentCalls = 0;
  return {
    get calls() {
      return calls;
    },
    // Exposed so a test can pin how many judgments a step spent: re-observation
    // (design D3) makes a failed assertion cost two, and DEF-004 was filed
    // because widening a scripted judgment list hid that rather than asserting it.
    get judgeCalls() {
      return judgmentCalls;
    },
    async nextAction(): Promise<AgentAction> {
      const next = script[calls++];
      if (!next) throw new Error('script exhausted');
      if (next instanceof Error) throw next;
      return next;
    },
    async judge(): Promise<AssertJudgment> {
      const next = judgments?.[judgmentCalls++];
      if (!next) throw new Error('judgment script exhausted');
      return next;
    },
  };
}

const click = (name: string, reasoning = 'r'): AgentAction => ({
  action: 'click',
  target: { role: 'button', name },
  reasoning,
});

/**
 * The two turns a step takes when its subject is something other than what the
 * model chose: one action that succeeds, then `done`.
 *
 * A bare `done` used to be the convenient way to end a step here. Since
 * close-a-step-on-what-was-done the executor refuses to close a step in which
 * nothing succeeded, so that shortcut is no longer a shape a real run can take —
 * and a test written on it was pinning behaviour the runner has stopped
 * allowing.
 *
 * A keypress rather than a click, because `FakePage.visible` is empty by default
 * and every click on it fails by design; rather than an assertion, so no test's
 * judge-call count moves. `Escape` rather than `Enter`: only a key that
 * activates a control counts as a commit, so this cannot trip the
 * repeated-commit refusal when a test uses it twice.
 */
const finishes = (reasoning = 'ok'): AgentAction[] => [
  { action: 'press', value: 'Escape', reasoning },
  { action: 'done', reasoning },
];

function makeTest(overrides: Partial<TestFile> = {}): TestFile {
  return {
    path: '.blastproof/tests/sample.yaml',
    summary: 'Sample test',
    steps: ['step one'],
    priority: 'P1',
    tags: [],
    routes: [],
    auth: true, // both are required and defaulted by the parser (#23)
    ...overrides,
  };
}

let sessionDir: string;

beforeEach(async () => {
  sessionDir = await mkdtemp(path.join(tmpdir(), 'blastproof-session-'));
});

afterEach(async () => {
  await rm(sessionDir, { recursive: true, force: true });
});

/** Mirrors config `browser.timeout_ms`'s own schema default (src/config.ts). */
const DEFAULT_TEST_TIMEOUT_MS = 30_000;

/**
 * Base `ExecutorOptions` for tests that don't care about the specific timeout
 * value. `timeoutMs` is required on the real type (browser-patience design:
 * there is no legitimate production reason to run without it — an unset value
 * would silently reinstate the two-second wait this change exists to fix), so
 * every call site in this file must supply one. Centralising the default here,
 * rather than at each of this file's ~30 `executeTest` calls, is what keeps that
 * requirement cheap instead of scattering an arbitrary placeholder number
 * everywhere (mirrors `auth.test.ts`'s `options()`).
 */
function baseOptions(brain: AgentBrain, overrides: Partial<ExecutorOptions> = {}): ExecutorOptions {
  return {
    brain,
    sessionDir,
    baseUrl: 'http://x.test',
    timeoutMs: DEFAULT_TEST_TIMEOUT_MS,
    snapshot: async () => 'snap',
    // A `fail` with nothing done would otherwise watch a page that never
    // changes for 3 s; the tests of that look set their own window.
    renderWatchMs: 0,
    ...overrides,
  };
}

// --- executor loop ----------------------------------------------------------

describe('executeTest', () => {
  it('passes a test when the LLM completes each step with done', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add to cart');
    const brain = scriptedBrain([click('Add to cart'), { action: 'done', reasoning: 'item added' }]);

    const result = await executeTest(page, makeTest(), baseOptions(brain, { baseUrl: 'http://localhost:4173' }));

    expect(result.status).toBe('passed');
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.status).toBe('passed');
    expect(page.calls[0]).toBe('goto http://localhost:4173/');
    expect(page.screenshots).toHaveLength(0);
  });

  it('runs setup steps before test steps', async () => {
    const page = new FakePage();
    const brain = scriptedBrain([...finishes('s'), ...finishes('m')]);
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ setup: ['log in first'], steps: ['main step'] }),
      baseOptions(brain, { snapshot: async () => 's', onEvent: (e) => events.push(e) }),
    );

    expect(result.steps[0]?.reason).toBeUndefined();
    expect(result.status).toBe('passed');
    expect(result.steps.map((s) => [s.step, s.setup])).toEqual([
      ['log in first', true],
      ['main step', false],
    ]);
  });

  it('self-heals: retries with a fresh snapshot after an element is not found', async () => {
    const page = new FakePage();
    // First click targets a stale label, second attempt picks the right one.
    const brain = scriptedBrain([
      click('Old label'),
      click('New label'),
      { action: 'done', reasoning: 'clicked' },
    ]);
    page.visible.add('role:button|New label');

    const result = await executeTest(page, makeTest(), baseOptions(brain, { snapshot: async () => 'fresh snap' }));

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.failedAttempts).toBe(1);
    expect(brain.calls).toBe(3);
  });

  it('fails the step when the LLM returns fail, captures a screenshot, stops remaining steps', async () => {
    const page = new FakePage();
    const brain = scriptedBrain([{ action: 'fail', reasoning: 'login button is gone' }]);

    const result = await executeTest(page, makeTest({ steps: ['do a', 'do b'] }), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(result.steps).toHaveLength(1);
    expect(result.failedStep).toBe('do a');
    expect(result.reason).toContain('login button is gone');
    expect(result.screenshot).toBeDefined();
    expect(page.screenshots[0]).toContain('sample-test');
    expect(page.screenshots[0]).toMatch(/\.png$/);
  });

  it('exhausts the retry budget on repeated element failures and fails the step', async () => {
    const page = new FakePage();
    page.present.add('role:button|Nope'); // in the snapshot, never visible
    const brain = scriptedBrain([click('Nope'), click('Nope'), click('Nope')]);

    const result = await executeTest(page, makeTest(), baseOptions(brain, { maxRetries: 3 }));

    expect(result.status).toBe('failed');
    expect(result.reason).toContain('Element not found');
    expect(result.steps[0]?.failedAttempts).toBe(3);
  });

  it('counts malformed model output as a failed attempt', async () => {
    const page = new FakePage();
    const brain = scriptedBrain([
      new Error('Model returned an invalid action'),
      ...finishes('recovered'),
    ]);

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.failedAttempts).toBe(1);
  });

  it('terminates the step on a passing assertion: an offered fail is never requested', async () => {
    const page = new FakePage();
    // The second scripted action would fail the step if it were ever asked for.
    // Regression for the defect: a passing assertion used to `continue` the loop,
    // giving the model a further turn in which it could contradict its own pass.
    const brain = scriptedBrain(
      [
        { action: 'assert', reasoning: 'check', expectation: 'total is $80' },
        { action: 'fail', reasoning: 'should never be requested' },
      ],
      [{ pass: true, reason: 'total shows $80' }],
    );

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.status).toBe('passed');
  });

  it('makes no further nextAction call once an assertion passes (design D3: the economic claim)', async () => {
    const page = new FakePage();
    const brain = scriptedBrain(
      [{ action: 'assert', reasoning: 'check', expectation: 'total is $80' }],
      [{ pass: true, reason: 'total shows $80' }],
    );

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('passed');
    expect(brain.calls).toBe(1);
  });

  it('retries a failing assertion to the budget and then fails the step, unchanged', async () => {
    const page = new FakePage();
    const failing = scriptedBrain(
      Array(3).fill({ action: 'assert', reasoning: 'check', expectation: 'total is $80' }),
      // Six, not three: each failed judgment is now re-judged against a freshly
      // settled page before control returns to the model (design D3), so three
      // failing attempts consume two judgments apiece.
      Array(6).fill({ pass: false, reason: 'no total rendered' }),
    );

    const failResult = await executeTest(page, makeTest(), baseOptions(failing, { maxRetries: 3 }));

    expect(failResult.status).toBe('failed');
    expect(failResult.reason).toContain('no total rendered');
    expect(failResult.steps[0]?.failedAttempts).toBe(3);
    // Widening the scripted judgments from 3 to 6 was not bookkeeping: each
    // failed judgment is re-judged against a freshly settled page before the
    // model is asked again (design D3). Assert that, or this test would keep
    // passing if re-observation were reverted (DEF-004).
    expect(failing.judgeCalls).toBe(6);
    expect(failing.calls).toBe(3);
  });

  it('aborts a step that exceeds the iteration cap', async () => {
    const page = new FakePage();
    const brain = scriptedBrain(Array(6).fill({ action: 'press', value: 'Tab', reasoning: 'wander' }));

    const result = await executeTest(page, makeTest(), baseOptions(brain, { maxIterationsPerStep: 5 }));

    expect(result.status).toBe('failed');
    expect(result.reason).toContain('exceeded 5 actions');
  });

  it('masks secrets in emitted events and failure reasons', async () => {
    const page = new FakePage();
    const brain = scriptedBrain([
      { action: 'fill', target: { role: 'textbox', name: 'Password' }, value: 's3cret', reasoning: 'type s3cret' },
      { action: 'fail', reasoning: 'login with s3cret rejected' },
    ]);
    page.visible.add('role:textbox|Password');
    const events: ExecutorEvent[] = [];
    const mask = (s: string) => s.replaceAll('s3cret', '***');

    // The step names the value, as a correctly authored one does — the executor
    // refuses a value it cannot source, so a fixture whose step names none would
    // now be testing the refusal rather than the mask. It makes this test
    // stronger: the secret is in the step text too, so results must mask that.
    const test = makeTest({ steps: ['fill the password field with s3cret'] });
    const result = await executeTest(page, test, baseOptions(brain, { mask, onEvent: (e) => events.push(e) }));

    const serialized = JSON.stringify(events) + JSON.stringify(result);
    expect(serialized).not.toContain('s3cret');
    expect(serialized).toContain('***');
    // …but the real value reached the page
    expect(page.calls).toContain('fill role:textbox|Password=s3cret');
  });

  // Spec agentic-execution, scenario "Budget exhausted mid-step" (design D3): a
  // budget/deadline stop ends the run, it does not fail the step or the test.
  describe('budget exhaustion (design D3)', () => {
    it('propagates BudgetExhaustedError from nextAction instead of failing the step', async () => {
      const page = new FakePage();
      const brain = scriptedBrain([new BudgetExhaustedError('calls', 5, 5)]);

      await expect(executeTest(page, makeTest(), baseOptions(brain))).rejects.toThrow(BudgetExhaustedError);
    });

    it('propagates BudgetExhaustedError from judge instead of failing the step', async () => {
      const page = new FakePage();
      const brain: AgentBrain = {
        nextAction: async () => ({ action: 'assert', reasoning: 'check', expectation: 'total is $80' }),
        judge: async () => {
          throw new BudgetExhaustedError('tokens', 1000, 1000);
        },
      };

      await expect(executeTest(page, makeTest(), baseOptions(brain))).rejects.toThrow(BudgetExhaustedError);
    });

    it('does not spend it from the retry budget: a single exhaustion is never retried', async () => {
      const page = new FakePage();
      let calls = 0;
      const brain: AgentBrain = {
        nextAction: async () => {
          calls++;
          throw new BudgetExhaustedError('calls', 1, 1);
        },
        judge: async () => ({ pass: true, reason: 'n/a' }),
      };

      await expect(executeTest(page, makeTest(), baseOptions(brain, { maxRetries: 3 }))).rejects.toThrow(
        BudgetExhaustedError,
      );
      expect(calls).toBe(1);
    });
  });

  // A malformed judgment is one failed attempt, as a malformed decision always
  // was (design count-a-malformed-judgment-as-an-attempt, D1). Reproduced on the
  // demo app: one corrupted judge answer failed the test outright.
  describe('a malformed judgment', () => {
    const assertAction: AgentAction = { action: 'assert', reasoning: 'check', expectation: 'total is $80' };
    const malformed = () => new MalformedModelOutputError('Model returned an invalid assert judgment: bad');

    function judgeBrain(judgments: Array<AssertJudgment | Error>): AgentBrain & { judgeCalls: number } {
      let judgeCalls = 0;
      return {
        get judgeCalls() {
          return judgeCalls;
        },
        nextAction: async () => assertAction,
        judge: async () => {
          const next = judgments[judgeCalls++];
          if (!next) throw new Error('judgment script exhausted');
          if (next instanceof Error) throw next;
          return next;
        },
      };
    }

    it('costs one attempt and the step goes on to pass, with the error in the record', async () => {
      const events: ExecutorEvent[] = [];
      const brain = judgeBrain([malformed(), { pass: true, reason: 'total shows $80' }]);

      const result = await executeTest(
        new FakePage(),
        makeTest(),
        baseOptions(brain, { maxRetries: 3, onEvent: (e) => events.push(e) }),
      );

      expect(result.status).toBe('passed');
      expect(result.steps[0]?.failedAttempts).toBe(1);
      const results = events.flatMap((e) => (e.type === 'action' ? [e.result] : []));
      expect(results[0]).toMatch(/^error: Model returned an invalid assert judgment/);
      expect(results[1]).toMatch(/^ok: assertion passed/);
    });

    it('fails the step only once the retry budget is spent', async () => {
      const brain = judgeBrain([malformed(), malformed(), malformed(), malformed()]);

      const result = await executeTest(new FakePage(), makeTest(), baseOptions(brain, { maxRetries: 3 }));

      expect(result.status).toBe('failed');
      expect(brain.judgeCalls).toBe(3);
      expect(result.reason).toMatch(/^error: Model returned an invalid assert judgment/);
    });

    it('counts an error in the re-observation as the same single attempt', async () => {
      // The re-observation is part of one judgment (trustworthy-verdicts, D3):
      // a failed first judgment followed by a malformed re-observation is one
      // attempt, not two.
      const brain = judgeBrain([
        { pass: false, reason: 'not yet' },
        malformed(),
        { pass: true, reason: 'total shows $80' },
      ]);

      const result = await executeTest(new FakePage(), makeTest(), baseOptions(brain, { maxRetries: 3 }));

      expect(result.status).toBe('passed');
      expect(result.steps[0]?.failedAttempts).toBe(1);
    });

    it('still lets a stop of the run through, from either judgment', async () => {
      await expect(
        executeTest(new FakePage(), makeTest(), baseOptions(judgeBrain([new ProviderRefusedError(402, 'x')]))),
      ).rejects.toThrow(ProviderRefusedError);
      await expect(
        executeTest(
          new FakePage(),
          makeTest(),
          baseOptions(judgeBrain([{ pass: false, reason: 'no' }, new BudgetExhaustedError('calls', 1, 1)])),
        ),
      ).rejects.toThrow(BudgetExhaustedError);
    });
  });

  // A provider that gave no response stops the run the same way (design
  // stop-the-run-when-the-provider-refuses, D2): it used to be counted as a
  // malformed answer and fail the step (#125).
  describe('provider refusal', () => {
    it('propagates a refusal from nextAction, never retrying it', async () => {
      const page = new FakePage();
      let calls = 0;
      const brain: AgentBrain = {
        nextAction: async () => {
          calls++;
          throw new ProviderRefusedError(402, 'no credit');
        },
        judge: async () => ({ pass: true, reason: 'n/a' }),
      };

      await expect(executeTest(page, makeTest(), baseOptions(brain, { maxRetries: 3 }))).rejects.toThrow(
        ProviderRefusedError,
      );
      expect(calls).toBe(1);
    });

    it('propagates a refusal from the judgment instead of failing the step', async () => {
      const page = new FakePage();
      const brain: AgentBrain = {
        nextAction: async () => ({ action: 'assert', reasoning: 'check', expectation: 'total is $80' }),
        judge: async () => {
          throw new ProviderRefusedError(503, 'unavailable');
        },
      };

      await expect(executeTest(page, makeTest(), baseOptions(brain))).rejects.toThrow(ProviderRefusedError);
    });
  });
});

describe('refs reach only the model that chooses an element (act-on-the-element-the-model-read, D3)', () => {
  it('gives the acting model the refs and the judge the page without them', async () => {
    const page = new FakePage();
    const acted: string[] = [];
    const judged: string[] = [];
    const brain: AgentBrain = {
      nextAction: async (input) => {
        acted.push(input.snapshot);
        return { action: 'assert', reasoning: 'check', expectation: 'the cart is shown' };
      },
      judge: async (_step, _expectation, snapshot) => {
        judged.push(snapshot);
        return { pass: true, reason: 'shown' };
      },
    };

    await executeTest(
      page,
      makeTest({ steps: ['verify the cart is shown'] }),
      baseOptions(brain, { snapshot: async () => '- heading "Your cart" [level=1] [ref=f1e8]\n- button "Checkout" [ref=f1e25]' }),
    );

    expect(acted[0]).toContain('[ref=f1e25]');
    expect(judged[0]).toBe('- heading "Your cart" [level=1]\n- button "Checkout"');
  });

  it('acts on the element the ref names when two share a name, and logs what it acted on', async () => {
    const page = new FakePage();
    const events: ExecutorEvent[] = [];
    const brain = scriptedBrain([
      { action: 'click', target: { ref: 'row2', role: 'button', name: 'delete' }, reasoning: 'second row' },
      { action: 'done', reasoning: 'deleted' },
    ]);
    page.visible.add('role:button|Delete');

    await executeTestOnRefs(
      new (class extends FakePage {
        override locator(selector: string) {
          // Two buttons named Delete: only the ref tells them apart.
          return page.locator(selector === 'aria-ref=row2' ? `aria-ref=${refFor('button', 'Delete')}` : 'aria-ref=none');
        }
      })(),
      makeTest(),
      baseOptions(brain, {
        snapshot: async () => '- button "Delete" [ref=row1]\n- button "Delete" [ref=row2]',
        onEvent: (e) => events.push(e),
      }),
    );

    expect(page.calls).toContain('click role:button|Delete');
    const clicked = events.find((e) => e.type === 'action' && e.action.action === 'click');
    expect(clicked?.type === 'action' && clicked.result).toBe('ok: clicked role=button name="Delete"');
  });
});

// --- action mapping ---------------------------------------------------------

describe('performAction / resolveTarget', () => {
  it('resolves relative navigate URLs against base_url', async () => {
    const page = new FakePage();
    const result = await performAction(
      page,
      { action: 'navigate', value: '/login', reasoning: 'go' },
      { baseUrl: 'http://localhost:4173' },
    );
    expect(page.calls).toContain('goto http://localhost:4173/login');
    expect(result).toContain('/login');
  });

  it('throws ActionError naming the target when nothing resolves', async () => {
    const page = new FakePage();
    await expect(resolveTarget(page, { role: 'button', name: 'Ghost' })).rejects.toThrow(
      /Element not found: role=button name="Ghost"/,
    );
  });

  it('requires a value for fill and a target for click', async () => {
    const page = new FakePage();
    await expect(
      performAction(page, { action: 'fill', target: { ref: 'e1', role: 'textbox', name: 'x' }, reasoning: 'r' }, { baseUrl: 'http://x.test' }),
    ).rejects.toThrow(/requires a value/);
    await expect(
      performAction(page, { action: 'click', reasoning: 'r' }, { baseUrl: 'http://x.test' }),
    ).rejects.toThrow(/requires a target/);
  });

  it('rejects control actions handled by the executor', async () => {
    const page = new FakePage();
    await expect(
      performAction(page, { action: 'done', reasoning: 'r' }, { baseUrl: 'http://x.test' }),
    ).rejects.toThrow(/handled by the executor/);
  });

  it('presses a key on the page when no target is given', async () => {
    const page = new FakePage();
    await performAction(page, { action: 'press', value: 'Enter', reasoning: 'r' }, { baseUrl: 'http://x.test' });
    expect(page.calls).toContain('keyboard Enter');
  });
});

// --- browser-patience: resolution and navigation honour the configured timeout ---
// Regression tests for the defect: `ActionContext.resolveTimeoutMs` was never set by
// any caller, so `resolveTarget` always fell back to a fixed 2s and `navigate` to a
// hardcoded 30s, regardless of `browser.timeout_ms` (design D1/D2/D3).

describe('navigate honours the configured timeout, not a fixed value (task 2.4)', () => {
  it('passes the context timeout to page.goto', async () => {
    const page = new FakePage();
    await performAction(
      page,
      { action: 'navigate', value: '/checkout', reasoning: 'go' },
      { baseUrl: 'http://localhost:4173', resolveTimeoutMs: 5_000 },
    );
    expect(page.gotoTimeouts).toEqual([5_000]);
  });

  it('falls back to 30s when no timeout is configured, unchanged from before', async () => {
    const page = new FakePage();
    await performAction(
      page,
      { action: 'navigate', value: '/checkout', reasoning: 'go' },
      { baseUrl: 'http://localhost:4173' },
    );
    expect(page.gotoTimeouts).toEqual([30_000]);
  });
});

describe('executeTest threads the configured browser timeout into resolution (design D1/D2/D3)', () => {
  it('resolves an element visible only after the old fixed 2s once given a longer configured timeout, consuming no retry', async () => {
    const page = new FakePage();
    // Needs a wait of at least 4s to resolve — longer than the old hardcoded 2s
    // default that `resolveTarget` fell back to before this fix, since no caller
    // ever set `ActionContext.resolveTimeoutMs`. Before the fix, `executeTest` had
    // no `timeoutMs` option at all, so this element could never resolve regardless
    // of what a user set in `browser.timeout_ms`.
    page.delayedVisible.set('role:button|Checkout', 4_000);
    const brain = scriptedBrain([click('Checkout'), { action: 'done', reasoning: 'clicked' }]);

    const result = await executeTest(page, makeTest(), baseOptions(brain, { timeoutMs: 10_000 }));

    expect(result.status).toBe('passed');
    expect(page.calls).toContain('click role:button|Checkout');
    // Waiting is not retrying (design D3): the slow element cost nothing from the
    // self-healing retry budget.
    expect(result.steps[0]?.failedAttempts).toBe(0);
  });

  it('fails the same resolution when the configured timeout does not cover the wait (would also fail pre-fix, for the same reason)', async () => {
    const page = new FakePage();
    page.delayedVisible.set('role:button|Checkout', 4_000);
    const brain = scriptedBrain([click('Checkout'), click('Checkout'), click('Checkout')]);

    const result = await executeTest(page, makeTest(), baseOptions(brain, { timeoutMs: 1_000, maxRetries: 3 }));

    expect(result.status).toBe('failed');
    expect(result.reason).toContain('Element not found');
  });

  it('an element that never appears still fails and never consumes more than one retry per attempt, however large the configured timeout (task 2.3)', async () => {
    const page = new FakePage(); // nothing ever becomes visible, however long resolution waits
    const brain = scriptedBrain([click('Ghost'), click('Ghost'), click('Ghost')]);

    const result = await executeTest(page, makeTest(), baseOptions(brain, { timeoutMs: 60_000, maxRetries: 3 }));

    expect(result.status).toBe('failed');
    // Exactly the retry budget, not more: raising the timeout never increases the
    // number of attempts (design D3).
    expect(result.steps[0]?.failedAttempts).toBe(3);
    expect(brain.calls).toBe(3);
  });
});

// --- trustworthy-verdicts: snapshots describe a settled page (design D1/D2/D3,
// task group 2/3/5) -----------------------------------------------------------

describe('snapshots are captured only after the page settles (task group 2)', () => {
  it('waits for the page to settle before every snapshot, in order — not merely that a wait method exists (task 5.1)', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add to cart');
    const brain = scriptedBrain([click('Add to cart'), { action: 'done', reasoning: 'done' }]);

    // The injected snapshot function logs into the same ordered call list as
    // `waitForLoadState`, so the assertion below is about interleaving, not
    // merely that both were called some number of times.
    await executeTest(
      page,
      makeTest(),
      baseOptions(brain, {
        snapshot: async () => {
          page.calls.push('snapshot');
          return 'snap';
        },
      }),
    );

    // Two iterations happened (click, then done): each snapshot must be
    // immediately preceded by a settle wait, every time, not just once.
    const settleAndSnapshotCalls = page.calls.filter((c) => c === 'waitForLoadState' || c === 'snapshot');
    expect(settleAndSnapshotCalls).toEqual(['waitForLoadState', 'snapshot', 'waitForLoadState', 'snapshot']);
  });

  it('bounds settling by its own short budget, not `browser.timeout_ms` — exceeding it is silent and the loop proceeds (task 5.2, design D1)', async () => {
    const page = new FakePage();
    page.settleThresholdMs = Infinity; // never settles, however long it is given
    const brain = scriptedBrain(finishes('moved on anyway'));

    // timeoutMs (browser.timeout_ms) is deliberately much larger than the settle
    // budget, so a settle call bounded by timeoutMs would never time out here —
    // this is what proves the bound used is SETTLE_TIMEOUT_MS, not timeoutMs.
    const result = await executeTest(page, makeTest(), baseOptions(brain, { timeoutMs: 60_000 }));

    expect(result.status).toBe('passed'); // a page that never settles does not fail the run
    // Every settle, not the first: the step now takes two turns, and what this
    // pins is the bound each one used, not how many there were.
    expect(page.settleTimeouts.length).toBeGreaterThan(0);
    expect(page.settleTimeouts.every((t) => t === SETTLE_TIMEOUT_MS)).toBe(true);
  });
});

describe('a failed judgment re-observes before the model re-decides (task group 3)', () => {
  it('an expectation that fails on a stale snapshot and holds on a settled one passes without asking the model again — the false FAIL, in unit form (task 5.3)', async () => {
    const page = new FakePage();
    const brain = scriptedBrain(
      [{ action: 'assert', reasoning: 'check', expectation: 'ticket confirmed' }],
      [
        { pass: false, reason: 'stale: still shows the form' },
        { pass: true, reason: 'settled: confirmation shown' },
      ],
    );

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.status).toBe('passed');
    // The model was asked for an action exactly once: re-observation resolved
    // the false FAIL internally, without a second `nextAction` turn.
    expect(brain.calls).toBe(1);
  });

  it('an expectation that still fails on a fresh, settled snapshot returns control to the model, unchanged (task 5.4)', async () => {
    const page = new FakePage();
    let nextActionCalls = 0;
    let judgeCalls = 0;
    const brain: AgentBrain = {
      async nextAction() {
        nextActionCalls++;
        // Turn 2 acts before turn 3 closes: a failed assertion is not evidence
        // that anything happened, so `done` straight after one is refused
        // (close-a-step-on-what-was-done, D4). What this test pins — control
        // returning to the model after a re-observed failure — is unchanged.
        if (nextActionCalls === 1)
          return { action: 'assert', reasoning: 'check', expectation: 'ticket confirmed' };
        if (nextActionCalls === 2) return { action: 'press', value: 'Escape', reasoning: 'move on' };
        return { action: 'done', reasoning: 'moving on' };
      },
      async judge() {
        judgeCalls++;
        return { pass: false, reason: `attempt ${judgeCalls}` };
      },
    };

    const result = await executeTest(page, makeTest(), baseOptions(brain, { maxRetries: 3 }));

    expect(result.status).toBe('passed'); // control came back and the model closed the step
    // Both the primary judgment and the re-observation failed — this is the
    // signal that distinguishes "control returned to the model" from a lucky
    // re-observation: two judge calls happened before nextAction was asked again.
    expect(judgeCalls).toBe(2);
    expect(nextActionCalls).toBe(3);
  });

  it('re-observation is bounded by the existing retry budget, not a budget of its own (task 5.5)', async () => {
    const page = new FakePage();
    let nextActionCalls = 0;
    let judgeCalls = 0;
    const brain: AgentBrain = {
      async nextAction() {
        nextActionCalls++;
        return { action: 'assert', reasoning: 'check', expectation: 'ticket confirmed' };
      },
      async judge() {
        judgeCalls++;
        return { pass: false, reason: 'never settles' };
      },
    };

    const result = await executeTest(page, makeTest(), baseOptions(brain, { maxRetries: 2 }));

    expect(result.status).toBe('failed');
    // Exactly the retry budget's worth of turns handed to the model...
    expect(nextActionCalls).toBe(2);
    // ...even though each of those turns cost two judge calls (primary +
    // re-observation): re-observation never grows the retry budget itself,
    // so the step still fails at exactly maxRetries and cannot loop past it.
    expect(judgeCalls).toBe(4);
  });
});

// --- judge-the-step: the step is the question, the expectation is the claim
// offered in support (design D1); an entered value is not a committed one
// (design D2) --------------------------------------------------------------

/**
 * A judge fake that decides from the STEP's own quoted target rather than
 * from whatever the model's expectation claims — the anchoring the fix is
 * supposed to make possible. `expectation` is only echoed into the reason,
 * mirroring design D1: useful context, not the question. A match only counts
 * if it sits outside a line naming an editable, unsubmitted control (design
 * D2) — a plain heuristic stand-in for "entered is not committed".
 */
function stepAnchoredJudge(step: string, expectation: string, snapshot: string): AssertJudgment {
  const target = /"([^"]+)"/.exec(step)?.[1] ?? '';
  const committedLine = snapshot
    .split('\n')
    .find((line) => target.length > 0 && line.includes(target) && !/textbox|dialog/i.test(line));
  return committedLine
    ? { pass: true, reason: `"${target}" is committed: ${committedLine.trim()} (offered: ${expectation})` }
    : { pass: false, reason: `"${target}" is not committed outside an editable control (offered: ${expectation})` };
}

describe('judge-the-step: the step is the question (task group 2/3, #31)', () => {
  it(
    'fails the step when the offered expectation is true of the page but does not establish the step ' +
      '(task 4.1 — the "Show Archived checkbox" substitution)',
    async () => {
      const page = new FakePage();
      const step = 'verify "Eval Gamma Project" is visible in the projects list';
      // The snapshot genuinely lacks the project; it does contain something
      // else that is true — exactly the shape of the observed defect.
      const snapshot = [
        '- main:',
        '  - list "Projects":',
        '    - listitem: Inbox',
        '    - listitem: My Open Tasks',
        '  - checkbox "Show Archived"',
      ].join('\n');
      const receivedSteps: string[] = [];
      const brain: AgentBrain = {
        async nextAction() {
          // True of the snapshot, and unrelated to what the step asks —
          // the claim that closed the step in the observed defect.
          return { action: 'assert', reasoning: 'checking', expectation: 'the Show Archived checkbox is visible' };
        },
        async judge(receivedStep, expectation, snap) {
          receivedSteps.push(receivedStep);
          return stepAnchoredJudge(receivedStep, expectation, snap);
        },
      };

      const result = await executeTest(
        page,
        makeTest({ steps: [step] }),
        baseOptions(brain, { snapshot: async () => snapshot, maxRetries: 1 }),
      );

      // Fails against current code (task 4.6): `judge()` never receives the
      // step there, so this capture would hold the *expectation* text instead.
      expect(receivedSteps[0]).toBe(step);
      expect(result.status).toBe('failed');
      expect(result.steps[0]?.status).toBe('failed');
    },
  );

  it(
    'fails the step when a claim is satisfied only by a value sitting in an uncommitted control ' +
      '(task 4.2 — the unsubmitted "New project" dialog)',
    async () => {
      const page = new FakePage();
      const step = 'verify "Eval Gamma Project" is visible in the projects list';
      // The title exists on the page, but only inside the unsubmitted dialog's
      // own textbox — never committed to the list itself.
      const snapshot = [
        '- main:',
        '  - list "Projects":',
        '    - listitem: Inbox',
        '  - dialog "New project":',
        '    - textbox "Title": Eval Gamma Project',
      ].join('\n');
      const receivedSteps: string[] = [];
      const brain: AgentBrain = {
        async nextAction() {
          return {
            action: 'assert',
            reasoning: 'checking',
            expectation: 'the Title textbox shows "Eval Gamma Project"',
          };
        },
        async judge(receivedStep, expectation, snap) {
          receivedSteps.push(receivedStep);
          return stepAnchoredJudge(receivedStep, expectation, snap);
        },
      };

      const result = await executeTest(
        page,
        makeTest({ steps: [step] }),
        baseOptions(brain, { snapshot: async () => snapshot, maxRetries: 1 }),
      );

      expect(receivedSteps[0]).toBe(step);
      expect(result.status).toBe('failed');
      expect(result.steps[0]?.reason).toContain('not committed outside an editable control');
    },
  );

  it(
    "a legitimate second attempt still passes once the step's own outcome holds — re-observation " +
      '(trustworthy-verdicts) is not undone by anchoring on the step (task 4.3)',
    async () => {
      const page = new FakePage();
      const step = 'verify "Eval Gamma Project" is visible in the projects list';
      const staleSnapshot = ['- main:', '  - list "Projects":', '    - listitem: Inbox'].join('\n');
      const settledSnapshot = [
        '- main:',
        '  - list "Projects":',
        '    - listitem: Inbox',
        '    - listitem: Eval Gamma Project',
      ].join('\n');
      let snapshotCalls = 0;
      const receivedSteps: string[] = [];
      const brain: AgentBrain = {
        async nextAction() {
          return {
            action: 'assert',
            reasoning: 'checking',
            expectation: '"Eval Gamma Project" appears in the projects list',
          };
        },
        async judge(receivedStep, expectation, snap) {
          receivedSteps.push(receivedStep);
          return stepAnchoredJudge(receivedStep, expectation, snap);
        },
      };

      const result = await executeTest(
        page,
        makeTest({ steps: [step] }),
        baseOptions(brain, {
          snapshot: async () => {
            snapshotCalls++;
            return snapshotCalls === 1 ? staleSnapshot : settledSnapshot;
          },
        }),
      );

      expect(result.status).toBe('passed');
      expect(result.steps[0]?.status).toBe('passed');
      // Both the primary judgment and the re-observation received the SAME
      // step — anchoring on the step is not a one-shot check.
      expect(receivedSteps).toHaveLength(2);
      expect(receivedSteps[0]).toBe(step);
      expect(receivedSteps[1]).toBe(step);
    },
  );

  it("the model's expectation and the judge's reason are still recorded and reported (task 4.5)", async () => {
    const page = new FakePage();
    const brain = scriptedBrain(
      [{ action: 'assert', reasoning: 'checking totals', expectation: 'total shows $80' }],
      [{ pass: true, reason: 'a $80 total line is visible' }],
    );
    const events: ExecutorEvent[] = [];

    const result = await executeTest(page, makeTest(), baseOptions(brain, { onEvent: (e) => events.push(e) }));

    expect(result.status).toBe('passed');
    const actionEvent = events.find((e) => e.type === 'action');
    expect(actionEvent?.type).toBe('action');
    if (actionEvent?.type === 'action') {
      // The model's own expectation is still on the emitted action...
      expect(actionEvent.action.expectation).toBe('total shows $80');
      // ...and the judge's reason still ends up in the reported result string.
      expect(actionEvent.result).toContain('a $80 total line is visible');
    }
  });

  // Regression #2, found only against a real model after the first two unit
  // suites went green (the auth.verify fix above was regression #1): anchoring
  // on the step made an ACTION-shaped step ("submit the login form") fail
  // exactly when it succeeded, because succeeding is what makes the form the
  // step names disappear. `stepAnchoredJudge` above models entered-vs-committed
  // (design D2) but not this — it would have found nothing to match once the
  // login form's own controls were gone, and failed here too. This one models
  // the added clause instead: an action-shaped step is satisfied by the
  // absence of a failure signal, not by the continued presence of its own
  // named control.
  function actionOutcomeJudge(step: string, expectation: string, snapshot: string): AssertJudgment {
    const failureSignal = /error|invalid|validation/i.test(snapshot);
    return failureSignal
      ? { pass: false, reason: `snapshot shows a failure signal for "${step}" (offered: ${expectation})` }
      : { pass: true, reason: `no failure signal; "${step}" is treated as having taken effect (offered: ${expectation})` };
  }

  it(
    'passes an action-shaped step once its own named control is gone from a page showing no failure signal ' +
      '(the "submit the login form" regression — a successful action, not an unverifiable one)',
    async () => {
      const page = new FakePage();
      const step = 'submit the login form';
      // The login form is gone; the page has moved on to a signed-in
      // dashboard — exactly what a successful submission produces, and
      // exactly the shape that failed against a real model when the judge
      // required the form's own controls to still be present.
      const snapshot = [
        '- main:',
        '  - heading "Good afternoon, [redacted TEST_USER]"',
        '  - list "Projects":',
        '    - listitem: Inbox',
      ].join('\n');
      const receivedSteps: string[] = [];
      const brain: AgentBrain = {
        async nextAction() {
          return { action: 'assert', reasoning: 'checking', expectation: 'the login form has been submitted' };
        },
        async judge(receivedStep, expectation, snap) {
          receivedSteps.push(receivedStep);
          return actionOutcomeJudge(receivedStep, expectation, snap);
        },
      };

      const result = await executeTest(page, makeTest({ steps: [step] }), baseOptions(brain, { snapshot: async () => snapshot }));

      expect(receivedSteps[0]).toBe(step);
      expect(result.status).toBe('passed');
    },
  );

  it('still fails an action-shaped step when the page shows an explicit failure signal, not merely a changed one', async () => {
    // Kept narrow (task 3.2-style guard, applied to this third clause too):
    // a real failure signal must still fail the step — this must not become
    // "any page change (or none) means the step passed".
    const page = new FakePage();
    const step = 'submit the login form';
    const snapshot = [
      '- main:',
      '  - alert "Invalid username or password"',
      '  - textbox "Username Or Email Address"',
      '  - textbox "Password"',
    ].join('\n');
    const brain: AgentBrain = {
      async nextAction() {
        return { action: 'assert', reasoning: 'checking', expectation: 'the login form has been submitted' };
      },
      async judge(step, expectation, snap) {
        return actionOutcomeJudge(step, expectation, snap);
      },
    };

    const result = await executeTest(page, makeTest({ steps: [step] }), baseOptions(brain, {
      snapshot: async () => snapshot,
      maxRetries: 1,
    }));

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.reason).toContain('failure signal');
  });
});

// --- browser-patience: the snapshot cap is configurable (task 3.1/3.2/3.3) -------

describe('the accessibility snapshot cap is configurable', () => {
  it('captureSnapshot defaults to 200 lines when no cap is given', async () => {
    const raw = Array.from({ length: 250 }, (_, i) => `- text "line ${i}"`).join('\n');
    const fakePage = { locator: () => ({ ariaSnapshot: async () => raw }), url: () => 'http://x.test/' };
    const snap = await captureSnapshot(fakePage as unknown as Page, { frames: { allowed: new Set() } });
    const lines = snap.split('\n');
    expect(lines).toHaveLength(1 + 200 + 1); // url line + 200 kept + truncation note
    expect(snap).toContain('lines omitted: max_snapshot_lines is 200');
  });

  it('a raised cap admits more lines than the default', async () => {
    const raw = Array.from({ length: 250 }, (_, i) => `- text "line ${i}"`).join('\n');
    const fakePage = { locator: () => ({ ariaSnapshot: async () => raw }), url: () => 'http://x.test/' };
    const snap = await captureSnapshot(fakePage as unknown as Page, { maxLines: 300, frames: { allowed: new Set() } });
    const lines = snap.split('\n');
    expect(lines).toHaveLength(1 + 250); // every line admitted, no truncation
    expect(snap).not.toContain('omitted');
  });

  it("executeTest's default snapshotter honours maxSnapshotLines, unset behaves exactly as before", async () => {
    const page = new FakePage();
    page.snapshotYaml = Array.from({ length: 50 }, (_, i) => `- text "line ${i}"`).join('\n');
    let seenSnapshot = '';
    const brain: AgentBrain = {
      async nextAction(input) {
        seenSnapshot = input.snapshot;
        return { action: 'done', reasoning: 'ok' };
      },
      async judge() {
        return { pass: true, reason: 'n/a' };
      },
    };

    // Deliberately not `baseOptions`: that injects a stub `snapshot`, which would
    // bypass the real default-snapshotter path (`defaultSnapshot`/`captureSnapshot`)
    // this test exercises via `page.snapshotYaml`/`page.locator()`.
    await executeTest(page, makeTest(), { brain, sessionDir, baseUrl: 'http://x.test', timeoutMs: DEFAULT_TEST_TIMEOUT_MS });

    expect(seenSnapshot).not.toContain('truncated'); // default preserved, well under 200
  });

  it("executeTest's default snapshotter truncates at a lowered maxSnapshotLines, visibly marked", async () => {
    const page = new FakePage();
    page.snapshotYaml = Array.from({ length: 50 }, (_, i) => `- text "line ${i}"`).join('\n');
    let seenSnapshot = '';
    const brain: AgentBrain = {
      async nextAction(input) {
        seenSnapshot = input.snapshot;
        return { action: 'done', reasoning: 'ok' };
      },
      async judge() {
        return { pass: true, reason: 'n/a' };
      },
    };

    // Same reason as above: no `baseOptions` here, so the real default snapshotter
    // (and therefore `maxSnapshotLines`) is actually exercised.
    await executeTest(page, makeTest(), {
      brain,
      sessionDir,
      baseUrl: 'http://x.test',
      timeoutMs: DEFAULT_TEST_TIMEOUT_MS,
      maxSnapshotLines: 10,
    });

    expect(seenSnapshot).toContain('lines omitted: max_snapshot_lines is 10');
  });

  it('a step that fails on a cut snapshot names max_snapshot_lines in its reason (#162)', async () => {
    const failing: AgentBrain = {
      async nextAction() {
        return { action: 'fail', reasoning: 'no Command Bar combobox on the page' };
      },
      async judge() {
        return { pass: false, reason: 'n/a' };
      },
    };
    const run = async (lines: number) => {
      const page = new FakePage();
      page.snapshotYaml = Array.from({ length: lines }, (_, i) => `- text "line ${i}"`).join('\n');
      return executeTest(page, makeTest(), {
        brain: failing,
        sessionDir,
        baseUrl: 'http://x.test',
        timeoutMs: DEFAULT_TEST_TIMEOUT_MS,
        maxSnapshotLines: 10,
        renderWatchMs: 0,
      });
    };

    const cut = await run(50);
    expect(cut.status).toBe('failed');
    expect(cut.reason).toContain('no Command Bar combobox on the page');
    expect(cut.reason).toContain("The page's snapshot was cut at max_snapshot_lines (10)");

    const whole = await run(5);
    expect(whole.status).toBe('failed');
    expect(whole.reason).not.toContain('max_snapshot_lines');
  });
});

// --- a scroll's late content (scroll-an-element-into-view, D7)

describe('a scroll whose page has not changed yet is watched', () => {
  const scroll: AgentAction = { action: 'scroll', target: { role: 'listitem', name: 'Review 10' }, reasoning: 'r' };
  /** A list that shows its second batch from the `after`th snapshot once the scroll is performed. */
  const lazyList = (page: FakePage, after: number) => {
    let sinceScroll = 0;
    return async () => {
      const scrolled = page.calls.some((call) => call.startsWith('scroll '));
      if (scrolled) sinceScroll++;
      return scrolled && sinceScroll >= after ? '- listitem: Review 11\n- listitem: Review 20' : '- listitem: Review 1';
    };
  };
  const watching = (): AgentBrain & { inputs: AgentIterationInput[] } => {
    const inputs: AgentIterationInput[] = [];
    const script: AgentAction[] = [scroll, { action: 'done', reasoning: 'ok' }];
    return {
      inputs,
      async nextAction(input) {
        inputs.push(input);
        return script[inputs.length - 1]!;
      },
      async judge() {
        return { pass: true, reason: 'n/a' };
      },
    };
  };

  it('shows the model the items that arrived after the scroll, not a page that did not change', async () => {
    const page = new FakePage();
    page.visible.add('role:listitem|Review 10');
    const brain = watching();
    const result = await executeTest(page, makeTest(), baseOptions(brain, { snapshot: lazyList(page, 3), renderWatchMs: 2_000 }));
    expect(result.status).toBe('passed');
    expect(brain.inputs[1]!.snapshot).toContain('Review 20');
    expect(brain.inputs[1]!.lastResult).not.toContain('did not change');
  });

  it('says the page did not change when nothing arrives within the watch', async () => {
    const page = new FakePage();
    page.visible.add('role:listitem|Review 10');
    const brain = watching();
    const startedAt = Date.now();
    const result = await executeTest(page, makeTest(), baseOptions(brain, { snapshot: lazyList(page, 1_000), renderWatchMs: 300 }));
    expect(result.status).toBe('passed');
    expect(brain.inputs[1]!.lastResult).toContain('the page did not change at all');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
  });

  it('reads nothing from a page that left the application during the watch, and fails the step', async () => {
    const page = new FakePage();
    page.visible.add('role:listitem|Review 10');
    const brain = watching();
    let taken = 0;
    const snapshot = async () => {
      if (page.calls.some((call) => call.startsWith('scroll ')) && ++taken === 2) page.currentUrl = 'https://elsewhere.test/';
      return '- listitem: Review 1';
    };
    const result = await executeTest(page, makeTest(), baseOptions(brain, { snapshot, renderWatchMs: 2_000 }));
    expect(result.status).toBe('failed');
    expect(result.reason).toContain('The page left the application');
    expect(brain.inputs).toHaveLength(1);
  });

  it('does not watch after an action that is not a scroll', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add to cart');
    const brain = scriptedBrain([click('Add to cart'), { action: 'done', reasoning: 'ok' }]);
    const startedAt = Date.now();
    await executeTest(page, makeTest(), baseOptions(brain, { renderWatchMs: 2_000 }));
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});

// --- a page still rendering (look-again-before-failing-on-a-page-still-rendering, #14)

describe('a fail with nothing done looks at the page again', () => {
  const fail = (reasoning: string): AgentAction => ({ action: 'fail', reasoning });
  /** A page whose start screen is complete only from the `after`th snapshot on. */
  const rendering = (after: number) => {
    let taken = 0;
    return async () => (++taken < after ? '- link "Set up sync"' : '- button "Try the demo"\n- link "Set up sync"');
  };

  it('asks again on a page that changed, and the step can then pass', async () => {
    const brain = scriptedBrain([fail('no "Try the demo" button, only a "Set up sync" link'), ...finishes()]);
    const events: ExecutorEvent[] = [];
    const result = await executeTest(
      new FakePage(),
      makeTest(),
      baseOptions(brain, { snapshot: rendering(3), renderWatchMs: 2_000, onEvent: (e) => events.push(e) }),
    );
    expect(result.status).toBe('passed');
    expect(brain.calls).toBe(3);
    const first = events.find((e) => e.type === 'action');
    expect(first?.type === 'action' && first.result).toContain('not accepted yet: the page changed');
  });

  it('accepts the fail on a still page, with no further model call', async () => {
    const brain = scriptedBrain([fail('no such button')]);
    const startedAt = Date.now();
    const result = await executeTest(new FakePage(), makeTest(), baseOptions(brain, { renderWatchMs: 300 }));
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('no such button');
    expect(brain.calls).toBe(1);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
  });

  it('accepts a fail after an action at once', async () => {
    const brain = scriptedBrain([{ action: 'press', value: 'Escape', reasoning: 'r' }, fail('the dialog did not close')]);
    const startedAt = Date.now();
    const result = await executeTest(
      new FakePage(),
      makeTest(),
      baseOptions(brain, { snapshot: rendering(2), renderWatchMs: 2_000 }),
    );
    expect(result.status).toBe('failed');
    expect(brain.calls).toBe(2);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('looks only once per step', async () => {
    let taken = 0;
    const brain = scriptedBrain([fail('first'), fail('second')]);
    const result = await executeTest(
      new FakePage(),
      makeTest(),
      // Every snapshot differs, so a second look would also find a change.
      baseOptions(brain, { snapshot: async () => `- text: ${++taken}`, renderWatchMs: 2_000 }),
    );
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('second');
    expect(brain.calls).toBe(2);
  });

  it('does not take a re-render under new refs for a change', async () => {
    let taken = 0;
    const brain = scriptedBrain([fail('no such button')]);
    const result = await executeTest(
      new FakePage(),
      makeTest(),
      baseOptions(brain, { snapshot: async () => `- link "Set up sync" [ref=e${++taken}]`, renderWatchMs: 300 }),
    );
    expect(result.status).toBe('failed');
    expect(brain.calls).toBe(1);
  });
});

// --- snapshot trimming ------------------------------------------------------

describe('trimSnapshot', () => {
  it('drops empty containers, including newly emptied parents', () => {
    const yaml = [
      '- main:',
      '  - group:',
      '    - group:',
      '  - button "Save"',
    ].join('\n');
    expect(trimSnapshot(yaml)).toBe(['- main:', '  - button "Save"'].join('\n'));
  });

  it('keeps non-empty containers and leaves', () => {
    const yaml = ['- navigation:', '  - link "Home"', '- button "Go"'].join('\n');
    expect(trimSnapshot(yaml)).toBe(yaml);
  });

  it('caps the line count with a truncation note', () => {
    const yaml = Array.from({ length: 30 }, (_, i) => `- text "line ${i}"`).join('\n');
    const trimmed = trimSnapshot(yaml, 10);
    expect(trimmed.split('\n')).toHaveLength(11);
    expect(trimmed).toContain('lines omitted: max_snapshot_lines is 10');
  });

  // A portal-shaped page (#162): a long page, then the dialog its last action
  // opened, rendered at the end of <body>.
  const page = (bodyLines: number, dialog: string[]): string =>
    [
      '- banner:',
      '  - heading "Budget" [level=1] [ref=e1]',
      '- main:',
      ...Array.from({ length: bodyLines }, (_, i) => `  - row "row ${i}" [ref=r${i}]`),
      ...dialog,
    ].join('\n');
  const palette = [
    '- dialog "Command Bar":',
    '  - generic "Command Bar" [ref=e39]:',
    '    - combobox "Command Bar" [expanded] [active] [ref=e41]',
    '    - listbox "Suggestions" [ref=e42]:',
    '      - option "Budget" [ref=e43]',
  ];

  it('keeps a dialog rendered at the end of a long page, within the cap (#162)', () => {
    const trimmed = trimSnapshot(page(600, palette), 20);
    const kept = trimmed.split('\n').filter((line) => !line.includes('omitted'));
    expect(kept).toHaveLength(20);
    for (const line of palette) expect(trimmed).toContain(line);
    // The rest of the cap is filled from the top, in document order.
    expect(trimmed.startsWith('- banner:\n  - heading "Budget"')).toBe(true);
    expect(trimmed.indexOf('row "row 0"')).toBeLessThan(trimmed.indexOf('- dialog "Command Bar"'));
    expect(trimmed).toMatch(/^ {2}- \.\.\. \(\d+ lines omitted: max_snapshot_lines is 20\)$/m);
  });

  it('keeps the focused element and the lines it sits under, outside any dialog', () => {
    const yaml = [
      '- main:',
      ...Array.from({ length: 100 }, (_, i) => `  - row "row ${i}" [ref=r${i}]`),
      '  - grid "Transactions" [ref=g1]:',
      '    - row "new" [ref=g2]:',
      '      - textbox "Payee" [active] [ref=g3]',
      ...Array.from({ length: 100 }, (_, i) => `    - row "old ${i}" [ref=o${i}]`),
    ].join('\n');
    const trimmed = trimSnapshot(yaml, 15);
    expect(trimmed).toContain('  - grid "Transactions" [ref=g1]:\n    - row "new" [ref=g2]:\n      - textbox "Payee" [active] [ref=g3]');
    expect(trimmed.split('\n').filter((line) => !line.includes('omitted'))).toHaveLength(15);
  });

  it('takes the last dialog first when two are open', () => {
    const first = ['- dialog "Settings":', ...Array.from({ length: 10 }, (_, i) => `  - checkbox "option ${i}"`)];
    const last = ['- alertdialog "Delete account?":', '  - button "Delete"', '  - button "Cancel"'];
    const trimmed = trimSnapshot(page(100, [...first, ...last]), 6);
    for (const line of last) expect(trimmed).toContain(line);
    expect(trimmed).toContain('- dialog "Settings":');
  });

  it('puts the focused element before a dialog opened earlier', () => {
    const yaml = [
      '- main:',
      ...Array.from({ length: 50 }, (_, i) => `  - row "row ${i}"`),
      '  - textbox "Search" [active]',
      '- dialog "Settings":',
      ...Array.from({ length: 10 }, (_, i) => `  - checkbox "option ${i}"`),
      '- alertdialog "Delete account?":',
      '  - button "Delete"',
      '  - button "Cancel"',
    ].join('\n');
    const trimmed = trimSnapshot(yaml, 6);
    expect(trimmed).toContain('- alertdialog "Delete account?":\n  - button "Delete"\n  - button "Cancel"');
    expect(trimmed).toContain('  - textbox "Search" [active]');
    expect(trimmed).not.toContain('option 0');
  });

  it('keeps the first lines of a dialog larger than the cap', () => {
    const big = ['- dialog "Huge":', ...Array.from({ length: 50 }, (_, i) => `  - checkbox "option ${i}"`)];
    const trimmed = trimSnapshot(page(100, big), 10);
    const kept = trimmed.split('\n').filter((line) => !line.includes('omitted'));
    expect(kept).toEqual(big.slice(0, 10));
  });

  it('recognises a YAML single-quoted dialog line', () => {
    const quoted = ["- 'dialog \"Notes on file: 1\"':", '  - button "Close"'];
    const trimmed = trimSnapshot(page(100, quoted), 10);
    for (const line of quoted) expect(trimmed).toContain(line);
  });

  it('does not take a role that only starts with "dialog" for one', () => {
    const trimmed = trimSnapshot(page(100, ['- dialogue "x":', '  - button "y"']), 10);
    expect(trimmed).not.toContain('dialogue');
  });

  it('leaves a snapshot under the cap unchanged', () => {
    const yaml = page(5, palette);
    expect(trimSnapshot(yaml, 200)).toBe(yaml);
  });

  it('snapshotCutAt reads the cap from the markers, and nothing from a whole page', () => {
    expect(snapshotCutAt(trimSnapshot(page(100, palette), 20))).toBe(20);
    expect(snapshotCutAt(trimSnapshot(page(5, palette), 20))).toBeUndefined();
  });
});

describe('screenshot naming', () => {
  it('distinguishes two failing tests that share a summary', async () => {
    // The slug alone collided, so the second failure silently overwrote the
    // first one's evidence — exactly when you need both.
    const dir = await mkdtemp(path.join(tmpdir(), 'blastproof-shots-'));
    try {
      const failing: AgentBrain = {
        async nextAction() {
          return { action: 'fail', reasoning: 'nope' };
        },
        async judge() {
          return { pass: false, reason: 'nope' };
        },
      };
      const shots: string[] = [];
      for (const file of ['a.yaml', 'b.yaml']) {
        const page = new FakePage();
        await executeTest(
          page,
          {
            path: file,
            summary: 'Same summary',
            steps: ['do it'],
            priority: 'P1',
            tags: [],
            routes: [],
            auth: true,
          },
          baseOptions(failing, { sessionDir: dir, baseUrl: 'http://localhost:4173', snapshot: async () => '- main' }),
        );
        shots.push(...page.screenshots);
      }
      expect(shots).toHaveLength(2);
      expect(new Set(shots).size).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// --- contained recovery -------------------------------------------------------
//
// A failing step used to write to the application under test more than once:
// the commit succeeded, the redirect returned the same page with the form
// reset, the judge read that as "nothing happened", and recovery submitted
// again — twice on Gitea, and on our own demo app with a value the model
// invented (#28). These pin the guarantee that replaced that.

describe('executeTest recovery containment', () => {
  /** A brain whose every `nextAction` input is captured, for prompt assertions. */
  function recordingBrain(
    script: AgentAction[],
    judgments: AssertJudgment[],
  ): AgentBrain & { inputs: AgentIterationInput[] } {
    let calls = 0;
    let judged = 0;
    const inputs: AgentIterationInput[] = [];
    return {
      inputs,
      async nextAction(input: AgentIterationInput): Promise<AgentAction> {
        inputs.push(input);
        const next = script[calls++];
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(): Promise<AssertJudgment> {
        const next = judgments[judged++];
        if (!next) throw new Error('judgment script exhausted');
        return next;
      },
    };
  }

  const assertAction = (expectation = 'the note was added'): AgentAction => ({
    action: 'assert',
    reasoning: 'check',
    expectation,
  });

  it('refuses a commit already performed in this step, once a judgment has failed', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    // The reproduction, in order: the commit succeeds, the judgment fails
    // against the reset form, and the model proposes the identical click again.
    const brain = recordingBrain(
      [click('Add note'), assertAction(), click('Add note'), { action: 'fail', reasoning: 'gave up' }],
      [
        { pass: false, reason: 'the form is empty' },
        { pass: false, reason: 'the form is empty' },
      ],
    );
    const events: ExecutorEvent[] = [];

    const result = await executeTest(page, makeTest(), baseOptions(brain, { onEvent: (e) => events.push(e) }));

    // The second click never reached the page — one click, not two.
    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(1);
    // And the model was told, rather than the step being failed outright.
    const refusals = events.filter((e) => e.type === 'action' && e.result.startsWith('refused:'));
    expect(refusals).toHaveLength(1);
    expect(result.status).toBe('failed');
  });

  it("does not let #124's other wording through: the page receives one click on Add note", async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    page.visible.add('role:textbox|Note');
    // The same ref, worded differently: the binding records the snapshot's name, so it is the same commit.
    const withText: AgentAction = {
      action: 'click',
      target: { ref: refFor('button', 'Add note'), role: 'button', name: 'add  NOTE' },
      reasoning: 'again',
    };
    const refill: AgentAction = { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'Check the invoice', reasoning: 'refill' };
    const brain = recordingBrain(
      [click('Add note'), refill, withText, withText, withText],
      [],
    );

    const result = await executeTest(
      page,
      makeTest({ steps: ['submit the add-note form with Check the invoice and verify the note appears'] }),
      baseOptions(brain, { snapshot: async () => '- textbox "Note"\n- button "Add note"' }),
    );

    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(1);
    expect(result.status).toBe('failed');
  });

  it('refuses a repeated commit even when no judgment has failed', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    // The exact sequence the demo-app reproduction produced with a real model:
    // commit, re-fill, commit again, with no assertion anywhere in between.
    // Scoping the guarantee to "after a failed judgment" left this untouched
    // and the duplicate note was written — hence no such condition.
    const fill = (value: string): AgentAction => ({
      action: 'fill',
      target: { role: 'textbox', name: 'Note' },
      value,
      reasoning: 'type',
    });
    page.visible.add('role:textbox|Note');
    const brain = recordingBrain(
      [click('Add note'), fill('Test note'), click('Add note'), { action: 'fail', reasoning: 'gave up' }],
      [],
    );
    const events: ExecutorEvent[] = [];

    await executeTest(
      page,
      // Names the value it types: a step that named none would be refused for
      // that instead, and this test is about the repeated commit.
      makeTest({ steps: ['add the note "Test note"'] }),
      baseOptions(brain, { onEvent: (e) => events.push(e) }),
    );

    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(1);
    expect(events.filter((e) => e.type === 'action' && e.result.startsWith('refused:'))).toHaveLength(1);
  });

  it('refuses Enter in the form whose button the step already clicked (#205)', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    page.visible.add('role:textbox|Note');
    const refill: AgentAction = { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'Test note', reasoning: 'refill' };
    const enter: AgentAction = { action: 'press', value: 'Enter', reasoning: 'submit another way' };
    const brain = recordingBrain([click('Add note'), refill, enter, { action: 'fail', reasoning: 'gave up' }], []);
    const events: ExecutorEvent[] = [];
    const asked: string[] = [];

    await executeTest(
      page,
      makeTest({ steps: ['add the note "Test note"'] }),
      baseOptions(brain, {
        onEvent: (e) => events.push(e),
        // The page's answer: Enter in this form activates "Add note".
        submitControl: async (_page, action) => {
          asked.push(action.action);
          return action.action === 'press' ? { role: 'button', name: 'Add note', activated: async () => true } : undefined;
        },
      }),
    );

    expect(asked).toEqual(['click', 'fill', 'press']);
    expect(page.calls.filter((c) => c.startsWith('keyboard'))).toHaveLength(0);
    const refusals = events.filter((e) => e.type === 'action' && e.result.startsWith('refused:'));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ result: expect.stringContaining('activates button "Add note"') });
  });

  it.each([
    ['clicked the button, so the button is refused after it', true, 0],
    ['clicked nothing, as in an autocomplete, so the button is clicked after it', false, 1],
  ])('records a press under the button only when it %s (#205)', async (_what, clicked, clicks) => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    page.visible.add('role:textbox|Note');
    const refill: AgentAction = { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'Test note', reasoning: 'refill' };
    const enter: AgentAction = { action: 'press', value: 'Enter', reasoning: 'submit' };
    const brain = recordingBrain([enter, refill, click('Add note'), { action: 'fail', reasoning: 'gave up' }], []);

    await executeTest(
      page,
      makeTest({ steps: ['add the note "Test note"'] }),
      baseOptions(brain, {
        submitControl: async (_page, action) => (action.action === 'press' ? { role: 'button', name: 'Add note', activated: async () => clicked } : undefined),
      }),
    );

    expect(page.calls.filter((c) => c === 'keyboard Enter')).toHaveLength(1);
    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(clicks);
  });

  it('does not carry the record across step boundaries', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    const brain = recordingBrain(
      [
        // Step one commits and closes on a passing judgment; step two must then
        // start with no memory of it. A failing step ends the test, so the
        // boundary can only be observed across a step that succeeded.
        click('Add note'),
        assertAction(),
        { action: 'done', reasoning: 'move on' },
      ],
      [{ pass: true, reason: 'fine' }],
    );

    await executeTest(page, makeTest({ steps: ['one', 'two'] }), baseOptions(brain));

    // Two steps ran; the second saw an empty history rather than the first's.
    const secondStepInputs = brain.inputs.filter((i) => i.step === 'two');
    expect(secondStepInputs).not.toHaveLength(0);
    expect(secondStepInputs[0]?.stepHistory ?? []).toHaveLength(0);
  });

  it('still allows navigate and fill while recovering', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Note');
    const fill = (value: string): AgentAction => ({
      action: 'fill',
      target: { role: 'textbox', name: 'Note' },
      value,
      reasoning: 'type',
    });
    const brain = recordingBrain(
      [
        fill('a note'),
        assertAction(),
        // Recovering: restoring preconditions must remain possible, or the
        // model loses its only way back to a usable state (design D1).
        { action: 'navigate', value: '/notes', reasoning: 'go back' },
        fill('a note'),
        { action: 'fail', reasoning: 'gave up' },
      ],
      [
        { pass: false, reason: 'not yet' },
        { pass: false, reason: 'not yet' },
      ],
    );

    await executeTest(page, makeTest({ steps: ['add the note "a note"'] }), baseOptions(brain));

    expect(page.calls.filter((c) => c.startsWith('fill'))).toHaveLength(2);
    expect(page.calls.filter((c) => c.startsWith('goto'))).toHaveLength(2); // initial goto + the navigate
  });

  it('fails the step on the retry budget rather than the iteration ceiling when refusals repeat', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    const brain = recordingBrain(
      [click('Add note'), assertAction(), click('Add note'), click('Add note'), click('Add note')],
      [
        { pass: false, reason: 'no' },
        { pass: false, reason: 'no' },
      ],
    );

    const result = await executeTest(
      page,
      makeTest(),
      baseOptions(brain, { maxRetries: 3, maxIterationsPerStep: 15 }),
    );

    expect(result.status).toBe('failed');
    expect(result.reason).toContain('refused:');
    expect(result.reason).not.toContain('exceeded');
    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(1);
  });

  it('records and compares a placeholder unresolved, and never retains the substituted value', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Sign in');
    page.visible.add('role:textbox|Password');
    const brain = recordingBrain(
      [
        { action: 'fill', target: { role: 'textbox', name: 'Password' }, value: '{{env.PW}}', reasoning: 'type' },
        click('Sign in'),
        assertAction(),
        click('Sign in'),
        { action: 'fail', reasoning: 'gave up' },
      ],
      [
        { pass: false, reason: 'no' },
        { pass: false, reason: 'no' },
      ],
    );

    await executeTest(
      page,
      // Names the variable it uses: a step that named none would now be refused
      // for that instead (#66), and this test is about the unresolved record.
      makeTest({ steps: ['sign in with {{env.PW}}'] }),
      baseOptions(brain, {
        resolveValue: (v) => v.replace('{{env.PW}}', 's3cret'),
        mask: (s) => s.replaceAll('s3cret', '***'),
      }),
    );

    // The repeat was still caught even though the value the page received was
    // substituted: identity is the unresolved payload.
    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(1);
    const history = brain.inputs.flatMap((i) => i.stepHistory ?? []);
    expect(history.some((h) => h.action.includes('{{env.PW}}'))).toBe(true);
    expect(JSON.stringify(history)).not.toContain('s3cret');
  });

  it('shows the model what it already did in this step, masked', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Password');
    const brain = recordingBrain(
      [
        { action: 'fill', target: { role: 'textbox', name: 'Password' }, value: 's3cret', reasoning: 'type s3cret' },
        { action: 'done', reasoning: 'typed' },
      ],
      [],
    );

    await executeTest(
      page,
      makeTest({ steps: ['fill the password field with s3cret'] }),
      baseOptions(brain, { mask: (s) => s.replaceAll('s3cret', '***') }),
    );

    // The second turn sees the first action; the secret is redacted on the same
    // boundary as the snapshot and lastResult.
    const secondTurn = brain.inputs[1];
    expect(secondTurn?.stepHistory).toHaveLength(1);
    expect(JSON.stringify(secondTurn?.stepHistory)).not.toContain('s3cret');
    expect(secondTurn?.stepHistory?.[0]?.action).toContain('***');
  });
});

describe('executeTest refuses a placeholder the step never named (#66)', () => {
  const fillPw = (value: string): AgentAction => ({
    action: 'fill',
    target: { role: 'textbox', name: 'Password' },
    value,
    reasoning: 'type',
  });

  it('reproduces the adversarial case: the secret is never typed', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Password');
    // The step names no value. Facing that, the model supplied the placeholder
    // itself — and 0.14.0 exempted it, so the real password was typed.
    const brain = scriptedBrain([fillPw('{{env.ACTUAL_PASSWORD}}'), { action: 'fail', reasoning: 'gave up' }], []);
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the Password field'] }),
      baseOptions(brain, {
        snapshot: async () => '- textbox "Password"',
        resolveValue: (v) => v.replace('{{env.ACTUAL_PASSWORD}}', 'testpass123'),
        onEvent: (e) => events.push(e),
      }),
    );

    expect(result.status).toBe('failed');
    expect(page.calls.filter((c) => c.startsWith('fill'))).toHaveLength(0);
    expect(JSON.stringify(page.calls)).not.toContain('testpass123');
    expect(events.filter((e) => e.type === 'action' && e.result.startsWith('refused:'))).toHaveLength(1);
  });

  it('is what keeps a substituted value always a masked value', async () => {
    // The property the issue was really about. buildRunMask registers only the
    // variables the config and the parsed tests reference, so a variable that is
    // set but named by no step would be substituted and NOT redacted — reaching
    // the model's next prompt and the run's artifacts in the clear. Verified
    // before the fix; this pins that it cannot come back.
    const page = new FakePage();
    page.visible.add('role:textbox|Search');
    const leak = (value: string): AgentAction => ({
      action: 'fill',
      target: { role: 'textbox', name: 'Search' },
      value,
      reasoning: 'type',
    });
    // Records what the model is actually shown, so the assertion below is about
    // the prompt rather than about a list nobody filled.
    const prompts: string[] = [];
    const script: AgentAction[] = [leak('{{env.STRIPE_KEY}}'), { action: 'fail', reasoning: 'gave up' }];
    let turn = 0;
    const brain: AgentBrain = {
      async nextAction(input): Promise<AgentAction> {
        prompts.push(input.snapshot);
        return script[turn++]!;
      },
      async judge(): Promise<AssertJudgment> {
        throw new Error('no judgment expected');
      },
    };

    await executeTest(
      page,
      // No step anywhere names STRIPE_KEY, so no mask would ever know its value.
      makeTest({ steps: ['fill the search box'] }),
      baseOptions(brain, {
        // A text input shows what was typed into it, as a real a11y tree does.
        snapshot: async () =>
          `- textbox "Search" [${(page.calls.find((c) => c.startsWith('fill ')) ?? '=').split('=')[1]}]`,
        resolveValue: (v) => v.replace('{{env.STRIPE_KEY}}', 'sk-live-abc123'),
        onEvent: () => {},
      }),
    );

    expect(page.calls.filter((c) => c.startsWith('fill'))).toHaveLength(0);
    expect(JSON.stringify(prompts)).not.toContain('sk-live-abc123');
  });

  it('leaves an authenticated step that names its variable alone', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Password');
    const brain = scriptedBrain([fillPw('{{env.TEST_PASSWORD}}'), { action: 'done', reasoning: 'typed' }], []);

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the Password field with {{env.TEST_PASSWORD}}'] }),
      baseOptions(brain, {
        snapshot: async () => '- textbox "Password"',
        resolveValue: (v) => v.replace('{{env.TEST_PASSWORD}}', 'sealed'),
        mask: (t) => t.replaceAll('sealed', '***'),
      }),
    );

    expect(result.status).toBe('passed');
    expect(page.calls).toContain('fill role:textbox|Password=sealed');
  });
});

describe('executeTest refuses a redaction label as a value (label-a-redaction-with-its-variable)', () => {
  it('refuses a label copied from the masked page, and nothing reaches the page', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Email');
    const mask = new SecretsMask();
    mask.registerFrom('{{env.TEST_EMAIL}}', { TEST_EMAIL: 'qa@acme.test' });
    const fillEmail = (value: string): AgentAction => ({
      action: 'fill',
      target: { role: 'textbox', name: 'Email' },
      value,
      reasoning: 'copy the address the page shows',
    });
    const copied = '[redacted TEST_EMAIL]';
    const brain = scriptedBrain([fillEmail(copied), fillEmail(copied), fillEmail(copied)], []);
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the Email field with the address shown above it'] }),
      baseOptions(brain, {
        snapshot: async () => '- text "Signed in as qa@acme.test"\n- textbox "Email"',
        mask: (t) => mask.mask(t),
        onEvent: (e) => events.push(e),
      }),
    );

    expect(result.status).toBe('failed');
    expect(page.calls.filter((c) => c.startsWith('fill'))).toHaveLength(0);
    const refusals = events.filter((e) => e.type === 'action' && e.result.includes('contains a redaction label'));
    expect(refusals).toHaveLength(3);
  });
});

describe('executeTest refuses an invented value', () => {
  const fill = (value: string): AgentAction => ({
    action: 'fill',
    target: { role: 'textbox', name: 'Note' },
    value,
    reasoning: 'type',
  });

  it('refuses the fill, tells the model why, and fails the step when it insists', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Note');
    // The reproduction from #57: a step that names no value, and a model that
    // supplies one anyway. Before this change all three passed with Score 100.
    const brain = scriptedBrain(
      [fill('This is a test note.'), fill('This is a new note'), fill('Another invention')],
      [],
    );
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the note field'] }),
      baseOptions(brain, { snapshot: async () => '- textbox "Note"', onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('failed');
    // Nothing reached the page: the value is refused before `performAction`.
    expect(page.calls.filter((c) => c.startsWith('fill'))).toHaveLength(0);
    const refusals = events.filter((e) => e.type === 'action' && e.result.startsWith('refused:'));
    expect(refusals).toHaveLength(3);
    // Spent from the existing retry budget, not a new counter, so an insisting
    // model terminates rather than grinding to the iteration ceiling.
    expect(result.steps[0]?.failedAttempts).toBe(3);
  });

  it('leaves a fill the step names completely alone', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Note');
    const brain = scriptedBrain([fill('Check the invoice'), { action: 'done', reasoning: 'typed' }], []);

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the note field with Check the invoice'] }),
      baseOptions(brain, { snapshot: async () => '- textbox "Note"' }),
    );

    expect(result.status).toBe('passed');
    expect(page.calls).toContain('fill role:textbox|Note=Check the invoice');
  });

  it('still substitutes an {{env.*}} placeholder', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Note');
    const brain = scriptedBrain([fill('{{env.TOKEN}}'), { action: 'done', reasoning: 'typed' }], []);

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the note field with {{env.TOKEN}}'] }),
      baseOptions(brain, {
        snapshot: async () => '- textbox "Note"',
        resolveValue: (v) => v.replace('{{env.TOKEN}}', 'sealed'),
        mask: (t) => t.replaceAll('sealed', '***'),
      }),
    );

    expect(result.status).toBe('passed');
    // The refusal saw the placeholder and the page saw the real value.
    expect(page.calls).toContain('fill role:textbox|Note=sealed');
  });

  it('allows a value the model reads from the page the step sent it to', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Search');
    const search: AgentAction = {
      action: 'fill',
      target: { role: 'textbox', name: 'Search' },
      value: '#BP-1001',
      reasoning: 'type the order number the page showed',
    };
    const brain = scriptedBrain([search, { action: 'done', reasoning: 'searched' }], []);

    const result = await executeTest(
      page,
      makeTest({ steps: ['search for the order shown on the page'] }),
      baseOptions(brain, {
        snapshot: async () => '- text "Order #BP-1001 confirmed"\n- textbox "Search"',
      }),
    );

    expect(result.status).toBe('passed');
    expect(page.calls).toContain('fill role:textbox|Search=#BP-1001');
  });
});

// --- a typed value comes from somewhere ---------------------------------------
//
// `prompts.ts` has forbidden inventing a value since 0.7.0 and never enforced it.
// Measured with a real model, `fill the note field` was carried out three times
// with three different made-up values and passed all three (#57) — a green test
// over an input nobody wrote. These pin the enforcement, and just as importantly
// the four sources a value may legitimately come from.

describe('StepRecovery unsourced values', () => {
  const fill = (value: string): AgentAction => ({
    action: 'fill',
    target: { role: 'textbox', name: 'Note' },
    value,
    reasoning: 'type',
  });

  it('refuses a value that is in neither the step nor any page seen', () => {
    const recovery = new StepRecovery('fill the note field');
    recovery.observe('- textbox "Note"');
    const refusal = recovery.refusalFor(fill('This is a test note.'));
    expect(refusal).toContain('refused:');
    // Names the sources rather than only the offence: the model has to be able
    // to correct itself from the message alone.
    expect(refusal).toContain('from the step, from the page');
  });

  it('allows a value the step names', () => {
    const recovery = new StepRecovery('fill the note field with Check the invoice');
    expect(recovery.refusalFor(fill('Check the invoice'))).toBeUndefined();
  });

  it('allows a value read from a page seen earlier in the step', () => {
    // The false positive that killed the naive "compare against the current
    // snapshot" reading (design D2): read on one page, typed on another.
    const recovery = new StepRecovery('search for the order you just placed');
    recovery.observe('- text "Order #BP-1001 confirmed"');
    recovery.observe('- textbox "Search"');
    expect(recovery.refusalFor(fill('#BP-1001'))).toBeUndefined();
  });

  it('allows an {{env.*}} placeholder the step names, without comparing anything', () => {
    // Substitution happens after this point, so the placeholder is all there is
    // to see — and a masked value matches neither step nor page, so treating it
    // as unsourced would refuse every authenticated test (design D3).
    const recovery = new StepRecovery('fill the password field with {{env.TEST_PASSWORD}}');
    recovery.observe('- textbox "Password"');
    expect(recovery.refusalFor(fill('{{env.TEST_PASSWORD}}'))).toBeUndefined();
  });

  it('refuses a placeholder the step never named', () => {
    // This test asserted the opposite until #66. The original read the exemption
    // as "a placeholder is always sourced", which let a model facing a valueless
    // step supply {{env.ACTUAL_PASSWORD}} itself — and the real password was
    // typed into a field the test never pointed a secret at.
    const recovery = new StepRecovery('fill the Password field');
    recovery.observe('- textbox "Password"');
    const refusal = recovery.refusalFor(fill('{{env.ACTUAL_PASSWORD}}'));
    expect(refusal).toContain('refused:');
    expect(refusal).toContain('does not reference that {{env.*}} variable');
    // Says what the step does reference, rather than inviting another guess.
    expect(refusal).toContain('references no environment variable');
  });

  it('compares variable names exactly, because case names a different secret', () => {
    const recovery = new StepRecovery('fill the field with {{env.TOKEN}}');
    expect(recovery.refusalFor(fill('{{env.TOKEN}}'))).toBeUndefined();
    expect(recovery.refusalFor(fill('{{env.token}}'))).toBeDefined();
  });

  // label-a-redaction-with-its-variable, D3: the label is on the masked page the
  // model read, so the source check alone would admit it and type the mask's
  // own words into a real field.
  it('refuses a redaction label, whole, partial or embedded', () => {
    const recovery = new StepRecovery('fill the Email field with the address shown');
    recovery.observe('- text "Signed in as [redacted TEST_EMAIL]"\n- textbox "Email"');
    for (const value of ['[redacted TEST_EMAIL]', '[redacted', 'me+[redacted TEST_EMAIL]@x.test']) {
      const refusal = recovery.refusalFor(fill(value));
      expect(refusal).toContain('refused:');
      expect(refusal).toContain('contains a redaction label');
      // Says how to do it right, not only what was wrong.
      expect(refusal).toContain('use the {{env.*}} placeholder this step names');
    }
  });

  it('still admits the placeholder the step names, and leaves press alone', () => {
    const recovery = new StepRecovery('fill the Email field with {{env.TEST_EMAIL}}');
    recovery.observe('- textbox "Email": [redacted TEST_EMAIL]');
    expect(recovery.refusalFor(fill('{{env.TEST_EMAIL}}'))).toBeUndefined();
    const press: AgentAction = { action: 'press', value: 'Enter', reasoning: 'submit' };
    expect(recovery.refusalFor(press)).toBeUndefined();
  });

  it('judges an embedded or spaced placeholder by the same rule as a bare one', () => {
    // recovery.ts used to carry its own regex, which recognised neither of these
    // while env.ts substituted both (#66, design D2). One definition now.
    const named = new StepRecovery('send {{env.TOKEN}} as the bearer token');
    expect(named.refusalFor(fill('Bearer {{env.TOKEN}}'))).toBeUndefined();
    expect(named.refusalFor(fill('{{ env.TOKEN }}'))).toBeUndefined();

    const unnamed = new StepRecovery('send the bearer token');
    expect(unnamed.refusalFor(fill('Bearer {{env.TOKEN}}'))).toBeDefined();
    expect(unnamed.refusalFor(fill('{{ env.TOKEN }}'))).toBeDefined();
  });

  it('requires every variable a value references, not just one of them', () => {
    const recovery = new StepRecovery('sign in with {{env.USER}}');
    expect(recovery.refusalFor(fill('{{env.USER}}'))).toBeUndefined();
    expect(recovery.refusalFor(fill('{{env.USER}}:{{env.PASS}}'))).toBeDefined();
  });

  it('does not inherit the previous step\'s variables', () => {
    const first = new StepRecovery('fill the password with {{env.PW}}');
    expect(first.refusalFor(fill('{{env.PW}}'))).toBeUndefined();
    const second = new StepRecovery('fill the confirmation field');
    expect(second.refusalFor(fill('{{env.PW}}'))).toBeDefined();
  });

  it('treats case and spacing as presentation, not invention', () => {
    const recovery = new StepRecovery('fill the subject with Order Not Received');
    expect(recovery.refusalFor(fill('order not  received'))).toBeUndefined();
  });

  it('allows a value it already typed once, after the page loses it', () => {
    // The `contained-recovery` shape: a submit answered by a redirect empties
    // the form, and the model retypes what it legitimately used a moment ago.
    const recovery = new StepRecovery('add a note saying Check the invoice');
    const action = fill('Check the invoice');
    recovery.record(action, describeAction(action), 'ok');
    const emptyAgain = new StepRecovery('add a note');
    expect(recovery.refusalFor(fill('Check the invoice'))).toBeUndefined();
    // …and that leniency is not ambient: a step that never typed it refuses it.
    expect(emptyAgain.refusalFor(fill('Check the invoice'))).toBeDefined();
  });

  it('covers select, so a dropdown is not the way around a fill refusal', () => {
    const recovery = new StepRecovery('choose a priority');
    recovery.observe('- combobox "Priority"');
    const select = (value: string): AgentAction => ({
      action: 'select',
      target: { role: 'combobox', name: 'Priority' },
      value,
      reasoning: 'choose',
    });
    expect(recovery.refusalFor(select('Urgent'))).toBeDefined();
    recovery.observe('- option "Urgent"');
    expect(recovery.refusalFor(select('Urgent'))).toBeUndefined();
  });

  it('never refuses a press or a navigate for its value', () => {
    // A press value is a key name and a navigate value is a URL bounded by
    // allowed_origins; requiring a page source for either would break every run.
    const recovery = new StepRecovery('submit the form');
    expect(recovery.refusalFor({ action: 'press', value: 'Enter', reasoning: 'submit' })).toBeUndefined();
    expect(recovery.refusalFor({ action: 'navigate', value: '/orders', reasoning: 'go' })).toBeUndefined();
  });

  it('does not carry pages across step boundaries', () => {
    // One instance per step is the whole of that rule; this pins that the new
    // accumulator obeys it too, not only the commit record beside it.
    const first = new StepRecovery('read the order number');
    first.observe('- text "#BP-1001"');
    const second = new StepRecovery('search for it');
    expect(second.refusalFor(fill('#BP-1001'))).toBeDefined();
  });
});

describe('StepRecovery commit keys', () => {
  const perform = (action: AgentAction) => {
    const recovery = new StepRecovery('press the key');
    recovery.record(action, describeAction(action), 'ok');
    return recovery.refusalFor(action);
  };

  it('guards a repeated Enter, which submits', () => {
    expect(perform({ action: 'press', value: 'Enter', reasoning: 'submit' })).toBeDefined();
  });

  it('leaves repeated navigation keys alone', () => {
    // Walking a page with repeated Tab is legitimate repetition; guarding every
    // `press` broke exactly that and is why COMMIT_KEYS exists.
    for (const key of ['Tab', 'Escape', 'ArrowDown']) {
      expect(perform({ action: 'press', value: key, reasoning: 'move' })).toBeUndefined();
    }
  });
});

// The executor binds every target to its ref's snapshot line before the
// recovery sees it (act-on-the-element-the-model-read, D5), so these targets are
// already the page's own role and name; an element with no name carries its
// inline text there.
describe('StepRecovery: a commit is identified by the element acted on (act-on-the-element-the-model-read)', () => {
  const clickOn = (target: { ref?: string; role?: string; name?: string }): AgentAction => ({
    action: 'click',
    target,
    reasoning: 'r',
  });
  const performedThen = (first: AgentAction, next: AgentAction): string | undefined => {
    const recovery = new StepRecovery('submit the add-note form and verify the note appears');
    recovery.record(first, describeAction(first), 'ok');
    return recovery.refusalFor(next);
  };

  it("refuses #124's repeat: the same button under a new ref after a re-render", () => {
    const recovery = new StepRecovery('submit the add-note form and verify the note appears');
    const first = clickOn({ ref: 'e7', role: 'button', name: 'Add note' });
    recovery.record(first, describeAction(first), 'ok: clicked');
    const refill: AgentAction = { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'Check the invoice', reasoning: 'r' };
    recovery.observe('- textbox "Note"\n- text: Check the invoice');
    expect(recovery.refusalFor(refill)).toBeUndefined();
    recovery.record(refill, describeAction(refill), 'ok: filled');
    expect(recovery.refusalFor(clickOn({ ref: 'e12', role: 'button', name: 'Add note' }))).toContain('refused:');
  });

  it('refuses a name differing only in case or spacing, as the binding compares it', () => {
    expect(
      performedThen(clickOn({ role: 'button', name: 'Add note' }), clickOn({ role: 'button', name: '  add   NOTE ' })),
    ).toContain('refused:');
  });

  it('still tells apart two elements that have only inline text', () => {
    expect(
      performedThen(clickOn({ role: 'generic', name: 'Save' }), clickOn({ role: 'generic', name: 'Save as draft' })),
    ).toBeUndefined();
  });

  it('still tells apart two different names, and a different role', () => {
    expect(performedThen(clickOn({ role: 'button', name: 'Add note' }), clickOn({ role: 'button', name: 'Delete note' }))).toBeUndefined();
    expect(performedThen(clickOn({ role: 'button', name: 'Add note' }), clickOn({ role: 'link', name: 'Add note' }))).toBeUndefined();
  });
});

// --- the boundary holds where the page is -------------------------------------
//
// `assertAllowedOrigin` checked the URL a `navigate` asked for and nothing else,
// so a 302 to another host, or a click on a foreign link, carried the agent out
// of the application and the run reported PASS (#3). Both were reproduced with a
// real model against two local origins before this was written.

describe('executeTest origin boundary', () => {
  function brainRecording(script: AgentAction[]): AgentBrain & { snapshots: string[] } {
    let calls = 0;
    const snapshots: string[] = [];
    return {
      snapshots,
      async nextAction(input: AgentIterationInput): Promise<AgentAction> {
        snapshots.push(input.snapshot);
        const next = script[calls++];
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(): Promise<AssertJudgment> {
        return { pass: true, reason: 'fine' };
      },
    };
  }

  /** A page that lands somewhere else the moment it is asked to go anywhere. */
  class RedirectingPage extends FakePage {
    constructor(private readonly landsAt: string) {
      super();
    }
    override async goto(url: string): Promise<void> {
      this.calls.push(`goto ${url}`);
      this.currentUrl = this.landsAt;
    }
  }

  it('fails the step when a redirect has carried the page off the allowed origin', async () => {
    const page = new RedirectingPage('http://elsewhere.test/landing');
    const brain = brainRecording([{ action: 'done', reasoning: 'never reached' }]);

    const result = await executeTest(page, makeTest(), baseOptions(brain, { baseUrl: 'http://app.test' }));

    expect(result.status).toBe('failed');
    expect(result.reason).toContain('http://elsewhere.test');
    expect(result.reason).toContain('allowed_origins');
  });

  it('never sends the content of an out-of-bounds page to the model', async () => {
    // The property that matters. The request has already happened by the time we
    // find out; what this change controls is that the response is not read into
    // a prompt while the context still holds the application's session.
    const page = new RedirectingPage('http://elsewhere.test/landing');
    const brain = brainRecording([{ action: 'done', reasoning: 'never reached' }]);

    await executeTest(
      page,
      makeTest(),
      baseOptions(brain, {
        baseUrl: 'http://app.test',
        snapshot: async () => 'url: http://elsewhere.test/landing\n- heading "Outside the application"',
      }),
    );

    expect(brain.snapshots).toHaveLength(0);
  });

  it('allows an origin the configuration declares', async () => {
    const page = new RedirectingPage('https://auth.example.com/sso');
    const brain = brainRecording(finishes('signed in'));

    const result = await executeTest(
      page,
      makeTest(),
      baseOptions(brain, { baseUrl: 'http://app.test', allowedOrigins: ['https://auth.example.com'] }),
    );

    expect(result.status).toBe('passed');
  });

  it('treats about:blank as inside the boundary', () => {
    const allowed = allowedOriginsFor('http://app.test', undefined);
    expect(isOriginAllowed('about:blank', allowed)).toBe(true);
  });

  it('does not treat a URL with no comparable origin as allowed', () => {
    // "No origin to compare" must not mean "fine" — that permissiveness is what
    // produced this defect in the first place.
    const allowed = allowedOriginsFor('http://app.test', undefined);
    expect(isOriginAllowed('file:///etc/passwd', allowed)).toBe(false);
    expect(isOriginAllowed('not a url at all', allowed)).toBe(false);
  });

  it('still refuses a navigate action to a foreign origin, with the same message', async () => {
    const page = new FakePage();
    await expect(
      performAction(
        page,
        { action: 'navigate', value: 'https://elsewhere.example.com/x', reasoning: 'go' },
        { baseUrl: 'http://app.test' },
      ),
    ).rejects.toThrow(/Refusing to navigate outside the application: https:\/\/elsewhere\.example\.com/);
    expect(page.calls.filter((c) => c.startsWith('goto'))).toHaveLength(0);
  });
});

// --- the judge sees the record ------------------------------------------------
//
// The judge could not tell a navigation the server redirected from one that
// never happened: it saw the destination URL and the step's path, and nothing
// else (#35). Measured before this was written — a same-origin redirect passed
// 3 of 3, a cross-origin one failed 3 of 3, on identical destination content.

describe('executeTest judge inputs', () => {
  interface JudgeCall {
    step: string;
    snapshot: string;
    history: { action: string; result: string }[] | undefined;
  }

  function judgeRecording(
    script: AgentAction[],
    verdicts: AssertJudgment[],
  ): AgentBrain & { judged: JudgeCall[] } {
    let calls = 0;
    let judgments = 0;
    const judged: JudgeCall[] = [];
    return {
      judged,
      async nextAction(): Promise<AgentAction> {
        const next = script[calls++];
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(step, _expectation, snapshot, stepHistory): Promise<AssertJudgment> {
        judged.push({ step, snapshot, history: stepHistory });
        return verdicts[judgments++] ?? { pass: true, reason: 'fine' };
      },
    };
  }

  it('gives the judge what was already done in this step', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    const brain = judgeRecording(
      [click('Add note'), { action: 'assert', reasoning: 'check', expectation: 'it was added' }],
      [{ pass: true, reason: 'it is there' }],
    );

    await executeTest(page, makeTest(), baseOptions(brain));

    expect(brain.judged).toHaveLength(1);
    expect(brain.judged[0]?.history?.[0]?.action).toContain('Add note');
  });

  it('gives the re-observation the same record', async () => {
    // The second judgment is the one `trustworthy-verdicts` added; it must not
    // be the one left without the context (design D2, task 3.3).
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    const brain = judgeRecording(
      [
        click('Add note'),
        { action: 'assert', reasoning: 'check', expectation: 'it was added' },
        { action: 'fail', reasoning: 'gave up' },
      ],
      [
        { pass: false, reason: 'not yet' },
        { pass: false, reason: 'still not' },
      ],
    );

    await executeTest(page, makeTest(), baseOptions(brain));

    expect(brain.judged).toHaveLength(2);
    expect(brain.judged[1]?.history?.[0]?.action).toContain('Add note');
  });

  it('masks the record the judge receives', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Password');
    const brain = judgeRecording(
      [
        { action: 'fill', target: { role: 'textbox', name: 'Password' }, value: 's3cret', reasoning: 'type' },
        { action: 'assert', reasoning: 'check', expectation: 'signed in' },
      ],
      [{ pass: true, reason: 'signed in' }],
    );

    await executeTest(page, makeTest(), baseOptions(brain, { mask: (s) => s.replaceAll('s3cret', '***') }));

    expect(JSON.stringify(brain.judged[0]?.history)).not.toContain('s3cret');
  });

  it('gives a new step an empty record', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    const brain = judgeRecording(
      [click('Add note'), { action: 'done', reasoning: 'done' }, { action: 'assert', reasoning: 'c', expectation: 'e' }],
      [{ pass: true, reason: 'fine' }],
    );

    await executeTest(page, makeTest({ steps: ['one', 'two'] }), baseOptions(brain));

    // The only judgment happens in step two, which did nothing of its own.
    expect(brain.judged[0]?.step).toBe('two');
    expect(brain.judged[0]?.history ?? []).toHaveLength(0);
  });
});

// An overlay on top of a correct target produced zero passing tests across two
// full runs against OWASP Juice Shop, on the application's first screen. The
// model retried the same element under three different accessible names,
// because a bare `Timeout 30000ms exceeded` is a message about the target. These
// pin the two halves of what replaced that: the failure now says what it is, and
// what it says reaches the next prompt.

describe('an action blocked by an overlay', () => {
  /** A brain whose every `nextAction` input is captured, for prompt assertions. */
  function recording(script: AgentAction[]): AgentBrain & { inputs: AgentIterationInput[] } {
    let calls = 0;
    const inputs: AgentIterationInput[] = [];
    return {
      inputs,
      async nextAction(input: AgentIterationInput): Promise<AgentAction> {
        inputs.push(input);
        const next = script[calls++];
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(): Promise<AssertJudgment> {
        throw new Error('not judged in these tests');
      },
    };
  }

  it('reaches the next prompt as an obstruction naming the blocker', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Me want it!');
    page.intercepted.add('role:button|Me want it!');
    const brain = recording([click('Me want it!'), { action: 'done', reasoning: 'gave up' }]);

    await executeTest(page, makeTest(), baseOptions(brain));

    const retry = brain.inputs[1];
    expect(retry?.lastResult).toContain('blocked:');
    expect(retry?.lastResult).toContain('overlay-backdrop');
    expect(retry?.lastResult).toContain('Choosing a different name for the same target cannot help');
    // The raw call log is what the model used to read, and is what made
    // re-targeting the only available conclusion.
    expect(retry?.lastResult).not.toContain('Timeout 30000ms exceeded');
  });

  it('costs one failed attempt, like any other action failure', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Me want it!');
    page.intercepted.add('role:button|Me want it!');
    // The blocked click is followed by an action that succeeds, so the step can
    // close: a `done` straight after the blocked click would be refused, since a
    // blocked action performed nothing (close-a-step-on-what-was-done, D4), and
    // that refusal would add a second failed attempt to the one being counted here.
    const brain = recording([click('Me want it!'), ...finishes('moved on')]);

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.steps[0]?.failedAttempts).toBe(1);
    // Blocked means not performed: nothing reached the page.
    expect(page.calls).not.toContain('click role:button|Me want it!');
  });

  it('lets the model dismiss the overlay itself and go on', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Me want it!');
    page.visible.add('role:button|Close Welcome Banner');
    page.intercepted.add('role:button|Me want it!');
    const brain = recording([
      click('Me want it!'),
      // What the message asks for: clear the thing on top, then come back.
      click('Close Welcome Banner'),
      click('Me want it!'),
      { action: 'done', reasoning: 'accepted' },
    ]);

    // The dismissal is what unblocks it, and only the dismissal: the runner
    // clears no overlay of its own (D5). Until that click lands, the target
    // stays blocked however many times it is retried.
    page.onClick = (key) => {
      if (key === 'role:button|Close Welcome Banner') page.intercepted.clear();
    };

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('passed');
    // Exactly two clicks, in this order: the blocked one was never performed,
    // and the target was reached only after the overlay went away.
    expect(page.calls.filter((call) => call.startsWith('click'))).toEqual([
      'click role:button|Close Welcome Banner',
      'click role:button|Me want it!',
    ]);
    // One blocked attempt, then the recovery — the budget was not what ended it.
    expect(result.steps[0]?.failedAttempts).toBe(1);
  });
});

describe('a step closes on what was done (spec agentic-execution, #76)', () => {
  it('does not pass a step in which nothing succeeded', async () => {
    // #76's reproduction, reduced: the model reports it cannot carry the step out
    // and closes it anyway. The step used to pass, and its priority weight reached
    // the score `--min-score` gates merges with.
    const page = new FakePage();
    const brain = scriptedBrain(
      Array(3).fill({ action: 'done', reasoning: 'the page has no promo code field' }),
    );

    const result = await executeTest(page, makeTest({ steps: ['enter a value in the promo code field'] }), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(result.failedStep).toBe('enter a value in the promo code field');
    expect(result.steps[0]?.reason).toContain('nothing succeeded during this step');
  });

  it('tells the model to assert the outcome rather than declare it', async () => {
    // The refusal is the whole of the design's answer to "there was nothing to do"
    // (D3): it has to be actionable, or it costs an attempt and buys nothing.
    const page = new FakePage();
    const script = Array(3).fill({ action: 'done', reasoning: 'nothing to do' });
    const seen: string[] = [];
    const brain: AgentBrain = {
      async nextAction(input) {
        if (input.lastResult) seen.push(input.lastResult);
        const next = script.shift();
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge() {
        throw new Error('judge should not be called');
      },
    };

    await executeTest(page, makeTest(), baseOptions(brain));

    const refusal = seen.at(-1) ?? '';
    expect(refusal).toContain('assert that it holds');
    expect(refusal).toContain('fail it and say why');
  });

  it('still closes a step in which an action succeeded', async () => {
    const page = new FakePage();
    const brain = scriptedBrain(finishes('done after acting'));

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.failedAttempts).toBe(0);
  });

  it('does not count an action that failed', async () => {
    // `record()` is reached only when performAction returns without throwing, so
    // "tried" is not "succeeded" (design D4). This is the shape in #76: the target
    // is absent, the click raises, and the model gives up.
    const page = new FakePage();
    const brain = scriptedBrain([
      click('Nonexistent'),
      ...Array(3).fill({ action: 'done', reasoning: 'gave up' }),
    ]);

    const result = await executeTest(page, makeTest(), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.reason).toContain('nothing succeeded during this step');
  });

  it('closes on an assertion that passes, which is the way out of an empty step', async () => {
    // The escape hatch D3 depends on: the model shows the outcome instead of
    // declaring it, and the judgment decides against the page.
    const page = new FakePage();
    const brain = scriptedBrain(
      [{ action: 'assert', reasoning: 'check', expectation: 'no cookie banner is shown' }],
      [{ pass: true, reason: 'no banner in the snapshot' }],
    );

    const result = await executeTest(page, makeTest({ steps: ['dismiss the cookie banner'] }), baseOptions(brain));

    expect(result.status).toBe('passed');
  });

  it('terminates on the retry budget, not the iteration ceiling', async () => {
    const page = new FakePage();
    const brain = scriptedBrain(Array(20).fill({ action: 'done', reasoning: 'finished' }));

    const result = await executeTest(page, makeTest(), baseOptions(brain, { maxRetries: 3 }));

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.failedAttempts).toBe(3);
    // Not the per-step ceiling: that would spend 15 model calls to say the same thing.
    expect(result.steps[0]?.reason).not.toContain('without completing');
  });

  it('holds a setup step to the same rule', async () => {
    // Everything after a setup step proceeds on a precondition it was meant to
    // establish, so a setup step that accomplished nothing is worse, not exempt.
    const page = new FakePage();
    const brain = scriptedBrain(Array(3).fill({ action: 'done', reasoning: 'assumed signed in' }));

    const result = await executeTest(
      page,
      makeTest({ setup: ['log in first'], steps: ['main step'] }),
      baseOptions(brain),
    );

    expect(result.status).toBe('failed');
    expect(result.failedStep).toBe('log in first');
  });
});

describe('a verification step only looks (a-verification-step-only-looks, #139)', () => {
  // Reproduced on the demo app: "verify the page says "Mechanical Keyboard added
  // to cart."" on a page where nothing was added. Both reference models clicked
  // "Add to cart"; one then passed the judgment, the other closed on `done`.
  const VERIFY = 'verify the page says "Mechanical Keyboard added to cart."';
  const assertIt: AgentAction = { action: 'assert', reasoning: 'r', expectation: 'message shown' };

  it('refuses a click, does not perform it, and still closes on a passing assertion', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add to cart');
    const events: ExecutorEvent[] = [];
    const brain = scriptedBrain([click('Add to cart'), assertIt], [{ pass: true, reason: 'shown' }]);

    const result = await executeTest(
      page,
      makeTest({ steps: [VERIFY] }),
      baseOptions(brain, { onEvent: (e) => events.push(e) }),
    );

    expect(page.calls.some((c) => c.startsWith('click'))).toBe(false);
    const first = events.find((e) => e.type === 'action');
    expect(first && first.type === 'action' ? first.result : '').toMatch(/^refused: this step only verifies/);
    expect(result.status).toBe('passed');
  });

  it('fails when the agent can only produce the outcome, never judging a page it changed', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add to cart');
    const brain = scriptedBrain([click('Add to cart'), click('Add to cart'), click('Add to cart')]);

    const result = await executeTest(page, makeTest({ steps: [VERIFY] }), baseOptions(brain, { maxRetries: 3 }));

    expect(result.status).toBe('failed');
    expect(page.calls.some((c) => c.startsWith('click'))).toBe(false);
    expect(brain.judgeCalls).toBe(0);
  });

  it('refuses `done`, whatever succeeded before it', async () => {
    // A navigation is allowed and succeeds, so `close-a-step-on-what-was-done`
    // alone would accept the `done` after it.
    const page = new FakePage();
    const brain = scriptedBrain([
      { action: 'navigate', value: '/cart', reasoning: 'look there' },
      { action: 'done', reasoning: 'it says so' },
      assertIt,
    ], [{ pass: true, reason: 'shown' }]);
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: [VERIFY] }),
      baseOptions(brain, { onEvent: (e) => events.push(e) }),
    );

    const results = events.flatMap((e) => (e.type === 'action' ? [e.result] : []));
    expect(results[1]).toMatch(/^refused: this step only verifies, so it closes on a passing assertion/);
    expect(result.status).toBe('passed');
    expect(result.steps[0]?.failedAttempts).toBe(1);
  });

  it('leaves an action step that verifies its outcome as it was', async () => {
    const page = new FakePage();
    page.visible.add('role:button|Add to cart');
    const brain = scriptedBrain(
      [click('Add to cart'), { action: 'done', reasoning: 'added' }],
      [{ pass: true, reason: 'the status says it' }],
    );

    const result = await executeTest(
      page,
      makeTest({ steps: ['click Add to cart and verify the status says "Mechanical Keyboard added to cart."'] }),
      baseOptions(brain),
    );

    expect(page.calls.some((c) => c.startsWith('click'))).toBe(true);
    expect(result.status).toBe('passed');
  });
});

describe('a done on a step that acts and then checks is judged (judge-a-done-that-closes-a-check, #172)', () => {
  const STEP =
    'save the transaction by clicking "Add" and verify the first transaction has payee "Home Depot"';
  const DONE: AgentAction = { action: 'done', reasoning: 'the first row now shows Home Depot' };

  /** A brain that records what it was given, so a test can read the claim and the result. */
  function recordingBrain(script: AgentAction[], judgments: AssertJudgment[]) {
    const lastResults: Array<string | undefined> = [];
    const claims: string[] = [];
    const brain: AgentBrain = {
      async nextAction(input) {
        lastResults.push(input.lastResult);
        const next = script.shift();
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(_step, expectation) {
        claims.push(expectation);
        const next = judgments.shift();
        if (!next) throw new Error('judgment script exhausted');
        return next;
      },
    };
    return { brain, lastResults, claims };
  }

  function addPage(): FakePage {
    const page = new FakePage();
    page.visible.add('role:button|Add');
    return page;
  }

  it('closes the step on a passing judgment of the done\'s sentence', async () => {
    const { brain, claims } = recordingBrain([click('Add'), DONE], [{ pass: true, reason: 'shown' }]);
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      addPage(),
      makeTest({ steps: [STEP] }),
      baseOptions(brain, { onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('passed');
    expect(claims).toEqual(['the first row now shows Home Depot']);
    const last = events.filter((e) => e.type === 'action').at(-1);
    expect(last?.type === 'action' && last.action.action).toBe('done');
    expect(last?.type === 'action' && last.result).toBe('ok: assertion passed: shown');
  });

  it('re-observes a failed judgment and counts one attempt, returning the judge\'s reason', async () => {
    const { brain, lastResults } = recordingBrain(
      [click('Add'), DONE, { action: 'fail', reasoning: 'not there' }],
      [
        { pass: false, reason: 'the first row shows Publix' },
        { pass: false, reason: 'still Publix' },
      ],
    );

    const result = await executeTest(addPage(), makeTest({ steps: [STEP] }), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(lastResults.at(-1)).toBe('assertion failed: still Publix');
  });

  it('fails the step on the retry budget when every judgment fails', async () => {
    const { brain } = recordingBrain(
      [click('Add'), DONE, DONE],
      [
        { pass: false, reason: 'a' },
        { pass: false, reason: 'b' },
        { pass: false, reason: 'c' },
        { pass: false, reason: 'd' },
      ],
    );

    const result = await executeTest(addPage(), makeTest({ steps: [STEP] }), baseOptions(brain, { maxRetries: 2 }));

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.reason).toBe('d');
  });

  it('closes a step that names only an action on done, with no judgment', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Note');
    const brain = scriptedBrain([
      { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'Check the invoice', reasoning: 'r' },
      { action: 'done', reasoning: 'filled' },
    ]);

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the note field with Check the invoice'] }),
      baseOptions(brain),
    );

    expect(result.status).toBe('passed');
    expect(brain.judgeCalls).toBe(0);
  });

  it('holds a setup step to the same rule', async () => {
    const { brain, claims } = recordingBrain(
      [click('Add'), DONE, { action: 'done', reasoning: 'main' }],
      [{ pass: true, reason: 'shown' }],
    );
    const page = addPage();
    page.visible.add('role:button|Main');

    const result = await executeTest(
      page,
      makeTest({ setup: [STEP], steps: ['main step'] }),
      baseOptions(brain),
    );

    expect(claims).toEqual(['the first row now shows Home Depot']);
    expect(result.steps[0]?.setup).toBe(true);
  });
});

describe('StepRecovery: what a verification step refuses (a-verification-step-only-looks, D2)', () => {
  const recovery = new StepRecovery('check the total is $96.00');

  it('refuses a click and a committing key', () => {
    expect(recovery.refusalFor(click('Apply promo code'))).toMatch(/^refused: this step only verifies/);
    expect(recovery.refusalFor({ action: 'press', value: 'Enter', reasoning: 'r' })).toMatch(/only verifies/);
  });

  it('lets it look: navigate, assert, a non-committing key', () => {
    expect(recovery.refusalFor({ action: 'navigate', value: '/cart', reasoning: 'r' })).toBeUndefined();
    expect(recovery.refusalFor({ action: 'assert', expectation: 'x', reasoning: 'r' })).toBeUndefined();
    expect(recovery.refusalFor({ action: 'press', value: 'Escape', reasoning: 'r' })).toBeUndefined();
  });

  it('is not applied to a step that begins with its action', () => {
    expect(new StepRecovery('apply the promo code and verify the total').refusalFor(click('Apply'))).toBeUndefined();
  });
});

describe('the judgment learns which secrets earlier steps used (a-secret-used-earlier-in-the-test-counts, D2)', () => {
  type Seen = { step: string; usedEarlier?: readonly string[] };

  function recordingBrain(script: AgentAction[]): AgentBrain & { seen: Seen[] } {
    let calls = 0;
    const seen: Seen[] = [];
    return {
      seen,
      async nextAction() {
        const next = script[calls++];
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(step, _e, _s, _h, usedEarlier) {
        seen.push({ step, usedEarlier });
        return { pass: true, reason: 'fine' };
      },
    };
  }

  it('hands a later step the variables an earlier step typed, by name', async () => {
    const page = new FakePage();
    page.visible.add('role:textbox|Password');
    const brain = recordingBrain([
      { action: 'fill', target: { role: 'textbox', name: 'Password' }, value: '{{env.DEMO_PASSWORD}}', reasoning: 'r' },
      { action: 'done', reasoning: 'filled' },
      { action: 'assert', expectation: 'welcome shown', reasoning: 'r' },
    ]);

    const result = await executeTest(
      page,
      makeTest({ steps: ['fill the password field with {{env.DEMO_PASSWORD}}', 'log in with {{env.DEMO_PASSWORD}} and verify the welcome heading'] }),
      baseOptions(brain, { resolveValue: () => 'demo123' }),
    );

    expect(result.status).toBe('passed');
    expect(brain.seen[0]?.usedEarlier).toEqual(['DEMO_PASSWORD']);
  });

  it('does not count an action that failed', async () => {
    const page = new FakePage(); // nothing visible: the fill fails
    const brain = recordingBrain([
      { action: 'fill', target: { role: 'textbox', name: 'Password' }, value: '{{env.DEMO_PASSWORD}}', reasoning: 'r' },
      { action: 'press', value: 'Escape', reasoning: 'move on' },
      { action: 'done', reasoning: 'r' },
      { action: 'assert', expectation: 'welcome shown', reasoning: 'r' },
    ]);

    await executeTest(
      page,
      makeTest({ steps: ['fill the password field with {{env.DEMO_PASSWORD}}', 'verify the welcome heading'] }),
      baseOptions(brain, { resolveValue: () => 'demo123', maxRetries: 3 }),
    );

    expect(brain.seen[0]?.usedEarlier).toEqual([]);
  });
});

// The acting model's record also says which checks failed and what each action
// changed on the page (design tell-the-agent-what-its-action-did). On Haiku, a
// fill believed to have run a search was re-checked until the step ran out of
// attempts, with both facts only after the snapshot (#83).

describe('pageChangeNote (tell-the-agent-what-its-action-did, D2)', () => {
  it('says the page did not change when no line changed', () => {
    expect(pageChangeNote('- a\n- b', '- b\n- a')).toBe(' (after it, the page did not change at all)');
  });

  it('lists up to four changed lines, removed first', () => {
    expect(pageChangeNote('- textbox "Search"\n- list', '- textbox "Search": apple\n- list')).toBe(
      ' (after it, the only change on the page: - - textbox "Search"; + - textbox "Search": apple)',
    );
  });

  it('lists exactly four changed lines and says nothing about five', () => {
    expect(pageChangeNote('- a\n- b', '- c\n- d')).toBe(' (after it, the only change on the page: - - a; - - b; + - c; + - d)');
    expect(pageChangeNote('- a\n- b', '- c\n- d\n- e')).toBeUndefined();
  });
});

describe('executeTest tells the acting model what its actions did (#83)', () => {
  function recordingBrain(script: AgentAction[], judgments: AssertJudgment[]) {
    let calls = 0;
    let judged = 0;
    const inputs: AgentIterationInput[] = [];
    const judgeRecords: { action: string; result: string }[][] = [];
    const brain: AgentBrain = {
      async nextAction(input) {
        inputs.push(input);
        const next = script[calls++];
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(_step, _expectation, _snapshot, stepHistory) {
        judgeRecords.push((stepHistory ?? []).map((entry) => ({ ...entry })));
        const next = judgments[judged++];
        if (!next) throw new Error('judgment script exhausted');
        return next;
      },
    };
    return { brain, inputs, judgeRecords };
  }

  const press: AgentAction = { action: 'press', value: 'Escape', reasoning: 'dismiss' };
  const check: AgentAction = { action: 'assert', reasoning: 'check', expectation: 'the results show apples' };
  const sequence = (pages: string[]) => {
    let i = 0;
    return async () => pages[Math.min(i++, pages.length - 1)]!;
  };

  it('notes in the record and the last result that an action changed nothing', async () => {
    const { brain, inputs } = recordingBrain([press, { action: 'done', reasoning: 'ok' }], []);

    await executeTest(new FakePage(), makeTest(), baseOptions(brain, { snapshot: sequence(['- list [ref=e1]', '- list [ref=e9]']) }));

    // A ref renumbered between the two snapshots is not a change.
    expect(inputs[1]?.stepHistory?.[0]?.result).toBe('ok: pressed Escape (after it, the page did not change at all)');
    expect(inputs[1]?.lastResult).toBe('ok: pressed Escape (after it, the page did not change at all)');
  });

  it('lists the lines an action changed, masked', async () => {
    const { brain, inputs } = recordingBrain([press, { action: 'done', reasoning: 'ok' }], []);

    await executeTest(
      new FakePage(),
      makeTest(),
      baseOptions(brain, {
        snapshot: sequence(['- list', '- list\n- text: s3cret']),
        mask: (s) => s.replaceAll('s3cret', '***'),
      }),
    );

    expect(inputs[1]?.stepHistory?.[0]?.result).toBe('ok: pressed Escape (after it, the only change on the page: + - text: ***)');
  });

  it('adds no note when the page changed more than that', async () => {
    const { brain, inputs } = recordingBrain([press, { action: 'done', reasoning: 'ok' }], []);

    await executeTest(new FakePage(), makeTest(), baseOptions(brain, { snapshot: sequence(['- a\n- b\n- c', '- d\n- e\n- f']) }));

    expect(inputs[1]?.stepHistory?.[0]?.result).toBe('ok: pressed Escape');
  });

  it("lists a failed check in the acting model's record and never in the judge's", async () => {
    const { brain, inputs, judgeRecords } = recordingBrain(
      [press, check, check, { action: 'fail', reasoning: 'gave up' }],
      [
        { pass: false, reason: 'no apples' },
        { pass: false, reason: 'still no apples' },
        { pass: false, reason: 'no apples' },
        { pass: false, reason: 'no apples' },
      ],
    );

    await executeTest(new FakePage(), makeTest(), baseOptions(brain, { maxRetries: 5 }));

    // After the first check failed (on its re-observation too), the next turn reads it.
    expect(inputs[2]?.stepHistory?.map((entry) => entry.action)).toEqual([
      'press [Escape]',
      'assert "the results show apples"',
    ]);
    expect(inputs[2]?.stepHistory?.[1]?.result).toBe('assertion failed: still no apples');
    expect(inputs[2]?.stepHistory?.[0]?.result).toBe('ok: pressed Escape (after it, the page did not change at all)');
    // Every judgment, the re-observations included, sees only the action, with no note.
    const actionOnly = [{ action: 'press [Escape]', result: 'ok: pressed Escape' }];
    expect(judgeRecords.slice(0, 4)).toEqual([actionOnly, actionOnly, actionOnly, actionOnly]);
  });

  it('records a judged done that failed as the check it became', async () => {
    const { brain, inputs } = recordingBrain(
      [press, { action: 'done', reasoning: 'the note is saved' }, { action: 'fail', reasoning: 'gave up' }],
      [
        { pass: false, reason: 'no note' },
        { pass: false, reason: 'no note' },
      ],
    );

    await executeTest(new FakePage(), makeTest({ steps: ['save the note and verify it is listed'] }), baseOptions(brain));

    expect(inputs[2]?.stepHistory?.[1]).toEqual({ action: 'assert "the note is saved"', result: 'assertion failed: no note' });
  });
});

describe('an action step takes the check after it (an-action-step-takes-the-next-check, #44)', () => {
  const SUBMIT = 'submit the add-note form';
  const CHECK = 'verify the note "Check the invoice" appears in the notes list';
  const JOINED = 'submit the add-note form and verify the note "Check the invoice" appears in the notes list';

  /** Records the step each call was given, so a test can read who saw which sentence. */
  function recordingBrain(script: AgentAction[], judgments: AssertJudgment[]) {
    const acted: string[] = [];
    const judged: string[] = [];
    const inputs: AgentIterationInput[] = [];
    const brain: AgentBrain = {
      async nextAction(input) {
        acted.push(input.step);
        inputs.push(input);
        const next = script.shift();
        if (!next) throw new Error('script exhausted');
        return next;
      },
      async judge(step) {
        judged.push(step);
        const next = judgments.shift();
        if (!next) throw new Error('judgment script exhausted');
        return next;
      },
    };
    return { brain, acted, judged, inputs };
  }

  function notesPage(): FakePage {
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    page.visible.add('role:textbox|Note');
    return page;
  }

  const listed: AgentAction = { action: 'assert', expectation: 'the note is in the list', reasoning: 'r' };

  it('judges the done on the check, and only the judge reads it', async () => {
    const { brain, acted, judged, inputs } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'the note is in the list' }, listed],
      [{ pass: true, reason: 'listed' }, { pass: true, reason: 'listed' }],
    );

    const result = await executeTest(notesPage(), makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain));

    expect(result.status).toBe('passed');
    expect(acted).toEqual([SUBMIT, SUBMIT, CHECK]);
    expect(judged).toEqual([JOINED, CHECK]);
    // Nothing the acting model reads on the action step names the check (D2).
    expect(JSON.stringify(inputs.slice(0, 2))).not.toContain('Check the invoice');
  });

  it('closes on its done when the borrowed check does not hold, and the check fails on its own (scroll-an-element-into-view, D8)', async () => {
    const events: ExecutorEvent[] = [];
    const { brain, acted, judged } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'submitted' }, { action: 'fail', reasoning: 'no note' }],
      [
        { pass: false, reason: 'the list is empty' },
        { pass: false, reason: 'still empty' },
      ],
    );

    const result = await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, CHECK] }),
      baseOptions(brain, { onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('failed');
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]?.status).toBe('passed');
    expect(result.failedStep).toBe(CHECK);
    expect(result.steps[1]?.reason).toBe('no note');
    // One judgment of the done, re-observed; no retry of it, and no
    // judgment before failing, since the step did not fail.
    expect(judged).toEqual([JOINED, JOINED]);
    expect(acted).toEqual([SUBMIT, SUBMIT, CHECK]);
    const closing = events.find((e) => e.type === 'action' && e.result.startsWith('the check after this step does not hold yet'));
    expect(closing).toBeDefined();
  });

  it('holds the check to the page the step left: a navigate there is refused (scroll-an-element-into-view, D8, review)', async () => {
    const events: ExecutorEvent[] = [];
    const page = notesPage();
    const { brain } = recordingBrain(
      [
        click('Add note'),
        { action: 'done', reasoning: 'submitted' },
        { action: 'navigate', value: '/notes', reasoning: 'the list is on the notes page' },
        { action: 'fail', reasoning: 'no note' },
      ],
      [
        { pass: false, reason: 'the list is empty' },
        { pass: false, reason: 'still empty' },
      ],
    );

    const result = await executeTest(page, makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain, { onEvent: (e) => events.push(e) }));

    expect(result.status).toBe('failed');
    expect(result.failedStep).toBe(CHECK);
    expect(page.calls.some((call) => call.startsWith('goto') && call.includes('/notes'))).toBe(false);
    const refused = events.find((e) => e.type === 'action' && e.action.action === 'navigate');
    expect(refused?.type === 'action' && refused.result).toContain('the check is decided on this page');
  });

  it('still fails a step whose own check clause does not hold (scroll-an-element-into-view, D8)', async () => {
    const own = 'submit the add-note form and verify the note "Check the invoice" appears in the notes list';
    const { brain } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'submitted' }, { action: 'fail', reasoning: 'no note' }],
      [
        { pass: false, reason: 'the list is empty' },
        { pass: false, reason: 'still empty' },
      ],
    );

    const result = await executeTest(notesPage(), makeTest({ steps: [own] }), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(result.failedStep).toBe(own);
  });

  it('judges a step about to fail on the check, and the check still runs', async () => {
    const { brain, acted, judged } = recordingBrain(
      [click('Add note'), { action: 'fail', reasoning: 'the form came back empty' }, listed],
      [{ pass: true, reason: 'the note is listed' }, { pass: true, reason: 'listed' }],
    );
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, CHECK] }),
      baseOptions(brain, { onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('passed');
    expect(result.steps.map((s) => s.status)).toEqual(['passed', 'passed']);
    expect(acted).toEqual([SUBMIT, SUBMIT, CHECK]);
    expect(judged).toEqual([JOINED, CHECK]);
    const rescued = events.find((e) => e.type === 'action' && e.index === 0 && e.action.action === 'assert');
    expect(rescued?.type === 'action' && rescued.result).toBe('ok: the check after this step holds: the note is listed');
  });

  it('keeps the failure when the judgment before failing does not pass', async () => {
    const { brain } = recordingBrain(
      [click('Add note'), { action: 'fail', reasoning: 'no list' }],
      [{ pass: false, reason: 'no note on the page' }],
    );

    const result = await executeTest(notesPage(), makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain));

    expect(result.failedStep).toBe(SUBMIT);
    expect(result.steps[0]?.reason).toBe('no list');
  });

  it('keeps the failure when the judgment before failing errors', async () => {
    const { brain } = recordingBrain([click('Add note'), { action: 'fail', reasoning: 'no list' }], []);

    const result = await executeTest(notesPage(), makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain));

    expect(result.failedStep).toBe(SUBMIT);
    expect(result.steps[0]?.reason).toBe('no list');
  });

  it('does not judge a step that did nothing', async () => {
    const { brain, judged } = recordingBrain([{ action: 'fail', reasoning: 'no form' }], [{ pass: true, reason: 'x' }]);

    const result = await executeTest(notesPage(), makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(judged).toEqual([]);
  });

  it('does not judge a page that left the application', async () => {
    const { brain, judged } = recordingBrain([click('Add note')], [{ pass: true, reason: 'x' }]);
    const page = notesPage();
    page.onClick = () => {
      page.currentUrl = 'https://elsewhere.test/';
    };

    const result = await executeTest(page, makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain));

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.reason).toContain('The page left the application');
    expect(judged).toEqual([]);
  });

  it('refuses to type a value only the check names', async () => {
    const { brain, inputs } = recordingBrain(
      [
        click('Add note'),
        { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'Check the invoice', reasoning: 'r' },
        { action: 'fail', reasoning: 'stop' },
      ],
      [{ pass: false, reason: 'no note' }],
    );

    await executeTest(notesPage(), makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain));

    expect(inputs[2]?.lastResult).toMatch(/^refused: the value "Check the invoice" was NOT typed/);
  });

  it('refuses a placeholder only the check names', async () => {
    const { brain, inputs } = recordingBrain(
      [
        click('Add note'),
        { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: '{{env.NOTE}}', reasoning: 'r' },
        { action: 'fail', reasoning: 'stop' },
      ],
      [{ pass: false, reason: 'no note' }],
    );

    await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, 'verify the note {{env.NOTE}} appears in the notes list'] }),
      baseOptions(brain),
    );

    expect(inputs[2]?.lastResult).toContain('does not reference that {{env.*}} variable');
  });

  it('lets a stop of the run from the judgment before failing end the run', async () => {
    const brain: AgentBrain = {
      nextAction: (() => {
        const script: AgentAction[] = [click('Add note'), { action: 'fail', reasoning: 'no note' }];
        return async () => script.shift()!;
      })(),
      judge: async () => {
        throw new BudgetExhaustedError('calls', 3, 3);
      },
    };

    await expect(
      executeTest(notesPage(), makeTest({ steps: [SUBMIT, CHECK] }), baseOptions(brain)),
    ).rejects.toThrow(BudgetExhaustedError);
  });

  it('masks what the judgment before failing reads and reports', async () => {
    const seen: string[] = [];
    const script: AgentAction[] = [click('Add note'), { action: 'fail', reasoning: 'no note' }];
    const brain: AgentBrain = {
      nextAction: async () => script.shift()!,
      judge: async (...args) => {
        seen.push(JSON.stringify(args));
        return { pass: false, reason: 'no note' };
      },
    };
    const events: ExecutorEvent[] = [];

    await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, 'verify the note s3cret appears in the notes list'] }),
      baseOptions(brain, {
        snapshot: async () => '- listitem: s3cret',
        mask: (s) => s.replaceAll('s3cret', '***'),
        onEvent: (e) => events.push(e),
      }),
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain('s3cret');
    expect(JSON.stringify(events)).not.toContain('s3cret');
  });

  it('joins a setup step with the check after it in setup', async () => {
    const { brain, judged } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'listed' }, listed, listed],
      [{ pass: true, reason: 'listed' }, { pass: true, reason: 'listed' }, { pass: true, reason: 'ok' }],
    );

    const result = await executeTest(
      notesPage(),
      makeTest({ setup: [SUBMIT, CHECK], steps: ['verify the heading shows one note'] }),
      baseOptions(brain),
    );

    expect(result.status).toBe('passed');
    expect(judged).toEqual([JOINED, CHECK, 'verify the heading shows one note']);
  });

  it('does not judge a step that is not joined before it fails', async () => {
    const { brain, judged } = recordingBrain(
      [click('Add note'), { action: 'fail', reasoning: 'nothing changed' }],
      [{ pass: true, reason: 'x' }],
    );

    const result = await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, 'close the dialog'] }),
      baseOptions(brain),
    );

    expect(result.failedStep).toBe(SUBMIT);
    expect(judged).toEqual([]);
  });

  it('joins a check that starts with "then"', async () => {
    const { brain, judged } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'listed' }, listed],
      [{ pass: true, reason: 'listed' }, { pass: true, reason: 'listed' }],
    );

    await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, 'then verify the note appears'] }),
      baseOptions(brain),
    );

    expect(judged[0]).toBe('submit the add-note form and verify the note appears');
  });

  it('does not join a step followed by another action', async () => {
    const { brain, acted, judged } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'clicked' }, ...finishes()],
      [],
    );

    const result = await executeTest(
      notesPage(),
      makeTest({ steps: [SUBMIT, 'close the dialog'] }),
      baseOptions(brain),
    );

    expect(result.status).toBe('passed');
    expect(acted[0]).toBe(SUBMIT);
    expect(judged).toEqual([]);
  });

  it('does not join the last setup step into the first test step', async () => {
    const { brain, acted, judged } = recordingBrain(
      [click('Add note'), { action: 'done', reasoning: 'clicked' }, listed],
      [{ pass: true, reason: 'listed' }],
    );

    const result = await executeTest(
      notesPage(),
      makeTest({ setup: [SUBMIT], steps: [CHECK] }),
      baseOptions(brain),
    );

    expect(result.status).toBe('passed');
    expect(acted[0]).toBe(SUBMIT);
    expect(judged).toEqual([CHECK]);
  });
});

describe('a passing step is replayed (replay-the-actions-of-a-passing-step, #144)', () => {
  const ADD = 'add the note';
  const ADD_AND_CHECK = 'add the note and verify it is listed';

  /** A notes page whose snapshot changes with every click on "Add note". */
  function notes(button = 'Add note'): { page: FakePage; snapshot: () => Promise<string>; clicks: () => number } {
    const page = new FakePage();
    let clicks = 0;
    page.visible.add(`role:button|${button}`);
    page.visible.add('role:textbox|Note');
    page.onClick = () => {
      clicks++;
    };
    return { page, snapshot: async () => `notes: ${clicks}`, clicks: () => clicks };
  }

  const fill = (value: string): AgentAction => ({
    action: 'fill',
    target: { role: 'textbox', name: 'Note' },
    value,
    reasoning: 'r',
  });
  const done: AgentAction = { action: 'done', reasoning: 'the note is listed' };

  /** A first run with replay on and nothing saved: what it hands back for saving. */
  async function record(step: string, script: AgentAction[], judgments: AssertJudgment[] = []) {
    const { page, snapshot } = notes();
    const result = await executeTest(
      page,
      makeTest({ steps: [step] }),
      baseOptions(scriptedBrain(script, judgments), { snapshot, replay: { saved: [] } }),
    );
    expect(result.status).toBe('passed');
    return result.replay!.steps;
  }

  it('saves what worked: role, name, value as written, whether the page changed, and the close', async () => {
    const saved = await record(`${ADD} "Milk"`, [fill('Milk'), click('Nope'), click('Add note'), done]);

    // The click on a button the page does not have is refused, and is not saved.
    expect(saved).toHaveLength(1);
    expect(saved[0]!.actions).toEqual([
      { action: 'fill', role: 'textbox', name: 'Note', value: 'Milk', changed: false },
      { action: 'click', role: 'button', name: 'Add note', changed: true },
    ]);
    expect(saved[0]!.close).toEqual({ by: 'done' });
    expect(JSON.stringify(saved)).not.toMatch(/ref|selector/);
  });

  it('reports nothing about replay when it is off', async () => {
    const { page, snapshot } = notes();
    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(scriptedBrain([click('Add note'), done]), { snapshot }),
    );

    expect(result.replay).toBeUndefined();
    expect(result.steps[0]!.decidedBy).toBeUndefined();
  });

  it('replays a step that closed on done without asking the model', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const { page, snapshot, clicks } = notes();
    const brain = scriptedBrain([]);

    const result = await executeTest(page, makeTest({ steps: [ADD] }), baseOptions(brain, { snapshot, replay: { saved } }));

    expect(result.status).toBe('passed');
    expect(brain.calls).toBe(0);
    expect(brain.judgeCalls).toBe(0);
    expect(clicks()).toBe(1);
    expect(result.steps[0]).toMatchObject({ decidedBy: 'replayed', failedAttempts: 0 });
    expect(result.replay).toEqual({ steps: saved, ended: [] });
  });

  it('replays a step that closed on its done with its borrowed check not holding, and holds the check again (scroll-an-element-into-view, D8)', async () => {
    const CHECK_AFTER = 'verify the note is listed';
    const listed: AgentAction = { action: 'assert', expectation: 'the note is listed', reasoning: 'r' };
    const notHeld: AssertJudgment = { pass: false, reason: 'not listed yet' };
    const first = notes();
    const recorded = await executeTest(
      first.page,
      makeTest({ steps: [ADD, CHECK_AFTER] }),
      baseOptions(scriptedBrain([click('Add note'), done, listed], [notHeld, notHeld, { pass: true, reason: 'listed' }]), {
        snapshot: first.snapshot,
        replay: { saved: [] },
      }),
    );
    expect(recorded.status).toBe('passed');
    const saved = recorded.replay!.steps;
    expect(saved[0]!.close).toEqual({ by: 'done' });

    const { page, snapshot, clicks } = notes();
    const brain = scriptedBrain([{ action: 'navigate', value: '/notes', reasoning: 'r' }, listed], [notHeld, notHeld, { pass: true, reason: 'listed' }]);
    const events: ExecutorEvent[] = [];
    const result = await executeTest(
      page,
      makeTest({ steps: [ADD, CHECK_AFTER] }),
      baseOptions(brain, { snapshot, replay: { saved: [saved[0]!] }, onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('passed');
    expect(clicks()).toBe(1);
    expect(result.steps[0]).toMatchObject({ decidedBy: 'replayed' });
    // The check is held to the page again: its navigate is refused, not performed.
    expect(page.calls.some((call) => call.startsWith('goto') && call.includes('/notes'))).toBe(false);
    const refused = events.find((e) => e.type === 'action' && e.action.action === 'navigate');
    expect(refused?.type === 'action' && refused.result).toContain('the check is decided on this page');
  });

  it('judges a step that closed by judgment again, on the live page, with the saved claim', async () => {
    const saved = await record(ADD_AND_CHECK, [click('Add note'), done], [{ pass: true, reason: 'listed' }]);
    expect(saved[0]!.close).toEqual({ by: 'judgment', claim: 'the note is listed' });
    const { page, snapshot } = notes();
    const claims: string[] = [];
    const pages: string[] = [];
    const brain: AgentBrain = {
      nextAction: async () => {
        throw new Error('the model must not be asked');
      },
      judge: async (_step, claim, page) => {
        claims.push(claim);
        pages.push(page);
        return { pass: true, reason: 'listed' };
      },
    };

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD_AND_CHECK] }),
      baseOptions(brain, { snapshot, replay: { saved } }),
    );

    expect(result.status).toBe('passed');
    expect(claims).toEqual(['the note is listed']);
    expect(pages[0]).toContain('notes: 1');
    expect(result.steps[0]!.decidedBy).toBe('replayed');
  });

  it('replays a verification step as one judgment', async () => {
    const VERIFY = 'verify the note is listed';
    const saved = await record(
      VERIFY,
      [{ action: 'assert', expectation: 'the list has the note', reasoning: 'r' }],
      [{ pass: true, reason: 'yes' }],
    );
    const { page, snapshot } = notes();
    const brain = scriptedBrain([], [{ pass: true, reason: 'yes' }]);

    const result = await executeTest(page, makeTest({ steps: [VERIFY] }), baseOptions(brain, { snapshot, replay: { saved } }));

    expect(result.status).toBe('passed');
    expect(brain.calls).toBe(0);
    expect(brain.judgeCalls).toBe(1);
  });

  it('hands a renamed button to the model, spends no attempt, and saves the new path', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const { page, snapshot } = notes('Save note');
    const brain = scriptedBrain([click('Save note'), done]);
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(brain, { snapshot, replay: { saved }, onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('passed');
    expect(result.steps[0]).toMatchObject({ decidedBy: 'healed', failedAttempts: 0 });
    expect(events.filter((e) => e.type === 'replay-ended')).toHaveLength(1);
    expect(result.replay!.ended).toEqual([saved[0]!.key]);
    expect(result.replay!.steps[0]!.actions[0]).toMatchObject({ role: 'button', name: 'Save note' });
  });

  it('does not close a step on a replayed click that no longer changes the page', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    const brain = scriptedBrain([{ action: 'fail', reasoning: 'nothing was added' }]);

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(brain, { snapshot: async () => 'notes: 0', replay: { saved } }),
    );

    expect(page.calls.filter((c) => c.startsWith('click'))).toHaveLength(1);
    expect(result.status).toBe('failed');
    expect(result.steps[0]!.decidedBy).toBe('model');
    expect(result.replay!.ended).toEqual([saved[0]!.key]);
  });

  it('ends on a failed judgment without an attempt, and the model cannot repeat the commit', async () => {
    const saved = await record(ADD_AND_CHECK, [click('Add note'), done], [{ pass: true, reason: 'listed' }]);
    const { page, snapshot, clicks } = notes();
    const brain = scriptedBrain(
      [
        { action: 'press', value: 'Escape', reasoning: 'r' },
        click('Add note'),
        { action: 'assert', expectation: 'the note is listed now', reasoning: 'r' },
      ],
      [
        { pass: false, reason: 'not listed' },
        { pass: false, reason: 'still not listed' },
        { pass: true, reason: 'listed' },
      ],
    );
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD_AND_CHECK] }),
      baseOptions(brain, { snapshot, replay: { saved }, onEvent: (e) => events.push(e) }),
    );

    expect(result.status).toBe('passed');
    expect(clicks()).toBe(1);
    // One attempt: the model's refused repeat. The replay's failed judgment spent none.
    expect(result.steps[0]).toMatchObject({ decidedBy: 'healed', failedAttempts: 1 });
    const refused = events.find((e) => e.type === 'action' && e.result.startsWith('refused'));
    expect(refused).toBeDefined();
  });

  it('does not replay a step whose text changed', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const { page, snapshot } = notes();
    const brain = scriptedBrain([click('Add note'), done]);

    const result = await executeTest(
      page,
      makeTest({ steps: ['add the note now'] }),
      baseOptions(brain, { snapshot, replay: { saved } }),
    );

    expect(brain.calls).toBe(2);
    expect(result.steps[0]!.decidedBy).toBe('model');
    expect(result.replay!.ended).toEqual([]);
  });

  it('does not replay a step when the check judged with it changed', async () => {
    const CHECK = 'verify the note is listed';
    const first = notes();
    const recorded = await executeTest(
      first.page,
      makeTest({ steps: [ADD, CHECK] }),
      baseOptions(
        scriptedBrain(
          [click('Add note'), done, { action: 'assert', expectation: 'listed', reasoning: 'r' }],
          [{ pass: true, reason: 'y' }, { pass: true, reason: 'y' }],
        ),
        { snapshot: first.snapshot, replay: { saved: [] } },
      ),
    );
    const { page, snapshot } = notes();
    const brain = scriptedBrain(
      [click('Add note'), done, { action: 'assert', expectation: 'listed twice', reasoning: 'r' }],
      [{ pass: true, reason: 'y' }, { pass: true, reason: 'y' }],
    );

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD, 'verify the note is listed twice'] }),
      baseOptions(brain, { snapshot, replay: { saved: recorded.replay!.steps } }),
    );

    expect(result.steps.map((s) => s.decidedBy)).toEqual(['model', 'model']);
  });

  it('saves a secret as its placeholder and types the resolved value on replay', async () => {
    const STEP = 'add the note {{env.NOTE}}';
    const mask = new SecretsMask();
    mask.add('hunter2-secret', 'NOTE');
    const options = { mask: (t: string) => mask.mask(t), resolveValue: (v: string) => v.replace('{{env.NOTE}}', 'hunter2-secret') };
    const first = notes();
    const recorded = await executeTest(
      first.page,
      makeTest({ steps: [STEP] }),
      baseOptions(scriptedBrain([fill('{{env.NOTE}}'), click('Add note'), done]), {
        ...options,
        snapshot: first.snapshot,
        replay: { saved: [] },
      }),
    );
    const saved = recorded.replay!.steps;
    expect(JSON.stringify(saved)).not.toContain('hunter2-secret');
    expect(saved[0]!.actions[0]!.value).toBe('{{env.NOTE}}');

    const { page, snapshot } = notes();
    const result = await executeTest(
      page,
      makeTest({ steps: [STEP] }),
      baseOptions(scriptedBrain([]), { ...options, snapshot, replay: { saved } }),
    );

    expect(result.status).toBe('passed');
    expect(page.calls).toContain('fill role:textbox|Note=hunter2-secret');
  });

  it('saves the check as the claim when a step passed by the judgment before failing', async () => {
    const CHECK = 'verify the note is listed';
    const first = notes();
    const recorded = await executeTest(
      first.page,
      makeTest({ steps: [ADD, CHECK] }),
      baseOptions(
        scriptedBrain(
          [click('Add note'), { action: 'fail', reasoning: 'the form came back empty' }, { action: 'assert', expectation: 'listed', reasoning: 'r' }],
          [{ pass: true, reason: 'y' }, { pass: true, reason: 'y' }],
        ),
        { snapshot: first.snapshot, replay: { saved: [] } },
      ),
    );

    expect(recorded.status).toBe('passed');
    expect(recorded.replay!.steps[0]).toMatchObject({
      actions: [{ action: 'click', role: 'button', name: 'Add note', changed: true }],
      close: { by: 'judgment', claim: CHECK },
    });
  });

  /** A snapshot as AI mode prints it: the focused element carries `[active]`. */
  function focusPage(): { page: FakePage; snapshot: () => Promise<string> } {
    const page = new FakePage();
    let focused = false;
    page.visible.add('role:button|Add to cart');
    page.onClick = () => {
      focused = true;
    };
    return { page, snapshot: async () => `- main${focused ? '' : ' [active]'}\n- status${focused ? ' [active]' : ''}` };
  }

  it('does not take a move of the focus for a change of the page', async () => {
    // A click moves the focus to what it clicked, and the snapshot marks it:
    // with the mark counted, a button that does nothing "changed" the page.
    const CART = 'add to cart';
    const first = notes();
    first.page.visible.add('role:button|Add to cart');
    const recorded = await executeTest(
      first.page,
      makeTest({ steps: [CART] }),
      baseOptions(scriptedBrain([click('Add to cart'), done]), { snapshot: first.snapshot, replay: { saved: [] } }),
    );
    const saved = recorded.replay!.steps;
    expect(saved[0]!.actions[0]!.changed).toBe(true);
    const { page, snapshot } = focusPage();
    const brain = scriptedBrain([{ action: 'fail', reasoning: 'nothing was added' }]);

    const result = await executeTest(page, makeTest({ steps: [CART] }), baseOptions(brain, { snapshot, replay: { saved } }));

    expect(result.status).toBe('failed');
    expect(result.replay!.ended).toEqual([saved[0]!.key]);
  });

  it('saves a click that only moved the focus as one that changed nothing', async () => {
    const { page, snapshot } = focusPage();
    const result = await executeTest(
      page,
      makeTest({ steps: ['add to cart'] }),
      baseOptions(scriptedBrain([click('Add to cart'), done]), { snapshot, replay: { saved: [] } }),
    );

    expect(result.replay!.steps[0]!.actions[0]!.changed).toBe(false);
  });

  it('waits for a page that changes late before giving the replay up', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    // The page shows the note from the second read after the click on: the
    // first, at the top of the loop, still shows none.
    let readsAfterClick = -1;
    page.onClick = () => {
      readsAfterClick = 0;
    };
    const snapshot = async (): Promise<string> =>
      `notes: ${readsAfterClick >= 0 && ++readsAfterClick > 1 ? 1 : 0}`;
    const brain = scriptedBrain([]);

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(brain, { snapshot, replay: { saved }, renderWatchMs: 2_000 }),
    );

    expect(result.status).toBe('passed');
    expect(result.steps[0]!.decidedBy).toBe('replayed');
    expect(brain.calls).toBe(0);
  });

  it('reads no page that left the application while it waits for a change', async () => {
    const saved = await record(ADD_AND_CHECK, [click('Add note'), done], [{ pass: true, reason: 'listed' }]);
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    // The click redirects elsewhere a moment after the page settled.
    page.onClick = () => {
      setTimeout(() => {
        page.currentUrl = 'http://evil.test/sso';
      }, 300);
    };
    const read: string[] = [];
    const snapshot = async (p: PageLike): Promise<string> => {
      read.push(p.url());
      return p.url().includes('evil') ? 'FOREIGN PAGE' : 'notes: 0';
    };
    const judged: string[] = [];
    const brain: AgentBrain = {
      nextAction: async () => {
        throw new Error('the model must not be asked');
      },
      judge: async (_step, _claim, shown) => {
        judged.push(shown);
        return { pass: true, reason: 'y' };
      },
    };

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD_AND_CHECK] }),
      baseOptions(brain, { snapshot, replay: { saved }, renderWatchMs: 2_000 }),
    );

    expect(result.status).toBe('failed');
    expect(result.steps[0]!.reason).toContain('The page left the application');
    expect(read.filter((url) => url.includes('evil'))).toEqual([]);
    expect(judged).toEqual([]);
    expect(result.replay!.ended).toEqual([saved[0]!.key]);
  });

  it('ends on a saved commit the step may not repeat, without an attempt', async () => {
    const twice: SavedStep = {
      key: stepKey(0, false, ADD, ADD),
      actions: [
        { action: 'click', role: 'button', name: 'Add note', changed: true },
        { action: 'press', value: 'Escape', changed: false },
        { action: 'click', role: 'button', name: 'Add note', changed: true },
      ],
      close: { by: 'done' },
    };
    const { page, snapshot, clicks } = notes();
    const events: ExecutorEvent[] = [];

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(scriptedBrain([done]), { snapshot, replay: { saved: [twice] }, onEvent: (e) => events.push(e) }),
    );

    expect(clicks()).toBe(1);
    expect(result.steps[0]).toMatchObject({ status: 'passed', decidedBy: 'healed', failedAttempts: 0 });
    const ended = events.find((e) => e.type === 'replay-ended');
    expect(ended?.type === 'replay-ended' && ended.reason).toContain('refused');
  });

  it('ends on a saved action that fails, without an attempt', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const page = new FakePage();
    page.present.add('role:button|Add note'); // on the page, and not visible
    const brain = scriptedBrain(finishes());

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(brain, { snapshot: async () => 'notes: 0', replay: { saved } }),
    );

    expect(result.steps[0]).toMatchObject({ status: 'passed', decidedBy: 'healed', failedAttempts: 0 });
    expect(brain.calls).toBe(2);
  });

  it('ends on a saved close the step does not allow, without an attempt', async () => {
    const VERIFY = 'verify the note is listed';
    const wrong: SavedStep = { key: stepKey(0, false, VERIFY, VERIFY), actions: [], close: { by: 'done' } };
    const { page, snapshot } = notes();
    const brain = scriptedBrain(
      [{ action: 'assert', expectation: 'listed', reasoning: 'r' }],
      [{ pass: true, reason: 'y' }],
    );

    const result = await executeTest(
      page,
      makeTest({ steps: [VERIFY] }),
      baseOptions(brain, { snapshot, replay: { saved: [wrong] } }),
    );

    expect(result.steps[0]).toMatchObject({ status: 'passed', decidedBy: 'healed', failedAttempts: 0 });
  });

  it('ends on a judgment that gives no answer, without an attempt', async () => {
    const saved = await record(ADD_AND_CHECK, [click('Add note'), done], [{ pass: true, reason: 'listed' }]);
    const { page, snapshot } = notes();
    let judgments = 0;
    const brain: AgentBrain = {
      nextAction: async () => ({ action: 'assert', expectation: 'the note is listed', reasoning: 'r' }),
      judge: async () => {
        if (judgments++ === 0) throw new MalformedModelOutputError('not a judgment');
        return { pass: true, reason: 'listed' };
      },
    };

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD_AND_CHECK] }),
      baseOptions(brain, { snapshot, replay: { saved } }),
    );

    expect(result.steps[0]).toMatchObject({ status: 'passed', decidedBy: 'healed', failedAttempts: 0 });
  });

  it('does not replay again a step that failed with its replay still live', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const { page, snapshot } = notes();
    page.onClick = () => {
      page.currentUrl = 'http://evil.test/';
    };

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(scriptedBrain([]), { snapshot, replay: { saved } }),
    );

    expect(result.status).toBe('failed');
    expect(result.steps[0]!.decidedBy).toBe('model');
    expect(result.replay!.ended).toEqual([saved[0]!.key]);
  });

  it('masks the name, the value, the claim and the check it saves', async () => {
    const mask = new SecretsMask();
    mask.add('hunter2-secret', 'NOTE');
    const page = new FakePage();
    page.visible.add('role:button|Add hunter2-secret');
    page.visible.add('role:textbox|Note');
    let clicks = 0;
    page.onClick = () => {
      clicks++;
    };
    const options = { mask: (t: string) => mask.mask(t), snapshot: async () => `notes: ${clicks}`, replay: { saved: [] } };
    const typed: AgentAction = { action: 'fill', target: { role: 'textbox', name: 'Note' }, value: 'x hunter2-secret', reasoning: 'r' };
    const pressed: AgentAction = { action: 'click', target: { role: 'button', name: 'Add [redacted NOTE]' }, reasoning: 'r' };

    const judged = await executeTest(
      page,
      makeTest({ steps: ['fill "x hunter2-secret" and add it and verify it is listed'] }),
      baseOptions(
        scriptedBrain(
          [typed, { ...pressed, target: { ...pressed.target, ref: refFor('button', 'Add hunter2-secret') } }, { action: 'done', reasoning: 'hunter2-secret is listed' }],
          [{ pass: true, reason: 'y' }],
        ),
        options,
      ),
    );
    const rescued = await executeTest(
      page,
      makeTest({ steps: ['press the button', 'verify hunter2-secret is listed'] }),
      baseOptions(
        scriptedBrain(
          [{ ...pressed, target: { ...pressed.target, ref: refFor('button', 'Add hunter2-secret') } }, { action: 'fail', reasoning: 'empty' }],
          [{ pass: true, reason: 'y' }],
        ),
        options,
      ),
    );

    const saved = JSON.stringify([judged.replay, rescued.replay]);
    expect(judged.status).toBe('passed');
    expect(saved).not.toContain('hunter2-secret');
    expect(judged.replay!.steps[0]).toMatchObject({
      actions: [{ value: 'x [redacted NOTE]' }, { name: 'Add [redacted NOTE]' }],
      close: { by: 'judgment', claim: '[redacted NOTE] is listed' },
    });
    expect(rescued.replay!.steps[0]!.close).toEqual({ by: 'judgment', claim: 'verify [redacted NOTE] is listed' });
  });

  it('records whether the last action changed the page when the step passes by the judgment before failing', async () => {
    const CHECK = 'verify the note is listed';
    const { page, snapshot } = notes();
    // The step runs out of actions right after the click, before another
    // snapshot is read, and the judgment before failing passes it.
    const recorded = await executeTest(
      page,
      makeTest({ steps: [ADD, CHECK] }),
      baseOptions(scriptedBrain([click('Add note')], [{ pass: true, reason: 'y' }]), {
        snapshot,
        replay: { saved: [] },
        maxIterationsPerStep: 1,
      }),
    );

    expect(recorded.steps[0]!.status).toBe('passed');
    expect(recorded.replay!.steps[0]!.actions).toEqual([{ action: 'click', role: 'button', name: 'Add note', changed: true }]);
  });

  it('shows the model, and saves, a name whose secret the snapshot printed escaped as its label', async () => {
    // The snapshot prints a quote in a name escaped, and the mask knows that
    // form (#245), so the model has only the label to name the button by.
    const mask = new SecretsMask();
    mask.add('pa"ss-w0rd', 'TOKEN');
    const page = new FakePage();
    page.visible.add('role:button|Copy pa"ss-w0rd');
    const labelled = click('Copy [redacted TOKEN]');
    let clicks = 0;
    page.onClick = () => {
      clicks++;
    };

    const result = await executeTest(
      page,
      makeTest({ steps: ['copy the token'] }),
      baseOptions(scriptedBrain([{ ...labelled, target: { ...labelled.target, ref: refFor('button', 'Copy pa"ss-w0rd') } }, done]), {
        mask: (t) => mask.mask(t),
        snapshot: async () => `copied: ${clicks}`,
        replay: { saved: [] },
      }),
    );

    expect(result.status).toBe('passed');
    expect(JSON.stringify(result.replay)).not.toContain('ss-w0rd');
    expect(result.replay!.steps[0]!.actions[0]!.name).toBe('Copy [redacted TOKEN]');
  });

  it('masks the reason a replay ended', async () => {
    const STEP = 'open {{env.PAGE}}';
    const mask = new SecretsMask();
    mask.add('hunter2-secret', 'PAGE');
    const leaves: SavedStep = {
      key: stepKey(0, false, STEP, STEP),
      actions: [{ action: 'navigate', value: '{{env.PAGE}}', changed: true }],
      close: { by: 'done' },
    };
    const events: ExecutorEvent[] = [];

    await executeTest(
      new FakePage(),
      makeTest({ steps: [STEP] }),
      baseOptions(scriptedBrain([{ action: 'fail', reasoning: 'cannot' }]), {
        mask: (t) => mask.mask(t),
        resolveValue: (v) => v.replace('{{env.PAGE}}', 'http://hunter2-secret.test/'),
        replay: { saved: [leaves] },
        onEvent: (e) => events.push(e),
      }),
    );

    const ended = events.find((e) => e.type === 'replay-ended');
    expect(ended?.type === 'replay-ended' && ended.reason).toContain('[redacted PAGE]');
    expect(JSON.stringify(events)).not.toContain('hunter2-secret');
  });

  it('watches a page once per action, so one that flickers cannot hold the step', async () => {
    const saved = await record(ADD, [click('Add note'), done]);
    const page = new FakePage();
    page.visible.add('role:button|Add note');
    let reads = 0;
    let clicked = false;
    page.onClick = () => {
      clicked = true;
    };
    // After the click, every second read shows a change that is gone by the next.
    const snapshot = async (): Promise<string> => (clicked && ++reads % 2 === 0 ? 'notes: 1' : 'notes: 0');

    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(scriptedBrain([{ action: 'fail', reasoning: 'nothing was added' }]), {
        snapshot,
        replay: { saved },
        renderWatchMs: 2_000,
      }),
    );

    expect(result.status).toBe('failed');
    expect(result.replay!.ended).toEqual([saved[0]!.key]);
  });

  it('saves nothing for a step that failed', async () => {
    const { page, snapshot } = notes();
    const result = await executeTest(
      page,
      makeTest({ steps: [ADD] }),
      baseOptions(scriptedBrain([click('Add note'), { action: 'fail', reasoning: 'no' }]), {
        snapshot,
        replay: { saved: [] },
      }),
    );

    expect(result.status).toBe('failed');
    expect(result.replay).toEqual({ steps: [], ended: [] });
  });
});
