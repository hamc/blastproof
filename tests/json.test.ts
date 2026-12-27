import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiffError } from '../src/diff.js';

const mocks = vi.hoisted(() => ({ launch: vi.fn(), changed: vi.fn(), uncommitted: vi.fn(), execute: vi.fn(), draft: vi.fn() }));

vi.mock('playwright', () => ({ chromium: { launch: mocks.launch } }));
vi.mock('../src/diff.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/diff.js')>()),
  getChangedFiles: mocks.changed,
  getUncommittedFiles: mocks.uncommitted,
}));
vi.mock('../src/runner/executor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/runner/executor.js')>()),
  executeTest: mocks.execute,
}));
vi.mock('../src/planner.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/planner.js')>()),
  generateForRoute: mocks.draft,
}));

import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, runCommand, type RunOptions } from '../src/commands/run.js';
import { testCommand } from '../src/commands/test.js';
import { JSON_REPORT, newRecord, renderJson } from '../src/report/json.js';
import type { PageLike } from '../src/runner/actions.js';
import { BudgetExhaustedError } from '../src/runner/budget.js';
import type { TestResult } from '../src/runner/executor.js';
import type { TestFile } from '../src/runner/testfile.js';

const CART = 'summary: Cart\npriority: P0\nroutes: ["/cart"]\nsteps:\n  - verify the total\n';
const CONFIG = `base_url: http://localhost:4173
llm:
  provider: openai
  api_key_env: BLASTPROOF_JSON_KEY
routes:
  "src/cart/**": ["/cart"]
  "src/orders/**": ["/orders"]
ignore: ["docs/**"]
`;

let dir: string;
let logs: string[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-json-'));
  await write({ '.blastproof/config.yaml': CONFIG, '.blastproof/tests/cart.yaml': CART });
  logs = [];
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.uncommitted.mockResolvedValue([]);
  mocks.changed.mockResolvedValue([]);
  const page = { setDefaultTimeout: () => {} };
  mocks.launch.mockResolvedValue({
    newContext: async () => ({ newPage: async () => page, close: async () => {} }),
    close: async () => {},
  });
  mocks.execute.mockImplementation(async (_page: unknown, test: TestFile) => resultOf(test));
  vi.stubEnv('BLASTPROOF_JSON_KEY', 'key');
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

async function write(files: Record<string, string>): Promise<void> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), text);
  }
}

function resultOf(test: TestFile, over: Partial<TestResult> = {}): TestResult {
  const { path: file, summary, priority, tags } = test;
  return { file, summary, priority, tags, status: 'passed', steps: [], durationMs: 5, ...over };
}

