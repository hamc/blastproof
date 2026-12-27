import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiffError } from '../src/diff.js';

const { launchMock, getChangedFilesMock, getUncommittedFilesMock } = vi.hoisted(() => ({
  launchMock: vi.fn(),
  getChangedFilesMock: vi.fn(),
  getUncommittedFilesMock: vi.fn(),
}));

vi.mock('playwright', () => ({ chromium: { launch: launchMock } }));

vi.mock('../src/diff.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/diff.js')>();
  return {
    ...original,
    getChangedFiles: getChangedFilesMock,
    getUncommittedFiles: getUncommittedFilesMock,
  };
});

import { EXIT_FAILED, EXIT_OK, EXIT_USAGE, resolveBudgetOptions, runCommand } from '../src/commands/run.js';
import { loadConfig } from '../src/config.js';

const CART_TEST = `summary: Cart discount
priority: P0
tags: [cart]
routes: ["/cart"]
steps:
  - apply a discount
`;

const LOGIN_TEST = `summary: Login succeeds
routes: ["/login"]
steps:
  - log in
`;

const UNROUTED_TEST = `summary: Legacy test
steps:
  - do a thing
`;

/** Same route and step count as CART_TEST, but opted out of the session (#102). */
const PUBLIC_CART_TEST = `summary: Cart discount, signed out
priority: P0
tags: [cart]
routes: ["/cart"]
auth: false
steps:
  - apply a discount
`;

/** A project with a two-step login journey; `auth:` is the last block, so slicing
 *  at it yields the same project with no login configured. */
const AUTH_CONFIG_LINES = [
  'base_url: http://localhost:4173',
  'llm:',
  '  provider: anthropic',
  '  api_key_env: BLASTPROOF_TEST_MISSING_KEY',
  'routes:',
  '  "src/cart/**": ["/cart"]',
  'auth:',
  '  steps:',
  '    - go to the login page',
  '    - sign in with test credentials',
  '',
];

let dir: string;
let logs: string[];
let errors: string[];

const out = (): string => logs.join('\n');
const errOut = (): string => errors.join('\n');

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-run-'));
  logs = [];
  errors = [];
  launchMock.mockReset();
  getChangedFilesMock.mockReset();
  // A clean tree is the default, so every test written before this one keeps
  // asserting exactly the output it asserted before.
  getUncommittedFilesMock.mockReset();
  getUncommittedFilesMock.mockResolvedValue([]);
  // The fixture config points at this never-set variable: reaching the LLM
  // phase would fail with a missing-key usage error, proving short-circuits.
  delete process.env.BLASTPROOF_TEST_MISSING_KEY;
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function writeProject(tests: Record<string, string>): Promise<void> {
  const config = [
    'base_url: http://localhost:4173',
    'llm:',
    '  provider: anthropic',
    '  api_key_env: BLASTPROOF_TEST_MISSING_KEY',
    'routes:',
    '  "src/cart/**": ["/cart"]',
    '  "src/auth/**": ["/login"]',
    '',
  ].join('\n');
  await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
  await writeFile(path.join(dir, '.blastproof', 'config.yaml'), config);
  for (const [name, content] of Object.entries(tests)) {
    await writeFile(path.join(dir, '.blastproof', 'tests', name), content);
  }
}

describe('runCommand --impacted', () => {
  it('exits 0 without browser or LLM key when the diff maps to no covered routes', async () => {
    await writeProject({ 'cart.yaml': CART_TEST, 'legacy.yaml': UNROUTED_TEST });
    getChangedFilesMock.mockResolvedValue(['docs/guide.md']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true });

    expect(code).toBe(EXIT_OK);
    expect(launchMock).not.toHaveBeenCalled();
    expect(getChangedFilesMock).toHaveBeenCalledWith('main', dir);
    expect(out()).toContain('Routes the diff reaches: none');
    expect(out()).toContain('1 unclassified, matched by no routes: or ignore: glob:');
    expect(out()).toContain('docs/guide.md');
    expect(out()).toContain('1 declares no routes:, so --impacted cannot select it:');
    expect(out()).toContain('Legacy test');
    expect(out()).toContain('No impacted tests to run.');
  });

  it('reports affected-but-uncovered routes and exits 0', async () => {
    await writeProject({ 'login.yaml': LOGIN_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true });

    expect(code).toBe(EXIT_OK);
    expect(launchMock).not.toHaveBeenCalled();
    expect(out()).toContain('  /cart  (no selected test covers it)');
  });

  it('passes the --base ref through to the diff', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, base: 'develop' });

    expect(code).toBe(EXIT_OK);
    expect(getChangedFilesMock).toHaveBeenCalledWith('develop', dir);
  });

  it('exits 2 with the DiffError message before any browser launch', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockRejectedValue(
      new DiffError("Cannot compute diff: base ref 'main' does not exist in this repository."),
    );

    const code = await runCommand({ cwd: dir, tags: [], impacted: true });

    expect(code).toBe(EXIT_USAGE);
    expect(errOut()).toContain("base ref 'main' does not exist");
    expect(launchMock).not.toHaveBeenCalled();
  });
});

