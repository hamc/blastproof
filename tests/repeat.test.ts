import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// design run-a-test-n-times (#263)

const mocks = vi.hoisted(() => ({ launch: vi.fn(), execute: vi.fn() }));
vi.mock('playwright', () => ({ chromium: { launch: mocks.launch } }));
vi.mock('../src/runner/executor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/runner/executor.js')>()),
  executeTest: mocks.execute,
}));

import { runCommand, type RunOptions } from '../src/commands/run.js';
import { computeScore } from '../src/report/score.js';
import { BudgetExhaustedError } from '../src/runner/budget.js';
import type { ExecutorOptions, TestResult } from '../src/runner/executor.js';
import type { TestFile } from '../src/runner/testfile.js';

const CONFIG = `base_url: http://localhost:4173
llm:
  provider: openai
  api_key_env: BLASTPROOF_REPEAT_KEY
`;

let dir: string;
let logs: string[];
/** The tests in the order they ran, with the directory and the replay each was given. */
let ran: { summary: string; sessionDir: string; replay: boolean }[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-repeat-'));
  await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
  await write('config.yaml', CONFIG);
  await write('tests/a.yaml', 'summary: Cart\npriority: P0\nsteps:\n  - verify the total\n');
  await write('tests/b.yaml', 'summary: Notes\npriority: P2\nsteps:\n  - verify the note\n');
  logs = [];
  ran = [];
  mocks.execute.mockReset();
  const page = { setDefaultTimeout: () => {} };
  mocks.launch.mockResolvedValue({
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  });
  outcomes(() => 'passed');
  vi.stubEnv('BLASTPROOF_REPEAT_KEY', 'key');
  vi.stubGlobal('fetch', async () => new Response('ok'));
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logs.push(args.join(' ')));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const write = (file: string, text: string): Promise<void> => writeFile(path.join(dir, '.blastproof', file), text);

/** Decides each execution from the test's summary and how many times it has run. */
function outcomes(decide: (summary: string, time: number) => 'passed' | 'failed' | 'stop'): void {
  mocks.execute.mockImplementation(async (_page: unknown, test: TestFile, options: ExecutorOptions): Promise<TestResult> => {
    const { path: file, summary, priority, tags } = test;
    ran.push({ summary, sessionDir: path.basename(options.sessionDir), replay: options.replay !== undefined });
    const status = decide(summary, ran.filter((r) => r.summary === summary).length);
    if (status === 'stop') throw new BudgetExhaustedError('calls', 5, 5);
    return {
      file,
      summary,
      priority,
      tags,
      status,
      steps: [],
      durationMs: 1000,
      ...(status === 'failed' ? { failedStep: 'verify it', reason: 'it is wrong' } : {}),
    };
  });
}

const run = (options: Partial<RunOptions> = {}): Promise<number> =>
  runCommand({ cwd: dir, tags: [], json: 'run.json', ...options });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (): Promise<any> => JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'));