const fail = (over: Partial<TestResult> = {}): void => {
  mocks.execute.mockImplementation(async (_page: unknown, test: TestFile) =>
    resultOf(test, { status: 'failed', failedStep: 'verify the total', reason: 'it is wrong', ...over }),
  );
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const read = async (file = JSON_REPORT): Promise<any> => JSON.parse(await readFile(path.join(dir, file), 'utf8'));
const run = (options: Partial<RunOptions> = {}): Promise<number> => runCommand({ cwd: dir, tags: [], json: true, ...options });

describe('run --json', () => {
  it('writes nothing without the flag', async () => {
    await run({ json: undefined });
    await expect(read()).rejects.toThrow('ENOENT');
  });

  it('writes a passing run, with no field that does not apply', async () => {
    expect(await run()).toBe(EXIT_OK);
    const report = await read();
    expect(report).toMatchObject({ version: 1, outcome: 'passed', exitCode: 0, dryRun: false, errors: [], score: 100 });
    expect(report.spend).toEqual({ modelCalls: 0 });
    expect(report.tests).toEqual([
      { file: '.blastproof/tests/cart.yaml', summary: 'Cart', status: 'passed', priority: 'P0', tags: [], durationMs: 5, steps: [] },
    ]);
    expect(Object.keys(report)).not.toEqual(expect.arrayContaining(['impact']));
    expect(logs.join('\n')).toContain(`JSON report: ${JSON_REPORT}`);
  });

  it('writes a failing run to the path given, with what the failure said', async () => {
    const screenshot = path.join(dir, '.blastproof', 'reports', 's', 'cart.png');
    fail({ browserReported: ['GET / answered 500'], screenshot });
    expect(await run({ json: 'out/run.json' })).toBe(EXIT_FAILED);
    const report = await read('out/run.json');
    expect(report).toMatchObject({ outcome: 'failed', exitCode: 1, score: 0 });
    expect(report.tests[0]).toMatchObject({
      status: 'failed',
      failedStep: 'verify the total',
      reason: 'it is wrong',
      browserReported: ['GET / answered 500'],
      screenshot: '.blastproof/reports/s/cart.png',
    });
    expect(report.tests[0]).not.toHaveProperty('screenshotMayShowSecrets');
  });

  it('marks a screenshot of a run that held a secret', async () => {
    vi.stubEnv('JSON_SECRET', 'hunter2');
    await write({ '.blastproof/tests/cart.yaml': CART.replace('verify the total', 'type {{env.JSON_SECRET}}') });
    fail({ screenshot: path.join(dir, 'cart.png') });
    await run();
    const report = await read();
    expect(report.tests[0].screenshotMayShowSecrets).toBe(true);
    expect(JSON.stringify(report)).not.toContain('hunter2');
  });

  it('passes on a threshold with the failed test in it', async () => {
    fail();
    expect(await run({ minScore: 0 })).toBe(EXIT_OK);
    expect(await read()).toMatchObject({ outcome: 'passed', minScore: 0, tests: [{ status: 'failed' }] });
  });

  it('tells a stopped run from a failed one', async () => {
    mocks.execute.mockRejectedValue(new BudgetExhaustedError('calls', 1, 1));
    expect(await run()).toBe(EXIT_FAILED);
    const report = await read();
    expect(report).toMatchObject({ outcome: 'incomplete', tests: [{ status: 'not-run' }] });
    expect(report.incomplete).toBe(report.tests[0].reason);
  });

  it('is unfinished while a test runs, whatever the file held before', async () => {
    await write({ [JSON_REPORT]: '{"outcome":"passed"}' });
    let during: unknown;
    mocks.execute.mockImplementation(async (_page: unknown, test: TestFile) => {
      during = await read();
      return resultOf(test);
    });
    await run();
    expect(during).toMatchObject({ outcome: 'unfinished', tests: [] });
    expect(during).not.toHaveProperty('exitCode');
    expect(await read()).toMatchObject({ outcome: 'passed', exitCode: 0 });
  });

  it.each<[string, () => unknown, Partial<RunOptions>, RegExp]>([
    ['an invalid config', () => write({ '.blastproof/config.yaml': 'base_url: 3\n' }), {}, /config/i],
    ['a flag that needs another', () => undefined, { failOnUnmapped: true }, /requires --impacted/],
    ['a bad base', () => mocks.changed.mockRejectedValue(new DiffError('no such ref')), { impacted: true }, /no such ref/],
    ['no tests directory', () => rm(path.join(dir, '.blastproof/tests'), { recursive: true }), {}, /blastproof init/],
    ['no key', () => vi.stubEnv('BLASTPROOF_JSON_KEY', ''), {}, /BLASTPROOF_JSON_KEY/],
    ['a stopped app', () => vi.stubGlobal('fetch', () => Promise.reject(new Error('refused'))), {}, /localhost:4173/],
    [
      'a sign-in that fails',
      () => write({ '.blastproof/config.yaml': `${CONFIG}auth:\n  storage_state: nowhere.json\n` }),
      {},
      /nowhere\.json/,
    ],
  ])('says why it was refused: %s', async (_name, arrange, options, message) => {
    await write({ [JSON_REPORT]: '{"outcome":"passed"}' });
    await arrange();
    expect(await run(options)).toBe(EXIT_USAGE);
    const report = await read();
    expect(report).toMatchObject({ outcome: 'error', exitCode: 2, tests: [] });
    expect(report.errors.join('\n')).toMatch(message);
  });

  it('is written when the run throws, and the error still gets out', async () => {
    mocks.execute.mockRejectedValue(new Error('the browser crashed'));
    await expect(run()).rejects.toThrow('the browser crashed');
    expect(await read()).toMatchObject({ outcome: 'error', errors: ['the browser crashed'] });
  });

  it('stops before the browser when it cannot be written', async () => {
    await expect(run({ json: '.blastproof' })).rejects.toThrow(/Cannot write JSON report/);
    expect(mocks.launch).not.toHaveBeenCalled();
  });

  it.each([true, 'out.json', 'new/out.json'])('is no uncommitted file, in a project below the root: --json %s', async (json) => {
    const { getUncommittedFiles } = await vi.importActual<typeof import('../src/diff.js')>('../src/diff.js');
    mocks.uncommitted.mockImplementation(getUncommittedFiles);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
    const cwd = path.join(dir, 'app');
    await write({ 'app/.blastproof/config.yaml': CONFIG, 'app/.blastproof/tests/cart.yaml': CART });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'one');
    const gate = { cwd, json, impacted: true, dryRun: true, failOnUnmapped: true };
    expect(await run(gate)).toBe(EXIT_OK);
    expect(await run(gate)).toBe(EXIT_OK);
    // The same name at the repository's root is somebody's change.
    await write({ 'out.json': '{}' });
    expect(await run(gate)).toBe(EXIT_FAILED);
  });

  it('says that the working tree could not be read', async () => {
    mocks.uncommitted.mockResolvedValue({ unreadable: 'index locked' });
    expect(await run({ impacted: true, dryRun: true, failOnUnmapped: true })).toBe(EXIT_FAILED);
    expect((await read()).errors).toEqual([expect.stringContaining('index locked')]);
  });

  it('has the impact of a run its authoring gate refused', async () => {
    await write({ '.blastproof/tests/cart.yaml': CART.replace('verify the total', 'fill in the email field') });
    mocks.changed.mockResolvedValue(['src/cart/a.ts']);
    expect(await run({ impacted: true, dryRun: true, failOnAuthoring: true })).toBe(EXIT_FAILED);
    expect((await read()).impact).toEqual({
      base: 'main',
      changedFiles: ['src/cart/a.ts'],
      ignoredFiles: [],
      unclassifiedFiles: [],
      mappingLeavesOut: [],
      routes: [{ route: '/cart' }],
    });
  });

  it.skipIf(process.platform === 'win32')('writes through a link rather than over it', async () => {
    await symlink('real.json', path.join(dir, 'link.json'));
    await run({ json: 'link.json' });
    expect((await lstat(path.join(dir, 'link.json'))).isSymbolicLink()).toBe(true);
    expect(await read('real.json')).toMatchObject({ outcome: 'passed' });
  });

  it('takes an empty path for the default', async () => {
    await run({ json: '' });
    expect(await read()).toMatchObject({ outcome: 'passed' });
  });

  it('has the impact and the selection of a dry run, with no key', async () => {
    vi.stubEnv('BLASTPROOF_JSON_KEY', '');
    await write({
      'src/lib/money.ts': '',
      'src/cart/page.ts': "import '../lib/money';",
      '.blastproof/tests/old.yaml': 'summary: Old\nsteps:\n  - verify it\n',
    });
    mocks.changed.mockResolvedValue(['docs/a.md', 'src/lib/money.ts', 'src/orders/x.ts']);
    mocks.uncommitted.mockResolvedValue(['new.ts']);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    expect(await run({ impacted: true, dryRun: true, failOnUnmapped: true, json: 'out.json' })).toBe(EXIT_FAILED);
    const report = await read('out.json');
    expect(report).toMatchObject({ outcome: 'failed', dryRun: true, tests: [] });
    expect(report.errors).toEqual([expect.stringMatching(/^2 changed file\(s\) match no routes/)]);
    expect(report.selected).toEqual([{ file: '.blastproof/tests/cart.yaml', summary: 'Cart', priority: 'P0', tags: [] }]);
    expect(report.maxModelCalls).toBeGreaterThan(0);
    expect(report.impact).toEqual({
      base: 'main',
      changedFiles: ['docs/a.md', 'src/lib/money.ts', 'src/orders/x.ts'],
      ignoredFiles: ['docs/a.md'],
      unclassifiedFiles: [
        { file: 'src/lib/money.ts', reaches: [{ importedBy: ['src/cart/page.ts'], routes: ['/cart'] }] },
        { file: 'new.ts', uncommitted: true },
      ],
      mappingLeavesOut: [],
      routes: [
        { route: '/cart', covered: true },
        { route: '/orders', covered: false },
      ],
      testsWithoutRoutes: [{ file: '.blastproof/tests/old.yaml', summary: 'Old' }],
    });
    expect(report.warnings.map((warning: { kind: string }) => warning.kind)).toContain('uncommitted');
  });

  it('names a file whose mapping leaves out a page that imports it', () => {
    const record = newRecord({});
    record.impact = {
      base: 'main',
      changedFiles: ['a.ts'],
      ignoredFiles: [],
      unclassifiedFiles: [],
      uncommittedUnclassifiedFiles: [],
      importedFrom: [{ file: 'a.ts', declared: ['/cart'], through: [{ path: ['a.ts', 'b.ts'], routes: ['/orders'] }] }],
      routes: [],
    };
    expect(JSON.parse(renderJson(record, 0, dir)).impact.mappingLeavesOut).toEqual([
      { file: 'a.ts', mappedTo: ['/cart'], reaches: [{ importedBy: ['b.ts'], routes: ['/orders'] }] },
    ]);
  });
});