describe('runCommand --dry-run', () => {
  it('prints the impacted selection plan and exits 0 without browser/LLM', async () => {
    await writeProject({
      'cart.yaml': CART_TEST,
      'login.yaml': LOGIN_TEST,
      'legacy.yaml': UNROUTED_TEST,
    });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts', 'docs/guide.md']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(launchMock).not.toHaveBeenCalled();
    expect(out()).toContain('Routes the diff reaches: 1');
    expect(out()).toContain('/cart');
    expect(out()).toContain('1 unclassified, matched by no routes: or ignore: glob:');
    expect(out()).toContain('docs/guide.md');
    expect(out()).toContain('1 declares no routes:, so --impacted cannot select it:');
    expect(out()).toContain('Legacy test');
    expect(out()).toContain('Dry run: 1 test(s) selected');
    expect(out()).toContain('Cart discount');
    // The routed-but-not-impacted login test is neither selected nor reported.
    expect(out()).not.toContain('Login succeeds');
    expect(out()).toContain('no browser launched, no LLM calls made');
    // Spec run-budget: the ceiling for the selection, labelled a maximum (design
    // D5) — CART_TEST has one step; default iteration cap 15 plus default retry
    // budget 3 (config `max_retries_per_step`, not assumed): 1 * (15 + 3) = 18.
    expect(out()).toContain('Worst case: up to 21 model call(s)');
    expect(out()).toContain('a maximum, not a prediction');
  });

  it('reports zero worst-case calls for an empty selection', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['docs/guide.md']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('Worst case: up to 0 model call(s)');
  });

  it('includes the login journey in the ceiling when auth.steps is configured (DEF-001 follow-up)', async () => {
    // `authenticate()` runs auth.steps through the same executeTest loop and
    // spends model calls (design D8) — a ceiling that omitted it would be
    // exceedable by the first real run of this same selection.
    const config = [
      'base_url: http://localhost:4173',
      'llm:',
      '  provider: anthropic',
      '  api_key_env: BLASTPROOF_TEST_MISSING_KEY',
      'routes:',
      '  "src/cart/**": ["/cart"]',
      'auth:',
      '  steps:',
      '    - go to the login page',
      '    - sign in with test credentials',
      '',
    ].join('\n');
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), config);
    await writeFile(path.join(dir, '.blastproof', 'tests', 'cart.yaml'), CART_TEST);
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    // CART_TEST's 1 step plus auth's 2 steps = 3 * (15 + 3) = 54.
    expect(out()).toContain('Worst case: up to 63 model call(s)');
    expect(out()).toContain('including the login journey');
  });

  it('drops the login journey from the ceiling when every selected test declares auth: false (#102)', async () => {
    // The ceiling reads the same predicate as the run (design
    // skip-a-login-nothing-selected-needs, D3). Charging for a login the run will not
    // perform would leave the number wrong in the other direction.
    const withAuth = AUTH_CONFIG_LINES.join('\n');
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), withAuth);
    await writeFile(path.join(dir, '.blastproof', 'tests', 'public.yaml'), PUBLIC_CART_TEST);
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    // The one selected step alone: 1 * 21. The two auth steps are not charged.
    expect(out()).toContain('Worst case: up to 21 model call(s)');
    expect(out()).not.toContain('including the login journey');
  });

  it('agrees with the ceiling computed without auth configured at all (task 2.2)', async () => {
    // The two halves of the predicate have to produce the same number, or one of
    // them has drifted: an auth: false-only selection must cost exactly what the
    // same selection costs in a project with no login configured.
    const worstCaseLine = async (config: string): Promise<string | undefined> => {
      logs = [];
      await rm(path.join(dir, '.blastproof'), { recursive: true, force: true });
      await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
      await writeFile(path.join(dir, '.blastproof', 'config.yaml'), config);
      await writeFile(path.join(dir, '.blastproof', 'tests', 'public.yaml'), PUBLIC_CART_TEST);
      getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);
      await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });
      return logs.find((line) => line.startsWith('Worst case:'));
    };

    const configured = await worstCaseLine(AUTH_CONFIG_LINES.join('\n'));
    const notConfigured = await worstCaseLine(
      AUTH_CONFIG_LINES.slice(0, AUTH_CONFIG_LINES.indexOf('auth:')).join('\n'),
    );

    expect(configured).toBeDefined();
    expect(configured).toBe(notConfigured);
  });

  it('still charges for the login when one selected test wants the session (#102)', async () => {
    // `some`, not `every`: one authenticated test in the selection needs the login,
    // so the ceiling has to keep covering it.
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), AUTH_CONFIG_LINES.join('\n'));
    await writeFile(path.join(dir, '.blastproof', 'tests', 'cart.yaml'), CART_TEST);
    await writeFile(path.join(dir, '.blastproof', 'tests', 'public.yaml'), PUBLIC_CART_TEST);
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    // Two selected steps plus the two auth steps: 4 * 21.
    expect(out()).toContain('Worst case: up to 84 model call(s)');
    expect(out()).toContain('including the login journey');
  });

  it('without --impacted, prints the tests that would run after filters', async () => {
    await writeProject({
      'smoke.yaml': 'summary: Smoke test\ntags: [smoke]\nsteps:\n  - check it\n',
      'other.yaml': 'summary: Other test\nsteps:\n  - check that\n',
    });

    const code = await runCommand({ cwd: dir, tags: ['smoke'], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(launchMock).not.toHaveBeenCalled();
    expect(getChangedFilesMock).not.toHaveBeenCalled();
    expect(out()).toContain('Smoke test');
    expect(out()).not.toContain('Other test');
  });
});

