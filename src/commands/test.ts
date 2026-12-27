import { ConfigError, loadConfig, type BlastproofConfig } from '../config.js';
import { jsonTarget, newRecord, renderJson, writeJson } from '../report/json.js';
import { formatSpendLine } from '../report/score.js';
import { RunBudget } from '../runner/budget.js';
import { planCommand } from './plan.js';
import {
  applyUrlOverride,
  EXIT_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  resolveBudgetOptions,
  runCommand,
  type BudgetFlags,
} from './run.js';

export interface TestOptions extends BudgetFlags {
  cwd: string;
  /** Base git ref for the diff (default "main"). */
  base?: string;
  /** Overrides config base_url for this run only. */
  url?: string;
  /** Runs in this named environment of the config (`--environment`). */
  environment?: string;
  /** Minimum weighted score; replaces the all-must-pass rule when given. */
  minScore?: number;
  junit?: string | boolean;
  html?: string | boolean;
  /** The verify phase as JSON; the drafts are not in it. */
  json?: string | boolean;
  /** Persist generated drafts instead of previewing them. */
  write?: boolean;
  /** Fail when a changed file, committed or not, matches neither routes: nor ignore:. */
  failOnUnmapped?: boolean;
  /** Fail when a step enters a value but names none. */
  failOnAuthoring?: boolean;
}

function section(title: string): void {
  console.log(`\n=== ${title} ${'='.repeat(Math.max(0, 58 - title.length))}`);
}

/**
 * `blastproof test`: the diff-driven one-shot — execute the tests covering the
 * affected routes, then draft tests for the affected routes nothing covers.
 *
 * Drafts are reported, never executed (design D1). A model-written test that has
 * not been reviewed must not decide a merge: a hallucinated expectation would block
 * a correct change, and a credulous one would wave a broken change through while
 * looking like coverage. So `test` makes a gap visible; it does not close it.
 *
 * Exit codes: 2 usage/config/diff, 1 gate failure or draft generation failure,
 * 0 otherwise (design D2).
 */
export async function testCommand(options: TestOptions): Promise<number> {
  // One budget for the whole pipeline (spec run-budget: "every model call made
  // anywhere in the run... or test planning" counts against a single budget).
  // `test` composes `run` then `plan`; resolving a fresh budget inside each phase
  // would let a pipeline that must stay under N calls actually spend up to 2N —
  // two allowances, not one bound. Resolved once, here, and handed to both.
  let config: BlastproofConfig;
  try {
    config = applyUrlOverride(
      await loadConfig(options.cwd, process.env, options.environment),
      options.url,
    );
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`error: ${error.message}`);
      // `run` never starts, so its report is written here: the file must not
      // still hold the last run's (design a-run-a-program-can-read, D2).
      if (options.json) {
        const record = newRecord(options);
        record.errors.push(error.message);
        await writeJson(jsonTarget(options.json, options.cwd), renderJson(record, EXIT_USAGE, options.cwd));
      }
      return EXIT_USAGE;
    }
    throw error;
  }
  const budget = new RunBudget(resolveBudgetOptions(config, options));

  section('Verify: tests covering the affected routes');
  const runCode = await runCommand({
    cwd: options.cwd,
    tags: [],
    impacted: true,
    base: options.base,
    url: options.url,
    environment: options.environment,
    minScore: options.minScore,
    junit: options.junit,
    html: options.html,
    json: options.json,
    failOnUnmapped: options.failOnUnmapped,
    failOnAuthoring: options.failOnAuthoring,
    replay: options.replay,
    budget,
  });
  if (runCode === EXIT_USAGE) return EXIT_USAGE;

  section('Draft: affected routes no test covers');
  const planCode = await planCommand({
    cwd: options.cwd,
    base: options.base,
    url: options.url,
    environment: options.environment,
    write: options.write,
    budget,
  });
  if (planCode === EXIT_USAGE) return EXIT_USAGE;

  // The one allowance both phases shared, reported once by the command that
  // created it (design report-what-it-spent, D2). Neither phase reports it
  // itself: each checks whether it owns its budget, and here neither does.
  console.log(`\n${formatSpendLine(budget.spend())}`);
  console.log(
    '\nDrafts are not executed and do not affect the score — review them before ' +
      'they join the suite.',
  );

  return runCode === EXIT_OK && planCode === EXIT_OK ? EXIT_OK : EXIT_FAILED;
}