describe('test --json', () => {
  it('describes the tests that ran', async () => {
    mocks.changed.mockResolvedValue(['src/cart/a.ts']);
    expect(await testCommand({ cwd: dir, json: true })).toBe(EXIT_OK);
    expect(await read()).toMatchObject({ outcome: 'passed', tests: [{ summary: 'Cart' }] });
  });

  it('has the outcome of the command, drafts included', async () => {
    vi.stubEnv('BLASTPROOF_JSON_KEY', '');
    mocks.changed.mockResolvedValue(['src/orders/a.ts']);
    expect(await testCommand({ cwd: dir, json: true })).toBe(EXIT_USAGE);
    expect(await read()).toMatchObject({
      outcome: 'error',
      exitCode: 2,
      errors: [expect.stringContaining('BLASTPROOF_JSON_KEY')],
      spend: { modelCalls: 0 },
    });
  });

  it('names the draft that failed, and is unfinished until then', async () => {
    mocks.changed.mockResolvedValue(['src/cart/a.ts', 'src/orders/a.ts']);
    let during: unknown;
    mocks.draft.mockImplementation(async () => {
      during = await read();
      throw new Error('no page there');
    });
    expect(await testCommand({ cwd: dir, json: true })).toBe(EXIT_FAILED);
    expect(during).toMatchObject({ outcome: 'unfinished' });
    expect(await read()).toMatchObject({
      outcome: 'failed',
      errors: ['no draft for /orders: no page there'],
      tests: [{ status: 'passed' }],
    });
  });

  it('is incomplete when the budget ran out on a draft', async () => {
    mocks.changed.mockResolvedValue(['src/orders/a.ts']);
    const stop = new BudgetExhaustedError('calls', 1, 1);
    mocks.draft.mockRejectedValue(stop);
    expect(await testCommand({ cwd: dir, json: true })).toBe(EXIT_FAILED);
    expect(await read()).toMatchObject({ outcome: 'incomplete', incomplete: stop.message });
  });

  it('says why it was refused before anything ran', async () => {
    await write({ '.blastproof/config.yaml': 'base_url: 3\n', [JSON_REPORT]: '{"outcome":"passed"}' });
    expect(await testCommand({ cwd: dir, json: true })).toBe(EXIT_USAGE);
    const report = await read();
    expect(report).toMatchObject({ outcome: 'error', exitCode: 2 });
    expect(report.errors).toHaveLength(1);
  });
});