describe('runCommand --url', () => {
  it('overrides config base_url for the run without touching the config file', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({
      cwd: dir,
      tags: [],
      impacted: true,
      dryRun: true,
      url: 'https://preview-pr-42.example.com',
    });

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('base_url=https://preview-pr-42.example.com');
    expect(out()).not.toContain('base_url=http://localhost:4173');
    const raw = await readFile(path.join(dir, '.blastproof', 'config.yaml'), 'utf8');
    expect(raw).toContain('base_url: http://localhost:4173');
  });

  it('exits 2 with an actionable message on an invalid URL', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await runCommand({ cwd: dir, tags: [], url: 'not-a-url' });

    expect(code).toBe(EXIT_USAGE);
    expect(errOut()).toContain("Invalid --url 'not-a-url'");
    expect(launchMock).not.toHaveBeenCalled();
    expect(getChangedFilesMock).not.toHaveBeenCalled();
  });
});

// A test file that cannot be parsed becomes a failed P1 result without any browser
// or LLM, which is the cheapest way to drive the score through runCommand.
const BROKEN_TEST = `summary: missing its steps
`;

describe('runCommand score and --min-score', () => {
  it('prints the score line on every run', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await runCommand({ cwd: dir, tags: [], query: 'nothing matches this' });

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('Score: 100 (no tests executed)');
  });

  it('fails a run with a broken test file when no threshold is set', async () => {
    await writeProject({ 'broken.yaml': BROKEN_TEST });

    const code = await runCommand({ cwd: dir, tags: [] });

    expect(code).toBe(EXIT_FAILED);
    expect(out()).toContain('Score: 0');
  });

  it('lets the threshold replace the all-must-pass rule', async () => {
    await writeProject({ 'broken.yaml': BROKEN_TEST });

    // Same run as above (score 0), but a threshold of 0 tolerates it: proof the
    // gate takes over the decision rather than adding to it (design D4).
    const code = await runCommand({ cwd: dir, tags: [], minScore: 0 });

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('min-score 0: pass');
  });

  it('exits 1 when the score is below the threshold', async () => {
    await writeProject({ 'broken.yaml': BROKEN_TEST });

    const code = await runCommand({ cwd: dir, tags: [], minScore: 80 });

    expect(code).toBe(EXIT_FAILED);
    expect(out()).toContain('min-score 80: FAIL');
  });

  it('passes the gate when nothing executed', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['docs/guide.md']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, minScore: 100 });

    expect(code).toBe(EXIT_OK);
    expect(launchMock).not.toHaveBeenCalled();
  });
});

describe('runCommand --junit', () => {
  it('writes nothing when the flag is absent', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    await runCommand({ cwd: dir, tags: [], query: 'no match' });

    await expect(readdir(path.join(dir, '.blastproof', 'reports'))).rejects.toThrow();
  });

  it('writes to the session directory by default', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await runCommand({ cwd: dir, tags: [], query: 'no match', junit: true });

    expect(code).toBe(EXIT_OK);
    const sessions = await readdir(path.join(dir, '.blastproof', 'reports'));
    expect(sessions).toHaveLength(1);
    const xml = await readFile(
      path.join(dir, '.blastproof', 'reports', sessions[0]!, 'junit.xml'),
      'utf8',
    );
    expect(xml).toContain('<testsuite name="blastproof"');
    expect(xml).toContain('<property name="score" value="100"/>');
    expect(out()).toContain('JUnit report:');
  });

  it('writes to an explicit path, creating parent directories', async () => {
    await writeProject({ 'broken.yaml': BROKEN_TEST });

    const code = await runCommand({
      cwd: dir,
      tags: [],
      junit: path.join('build', 'reports', 'e2e.xml'),
    });

    expect(code).toBe(EXIT_FAILED);
    const xml = await readFile(path.join(dir, 'build', 'reports', 'e2e.xml'), 'utf8');
    expect(xml).toContain('failures="1"');
    expect(xml).toContain('<property name="score" value="0"/>');
  });

  it('emits unrouted tests as skipped cases under --impacted', async () => {
    await writeProject({ 'cart.yaml': CART_TEST, 'legacy.yaml': UNROUTED_TEST });
    getChangedFilesMock.mockResolvedValue(['docs/guide.md']);

    await runCommand({ cwd: dir, tags: [], impacted: true, junit: 'junit.xml' });

    const xml = await readFile(path.join(dir, 'junit.xml'), 'utf8');
    expect(xml).toContain('skipped="1"');
    expect(xml).toContain('name="Legacy test"');
    expect(xml).toContain('<skipped message="no routes: declared, skipped by --impacted"/>');
  });
});

