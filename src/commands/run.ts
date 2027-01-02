import path from 'node:path';
import {
  allRecipes,
  authenticate,
  AuthError,
  contextOptions,
  recipeOf,
  roleOf,
  rolesNeeded,
  seedContext,
  staleSessionLine,
  unknownRole,
  type AuthSession,
  type BrowserLike,
  type Role,
} from '../auth.js';
import { ConfigError, loadConfig, type BlastproofConfig } from '../config.js';
import { DiffError, getChangedFiles, getUncommittedFiles, uncommittedPaths } from '../diff.js';
import { describeImporters, importsFor, mapImpact, type ImpactResult, type ImportedFile } from '../impact.js';
import { createBrain } from '../llm/brain.js';
import { createModel, LlmHeaderError, MissingApiKeyError, timeoutSeconds } from '../llm/provider.js';
import {
  createFirstJudgeClient,
  FirstJudgeLog,
  firstJudgeLogPath,
  type DecideFn,
  type FirstJudge,
} from '../llm/decision.js';
import { printPreflightFailures, runPreflight } from '../preflight.js';
import { renderHtml, writeHtml } from '../report/html.js';
import { loadReplay, replayFile, replaySummary, saveReplay, stepsToSave } from '../runner/replay.js';
import { renderJUnit, writeJUnit, type SkippedCase } from '../report/junit.js';
import { jsonTarget, newRecord, refuse, reported, type RunRecord } from '../report/json.js';
import { printUncommitted, unclassifiedUncommitted } from '../report/uncommitted.js';
import { recoveredLines } from '../report/recovered.js';
import {
  isMixed,
  repeatedCounts,
  repeatedLabel,
  repeatedTests,
  runTag,
  STATE_NOTE,
  type RepeatedTest,
} from '../report/repeated.js';
import { emitWarning, hiddenDialogWarning, hiddenFrameWarning, type RunWarning } from '../report/warnings.js';
import { computeScore, formatIncompleteLine, scoreOf, formatScoreLine, formatSpendLine } from '../report/score.js';
import type { PageLike } from '../runner/actions.js';
import {
  RunStoppedError,
  estimateMaxModelCalls,
  RunBudget,
  type BudgetSpend,
  type RunBudgetOptions,
} from '../runner/budget.js';
import {
  detectMissingValues,
  suggestValueClause,
  type AuthoringResult,
} from '../runner/authoring.js';
import { MissingEnvError, SecretsMask, substituteEnv } from '../runner/env.js';
import { runWithConcurrency } from '../runner/pool.js';
import { describeAction } from '../runner/recovery.js';
import {
  DEFAULT_MAX_ITERATIONS_PER_STEP,
  executeTest,
  type ExecutorEvent,
  type TestResult,
} from '../runner/executor.js';
import {
  detectRouteDrift,
  matchesFilters,
  selectImpactedTests,
  type ImpactedSelection,
  type RouteDriftResult,
  type TestFilters,
} from '../runner/selection.js';
import {
  discoverTestFiles,
  parseTestFile,
  TESTS_RELATIVE_DIR,
  TestFileError,
  type TestFile,
} from '../runner/testfile.js';

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;

/**
 * The budget flags shared by every command that can make a model call. Spec
 * run-budget counts "agent action, assert judgment, or test planning" against one
 * budget, so the flags that configure it cannot belong to `run` alone — `plan` and
 * `test` (which composes both) accept the same three.
 */
export interface BudgetFlags {
  /** Overrides config `concurrency` for this invocation (`--concurrency`). */
  concurrency?: number;
  /** Overrides config `budget.max_llm_calls` for this invocation (`--max-llm-calls`). */
  maxLlmCalls?: number;
  /** Overrides config `budget.max_tokens` for this invocation (`--max-tokens`). */
  maxTokens?: number;
  /** Overrides config `budget.max_duration_s`, in seconds, for this invocation (`--max-duration`). */
  maxDuration?: number;
  /** Overrides config `replay` for this invocation (`--replay`, `--no-replay`). */
  replay?: boolean;
}

export interface RunOptions extends TestFilters, BudgetFlags {
  cwd: string;
  /** Run only tests impacted by the diff vs `base` (uses routes: mappings). */
  impacted?: boolean;
  /** Base git ref for --impacted (default "main"). */
  base?: string;
  /** Overrides config base_url for this run only; the config file is never mutated. */
  url?: string;
  /** Runs in this named environment of the config (`--environment`). */
  environment?: string;
  /**
   * Run each selected test this many times on the same code, and say how each
   * did over all of them (design run-a-test-n-times). 1 is an ordinary run.
   */
  repeat?: number;
  /** Print the selection plan and exit without launching a browser or calling the LLM. */
  dryRun?: boolean;
  /**
   * Minimum weighted score (0–100). When set it replaces the all-must-pass rule:
   * the run succeeds when the score reaches it, tolerating lower-priority failures
   * within the margin (design D4).
   */
  minScore?: number;
  /** Write a JUnit report: `true` for the session-directory default, or an explicit path. */
  junit?: string | boolean;
  /** Write an HTML report: `true` for the session-directory default, or an explicit path. */
  html?: string | boolean;
  /** Write the run as JSON: `true` for the fixed default, or an explicit path. */
  json?: string | boolean;
  /**
   * Fail the run when the diff, or the working tree beside it, contains a file
   * matching neither a `routes:` glob nor an `ignore:` glob
   * (fail-on-unmapped-sees-the-working-tree). Additive to `--min-score`: a run can verify what it
   * selected and still be blocked by a change nobody has classified (design D4).
   */
  failOnUnmapped?: boolean;
  /**
   * Fail the run when a step enters a value but names none. Off by default: the
   * detection is a judgment about English, not a proof, and a false positive would
   * block a test that works (design steps-name-their-value D1). Needs no companion
   * flag — authoring is independent of the diff.
   */
  failOnAuthoring?: boolean;
  /**
   * A budget already constructed by a composing caller (`test`), so both of its
   * phases draw against one allowance instead of each resolving and starting its
   * own (a budget that resets between phases is two allowances, not one bound).
   * When absent, resolved here from `flag > env > file` as usual.
   */
  budget?: RunBudget;
}

/**
 * Resolves the run's budget: flag beats config (spec cli-run-command). Env already
 * beat the file by the time `config.budget` reaches here, since `loadConfig` merges
 * `BLASTPROOF_MAX_*` before validating (design run-budget, precedence flag > env >
 * file). Absent everywhere, every limit is undefined and `RunBudget` never binds.
 */
export function resolveBudgetOptions(config: BlastproofConfig, options: BudgetFlags): RunBudgetOptions {
  const maxDurationSeconds = options.maxDuration ?? config.budget?.max_duration_s;
  return {
    maxCalls: options.maxLlmCalls ?? config.budget?.max_llm_calls,
    maxTokens: options.maxTokens ?? config.budget?.max_tokens,
    maxDurationMs: maxDurationSeconds === undefined ? undefined : maxDurationSeconds * 1000,
    callTimeoutMs: timeoutSeconds(config.llm) * 1000,
  };
}