describe('run --repeat', () => {
  it('runs the selection in rounds, each in a directory of its own', async () => {
    expect(await run({ repeat: 2 })).toBe(0);
    expect(ran.map((r) => [r.summary, r.sessionDir])).toEqual([
      ['Cart', 'run-1'],
      ['Notes', 'run-1'],
      ['Cart', 'run-2'],
      ['Notes', 'run-2'],
    ]);
    const printed = logs.join('\n');
    expect(printed).toContain('> Notes [P2] (.blastproof/tests/b.yaml) run 2 of 2'.replaceAll('/', path.sep));
    expect(printed).toMatch(/PASS {2}2 of 2 passed {2}P0 {2}Cart/);
    expect(printed).toContain('2 test(s) repeated, 0 passed in some runs and failed in others');
    expect(printed).not.toContain('earlier runs left');
  });

  it('never runs a test beside itself, whatever the concurrency', async () => {
    let live: string[] = [];
    mocks.execute.mockImplementation(async (_page: unknown, { path: file, summary, priority, tags }: TestFile) => {
      expect(live).not.toContain(summary);
      live.push(summary);
      await new Promise((resolve) => setTimeout(resolve, 5));
      live = live.filter((name) => name !== summary);
      return { file, summary, priority, tags, status: 'passed', steps: [], durationMs: 1 };
    });
    expect(await run({ repeat: 3, concurrency: 4 })).toBe(0);
    expect(mocks.execute).toHaveBeenCalledTimes(6);
  });

  it('fails on a test that went both ways, and says which run failed', async () => {
    outcomes((summary, time) => (summary === 'Notes' && time === 3 ? 'failed' : 'passed'));
    expect(await run({ repeat: 4, junit: 'junit.xml', html: 'report.html' })).toBe(1);
    const printed = logs.join('\n');
    expect(printed).toMatch(/MIXED {2}3 of 4 passed {2}P2 {2}Notes/);
    expect(printed).toContain('X Notes, run 3 of 4 (');
    expect(printed).toContain('1 passed in some runs and failed in others');
    expect(printed).toContain('earlier runs left');

    const report = await json();
    expect(report).toMatchObject({ outcome: 'failed', repeat: 4, score: 75 });
    expect(report.repeated).toEqual([
      { file: '.blastproof/tests/a.yaml', summary: 'Cart', passed: 4, failed: 0, notRun: 0 },
      { file: '.blastproof/tests/b.yaml', summary: 'Notes', passed: 3, failed: 1, notRun: 0 },
    ]);
    expect(report.tests).toHaveLength(8);
    expect(report.tests.filter((t: { status: string }) => t.status === 'failed')).toEqual([
      expect.objectContaining({ summary: 'Notes', run: 3 }),
    ]);

    const junit = await readFile(path.join(dir, 'junit.xml'), 'utf8');
    expect(junit).toContain('<property name="repeat" value="4"/>');
    expect(junit).toContain('<property name="mixed_tests" value="1"/>');
    expect(junit).toContain('name="Notes (run 3 of 4)"');
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    expect(html).toContain('<span class="tag mixed">MIXED</span>');
    expect(html).toContain('3 of 4 passed');
    expect(html).toContain('run 3 of 4');
    expect(html).toContain('earlier runs left');
  });

  it('counts the runs a stop left out as not run, and never as steadiness', async () => {
    outcomes((summary, time) => (summary === 'Notes' && time === 2 ? 'stop' : 'passed'));
    expect(await run({ repeat: 3 })).toBe(1);
    expect(logs.join('\n')).toMatch(/PASS {2}1 of 1 passed, 2 not run {2}P2 {2}Notes/);
    const report = await json();
    expect(report.outcome).toBe('incomplete');
    expect(report.repeated.map((t: { passed: number; notRun: number }) => [t.passed, t.notRun])).toEqual([
      [2, 1],
      [1, 2],
    ]);
  });

  it('is not green under --min-score for having passed most of the time', async () => {
    outcomes((summary, time) => (summary === 'Cart' && time === 1 ? 'failed' : 'passed'));
    expect(await run({ repeat: 5, minScore: 80 })).toBe(1);
  });

  it('labels a test that failed every run, and one that never ran', async () => {
    outcomes((summary) => (summary === 'Cart' ? 'failed' : 'stop'));
    expect(await run({ repeat: 2, html: 'report.html', junit: 'junit.xml' })).toBe(1);
    const printed = logs.join('\n');
    expect(printed).toMatch(/FAIL +0 of 1 passed, 1 not run +P0 +Cart/);
    expect(printed).toMatch(/NOT RUN +2 not run +P2 +Notes *$/m);
    expect(printed).toContain('3 run(s) not run (run stopped:');
    expect(printed).not.toMatch(/^ {2}- /m);
    expect(await readFile(path.join(dir, 'junit.xml'), 'utf8')).toContain('name="Notes (run 2 of 2)"');
  });

  it('keeps two tests with one summary apart, and a file it cannot parse in the list', async () => {
    await write('tests/b.yaml', 'summary: Cart <b>\nsteps:\n  - verify it\n');
    await write('tests/c.yaml', 'summary: Cart <b>\nsteps:\n  - verify it\n');
    await write('tests/d.yaml', 'summary: [\n');
    await run({ repeat: 2, html: 'report.html' });
    const printed = logs.join('\n');
    expect(printed).toMatch(/PASS +2 of 2 passed +P1 +Cart <b> \(.*b\.yaml\)/);
    expect(printed).toMatch(/PASS +2 of 2 passed +P1 +Cart <b> \(.*c\.yaml\)/);
    expect(printed).toMatch(/FAIL +P1 .*d\.yaml/);
    expect((await json()).repeated).toHaveLength(3);
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    expect(html).toMatch(/<td>Cart &lt;b&gt;<\/td><td>[^<]*b\.yaml<\/td><td>2 of 2 passed<\/td>/);
    expect(html).not.toContain('<td>Cart <b></td>');
  });

  it('charges the login once to the ceiling, and leaves every run not run when it is stopped', async () => {
    await write('config.yaml', `${CONFIG}auth:\n  steps:\n    - log in\n`);
    await run({ dryRun: true });
    const once = (await json()).maxModelCalls;
    await run({ dryRun: true, repeat: 2 });
    const twice = (await json()).maxModelCalls;
    await run({ dryRun: true, repeat: 3 });
    const thrice = (await json()).maxModelCalls;
    expect(thrice - twice).toBe(twice - once);
    expect(twice - once).toBeLessThan(once);
    outcomes(() => 'stop');
    expect(await run({ repeat: 3 })).toBe(1);
    const report = await json();
    expect(report.repeated.map((t: { notRun: number }) => t.notRun)).toEqual([3, 3]);
    expect(Object.keys(report)).not.toContain('score');
  });

  it('ends a long repeat at once when the budget stops it', async () => {
    outcomes(() => 'stop');
    const started = Date.now();
    expect(await run({ repeat: 1000 })).toBe(1);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it('asks the model every time unless --replay says otherwise', async () => {
    await write('config.yaml', `${CONFIG}replay: true\n`);
    await run({ repeat: 2 });
    expect(ran.some((r) => r.replay)).toBe(false);
    expect(logs.join('\n')).toContain('Replay is off while repeating');
    ran = [];
    await run({ repeat: 2, replay: true });
    expect(ran.every((r) => r.replay)).toBe(true);
    ran = [];
    await run();
    expect(ran.every((r) => r.replay)).toBe(true);
  });

  it('multiplies the ceiling of a dry run', async () => {
    await run({ dryRun: true });
    const once = (await json()).maxModelCalls;
    await run({ dryRun: true, repeat: 5 });
    expect(await json()).toMatchObject({ maxModelCalls: once * 5, repeat: 5 });
    expect(Object.keys(await json())).not.toContain('repeated');
    expect(logs.join('\n')).toContain('2 test(s) selected, 5 runs each,');
  });

  it('is an ordinary run at 1', async () => {
    await run({ repeat: 1 });
    const report = await json();
    expect(Object.keys(report)).not.toContain('repeat');
    expect(Object.keys(report)).not.toContain('repeated');
    expect(Object.keys(report.tests[0])).not.toContain('run');
    expect(ran[0]!.sessionDir).not.toMatch(/^run-/);
  });
});

describe('computeScore', () => {
  const result = (file: string, status: TestResult['status'], run?: TestResult['run'], priority = 'P1'): TestResult => ({
    file,
    summary: file,
    priority,
    tags: [],
    status,
    steps: [],
    durationMs: 1,
    ...(run ? { run } : {}),
  });

  it('weighs a repeated test once, beside a file that could not be parsed', () => {
    const runs = [1, 2, 3, 4, 5].map((number) => result('a', 'passed', { number, of: 5 }));
    expect(computeScore([result('broken', 'failed'), ...runs])).toBe(50);
  });

  it('passes a repeated test only when every executed run passed', () => {
    const of = 3;
    const runs = (...statuses: TestResult['status'][]) => statuses.map((s, i) => result('a', s, { number: i + 1, of }));
    expect(computeScore([...runs('passed', 'failed', 'passed'), result('b', 'passed')])).toBe(50);
    expect(computeScore([...runs('passed', 'passed', 'not-run'), result('b', 'failed')])).toBe(50);
    expect(computeScore([...runs('not-run', 'not-run', 'not-run'), result('b', 'passed')])).toBe(100);
  });

  it('is never 100 with a failed test, however small its share', () => {
    const many = Array.from({ length: 300 }, (_, i) => result(`t${i}`, 'passed', undefined, 'P0'));
    expect(computeScore([...many, result('x', 'failed', undefined, 'P2')])).toBe(99);
    expect(computeScore(many)).toBe(100);
  });
});