describe('config precedence: flag > env > file', () => {
  const withEnv = async <T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try {
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };

  it('uses the file when nothing else is set', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('base_url=http://localhost:4173');
  });

  it('prints the named environment it runs in, and refuses one the config lacks', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    const file = path.join(dir, '.blastproof', 'config.yaml');
    const before = await readFile(file, 'utf8');
    await writeFile(file, `${before}\nenvironments:\n  staging:\n    base_url: https://staging.example.com\n`);

    expect(await runCommand({ cwd: dir, tags: [], dryRun: true, environment: 'staging' })).toBe(EXIT_OK);
    expect(out()).toContain('environment=staging, base_url=https://staging.example.com');

    expect(await runCommand({ cwd: dir, tags: [], dryRun: true, environment: 'prod' })).toBe(EXIT_USAGE);
    expect(errors.join('\n')).toContain('Unknown environment "prod"');
  });

  it('lets the environment beat the file', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await withEnv({ BLASTPROOF_BASE_URL: 'https://from-env.example.com' }, () =>
      runCommand({ cwd: dir, tags: [], dryRun: true }),
    );

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('base_url=https://from-env.example.com');
  });

  it('lets the flag beat the environment', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await withEnv({ BLASTPROOF_BASE_URL: 'https://from-env.example.com' }, () =>
      runCommand({
        cwd: dir,
        tags: [],
        dryRun: true,
        url: 'https://from-flag.example.com',
      }),
    );

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('base_url=https://from-flag.example.com');
    expect(out()).not.toContain('from-env');
  });

  it('surfaces an invalid override as a usage error naming the variable', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await withEnv({ BLASTPROOF_LLM_PROVIDER: 'gemini' }, () =>
      runCommand({ cwd: dir, tags: [] }),
    );

    expect(code).toBe(EXIT_USAGE);
    expect(errOut()).toContain('BLASTPROOF_LLM_PROVIDER');
    expect(launchMock).not.toHaveBeenCalled();
  });
});

describe('resolveBudgetOptions precedence: flag > env > file (spec run-budget)', () => {
  it('is unbound when nothing is configured — inert by default', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    const config = await loadConfig(dir);

    const resolved = resolveBudgetOptions(config, {});

    // The budget's limits stay unbound. The call timeout is not a budget limit and
    // always applies (design bound-every-model-call, D2): 300 s for the default provider.
    expect(resolved).toEqual({ maxCalls: undefined, maxTokens: undefined, maxDurationMs: undefined, callTimeoutMs: 300_000 });
  });

  it('uses the file when nothing else is set', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    await writeFile(
      path.join(dir, '.blastproof', 'config.yaml'),
      'base_url: http://localhost:4173\nbudget:\n  max_llm_calls: 500\n  max_duration_s: 60\n',
    );
    const config = await loadConfig(dir);

    const resolved = resolveBudgetOptions(config, {});

    expect(resolved.maxCalls).toBe(500);
    expect(resolved.maxDurationMs).toBe(60_000);
  });

  it('lets the environment beat the file', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    await writeFile(
      path.join(dir, '.blastproof', 'config.yaml'),
      'base_url: http://localhost:4173\nbudget:\n  max_llm_calls: 500\n',
    );
    const config = await loadConfig(dir, { BLASTPROOF_MAX_LLM_CALLS: '20' });

    const resolved = resolveBudgetOptions(config, {});

    expect(resolved.maxCalls).toBe(20);
  });

  it('lets the flag beat both the environment and the file', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    await writeFile(
      path.join(dir, '.blastproof', 'config.yaml'),
      'base_url: http://localhost:4173\nbudget:\n  max_llm_calls: 500\n',
    );
    const config = await loadConfig(dir, { BLASTPROOF_MAX_LLM_CALLS: '20' });

    const resolved = resolveBudgetOptions(config, { maxLlmCalls: 3 });

    expect(resolved.maxCalls).toBe(3);
  });

  it('converts the seconds flag/config to milliseconds for the budget', () => {
    const config = { budget: undefined, llm: { provider: 'anthropic' } } as unknown as Parameters<
      typeof resolveBudgetOptions
    >[0];

    const resolved = resolveBudgetOptions(config, { maxDuration: 30 });

    expect(resolved.maxDurationMs).toBe(30_000);
  });
});

