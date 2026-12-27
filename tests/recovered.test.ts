import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { printSummary } from '../src/commands/run.js';
import type { AgentBrain } from '../src/llm/brain.js';
import type { AgentAction, AssertJudgment } from '../src/llm/schemas.js';
import type { LocatorLike, PageLike } from '../src/runner/actions.js';
import { executeTest, type StepResult, type TestResult } from '../src/runner/executor.js';
import { renderHtml } from '../src/report/html.js';
import { renderJUnit } from '../src/report/junit.js';
import { recoveredCount, recoveredLines } from '../src/report/recovered.js';
import type { TestFile } from '../src/runner/testfile.js';

// Design show-a-step-that-recovered: a step that passed after a failed
// attempt about the page is reported, and nothing about the verdict changes.

const APP = 'http://app.test';

/** A page with one button, e1, whose click succeeds or raises. */
class OnePage implements PageLike {
  clickRaises = false;
  readonly keyboard = { press: async () => undefined };
  async goto(): Promise<void> {}
  url(): string {
    return `${APP}/`;
  }
  async waitForLoadState(): Promise<void> {}
  async screenshot(): Promise<void> {}
  locator(): LocatorLike {
    return {
      count: async () => 1,
      waitFor: async () => undefined,
      hover: async () => undefined,
      scrollIntoViewIfNeeded: async () => undefined,
      fill: async () => undefined,
      press: async () => undefined,
      selectOption: async () => undefined,
      click: async () => {
        if (this.clickRaises) {
          this.clickRaises = false;
          throw new Error('the button was detached');
        }
      },
    };
  }
}

const save: AgentAction = { action: 'click', target: { ref: 'e1', role: 'button', name: 'Save' }, reasoning: 'r' };
const assertSaved: AgentAction = { action: 'assert', expectation: 'saved', reasoning: 'r' };
const done: AgentAction = { action: 'done', reasoning: 'r' };

/** A model from a script, and a judge from a list of verdicts. */
function brainOf(actions: (AgentAction | Error)[], verdicts: AssertJudgment[] = []): AgentBrain {
  let at = 0;
  let judged = 0;
  return {
    nextAction: async () => {
      const next = actions[at++];
      if (next === undefined) throw new Error('script exhausted');
      if (next instanceof Error) throw next;
      return next;
    },
    judge: async () => {
      const verdict = verdicts[judged++];
      if (verdict === undefined) throw new Error('no verdict scripted');
      return verdict;
    },
  };
}

const pass = (reason = 'it is saved'): AssertJudgment => ({ pass: true, reason });
const fail = (reason: string): AssertJudgment => ({ pass: false, reason });

describe('which steps are recovered (D1, D2)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bp-recovered-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function stepOf(page: OnePage, brain: AgentBrain, step = 'save the draft'): Promise<StepResult> {
    const test: TestFile = { path: 't.yaml', summary: 't', steps: [step], priority: 'P1', tags: [], routes: [], auth: true };
    const result = await executeTest(page, test, {
      brain,
      sessionDir: dir,
      baseUrl: APP,
      timeoutMs: 1_000,
      renderWatchMs: 0,
      snapshot: async () => '- button "Save" [ref=e1]',
      submitControl: async () => undefined,
      mask: (text) => text.replace('hunter2', '[redacted PASSWORD]'),
    });
    return result.steps[0]!;
  }

  it('is not recovered when it worked as written', async () => {
    const step = await stepOf(new OnePage(), brainOf([save, done]));
    expect(step.status).toBe('passed');
    expect(step.recovered).toBeUndefined();
  });

  it('is recovered after a judgment failed on the settled page, with that judgment as the first failure', async () => {
    // The first judgment fails twice (once, then on the page looked at again).
    const step = await stepOf(
      new OnePage(),
      brainOf([assertSaved, save, assertSaved], [fail('the home page is shown'), fail('the home page is shown'), pass()]),
    );
    expect(step.status).toBe('passed');
    expect(step.recovered).toEqual({ attempts: 1, first: 'assertion failed: the home page is shown' });
  });

  it('is not recovered when a judgment passed on the page looked at again', async () => {
    const step = await stepOf(new OnePage(), brainOf([assertSaved], [fail('still loading'), pass()]));
    expect(step.recovered).toBeUndefined();
  });

  it('is recovered after an action raised', async () => {
    const page = new OnePage();
    page.clickRaises = true;
    const step = await stepOf(page, brainOf([save, save, done]));
    expect(step.recovered?.attempts).toBe(1);
    expect(step.recovered?.first).toContain('the button was detached');
  });

  it('is recovered after an action was refused', async () => {
    const wrongName: AgentAction = { action: 'click', target: { ref: 'e1', role: 'button', name: 'Cancel' }, reasoning: 'r' };
    const step = await stepOf(new OnePage(), brainOf([wrongName, save, done]));
    expect(step.recovered?.first).toContain('refused: ref e1 is button "Save"');
  });

  it('is recovered after a repeated click was refused', async () => {
    const step = await stepOf(new OnePage(), brainOf([save, save, done]));
    expect(step.recovered?.first).toContain('already succeeded earlier in this step');
  });

  it('is recovered when the check after it passes a step the executor had failed', async () => {
    const page = new OnePage();
    const test: TestFile = {
      path: 't.yaml',
      summary: 't',
      steps: ['submit the form', 'verify the draft is saved'],
      priority: 'P1',
      tags: [],
      routes: [],
      auth: true,
    };
    const result = await executeTest(page, test, {
      brain: brainOf([save, { action: 'fail', reasoning: 'nothing seems sent' }, assertSaved], [pass(), pass()]),
      sessionDir: dir,
      baseUrl: APP,
      timeoutMs: 1_000,
      renderWatchMs: 0,
      snapshot: async () => '- button "Save" [ref=e1]',
      submitControl: async () => undefined,
    });
    expect(result.status).toBe('passed');
    expect(result.steps[0]!.recovered).toEqual({ attempts: 1, first: 'nothing seems sent' });
    expect(result.steps[1]!.recovered).toBeUndefined();
  });

  it('is recovered after a done was refused', async () => {
    const step = await stepOf(new OnePage(), brainOf([done, save, done]));
    expect(step.recovered?.first).toContain('nothing succeeded during this step');
  });

  it('is not recovered after a malformed answer or a judgment with no answer', async () => {
    const malformed = await stepOf(new OnePage(), brainOf([new Error('could not parse'), save, done]));
    expect(malformed.recovered).toBeUndefined();
    const silent: AgentBrain = {
      ...brainOf([assertSaved, assertSaved], []),
      judge: (() => {
        let calls = 0;
        return async () => {
          if (calls++ === 0) throw new Error('no answer');
          return pass();
        };
      })(),
    };
    expect((await stepOf(new OnePage(), silent)).recovered).toBeUndefined();
  });

  it('counts every failure, keeps the first, and masks it', async () => {
    const step = await stepOf(
      new OnePage(),
      brainOf(
        [assertSaved, assertSaved, assertSaved],
        [fail('the password hunter2 is shown'), fail('the password hunter2 is shown'), fail('other'), fail('other'), pass()],
      ),
    );
    expect(step.recovered).toEqual({ attempts: 2, first: 'assertion failed: the password [redacted PASSWORD] is shown' });
  });

  it('is never carried by a failed step', async () => {
    const step = await stepOf(new OnePage(), brainOf([done, done, done]));
    expect(step.status).toBe('failed');
    expect(step.recovered).toBeUndefined();
  });
});