function sessionId(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * Returns a copy of `config` with `base_url` overridden by the --url flag
 * (CLI flag > config file, design D6). Throws ConfigError on an invalid URL.
 */
export function applyUrlOverride(
  config: BlastproofConfig,
  url: string | undefined,
): BlastproofConfig {
  if (url === undefined) return config;
  try {
    new URL(url);
  } catch {
    throw new ConfigError(
      `Invalid --url '${url}': expected an absolute URL like http://localhost:4173.`,
    );
  }
  return { ...config, base_url: url };
}

/** What the run is pointed at, for its first line: a run in the wrong environment must be visible there. */
export function describeRunTarget(config: BlastproofConfig): string {
  const where = config.environment !== undefined ? `environment=${config.environment}, ` : '';
  return `${where}base_url=${config.base_url}`;
}

/**
 * Registers every credential the config's `auth` names, each role's included,
 * selected or not: a page one role is on can show another's (design
 * sign-in-as-a-named-role, D3). A variable that is not set stops the run only
 * for a role in `needed`: whoever has no admin password can still run the
 * member's tests.
 */
export function registerAuth(mask: SecretsMask, config: BlastproofConfig, needed: readonly Role[]): void {
  const mustSignIn = new Set(needed.map((role) => recipeOf(config.auth, role)));
  for (const { role, recipe } of allRecipes(config.auth)) {
    const texts = [
      ...(recipe.steps ?? []),
      ...Object.values(recipe.headers ?? {}),
      ...(recipe.cookies ?? []).map((cookie) => cookie.value),
      ...(recipe.verify !== undefined ? [recipe.verify] : []),
    ];
    try {
      for (const text of texts) mustSignIn.has(recipe) ? mask.registerFrom(text) : mask.registerSetFrom(text);
    } catch (error) {
      if (!(error instanceof MissingEnvError) || role === undefined) throw error;
      throw new MissingEnvError(error.variable, `role "${role}": `);
    }
  }
}

/**
 * Seeds one mask for the whole run (design D1): the auth credential plus every
 * placeholder any test references. A secret is dangerous for as long as it lives
 * in the session, not for the duration of the test that happened to declare it.
 */
function buildRunMask(config: BlastproofConfig, tests: TestFile[], needed: readonly Role[]): SecretsMask {
  const mask = new SecretsMask();
  registerAuth(mask, config, needed);
  for (const test of tests) {
    for (const step of [...(test.setup ?? []), ...test.steps]) mask.registerFrom(step);
  }
  return mask;
}

/**
 * Registers every referenced secret for masking, and leaves the steps untouched:
 * placeholders must survive into the prompt so the value never reaches the model
 * (design D2). `registerFrom` still throws on an unset variable, so the fail-fast
 * before any browser opens is unchanged — only the moment of expansion moved.
 */
function resolveSecretsAndSteps(test: TestFile): { test: TestFile } {
  for (const step of [...(test.setup ?? []), ...test.steps]) {
    // Validation only: an unset variable must still fail before a browser opens.
    new SecretsMask().registerFrom(step);
  }
  return { test };
}

/** One execution of a test: its only one, or one of `--repeat`'s (design run-a-test-n-times, D1). */
interface PlannedRun {
  test: TestFile;
  run?: { number: number; of: number };
}

/**
 * Records tests the run stopped before they executed — its budget or deadline,
 * or a provider refusing to answer (design D3, spec run-budget): a distinct
 * `not-run` status, never `failed` — neither says anything about the application
 * under test.
 */
function notRunResults(tests: PlannedRun[], reason: string): TestResult[] {
  return tests.map(({ test, run }) => ({
    ...(run ? { run } : {}),
    file: test.path,
    summary: test.summary,
    priority: test.priority,
    tags: test.tags,
    status: 'not-run',
    steps: [],
    reason,
    durationMs: 0,
  }));
}

/**
 * Where a test's console lines go (design tests-in-parallel, D2). Serial runs
 * hand in one that writes straight through, so output streams exactly as it
 * always has; a concurrent run hands in one that collects, and the block is
 * printed whole when the test finishes. Decided once, where the run's
 * concurrency is known — never by the printer checking a global.
 */
export type LineSink = (line: string) => void;

function printEvent(event: ExecutorEvent, write: LineSink = console.log): void {
  switch (event.type) {
    case 'step-start':
      write(`  ${event.setup ? '(setup) ' : ''}step ${event.index + 1}/${event.total}: ${event.step}`);
      break;
    case 'action': {
      const { action, result } = event;
      write(`    -> ${describeAction(action)} :: ${result}`);
      break;
    }
    case 'step-end':
      if (event.status === 'failed') {
        write(`    X step failed: ${event.reason ?? 'unknown reason'}`);
      }
      break;
    case 'replay-ended':
      write(`    ~ replay ended: ${event.reason}; the model takes over`);
      break;
  }
}

function statusLabel(status: TestResult['status']): string {
  if (status === 'passed') return 'PASS';
  if (status === 'failed') return 'FAIL';
  return 'NOT RUN';
}

/** The summary of a run under `--repeat`: one row a test, then what its failed runs said. */
function printRepeatedRows(repeated: RepeatedTest[], once: TestResult[]): void {
  // Two tests can share a summary, and this row is all the summary says of one that passed.
  const named = ({ summary, file }: { summary: string; file: string }): string =>
    repeated.filter((test) => test.summary === summary).length > 1 ? `${summary} (${file})` : summary;
  const rows = [
    ...once.map((r) => ({ label: statusLabel(r.status), counts: '', priority: r.priority, summary: r.summary, ms: r.durationMs })),
    ...repeated.map((t) => ({ label: repeatedLabel(t), counts: repeatedCounts(t), priority: t.priority, summary: named(t), ms: t.meanMs })),
  ];
  const width = (key: 'label' | 'counts' | 'summary') => Math.max(...rows.map((row) => row[key].length));
  for (const row of rows) {
    console.log(
      `${row.label.padEnd(width('label'))}  ${row.counts.padEnd(width('counts'))}  ${row.priority}  ` +
        `${row.summary.padEnd(width('summary'))}${row.label === 'NOT RUN' ? '' : `  ${(row.ms / 1000).toFixed(1)}s${row.counts === '' ? '' : ' on average'}`}`,
    );
  }
}

export function printSummary(results: TestResult[]): void {
  const repeated = repeatedTests(results);
  const named = (r: TestResult): string => `${r.summary}${r.run ? `, ${runTag(r)}` : ''} (${r.file})`;
  const passed = results.filter((r) => r.status === 'passed');
  const failed = results.filter((r) => r.status === 'failed');
  const notRun = results.filter((r) => r.status === 'not-run');

  console.log('\n--- Summary ---------------------------------------------------');
  const rows = results.map((r) => ({
    status: statusLabel(r.status),
    priority: r.priority,
    summary: r.summary,
    duration: `${(r.durationMs / 1000).toFixed(1)}s`,
  }));
  const width = (key: keyof (typeof rows)[number]) =>
    Math.max(key.length, ...rows.map((r) => String(r[key]).length));
  const [ws, wp, wsum, wd] = [width('status'), width('priority'), width('summary'), width('duration')];
  if (repeated.length > 0) printRepeatedRows(repeated, results.filter((r) => !r.run));
  else for (const row of rows) {
    console.log(
      `${row.status.padEnd(ws)}  ${row.priority.padEnd(wp)}  ${row.summary.padEnd(wsum)}  ${row.duration.padStart(wd)}`,
    );
  }
  console.log('---------------------------------------------------------------');
  // The "not run" clause only appears when something actually stopped the run,
  // so an ordinary run's line is unchanged (design: inert by default).
  console.log(
    notRun.length > 0
      ? `${passed.length} passed, ${failed.length} failed, ${notRun.length} not run, ${results.length} total`
      : `${passed.length} passed, ${failed.length} failed, ${results.length} total`,
  );

  if (repeated.length > 0) {
    const mixed = repeated.filter(isMixed).length;
    console.log(`Counted by run. ${repeated.length} test(s) repeated, ${mixed} passed in some runs and failed in others`);
    if (mixed > 0) console.log(STATE_NOTE);
  }

  for (const r of failed) {
    console.log(`\nX ${named(r)}`);
    if (r.failedStep) console.log(`  failing step: ${r.failedStep}`);
    if (r.reason) console.log(`  reason: ${r.reason}`);
    if (r.browserReported) {
      console.log('  the browser reported:');
      for (const line of r.browserReported) console.log(`    ${line}`);
    }
    if (r.screenshot) console.log(`  screenshot: ${r.screenshot}`);
  }

  // Passed, but not as written the first time (design
  // show-a-step-that-recovered, D3). After the failures, and out of the counts.
  for (const r of passed) {
    const lines = recoveredLines(r);
    if (lines.length === 0) continue;
    console.log(`\n~ ${named(r)}`);
    for (const line of lines) console.log(`  ${line}`);
  }

  if (notRun.length > 0) {
    // The stop's own reason, never a cause assumed: a provider refusal stops the
    // run by the same path as the budget (design stop-the-run-when-the-provider-refuses, D3).
    console.log(`\n${notRun.length} ${repeated.length > 0 ? 'run' : 'test'}(s) not run (run stopped: ${notRun[0]!.reason})${repeated.length > 0 ? '' : ':'}`);
    // Repeated, the rows above already count them, and there can be thousands.
    for (const r of notRun) if (!r.run) console.log(`  - ${named(r)}`);
  }
}

/** The device a test runs as, for its header line, or nothing on the desktop default (design D5). */
function deviceTag(test: TestFile, config: BlastproofConfig): string {
  const device = test.device ?? config.browser.device;
  return device ? ` [${device}]` : '';
}

/** The role a test runs as, for its header line, or nothing for the default session. */
function roleTag(test: TestFile): string {
  return typeof test.auth === 'string' ? ` as ${test.auth}` : '';
}

async function runOne(
  browser: import('playwright').Browser,
  test: TestFile,
  config: BlastproofConfig,
  sessionDir: string,
  sessions: ReadonlyMap<Role, AuthSession>,
  runMask: SecretsMask,
  budget: RunBudget,
  write: LineSink,
  onHiddenFrame: (origin: string) => void,
  onHiddenDialog: (origin: string | undefined) => void,
  firstJudge?: FirstJudge,
  /** The project directory when replay is on (design replay-the-actions-of-a-passing-step). */
  replayCwd?: string,
): Promise<TestResult> {
  const brain = createBrain(createModel(config.llm).model, undefined, budget, firstJudge);

  let resolved: TestFile;
  const mask = runMask;
  try {
    ({ test: resolved } = resolveSecretsAndSteps(test));
  } catch (error) {
    if (error instanceof MissingEnvError) {
      // Spec: missing env var fails the test before any page is opened.
      return {
        file: test.path,
        summary: test.summary,
        priority: test.priority,
        tags: test.tags,
        status: 'failed',
        steps: [],
        reason: error.message,
        durationMs: 0,
      };
    }
    throw error;
  }

  // Fresh context per test: no cookies, storage or history leakage (m1 design D6).
  // With auth configured the context merely starts from the shared session instead
  // of empty, so isolation is preserved (auth design D3); `auth: false` opts out.
  // A test's own device wins over the run's (design a-test-names-its-device, D3).
  const device = test.device ?? config.browser.device;
  // Read before the test and written after it, one file per test, so tests
  // running at once never share a file (design D6).
  const saved = replayCwd === undefined ? undefined : await loadReplay(replayFile(replayCwd, test.path), device);
  const role = roleOf(test);
  const session = role === false ? undefined : sessions.get(role);
  const context = await browser.newContext(contextOptions(session, device));
  try {
    await seedContext(context, session);
    const page = await context.newPage();
    page.setDefaultTimeout(config.browser.timeout_ms);
    const result = await executeTest(page as unknown as PageLike, resolved, {
      brain,
      sessionDir,
      baseUrl: config.base_url,
      allowedOrigins: config.allowed_origins,
      resolveValue: (value) => substituteEnv(value),
      maxRetries: config.max_retries_per_step,
      timeoutMs: config.browser.timeout_ms,
      maxSnapshotLines: config.browser.max_snapshot_lines,
      mask: (text) => mask.mask(text),
      onEvent: (event) => printEvent(event, write),
      onHiddenFrame,
      onHiddenDialog,
      ...(saved ? { replay: { saved } } : {}),
    });
    // A stopped run never gets here, so it writes nothing. A file that cannot
    // be written costs the next run its replay and nothing else.
    if (replayCwd !== undefined && saved && result.replay) {
      const steps = stepsToSave(result.status === 'passed', saved, result.replay);
      if (steps) await saveReplay(replayFile(replayCwd, test.path), device, steps).catch(() => {});
    }
    return { ...result, ...(device ? { device } : {}), ...(role ? { role } : {}) };
  } finally {
    await context.close();
  }
}

/** `1 unclassified file`, `2 unclassified files`. */
function count(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** How many ignored files the report names before saying how many more (design one-word-per-gap, D3). */
const IGNORED_NAMED = 3;

/** One line for each way a file's importers lead to a route. */
function printImporters(through: ImportedFile['through']): void {
  for (const { path: chain, routes } of through) console.log(`        ${describeImporters(chain)}: ${routes.join(', ')}`);
}

/**
 * Prints the --impacted report (design one-word-per-gap). One line first says
 * what is not covered, then each subject once, in the order the pipeline works
 * — changed files, the routes they reach, the tests — with its gap marked where
 * it is listed. Before, seven near-synonyms sat as peers in one flat list, and
 * the line meaning "nobody knows whether this change is covered" read like the
 * lines around it (#39). Two words stay because the config uses them:
 * `unclassified` and `ignored`.
 */
function printImpactReport(
  impact: ImpactResult,
  selection: ImpactedSelection,
  changedCount: number,
  base: string,
  cwd: string,
): void {
  const uncovered = new Set(selection.uncoveredRoutes);
  const unrouted = selection.unroutedSkipped;
  const gaps = [
    impact.unmappedFiles.length > 0 && count(impact.unmappedFiles.length, 'unclassified file', 'unclassified files'),
    uncovered.size > 0 && count(uncovered.size, 'route no selected test covers', 'routes no selected test covers'),
    unrouted.length > 0 && count(unrouted.length, 'test with no routes:', 'tests with no routes:'),
  ].filter((gap): gap is string => gap !== false);

  console.log(`\n${`--- Impact against ${base} `.padEnd(64, '-')}`);
  console.log(`Not covered: ${gaps.length > 0 ? gaps.join(' · ') : 'nothing'}`);

  console.log(`\nChanged files: ${changedCount}`);
  const reaching = changedCount - impact.ignoredFiles.length - impact.unmappedFiles.length;
  if (reaching > 0) console.log(`  ${reaching} reach a route`);
  const imported = new Map(impact.importedFrom.map((entry) => [entry.file, entry]));
  for (const { file, declared, through } of impact.importedFrom) {
    if (!declared) continue;
    // The mapping decides (design follow-the-imports-to-the-routes, D4); this
    // is where the code disagrees with it.
    console.log(`      ${file} is mapped to ${declared.join(', ')}, and also, not selected for it:`);
    printImporters(through);
  }
  if (impact.ignoredFiles.length > 0) {
    const named = impact.ignoredFiles.slice(0, IGNORED_NAMED).join(', ');
    const more = impact.ignoredFiles.length - IGNORED_NAMED;
    console.log(`  ${impact.ignoredFiles.length} ignored by an ignore: glob: ${named}${more > 0 ? ` and ${more} more` : ''}`);
  }
  if (impact.unmappedFiles.length > 0) {
    console.log(`  ${impact.unmappedFiles.length} unclassified, matched by no routes: or ignore: glob:`);
    for (const file of impact.unmappedFiles) {
      console.log(`      ${file}`);
      printImporters(imported.get(file)?.through ?? []);
    }
  }

  // "Selected" on purpose (design D2): with --tag or --priority a route can
  // have a test the filters left out, and "no test covers it" would be false.
  console.log(`Routes the diff reaches: ${impact.affectedRoutes.length > 0 ? impact.affectedRoutes.length : 'none'}`);
  for (const route of impact.affectedRoutes) {
    console.log(`  ${route}${uncovered.has(route) ? '  (no selected test covers it)' : ''}`);
  }

  console.log(`Tests: ${selection.selected.length} selected`);
  if (unrouted.length > 0) {
    console.log(`  ${unrouted.length} ${unrouted.length === 1 ? 'declares' : 'declare'} no routes:, so --impacted cannot select ${unrouted.length === 1 ? 'it' : 'them'}:`);
    for (const test of unrouted) console.log(`      ${test.summary} (${path.relative(cwd, test.path)})`);
  }
  console.log('---------------------------------------------------------------');
}

/**
 * One line per variable whose value the page returned in a form the literal
 * comparison would have missed (design say-when-the-page-reformatted-a-secret,
 * D3). The variable is named and the value never is — in neither the form
 * supplied nor the form found, since a warning about a leak must not be one.
 * Silent when the widened comparison changed nothing, which is the common case.
 */
function reportNearMissedSecrets(variables: string[], warnings: RunWarning[]): void {
  for (const variable of variables) {
    emitWarning(
      {
        kind: 'reformatted-secret',
        title:
          `warning: the application returned ${variable} in a different form than the value supplied ` +
          `(case or spacing). It was redacted, but a form this tool cannot recognise — an encoding, ` +
          `a hash — would not have been. Check what that page does with the value.`,
        lines: [],
      },
      warnings,
    );
  }
}

/**
 * Prints the summary tail shared by every terminating path: score line, optional
 * JUnit report, and the exit code. With `--min-score` the threshold decides the
 * outcome instead of the all-must-pass rule (design D4) — unless `incomplete` is
 * set, in which case nothing rescues the run: a budget or deadline stop always
 * exits non-zero (spec run-budget, design D4), whatever the executed tests scored.
 */
async function finalize(
  record: RunRecord,
  skipped: SkippedCase[],
  options: RunOptions,
  sessionDir: string,
  secretsHeld: boolean,
  nearMissedSecrets: string[],
  durationMs: number,
  unclassified?: Unclassified,
  incomplete?: RunStoppedError,
  spend?: BudgetSpend,
  firstJudgeLog?: FirstJudgeLog,
): Promise<number> {
  const { results, warnings } = record;
  Object.assign(record, { secretsHeld, spend, incomplete: incomplete?.message });
  if (results.length > 0) printSummary(results);

  reportNearMissedSecrets(nearMissedSecrets, warnings);

  // Before the score, so the verdict stays the last thing printed. Reported for
  // an interrupted run too (design report-what-it-spent, D3): a stop already
  // says which limit was hit, and what it does not say is the rest of the
  // picture — a run stopped on tokens still spent calls, and someone deciding
  // whether the limit was too tight needs both.
  if (spend) console.log(formatSpendLine(spend));
  if (firstJudgeLog) console.log(firstJudgeLog.summaryLine());
  const decided = results.flatMap((result) => result.steps.map((step) => step.decidedBy));
  if (decided.some((by) => by !== undefined)) console.log(replaySummary(decided));

  const score = scoreOf(results, incomplete !== undefined);
  record.score = score;
  console.log(
    incomplete
      ? formatIncompleteLine(score, incomplete.message)
      : formatScoreLine(computeScore(results), results, options.minScore),
  );

  if (options.junit) {
    const target =
      typeof options.junit === 'string'
        ? path.resolve(options.cwd, options.junit)
        : path.join(sessionDir, 'junit.xml');
    const xml = renderJUnit(results, skipped, {
      score,
      durationMs,
      cwd: options.cwd,
      incomplete: incomplete?.message,
      spend,
      warnings,
    });
    await writeJUnit(target, xml);
    console.log(`JUnit report: ${path.relative(options.cwd, target)}`);
  }

  if (options.html) {
    const target =
      typeof options.html === 'string'
        ? path.resolve(options.cwd, options.html)
        : path.join(sessionDir, 'report.html');
    const html = await renderHtml(results, skipped, {
      score,
      durationMs,
      minScore: options.minScore,
      cwd: options.cwd,
      incomplete: incomplete?.message,
      spend,
      warnings,
      // A screenshot cannot be masked, so a run that held any `{{env.*}}` value
      // links to it instead of carrying it (design
      // withhold-a-screenshot-that-saw-a-secret, D1): the run's mask, not the
      // failed test's own placeholders, because a login credential is echoed by
      // the pages of every test that comes after it.
      screenshots: secretsHeld ? { withheldRelativeTo: path.dirname(target) } : 'embed',
    });
    await writeHtml(target, html);
    console.log(`HTML report: ${path.relative(options.cwd, target)}`);
  }

  // Unconditional and first (spec run-budget, design D4): an incomplete run is
  // never a pass, whatever --min-score would have said about the tests that
  // happened to finish before the stop.
  if (incomplete) return EXIT_FAILED;

  if (reportUnclassified(options, unclassified, record)) return EXIT_FAILED;

  if (options.minScore !== undefined) {
    return computeScore(results) >= options.minScore ? EXIT_OK : EXIT_FAILED;
  }
  return results.some((result) => result.status === 'failed') ? EXIT_FAILED : EXIT_OK;
}

/**
 * The changed files no `routes:` or `ignore:` glob classifies: the diff's, and
 * the working tree's that the diff left out. `unreadable` is set when the
 * working tree could not be read.
 */
interface Unclassified {
  diff: string[];
  uncommitted: string[];
  unreadable?: string;
  /** The routes the imports of a file in `diff` lead to, as a start for its mapping. */
  reaches?: ReadonlyMap<string, string[]>;
}

/**
 * Additive, unlike --min-score (design D4): "the tests I ran passed" and
 * "something changed that nobody has classified" are different claims. Returns
 * true when the run is blocked. Shared with --dry-run, which bypassed it — and a
 * keyless, browserless pre-flight is the worst place for a false green.
 */
function reportUnclassified(options: RunOptions, unclassified: Unclassified | undefined, record: RunRecord): boolean {
  if (!options.failOnUnmapped || !unclassified) return false;
  // A list that could not be read cannot back "nothing is unclassified"
  // (fail-on-unmapped-sees-the-working-tree D3).
  const unreadable = unclassified.unreadable !== undefined;
  if (unreadable) {
    refuse(record, `--fail-on-unmapped could not read the working tree: ${unclassified.unreadable}`);
    console.error('Run `git status` to see why, or run without --fail-on-unmapped.');
  }
  const { diff, uncommitted } = unclassified;
  if (diff.length + uncommitted.length === 0) return unreadable;
  const unknown = `${diff.length + uncommitted.length} changed file(s) match no routes: or ignore: glob, so their blast radius is unknown`;
  console.error(`error: ${unknown}:`);
  record.errors.push(unknown);
  for (const file of diff) {
    const routes = unclassified.reaches?.get(file);
    console.error(`  ${file}${routes ? `  (imported from ${routes.join(', ')})` : ''}`);
  }
  for (const file of uncommitted) console.error(`  ${file}  (uncommitted)`);
  console.error(
    'Map them in routes: if they can affect a page, or list them in ignore: if they cannot.',
  );
  if (uncommitted.length > 0) {
    console.error('An uncommitted file that is not part of this change can be stashed or added to .gitignore.');
  }
  return true;
}

/** Unique sorted union of routes declared as values across all `routes:` mappings. */
function declaredConfigRoutes(config: BlastproofConfig): string[] {
  const routes = config.routes ? Object.values(config.routes) : [];
  return [...new Set(routes.flat())].sort();
}

/**
 * The route drift warning, printed to stderr (design route-drift-warning D5): when a test declares
 * a route no `routes:` mapping declares, that route contributes nothing to
 * `--impacted` selection — indistinguishable from "genuinely not affected" — the
 * same silent-coverage false negative `--fail-on-unmapped` exists to prevent, on
 * the test side. Non-fatal; exit codes and selection semantics are unchanged.
 */
function routeDriftWarning(drift: RouteDriftResult, cwd: string): RunWarning | undefined {
  if (drift.drifted.length === 0) return undefined;
  return {
    kind: 'route-drift',
    title: 'Route drift (test routes declared by no routes: mapping — contribute nothing to --impacted selection):',
    lines: [
      ...drift.drifted.map(({ test, routes }) => `  ${test.summary} (${path.relative(cwd, test.path)}): ${routes.join(', ')}`),
      'Fix the route typo, or add the route to a routes: mapping in .blastproof/config.yaml.',
    ],
  };
}

/**
 * The warning for steps that enter a value but name none, printed to stderr (design
 * steps-name-their-value D6). Each finding shows the user's own step beside the
 * shape that runs: a warning citing the README is ignorable in the way all
 * warnings are, and the fix here is mechanical enough to print.
 *
 * The consequence named here is what was measured, not what was assumed, and it has
 * now been corrected twice. The change that added this check called such a step
 * impossible; run against a real model it ran every time, with a value the model
 * made up — `fill the note field` was filled with "This is a test note." twice and
 * "This is a new note" once, and the step passed all three. Since
 * `refuse-an-invented-value` the runner enforces the rule instead of asking, so the
 * step now fails rather than passing (#57). The warning still earns its place by
 * arriving before a browser or a key: the same defect, caught for free.
 *
 * The English-only line is not a footnote (D9). An empty result means "nothing
 * found in English", never "this suite is clean", and a reader who infers the
 * second has been misled by us rather than by their own carelessness.
 */
function authoringWarning(result: AuthoringResult, cwd: string): RunWarning | undefined {
  if (result.findings.length === 0) return undefined;
  return {
    kind: 'authoring',
    title: 'Authoring (a step enters a value but names none):',
    lines: [
      ...result.findings.flatMap(({ test, origin, index, step }) => {
        const where = origin === 'setup' ? `setup step ${index}` : `step ${index}`;
        return [
          `  ${test.summary} (${path.relative(cwd, test.path)}) ${where}:`,
          `      ${step}`,
          `    → ${suggestValueClause(step)}`,
        ];
      }),
      'The runner is forbidden from inventing values and enforces it: one it cannot trace to the step, ' +
        'the page or an {{env.*}} placeholder is refused, so a step supplying none fails at run time. ' +
        'Naming the value here is what makes it run.',
      'Steps are inspected in English only; steps in other languages are not checked.',
    ],
    spaced: true,
  };
}

/**
 * The warning for text a YAML comment cut short (design
 * say-when-a-comment-cuts-a-step, D2): the sentence is shown as it was read,
 * since the missing half is what its author cannot see in the file. Masked as
 * the run prints a step, since one here can hold a value it writes out.
 */
function cutTextWarning(tests: TestFile[], config: BlastproofConfig, cwd: string): RunWarning | undefined {
  // Before the run's own mask, which needs every variable set: a dry run does not.
  const mask = new SecretsMask();
  mask.registerSetFrom(JSON.stringify(config.auth ?? {}));
  for (const test of tests) mask.registerSetFrom([...(test.setup ?? []), ...test.steps].join('\n'));
  const lines = tests.flatMap((test) =>
    (test.cuts ?? []).flatMap(({ field, index, line }) => {
      const where = index === undefined ? field : field === 'setup' ? `setup step ${index}` : `step ${index}`;
      const list = field === 'setup' ? test.setup : test.steps;
      return [
        `  ${mask.mask(test.summary)} (${path.relative(cwd, test.path)}) ${where}, line ${line}:`,
        `      ${mask.mask((index === undefined ? test.summary : list?.[index - 1]) ?? '')}`,
      ];
    }),
  );
  if (lines.length === 0) return undefined;
  return {
    kind: 'authoring',
    title: 'Authoring (" #" starts a comment in YAML, so this text is cut short there):',
    lines: [
      ...lines,
      'The text above is all that is read: what came after the # is neither done nor checked. ' +
        "Quote the whole value to keep it ('verify order \"#1001\" is shown'). A comment that was meant goes after the closing quote.",
    ],
    spaced: true,
  };
}

/** Prints the plan and returns its worst case in model calls. */
function printDryRun(
  selected: TestFile[],
  config: BlastproofConfig,
  cwd: string,
  repeat: number,
): number {
  console.log(`\nDry run: ${selected.length} test(s) selected,${repeat > 1 ? ` ${repeat} runs each,` : ''} ${describeRunTarget(config)}`);
  for (const test of selected) {
    console.log(`  ${test.summary} [${test.priority}]${roleTag(test)}${deviceTag(test, config)} (${path.relative(cwd, test.path)})`);
  }
  // A ceiling, not a forecast (design D5): the arithmetic is exact (see
  // estimateMaxModelCalls for the derivation), but a real run almost always
  // finishes in far fewer calls than this ever allows.
  //
  // `auth.steps` runs once before any selected test and spends model calls
  // through the same executeTest loop (design D8) — a login recipe with static
  // headers/cookies/storage_state calls it only for a `verify`, but `steps`
  // does, and a ceiling that omitted it could be exceeded by the first run that
  // configures a login journey. Included here for that reason (DEF-001 follow-up:
  // the number must not be exceedable by anything it claims to bound).
  //
  // It is charged under the same predicate as the run itself, read from the same
  // `selected` (design skip-a-login-nothing-selected-needs, D3). The direction of
  // the failure is why this moves in the same change: a ceiling still charging for
  // a login the run no longer performs is conservative and nothing exceeds it, but
  // an overestimate that persists teaches people to discount the number, which is
  // how a ceiling stops being read at all.
  const recipes = rolesNeeded(config.auth, selected).map((role) => recipeOf(config.auth, role)!);
  const logins = recipes.filter((recipe) => recipe.steps !== undefined);
  // A judgment the first judge does not pass makes two calls (design
  // a-decision-model-judges-first, D8).
  const judgeCalls = config.first_judge ? 2 : 1;
  // A session is verified in a fresh context in at most one judgment more than the
  // retry budget. A login is also verified on the page it ended on, and a cached
  // session once more before it (design judge-verify-for-every-session, D6).
  const retries = config.max_retries_per_step;
  const verified = recipes.filter((recipe) => recipe.verify !== undefined);
  const verifyCalls =
    judgeCalls *
    verified.reduce(
      (sum, recipe) => sum + (retries + 1) + (recipe.steps ? retries + (recipe.cache ? retries + 1 : 0) : 0),
      0,
    );
  const ceiling =
    estimateMaxModelCalls(
      // The login is made once, however many times the tests run.
      [...Array.from({ length: repeat }, () => selected).flat(), ...logins.map((recipe) => ({ steps: recipe.steps! }))],
      DEFAULT_MAX_ITERATIONS_PER_STEP,
      config.max_retries_per_step,
      judgeCalls,
    ) + verifyCalls;
  const parts = [
    ...(logins.length > 0 ? [logins.length === 1 ? 'the login journey' : `${logins.length} login journeys`] : []),
    ...(verified.some((recipe) => !recipe.steps) ? ['verifying a session no login made'] : []),
  ];
  const authNote = parts.length > 0 ? `, including ${parts.join(' and ')}` : '';
  console.log(
    `Worst case: up to ${ceiling} model call(s) for this selection${authNote} (a maximum, not a prediction).`,
  );
  console.log('Dry run: no browser launched, no LLM calls made.');
  return ceiling;
}

/**
 * `blastproof run`. A composing caller (`test`) hands in its own record and
 * writes the report itself, since this is then one phase of the command.
 */
export async function runCommand(options: RunOptions, record?: RunRecord): Promise<number> {
  if (record) return runTests(options, record);
  const own = newRecord(options);
  return reported(options, own, () => runTests(options, own));
}

/**
 * The run itself: discovery → filters → sequential agentic execution → summary.
 * With --impacted, the diff vs `base` selects only tests covering affected routes.
 * Returns the process exit code: 0 all pass, 1 any failure, 2 usage/config error.
 */
async function runTests(options: RunOptions, record: RunRecord): Promise<number> {
  let config: BlastproofConfig;
  try {
    config = applyUrlOverride(
      await loadConfig(options.cwd, process.env, options.environment),
      options.url,
    );
  } catch (error) {
    if (error instanceof ConfigError) {
      refuse(record, error.message);
      return EXIT_USAGE;
    }
    throw error;
  }

  // Every warning printed below, kept for the reports (design
  // the-reports-carry-the-warnings, D5).
  const { warnings } = record;
  // Origins whose frame content a snapshot left out, warned about once each.
  const hiddenFrames = new Set<string>();
  const onHiddenFrame = (origin: string) => hiddenFrames.add(origin);
  // Origins whose native dialogs were dismissed unseen; `undefined` for one
  // the browser did not attribute (design answer-native-dialogs, D5).
  const hiddenDialogs = new Set<string | undefined>();
  const onHiddenDialog = (origin: string | undefined) => hiddenDialogs.add(origin);

  const impacted = options.impacted ?? false;
  const base = options.base ?? 'main';

  // Without --impacted there is no diff, so nothing is ever classified and the
  // flag would silently pass — the exact false-safe it exists to prevent.
  if (options.failOnUnmapped && !impacted) {
    refuse(record, '--fail-on-unmapped classifies the files in a diff, so it requires --impacted.');
    return EXIT_USAGE;
  }

  // Impact analysis fails fast (usage error) before any browser launch.
  let impact: ImpactResult | undefined;
  let unclassified: Unclassified | undefined;
  let changedFiles: string[] = [];
  if (impacted) {
    try {
      changedFiles = await getChangedFiles(base, options.cwd);
    } catch (error) {
      if (error instanceof DiffError) {
        refuse(record, error.message);
        return EXIT_USAGE;
      }
      throw error;
    }
    const uncommitted = await getUncommittedFiles(options.cwd, jsonTarget(options));
    const graph = await importsFor([...changedFiles, ...uncommittedPaths(uncommitted)], config, options.cwd);
    impact = mapImpact(changedFiles, config.routes ?? {}, config.ignore ?? [], graph);

    // The diff says what it excluded (design D2), here rather than at the one
    // call site the drift warning uses: that rule is about a single command's
    // branches, and `plan` computes its own diff independently. Both sites call
    // this so "no affected routes" can never be read as "nothing was looked at".
    printUncommitted(uncommittedPaths(uncommitted), changedFiles, config, base, warnings, graph);
    // The gate counts what the warning calls unclassified, from the same
    // classification (fail-on-unmapped-sees-the-working-tree D1).
    unclassified = {
      diff: impact.unmappedFiles,
      reaches: new Map(impact.importedFrom.map(({ file, through }) => [file, through.flatMap(({ routes }) => routes).sort()])),
      uncommitted: unclassifiedUncommitted(uncommittedPaths(uncommitted), changedFiles, config),
      ...(Array.isArray(uncommitted) ? {} : { unreadable: uncommitted.unreadable }),
    };
    // Now, not once the tests are selected: a gate can end the run before.
    record.impact = {
      base,
      changedFiles,
      ignoredFiles: impact.ignoredFiles,
      unclassifiedFiles: impact.unmappedFiles,
      uncommittedUnclassifiedFiles: unclassified.uncommitted,
      importedFrom: impact.importedFrom,
      routes: impact.affectedRoutes.map((route) => ({ route })),
    };
  }

  const testsDir = path.join(options.cwd, TESTS_RELATIVE_DIR);
  let files: string[];
  try {
    files = await discoverTestFiles(testsDir);
  } catch {
    refuse(record, `no tests directory at ${TESTS_RELATIVE_DIR}. Run \`blastproof init\` first.`);
    return EXIT_USAGE;
  }

  const { results } = record;
  const parsed: TestFile[] = [];
  for (const file of files) {
    try {
      const test = await parseTestFile(file, options.cwd);
      const refused = unknownRole(config.auth, test, config.environment);
      if (refused) throw new TestFileError(`Invalid test file ${file}:\n  - ${refused}`);
      parsed.push(test);
    } catch (error) {
      if (error instanceof TestFileError) {
        // A broken test file is a failure, not a crash: report it and keep going.
        results.push({
          file: path.relative(options.cwd, file),
          summary: path.basename(file),
          priority: 'P1',
          tags: [],
          status: 'failed',
          steps: [],
          reason: error.message,
          durationMs: 0,
        });
        continue;
      }
      throw error;
    }
  }

  // Drift is computed over the full parsed set (D2), against the full declared
  // route universe (D3), independent of the diff and of selection — so a drifted
  // test (one that never gets selected) is still caught.
  const drift = detectRouteDrift(parsed, declaredConfigRoutes(config));

  // Printed once on every path (D5): drift is diff- and selection-independent, so
  // a plain `run` warns too — otherwise the one place a typo'd route could hide is
  // a `run` someone executes locally and sees nothing wrong, only to find CI's
  // `--impacted` quietly testing nothing. Drift can't depend on the diff, so there
  // is no reason to hide it. Non-fatal; exit codes and selection semantics are
  // unchanged. One call site (not two guarded by `!dryRun`) so a fourth code path
  // added later cannot silently drop the guarantee.
  emitWarning(routeDriftWarning(drift, options.cwd), warnings);

  // Same single-call-site rule as the drift warning above (D5): a step that names
  // no value is independent of the diff and of selection, so there is no path that
  // could legitimately skip it, and no guard to get wrong when a fifth code path
  // is added later.
  const authoring = detectMissingValues(parsed);
  emitWarning(authoringWarning(authoring, options.cwd), warnings);
  emitWarning(cutTextWarning(parsed, config, options.cwd), warnings);

  // The gate sits here, above preflight, the browser launch and the key check, so
  // it costs nothing when it fires (D7) — the whole point is to fail before the
  // 80 seconds this predicts. Opt-in: without the flag the finding stays a warning.
  const cut = parsed.reduce((count, test) => count + (test.cuts?.length ?? 0), 0);
  if (options.failOnAuthoring && authoring.findings.length + cut > 0) {
    const found = [
      ...(authoring.findings.length > 0 ? [`${authoring.findings.length} step(s) enter a value but name none`] : []),
      ...(cut > 0 ? [`${cut} text(s) are cut short by a YAML comment`] : []),
    ];
    refuse(record, `--fail-on-authoring: ${found.join(', and ')}.`);
    return EXIT_FAILED;
  }

  // Impacted selection first, tag/priority/query filters applied within it (D3/D4).
  const selection: ImpactedSelection = impact
    ? selectImpactedTests(parsed, impact.affectedRoutes, options)
    : {
        selected: parsed.filter((test) => matchesFilters(test, options)),
        unroutedSkipped: [],
        uncoveredRoutes: [],
      };
  const selected = selection.selected;
  const repeat = options.repeat ?? 1;
  if (repeat > 1) record.repeat = repeat;

  if (impact) {
    printImpactReport(impact, selection, changedFiles.length, base, options.cwd);
    record.skipped = selection.unroutedSkipped;
    record.impact!.routes = impact.affectedRoutes.map((route) => ({ route, covered: !selection.uncoveredRoutes.includes(route) }));
  }

  // Legitimate with roles alone, and what a mistyped `steps:` looks like too: a
  // check that something is not shown passes for nobody signed in (design
  // sign-in-as-a-named-role, D1).
  const signedOut = selected.filter((test) => test.auth === true).length;
  if (config.auth && !recipeOf(config.auth, undefined) && signedOut > 0) {
    console.log(
      `${signedOut} selected test(s) name no role and run signed out: auth: defines roles and no default session.`,
    );
  }

  if (options.dryRun) {
    record.maxModelCalls = printDryRun(selected, config, options.cwd, repeat);
    record.selected = selected.map(({ path: file, summary, priority, tags }) => ({ file, summary, priority, tags }));
    // A dry run is a pre-flight; reporting a clean plan while a file in the suite
    // cannot be parsed would bless a run that is about to fail and drop the score.
    if (results.length > 0) {
      console.error(`\n${results.length} test file(s) could not be parsed:`);
      for (const broken of results) console.error(`  ${broken.file}: ${broken.reason ?? 'invalid'}`);
      return EXIT_FAILED;
    }
    return reportUnclassified(options, unclassified, record) ? EXIT_FAILED : EXIT_OK;
  }

  const sessionDir = path.join(options.cwd, '.blastproof', 'reports', sessionId());
  const startedAt = Date.now();

  // Empty selection short-circuits before the LLM key check and browser launch (D5).
  if (selected.length === 0) {
    console.log(
      impact ? 'No impacted tests to run.' : 'No tests matched the given filters.',
    );
    // Nothing executed, so nothing was captured: there is no screenshot to withhold.
    return finalize(record, selection.unroutedSkipped, options, sessionDir, false, [], Date.now() - startedAt, unclassified);
  }

  // Fail fast on a missing API key before launching any browser (spec: llm-providers),
  // the first judge's included (spec first-judge).
  let decide: DecideFn | undefined;
  try {
    createModel(config.llm);
    if (config.first_judge) decide = createFirstJudgeClient(config.first_judge);
  } catch (error) {
    if (error instanceof MissingApiKeyError || error instanceof LlmHeaderError) {
      refuse(record, error.message);
      return EXIT_USAGE;
    }
    throw error;
  }

  const { provider, modelId } = createModel(config.llm);
  console.log(
    `blastproof run: ${selected.length} test(s), provider=${provider} model=${modelId}, ${describeRunTarget(config)}`,
  );
  // One log for the whole run, so tests running at once add to one total
  // (design a-decision-model-judges-first, D7).
  const firstJudgeLog =
    config.first_judge && decide
      ? new FirstJudgeLog(config.first_judge.model, config.first_judge.threshold, firstJudgeLogPath(sessionDir))
      : undefined;
  const firstJudgeFor = (test: string): FirstJudge | undefined =>
    firstJudgeLog && decide
      ? {
          model: firstJudgeLog.model,
          threshold: firstJudgeLog.threshold,
          decide,
          record: (entry) => firstJudgeLog.record(test, entry),
        }
      : undefined;
  if (firstJudgeLog) {
    console.log(
      `First judge (experimental): ${firstJudgeLog.model}, passing at p(yes) >= ${firstJudgeLog.threshold}; ` +
        `its decisions are kept in ${path.relative(options.cwd, firstJudgeLogPath(sessionDir))}`,
    );
  }

  // The whole selection, then the whole selection again: each round is the run a
  // plain `blastproof run` would be, and with concurrency no test meets itself
  // unless the suite alone would (design run-a-test-n-times, D2).
  const rounds: PlannedRun[][] = Array.from({ length: repeat }, (_, i) =>
    selected.map((test) => (repeat > 1 ? { test, run: { number: i + 1, of: repeat } } : { test })),
  );
  // Replayed, a run repeats the saved path and says nothing of the model's, so
  // only the flag turns it on here (D6).
  const replay = options.replay ?? (repeat > 1 ? false : config.replay);
  if (repeat > 1) {
    console.log(
      `Each test runs ${repeat} times.${config.replay && !replay ? ' Replay is off while repeating; --replay turns it on.' : ''}`,
    );
  }

  const needed = rolesNeeded(config.auth, selected);
  const runMask = buildRunMask(config, parsed, needed);

  // Unconfigured (the common case) never binds: every limit inside is undefined,
  // so check() never throws and this is a no-op wrapper (design: inert by default).
  // A composing caller (`test`) may hand in an already-started budget so both of
  // its phases share one allowance instead of `run` resolving a fresh one.
  const budget = options.budget ?? new RunBudget(resolveBudgetOptions(config, options));

  // Every unmet prerequisite reported together, before any of them is spent on
  // (design D2, spec preflight) — not the browser this run, the provider next
  // run, and the stopped app the one after. The browser it launches (when it
  // launches) is reused below rather than launched a second time (task 2.4).
  const preflight = await runPreflight({ browser: true, model: true, baseUrl: true }, config);
  if (!preflight.ok) {
    printPreflightFailures(preflight.failures);
    record.errors.push(...preflight.failures);
    return EXIT_USAGE;
  }
  const browser = preflight.browser!;
  let incomplete: RunStoppedError | undefined;
  try {
    // Authenticate once, before the first test (design D3). A failed login is a
    // configuration problem, not a product defect, so it aborts with exit 2 rather
    // than surfacing as N failing tests and a meaningless score (design D6). A
    // stop during login — the budget or deadline, or a provider refusal — is a
    // different thing again (spec run-budget): the run is incomplete, not
    // misconfigured, so none of the selected tests get to run.
    const sessions = new Map<Role, AuthSession>();
    // The login is performed only when some selected test will use the session
    // (design skip-a-login-nothing-selected-needs, D1). `config.auth` answers
    // "is a session configured for this project"; `test.auth`, thirty lines up at
    // the context, answers "does this test want one" — and the producer has to ask
    // the second. `selected` is the post-filter set deliberately: computing it from
    // the parsed suite would reintroduce the same disagreement one level up, asking
    // about tests the run will never execute. `some`, not `every`: one authenticated
    // test in the selection needs the login, and there is no partial login to perform.
    //
    // This covers every strategy, not only `steps` (D2). `steps` is the one that spends
    // model calls, but `resolveSession` reads `auth.storage_state` from disk and throws
    // `AuthError` when it cannot — exit 2, before any test, over a file nothing selected
    // would have opened. Skipping only `steps` would leave that in place.
    //
    // Once per role some selected test names (design sign-in-as-a-named-role, D3),
    // one after the other, before any test: a role that cannot sign in stops the
    // run the same way, whichever tests would have used it.
    for (const role of needed) {
      try {
        console.log(role === undefined ? 'Authenticating...' : `Authenticating as ${role}...`);
        const session = await authenticate({
          auth: recipeOf(config.auth, role)!,
          role,
          cwd: options.cwd,
          environment: config.environment,
          baseUrl: config.base_url,
          allowedOrigins: config.allowed_origins,
          browser: browser as unknown as BrowserLike,
          brain: createBrain(
            createModel(config.llm).model,
            undefined,
            budget,
            firstJudgeFor(role === undefined ? '(login)' : `(login as ${role})`),
          ),
          maxRetries: config.max_retries_per_step,
          timeoutMs: config.browser.timeout_ms,
          maxSnapshotLines: config.browser.max_snapshot_lines,
          device: config.browser.device,
          mask: runMask,
          onEvent: printEvent,
          onStaleSession: (why) => console.log(staleSessionLine(why)),
          onHiddenFrame,
          onHiddenDialog,
        });
        sessions.set(role, session);
      } catch (error) {
        if (error instanceof RunStoppedError) {
          incomplete = error;
          break;
        } else if (error instanceof AuthError) {
          refuse(record, `${role === undefined ? '' : `role "${role}": `}${error.message}`);
          // A login form in an undeclared frame is the likeliest cause of this
          // failure, so the origin is named here too (design D3).
          for (const origin of hiddenFrames) emitWarning(hiddenFrameWarning(origin), warnings);
          for (const origin of hiddenDialogs) emitWarning(hiddenDialogWarning(origin), warnings);
          return EXIT_USAGE;
        } else {
          throw error;
        }
      }
    }

    if (incomplete) {
      // The run was stopped during login: no selected test ever got
      // to start, so every one of them is not run (design D3).
      results.push(...notRunResults(rounds.flat(), incomplete.message));
    } else {
      const concurrency = options.concurrency ?? config.concurrency;
      // Serial runs stream, concurrent runs buffer (design tests-in-parallel,
      // D2). Decided once, here, where the concurrency is known — the printer
      // never asks.
      const streaming = concurrency === 1;

      // Once any test has been stopped by the budget, no further test starts
      // (design tests-in-parallel, D5). Held here rather than left to
      // `budget.check()` to refuse the next one: that only holds while the
      // budget itself agrees, which makes the guarantee a side effect of
      // another component instead of a rule this loop enforces — the exact
      // shape of defect this codebase keeps producing.
      let stoppedBy: RunStoppedError | undefined;

      const execute = async ({ test, run }: PlannedRun, index: number) => {
        if (stoppedBy) return { index, stopped: stoppedBy };
        const lines: string[] = [];
        // The header belongs to the block, not to the moment the test starts:
        // printed on start, a concurrent run would separate every header from
        // the transcript it introduces (design D2, task 3.3).
        const header = `\n> ${test.summary} [${test.priority}]${roleTag(test)}${deviceTag(test, config)} (${path.relative(options.cwd, test.path)})${run ? ` ${runTag({ run })}` : ''}`;
        const write: LineSink = streaming ? console.log : (line) => lines.push(line);
        if (streaming) console.log(header);
        else lines.push(header);

        try {
          // Checked here too, not only inside the brain (design run-budget task
          // 4.2): a deadline that has already passed must stop the *next test*
          // rather than launching a fresh context only to fail on its first call.
          // This is also the whole of "no further test starts" once a budget has
          // stopped the run (design tests-in-parallel, D5) — every test queued
          // behind the stop short-circuits here without opening a context.
          budget.check();
          const result = await runOne(
            browser,
            test,
            config,
            // A directory a run, or each failure's screenshot replaces the last one's.
            run ? path.join(sessionDir, `run-${run.number}`) : sessionDir,
            sessions,
            runMask,
            budget,
            write,
            onHiddenFrame,
            onHiddenDialog,
            firstJudgeFor(`${path.relative(options.cwd, test.path)}${run ? ` (${runTag({ run })})` : ''}`),
            replay ? options.cwd : undefined,
          );
          if (!streaming) for (const line of lines) console.log(line);
          return { index, result: run ? { ...result, run } : result };
        } catch (error) {
          if (error instanceof RunStoppedError) {
            stoppedBy ??= error;
            if (!streaming) for (const line of lines) console.log(line);
            return { index, stopped: error };
          }
          throw error;
        }
      };

      for (const round of rounds) {
        const outcomes = await runWithConcurrency(round, concurrency, execute);
        for (const outcome of outcomes) {
          if (outcome.result) {
            results.push(outcome.result);
            continue;
          }
          // Recorded as not run rather than failed, and excluded from the score's
          // denominator rather than counted against it (D3/D4).
          incomplete ??= outcome.stopped;
          results.push(...notRunResults([round[outcome.index]!], outcome.stopped!.message));
        }
      }
    }
  } finally {
    await browser.close();
  }

  // One warning per origin, after the tests (design show-frames-from-declared-origins, D3).
  for (const origin of hiddenFrames) emitWarning(hiddenFrameWarning(origin), warnings);
  for (const origin of hiddenDialogs) emitWarning(hiddenDialogWarning(origin), warnings);

  return finalize(
    record,
    selection.unroutedSkipped,
    options,
    sessionDir,
    !runMask.isEmpty(),
    runMask.nearMissedVariables(),
    Date.now() - startedAt,
    unclassified,
    incomplete,
    // The command that constructed the budget is the one that reports it
    // (design report-what-it-spent, D2). `test` hands one budget to both of its
    // phases deliberately, so reporting at the point of use rather than the
    // point of ownership would print the running total twice for a single
    // allowance, the second line silently including the first.
    options.budget === undefined ? budget.spend() : undefined,
    firstJudgeLog,
  );
}