describe('runCommand --html', () => {
  it('writes nothing when the flag is absent', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    await runCommand({ cwd: dir, tags: [], query: 'no match' });

    await expect(readdir(path.join(dir, '.blastproof', 'reports'))).rejects.toThrow();
  });

  it('writes to the session directory by default', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    const code = await runCommand({ cwd: dir, tags: [], query: 'no match', html: true });

    expect(code).toBe(EXIT_OK);
    const sessions = await readdir(path.join(dir, '.blastproof', 'reports'));
    const html = await readFile(
      path.join(dir, '.blastproof', 'reports', sessions[0]!, 'report.html'),
      'utf8',
    );
    expect(html).toContain('blastproof report');
    expect(out()).toContain('HTML report:');
  });

  it('writes both reports when both flags are given', async () => {
    await writeProject({ 'broken.yaml': BROKEN_TEST });

    const code = await runCommand({
      cwd: dir,
      tags: [],
      junit: 'junit.xml',
      html: path.join('build', 'report.html'),
    });

    expect(code).toBe(EXIT_FAILED);
    await expect(readFile(path.join(dir, 'junit.xml'), 'utf8')).resolves.toContain('<testsuite');
    await expect(
      readFile(path.join(dir, 'build', 'report.html'), 'utf8'),
    ).resolves.toContain('<b>0</b>');
  });
});

describe('runCommand --fail-on-unmapped', () => {
  async function writeProjectWithIgnore(): Promise<void> {
    const config = [
      'base_url: http://localhost:4173',
      'llm:',
      '  provider: anthropic',
      '  api_key_env: BLASTPROOF_TEST_MISSING_KEY',
      'routes:',
      '  "src/cart/**": ["/cart"]',
      'ignore:',
      '  - "**/*.md"',
      '',
    ].join('\n');
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), config);
    await writeFile(path.join(dir, '.blastproof', 'tests', 'cart.yaml'), CART_TEST);
  }

  it('blocks an unclassified file and names both resolutions', async () => {
    await writeProjectWithIgnore();
    getChangedFilesMock.mockResolvedValue(['src/lib/money.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, failOnUnmapped: true });

    expect(code).toBe(EXIT_FAILED);
    expect(errOut()).toContain('src/lib/money.ts');
    expect(errOut()).toContain('routes:');
    expect(errOut()).toContain('ignore:');
  });

  it('does not block on ignored files', async () => {
    await writeProjectWithIgnore();
    getChangedFilesMock.mockResolvedValue(['README.md', 'docs/guide.md']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, failOnUnmapped: true });

    expect(code).toBe(EXIT_OK);
  });

  it('is additive: blocks even when the score gate passes', async () => {
    await writeProjectWithIgnore();
    getChangedFilesMock.mockResolvedValue(['src/lib/money.ts']);

    // Nothing executed, so the score is 100 and min-score 80 is satisfied.
    const code = await runCommand({
      cwd: dir,
      tags: [],
      impacted: true,
      minScore: 80,
      failOnUnmapped: true,
    });

    expect(code).toBe(EXIT_FAILED);
  });

  it('leaves the exit code untouched without the flag', async () => {
    await writeProjectWithIgnore();
    getChangedFilesMock.mockResolvedValue(['src/lib/money.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true });

    expect(code).toBe(EXIT_OK);
    expect(out()).toContain('1 unclassified, matched by no routes: or ignore: glob:');
  });
});

describe('runCommand impact report layout (design one-word-per-gap)', () => {
  const impactBlock = (): string => {
    // From the header to the closing rule, so a line printed after the report
    // cannot satisfy an assertion about it.
    const text = out();
    const start = text.indexOf('--- Impact');
    return text.slice(start, text.indexOf(`\n${'-'.repeat(63)}`, start));
  };

  it('opens with what is not covered, then files, routes and tests, each route once', async () => {
    await writeProject({ 'login.yaml': LOGIN_TEST, 'legacy.yaml': UNROUTED_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts', 'src/auth/form.ts', 'src/mystery.ts']);

    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, base: 'develop' });

    const lines = impactBlock().split('\n');
    expect(lines[0]).toBe(`--- Impact against develop ${'-'.repeat(64 - 27)}`);
    expect(lines[1]).toBe(
      'Not covered: 1 unclassified file · 1 route no selected test covers · 1 test with no routes:',
    );
    expect(impactBlock()).toContain(
      [
        'Changed files: 3',
        '  2 reach a route',
        '  1 unclassified, matched by no routes: or ignore: glob:',
        '      src/mystery.ts',
        'Routes the diff reaches: 2',
        '  /cart  (no selected test covers it)',
        '  /login',
        'Tests: 1 selected',
        '  1 declares no routes:, so --impacted cannot select it:',
        `      Legacy test (${path.join('.blastproof', 'tests', 'legacy.yaml')})`,
      ].join('\n'),
    );
    expect(impactBlock().match(/\/cart/g)).toHaveLength(1);
  });

  it('says nothing is uncovered when every file, route and test is accounted for', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(impactBlock()).toContain('Not covered: nothing');
    expect(impactBlock()).not.toMatch(/unclassified|no selected test|declares no routes/);
  });

  it('counts a route as uncovered when the filters left out the test that covers it', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    await runCommand({ cwd: dir, tags: ['checkout'], impacted: true, dryRun: true });

    expect(impactBlock()).toContain('  /cart  (no selected test covers it)');
    expect(impactBlock()).toContain('Tests: 0 selected');
  });

  it('names the first three ignored files and counts the rest', async () => {
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(
      path.join(dir, '.blastproof', 'config.yaml'),
      [
        'base_url: http://localhost:4173',
        'llm:',
        '  provider: anthropic',
        '  api_key_env: BLASTPROOF_TEST_MISSING_KEY',
        'routes:',
        '  "src/cart/**": ["/cart"]',
        'ignore:',
        '  - "**/*.md"',
        '',
      ].join('\n'),
    );
    getChangedFilesMock.mockResolvedValue(['a.md', 'b.md', 'c.md', 'd.md', 'e.md']);

    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(impactBlock()).toContain('  5 ignored by an ignore: glob: a.md, b.md, c.md and 2 more');
    expect(impactBlock()).not.toContain('reach a route');
  });
});