// --- the readers (D3) ---------------------------------------------------------

function resultWith(recovered?: StepResult['recovered']): TestResult {
  return {
    file: '.blastproof/tests/login.yaml',
    summary: 'User reaches the login form',
    priority: 'P1',
    tags: [],
    status: 'passed',
    steps: [
      { step: 'navigate to /login', setup: false, status: 'passed', iterations: 1, failedAttempts: 0, durationMs: 1 },
      {
        step: 'verify the "Login" heading <h1>',
        setup: false,
        status: 'passed',
        iterations: 4,
        failedAttempts: recovered?.attempts ?? 0,
        durationMs: 1,
        ...(recovered ? { recovered } : {}),
      },
    ],
    durationMs: 1,
  };
}

const recovered = { attempts: 1, first: 'assertion failed: a product listing & no <form>' };

describe('the readers (D3)', () => {
  it('says the step and its first failure, in the words console and JUnit share', () => {
    expect(recoveredLines(resultWith(recovered))).toEqual([
      'step passed after 1 failed attempt: verify the "Login" heading <h1>',
      'first: assertion failed: a product listing & no <form>',
    ]);
    expect(recoveredLines(resultWith())).toEqual([]);
    expect(recoveredLines(resultWith({ attempts: 2, first: 'x' }))[0]).toContain('after 2 failed attempts');
    // A browser error's call log stays in the HTML report.
    expect(recoveredLines(resultWith({ attempts: 1, first: 'error: Timeout\nCall log:\n  - waiting' }))[1]).toBe('first: error: Timeout');
    expect(recoveredLines(resultWith({ attempts: 1, first: '\r\nerror: Timeout\r\nCall log:' }))[1]).toBe('first: error: Timeout');
  });

  it('counts recovered steps of passed tests only', () => {
    expect(recoveredCount([resultWith(recovered), resultWith(), { ...resultWith(recovered), status: 'failed' }])).toBe(1);
  });

  it('puts recovered_steps in JUnit, always, and the lines in the test case', () => {
    const xml = renderJUnit([resultWith(recovered)], [], { score: 100, durationMs: 1 });
    expect(xml).toContain('<property name="recovered_steps" value="1"/>');
    expect(xml).toContain(
      '<system-out>step passed after 1 failed attempt: verify the &quot;Login&quot; heading &lt;h1&gt;\n' +
        'first: assertion failed: a product listing &amp; no &lt;form&gt;</system-out>',
    );
    const clean = renderJUnit([resultWith()], [], { score: 100, durationMs: 1 });
    expect(clean).toContain('<property name="recovered_steps" value="0"/>');
    expect(clean).not.toContain('<system-out>');
  });

  it('labels the step in the HTML report, escaped', async () => {
    const meta = { score: 100, durationMs: 1, screenshots: 'embed' as const };
    const html = await renderHtml([resultWith(recovered)], [], meta);
    expect(html).toContain('(passed after 1 failed attempt: assertion failed: a product listing &amp; no &lt;form&gt;)');
    expect(await renderHtml([resultWith()], [], meta)).not.toContain('passed after');
  });

  it('lists the test after the failures in the console, with the counts line unchanged', () => {
    const printed: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void printed.push(args.join(' ')));
    try {
      printSummary([resultWith(recovered), resultWith()]);
    } finally {
      spy.mockRestore();
    }
    const out = printed.join('\n');
    expect(out).toContain('2 passed, 0 failed, 2 total');
    expect(out).toContain(
      '~ User reaches the login form (.blastproof/tests/login.yaml)\n' +
        '  step passed after 1 failed attempt: verify the "Login" heading <h1>\n' +
        '  first: assertion failed: a product listing & no <form>',
    );
    expect(out.match(/^~ /gm)).toHaveLength(1);
  });
});