describe('what the agent did in a failed step', () => {
  it('is kept for that step alone, masked', async () => {
    const { executeTest } = await vi.importActual<typeof import('../src/runner/executor.js')>('../src/runner/executor.js');
    const page = {
      goto: async () => undefined,
      url: () => 'http://localhost:4173/',
      waitForLoadState: async () => undefined,
      screenshot: async () => undefined,
    } as unknown as PageLike;
    const test = { path: 't.yaml', summary: 'T', steps: ['verify one', 'verify two'], priority: 'P1', tags: [], routes: [], auth: false };
    const result = await executeTest(page, test as TestFile, {
      brain: {
        nextAction: async (input) =>
          input.step === 'verify two' && input.lastResult === undefined
            ? { action: 'navigate', value: 'hunter2', reasoning: 'x' }
            : { action: 'assert', target: { role: 'heading', name: 'hunter2' }, expectation: 'hunter2 shows', reasoning: 'x' },
        judge: async (step) => ({ pass: step === 'verify one', reason: 'hunter2' }) as never,
      },
      sessionDir: path.join(dir, 's'),
      baseUrl: 'http://localhost:4173',
      timeoutMs: 100,
      maxRetries: 2,
      mask: (text) => text.replaceAll('hunter2', '[redacted X]'),
      snapshot: async () => '- heading "A"',
    });
    const [one, two] = result.steps;
    expect(one).not.toHaveProperty('actions');
    expect(two!.actions!.map(({ action }) => action)).toEqual(['navigate [[redacted X]]', ...Array(2).fill('assert heading "[redacted X]"')]);
    expect(two!.actions![1]).toEqual({
      action: 'assert heading "[redacted X]"',
      expectation: '[redacted X] shows',
      result: expect.stringContaining('[redacted X]'),
    });
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });
});