describe('runCommand route drift warning', () => {
  // Declares "/cart/" with a trailing slash, which config's writeProject maps to
  // "/cart" — so this route contributes nothing to --impacted selection (exact equality).
  const DRIFT_TEST = `summary: Cart trailing slash
routes: ["/cart/"]
steps:
  - apply a discount
`;

  it('warns on stderr in --impacted --dry-run and stays non-fatal', async () => {
    await writeProject({ 'drift.yaml': DRIFT_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).toContain('Route drift');
    expect(errOut()).toContain('/cart/');
    expect(errOut()).toContain('Cart trailing slash');
    expect(errOut()).toContain('declared by no routes: mapping');
    expect(errOut()).toContain('contribute nothing to --impacted selection');
    expect(errOut().match(/Route drift/g)?.length).toBe(1);
  });

  it('warns on stderr in --dry-run without --impacted (drift is diff-independent)', async () => {
    await writeProject({ 'drift.yaml': DRIFT_TEST });

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(getChangedFilesMock).not.toHaveBeenCalled();
    expect(errOut()).toContain('Route drift');
    expect(errOut()).toContain('/cart/');
    expect(errOut()).toContain('declared by no routes: mapping');
  });

  it('does not warn when test routes match config exactly', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).not.toContain('Route drift');
  });

  it('does not warn when config has no routes: mappings (D4)', async () => {
    // A suite using routes as metadata with no mappings is not flagged.
    const config = [
      'base_url: http://localhost:4173',
      'llm:',
      '  provider: anthropic',
      '  api_key_env: BLASTPROOF_TEST_MISSING_KEY',
      '',
    ].join('\n');
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), config);
    await writeFile(
      path.join(dir, '.blastproof', 'tests', 'cart.yaml'),
      'summary: Cart\nroutes: ["/cart"]\nsteps:\n  - do a thing\n',
    );

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).not.toContain('Route drift');
  });

  it('includes the drift warning in the --impacted report', async () => {
    await writeProject({ 'drift.yaml': DRIFT_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).toContain('Route drift');
    expect(errOut()).toContain('Cart trailing slash');
    expect(errOut()).toContain('/cart/');
  });

  it('warns on stderr in a plain run (drift is reported on every path)', async () => {
    await writeProject({ 'drift.yaml': DRIFT_TEST });
    // A tag no test declares forces an empty selection, so the run short-circuits
    // before any browser launch or LLM key check — drift prints regardless, and
    // the exit code stays 0.
    const code = await runCommand({ cwd: dir, tags: ['no-such-tag'] });

    expect(code).toBe(EXIT_OK);
    expect(getChangedFilesMock).not.toHaveBeenCalled();
    expect(errOut()).toContain('Route drift');
    expect(errOut()).toContain('/cart/');
    expect(errOut()).toContain('Cart trailing slash');
    expect(errOut()).toContain('declared by no routes: mapping');
    expect(errOut().match(/Route drift/g)?.length).toBe(1);
  });
});

describe('runCommand authoring warning', () => {
  const BARE_VALUE_TEST = `summary: Add a note
routes: ["/cart"]
steps:
  - navigate to /notes
  - fill the note field
`;

  const CLEAN_VALUE_TEST = `summary: Add a note
routes: ["/cart"]
steps:
  - fill the note field with Check the invoice
`;

  // A tag no test declares empties the selection, so the run short-circuits before
  // any browser launch or key check while still taking the real execution path.
  const emptySelection = { tags: ['no-such-tag'] };

  it('warns on stderr in a plain run', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    const code = await runCommand({ cwd: dir, ...emptySelection });

    expect(code).toBe(EXIT_OK);
    expect(getChangedFilesMock).not.toHaveBeenCalled();
    expect(errOut()).toContain('a step enters a value but names none');
    expect(errOut()).toContain('Add a note');
    expect(errOut()).toContain('step 2');
    expect(errOut()).toContain('fill the note field with <value>');
    expect(errOut()).toContain('forbidden from inventing values');
    // …and says the runner acts on it, which is what makes the warning worth
    // reading rather than a restatement of an unenforced preference (#57).
    expect(errOut()).toContain('refused');
  });

  it('warns in --dry-run', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).toContain('a step enters a value but names none');
  });

  it('warns in --impacted --dry-run, exactly once', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut().match(/a step enters a value but names none/g)?.length).toBe(1);
  });

  it('keeps stdout clean and the exit code unchanged', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(out()).not.toContain('enters a value');
  });

  it('prints nothing for a suite whose steps name their values', async () => {
    await writeProject({ 'notes.yaml': CLEAN_VALUE_TEST });

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).not.toContain('enters a value');
  });

  it('states the English-only limit alongside the warning', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(errOut()).toContain('in English only');
  });

  it('--fail-on-authoring exits 1 with no browser launched and no key required', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    const code = await runCommand({ cwd: dir, tags: [], failOnAuthoring: true });

    expect(code).toBe(EXIT_FAILED);
    expect(launchMock).not.toHaveBeenCalled();
    expect(errOut()).toContain('error: --fail-on-authoring');
    // Still shows the finding, not only the refusal.
    expect(errOut()).toContain('fill the note field with <value>');
  });

  it('--fail-on-authoring needs no --impacted, unlike --fail-on-unmapped', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    const code = await runCommand({ cwd: dir, tags: [], failOnAuthoring: true });

    expect(code).toBe(EXIT_FAILED);
    expect(errOut()).not.toContain('requires --impacted');
  });

  it('--fail-on-authoring lets a clean suite through', async () => {
    await writeProject({ 'notes.yaml': CLEAN_VALUE_TEST });

    const code = await runCommand({ cwd: dir, ...emptySelection, failOnAuthoring: true });

    expect(code).toBe(EXIT_OK);
  });

  it('stays a warning without the flag', async () => {
    await writeProject({ 'notes.yaml': BARE_VALUE_TEST });

    const code = await runCommand({ cwd: dir, ...emptySelection });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).not.toContain('error: --fail-on-authoring');
  });
});

describe('runCommand: the reports carry the warnings (#103)', () => {
  const DRIFTED = `summary: Cart trailing slash
routes: ["/cart/"]
steps:
  - fill the note field
`;

  it('writes the terminal\'s drift and authoring text into both reports', async () => {
    await writeProject({ 'drift.yaml': DRIFTED });

    const code = await runCommand({ cwd: dir, tags: [], query: 'no match', junit: 'junit.xml', html: 'report.html' });

    expect(code).toBe(EXIT_OK);
    const xml = await readFile(path.join(dir, 'junit.xml'), 'utf8');
    expect(xml).toContain('<property name="warnings" value="2"/>');
    const body = xml.match(/<system-err>([\s\S]*)<\/system-err>/)![1]!;
    const unescaped = body.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    // The same text the terminal printed: the blank line before Authoring is the
    // separator between the two warnings.
    expect(unescaped).toBe(errOut());
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    expect(html).toContain('<h2>Warnings (2)</h2>');
    expect(html).toContain('Route drift');
    expect(html).toContain('fill the note field with &lt;value&gt;');
  });

  it('carries the uncommitted-work warning of an --impacted run', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    await runCommand({ cwd: dir, tags: [], impacted: true, junit: 'junit.xml', html: 'report.html' });

    expect(await readFile(path.join(dir, 'junit.xml'), 'utf8')).toContain('src/cart/discount.ts -&gt; /cart');
    expect(await readFile(path.join(dir, 'report.html'), 'utf8')).toContain('src/cart/discount.ts -&gt; /cart');
  });

  it('writes no warning into a clean run\'s reports', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });

    await runCommand({ cwd: dir, tags: [], query: 'no match', junit: 'junit.xml', html: 'report.html' });

    expect(errOut()).toBe('');
    const xml = await readFile(path.join(dir, 'junit.xml'), 'utf8');
    expect(xml).toContain('<property name="warnings" value="0"/>');
    expect(xml).not.toContain('<system-err>');
    expect(await readFile(path.join(dir, 'report.html'), 'utf8')).not.toContain('class="warnings"');
  });
});

describe('runCommand uncommitted-work warning', () => {
  it("names the file and the routes it would have affected, and selects nothing extra", async () => {
    // #99: --impacted selects from <base>...HEAD, so an edit that has not been
    // committed is invisible to it — and nothing said so.
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).toContain("are not in the diff against 'main'");
    expect(errOut()).toContain('src/cart/discount.ts -> /cart');
    expect(errOut()).toContain('Commit or stash them');
    // The selection is untouched: reporting is the whole change.
    expect(out()).toContain('0 test(s) selected');
  });

  it('names a file no glob classified, which is the loudest case', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['mystery.ts']);

    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(errOut()).toContain('mystery.ts  (matched by no routes: or ignore: glob)');
  });

  it('blocks --fail-on-unmapped on an unclassified uncommitted file, naming it and every remedy', async () => {
    // #104: the gate was green on exactly the file it exists to catch.
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['QA-TRASH.txt']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, failOnUnmapped: true });

    expect(code).toBe(EXIT_FAILED);
    expect(errOut()).toContain('error: 1 changed file(s) match no routes: or ignore: glob');
    expect(errOut()).toContain('  QA-TRASH.txt  (uncommitted)');
    expect(errOut()).toContain('Map them in routes:');
    expect(errOut()).toContain('stashed or added to .gitignore');
    // Selection is untouched: the diff alone still decides what runs.
    expect(out()).toContain('0 test(s) selected');
  });

  it('blocks a full run the same way, after the tests', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['QA-TRASH.txt']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, failOnUnmapped: true });

    expect(code).toBe(EXIT_FAILED);
    expect(errOut()).toContain('QA-TRASH.txt  (uncommitted)');
  });

  it('counts the diff and the working tree together, the diff first', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/lib/money.ts']);
    getUncommittedFilesMock.mockResolvedValue(['QA-TRASH.txt']);

    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, failOnUnmapped: true });

    expect(errOut()).toContain('error: 2 changed file(s)');
    expect(errOut()).toContain('  src/lib/money.ts\n  QA-TRASH.txt  (uncommitted)');
  });

  it('does not block on an uncommitted file a routes: or ignore: glob classifies, or one in the diff', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    await writeFile(
      path.join(dir, '.blastproof', 'config.yaml'),
      (await readFile(path.join(dir, '.blastproof', 'config.yaml'), 'utf8')) + 'ignore:\n  - "**/*.md"\n',
    );
    // money.ts is unclassified, but it is in the diff, which already counts it once.
    getChangedFilesMock.mockResolvedValue(['src/lib/money.ts']);
    getUncommittedFilesMock.mockResolvedValue(['src/cart/discount.ts', 'NOTES.md', 'src/lib/money.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, failOnUnmapped: true });

    expect(code).toBe(EXIT_FAILED);
    expect(errOut()).toContain('error: 1 changed file(s)');
    expect(errOut()).not.toContain('(uncommitted)');
    expect(errOut()).not.toContain('stashed');
  });

  it('passes when the uncommitted files are all classified', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, failOnUnmapped: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).not.toContain('error:');
  });

  it('leaves the exit code alone without the flag', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue(['QA-TRASH.txt']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(code).toBe(EXIT_OK);
    expect(errOut()).toContain('QA-TRASH.txt  (matched by no routes: or ignore: glob)');
    expect(errOut()).not.toContain('error:');
  });

  it('blocks the gate, and only the gate, when the working tree cannot be read', async () => {
    // Design D3: a list that could not be read cannot back "nothing is unclassified".
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue([]);
    getUncommittedFilesMock.mockResolvedValue({ unreadable: 'fatal: index file corrupt' });

    const gated = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, failOnUnmapped: true });
    expect(gated).toBe(EXIT_FAILED);
    expect(errOut()).toContain('error: --fail-on-unmapped could not read the working tree: fatal: index file corrupt');

    errors.length = 0;
    const plain = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });
    expect(plain).toBe(EXIT_OK);
    expect(errOut()).toBe('');
  });

  it('is inert on a clean tree: the diff alone decides, with the same output (design D5)', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    const code = await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true, failOnUnmapped: true });
    expect(code).toBe(EXIT_OK);
    expect(errOut()).toBe('');
    const gated = out();

    logs.length = 0;
    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });
    expect(gated).toBe(out());
  });

  it('says nothing on a clean tree', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getChangedFilesMock.mockResolvedValue(['src/cart/discount.ts']);
    getUncommittedFilesMock.mockResolvedValue([]);

    await runCommand({ cwd: dir, tags: [], impacted: true, dryRun: true });

    expect(errOut()).not.toContain('working tree');
  });

  it('is not reached without --impacted, where there is no diff to have missed', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    getUncommittedFilesMock.mockResolvedValue(['src/cart/discount.ts']);

    await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(getUncommittedFilesMock).not.toHaveBeenCalled();
    expect(errOut()).not.toContain('working tree');
  });
});

describe('runCommand with a first judge (spec first-judge)', () => {
  it('counts both judges in the dry-run ceiling (spec run-budget)', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    vi.stubEnv('BLASTPROOF_FIRST_JUDGE_MODEL', 'liquid/d1-ultra');

    const code = await runCommand({ cwd: dir, tags: [], dryRun: true });

    expect(code).toBe(EXIT_OK);
    // One step: 15 + 3 + 3 * min(15, 3) = 27, against 21 without it.
    expect(out()).toContain('Worst case: up to 27 model call(s)');
  });

  it('exits 2 naming its key variable before any browser launch when the key is unset', async () => {
    await writeProject({ 'cart.yaml': CART_TEST });
    vi.stubEnv('BLASTPROOF_TEST_MISSING_KEY', 'sk-llm');
    vi.stubEnv('BLASTPROOF_FIRST_JUDGE_MODEL', 'liquid/d1-ultra');
    vi.stubEnv('OPENROUTER_API_KEY', '');

    const code = await runCommand({ cwd: dir, tags: [] });

    expect(code).toBe(EXIT_USAGE);
    expect(errOut()).toContain('OPENROUTER_API_KEY');
    expect(errOut()).toContain('first judge "liquid/d1-ultra"');
    expect(launchMock).not.toHaveBeenCalled();
  });
});
