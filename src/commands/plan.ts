import path from 'node:path';
import { authenticate, AuthError, contextOptions, recipeOf, seedContext, staleSessionLine, type AuthSession, type BrowserLike } from '../auth.js';
import { ConfigError, loadConfig, type BlastproofConfig } from '../config.js';
import { DiffError, getChangedFiles, getUncommittedFiles, uncommittedPaths } from '../diff.js';
import { importsFor, mapImpact } from '../impact.js';
import { jsonTarget, refuse, type RunRecord } from '../report/json.js';
import { printUncommitted } from '../report/uncommitted.js';
import { createBrain, createPlanner } from '../llm/brain.js';
import { createModel, LlmHeaderError, MissingApiKeyError } from '../llm/provider.js';
import {
  coveredRoutes,
  generateForRoute,
  renderTestYaml,
  writeDraft,
  type PlannedDraft,
} from '../planner.js';
import { printPreflightFailures, runPreflight } from '../preflight.js';
import type { PageLike } from '../runner/actions.js';
import { formatSpendLine } from '../report/score.js';
import { emitWarning, hiddenFrameWarning } from '../report/warnings.js';
import { RunBudget, RunStoppedError } from '../runner/budget.js';
import type { ExecutorEvent } from '../runner/executor.js';
import {
  discoverTestFiles,
  parseTestFile,
  TESTS_RELATIVE_DIR,
  TestFileError,
  type TestFile,
} from '../runner/testfile.js';
import { SecretsMask } from '../runner/env.js';
import {
  applyUrlOverride,
  describeRunTarget,
  registerAuth,
  EXIT_FAILED,
  EXIT_OK,
  EXIT_USAGE,
  resolveBudgetOptions,
  type BudgetFlags,
} from './run.js';

export interface PlanOptions extends BudgetFlags {
  cwd: string;
  /** Base git ref for the diff (default "main"). Ignored when `routes` is given. */
  base?: string;
  /** Overrides config base_url for this run only; the config file is never mutated. */
  url?: string;
  /** Runs in this named environment of the config (`--environment`). */
  environment?: string;
  /** Explicit routes (`--route`), bypassing diff and impact analysis entirely. */
  routes?: string[];
  /** Persist drafts under `.blastproof/tests/` instead of previewing them. */
  write?: boolean;
  /**
   * Report the routes drafts would be generated for — and those already
   * covered — without launching a browser or calling the LLM; exits 0 (spec
   * cli-plan-command). Makes the coverage-gap answer available without a
   * provider key, same as `run --impacted --dry-run`.
   */
  dryRun?: boolean;
  /**
   * A budget already constructed by a composing caller (`test`), so both phases
   * share one allowance. When absent, resolved here from `flag > env > file`.
   */
  budget?: RunBudget;
  /** With `test --json`: the report's option, and the record this phase adds its errors to. */
  json?: string | boolean;
  record?: RunRecord;
}

/** Prints login-journey progress, so a failing authentication is not a black box. */
function printAuthEvent(event: ExecutorEvent): void {
  if (event.type === 'step-start') {
    console.log(`  step ${event.index + 1}/${event.total}: ${event.step}`);
  } else if (event.type === 'action') {
    console.log(`    -> ${event.action.action} :: ${event.result}`);
  } else if (event.type === 'step-end' && event.status === 'failed') {
    console.log(`    X step failed: ${event.reason ?? 'unknown reason'}`);
  }
}

/** Loads the suite, tolerating unreadable files (a broken test must not block planning). */
async function loadSuite(cwd: string): Promise<TestFile[]> {
  const testsDir = path.join(cwd, TESTS_RELATIVE_DIR);
  let files: string[];
  try {
    files = await discoverTestFiles(testsDir);
  } catch {
    return [];
  }

  const parsed: TestFile[] = [];
  for (const file of files) {
    try {
      parsed.push(await parseTestFile(file, cwd));
    } catch (error) {
      if (error instanceof TestFileError) continue;
      throw error;
    }
  }
  return parsed;
}

interface RouteWork {
  route: string;
  /** Changed files that mapped to this route; empty under `--route`. */
  changedFiles: string[];
}

/** Resolves which routes to generate for, plus the routes skipped as already covered. */
async function resolveTargets(
  options: PlanOptions,
  config: BlastproofConfig,
  suite: TestFile[],
): Promise<{ work: RouteWork[]; alreadyCovered: string[] }> {
  const covered = coveredRoutes(suite);

  if (options.routes && options.routes.length > 0) {
    return { work: options.routes.map((route) => ({ route, changedFiles: [] })), alreadyCovered: [] };
  }

  const base = options.base ?? 'main';
  const changedFiles = await getChangedFiles(base, options.cwd);
  const uncommitted = uncommittedPaths(await getUncommittedFiles(options.cwd, jsonTarget(options)));
  const graph = await importsFor([...changedFiles, ...uncommitted], config, options.cwd);
  const impact = mapImpact(changedFiles, config.routes ?? {}, config.ignore ?? [], graph);

  // Same terms as `run` (design D2). Reached only on the diff-driven path: with
  // explicit --route there is no diff, so there is nothing it could have missed.
  printUncommitted(uncommitted, changedFiles, config, base, undefined, graph);

  // Re-run the glob match per route so each generation prompt sees only the files
  // that made *that* route impacted (design D3), not the whole changed set.
  const routesByFile = changedFiles.map(
    (file) => [file, mapImpact([file], config.routes ?? {}, config.ignore ?? [], graph).affectedRoutes] as const,
  );
  const filesForRoute = (route: string): string[] =>
    routesByFile.filter(([, routes]) => routes.includes(route)).map(([file]) => file);

  const work: RouteWork[] = [];
  const alreadyCovered: string[] = [];
  for (const route of impact.affectedRoutes) {
    if (covered.has(route)) {
      alreadyCovered.push(route);
      continue;
    }
    work.push({ route, changedFiles: filesForRoute(route) });
  }
  return { work, alreadyCovered };
}

/**
 * `blastproof plan`: diff → impact → uncovered routes → snapshot-grounded test drafts.
 * Preview by default; `--write` persists without ever overwriting (design D7).
 * Returns the exit code: 0 all generated (or nothing to do), 1 any route failed or
 * the run's budget/deadline stopped it before every route was attempted (spec
 * run-budget), 2 usage/config/diff error.
 */
export async function planCommand(options: PlanOptions): Promise<number> {
  let config: BlastproofConfig;
  try {
    config = applyUrlOverride(
      await loadConfig(options.cwd, process.env, options.environment),
      options.url,
    );
  } catch (error) {
    if (error instanceof ConfigError) {
      refuse(options.record, error.message);
      return EXIT_USAGE;
    }
    throw error;
  }

  const suite = await loadSuite(options.cwd);

  let work: RouteWork[];
  let alreadyCovered: string[];
  try {
    ({ work, alreadyCovered } = await resolveTargets(options, config, suite));
  } catch (error) {
    if (error instanceof DiffError) {
      refuse(options.record, error.message);
      return EXIT_USAGE;
    }
    throw error;
  }

  if (alreadyCovered.length > 0) {
    console.log('Already covered (skipped):');
    for (const route of alreadyCovered) console.log(`  ${route}`);
  }

  // Dry run (spec cli-plan-command): the routes drafts would be generated for,
  // without a browser or a provider — the same keyless, browserless answer
  // `run --impacted --dry-run` already gives, for the one command documented
  // for coverage gaps.
  if (options.dryRun) {
    if (work.length === 0) {
      console.log('Nothing to generate: no affected route is missing coverage.');
    } else {
      console.log(`Dry run: ${work.length} route(s) would generate a draft for${config.environment === undefined ? '' : ` in ${describeRunTarget(config)}`}:`);
      for (const { route } of work) console.log(`  ${route}`);
    }
    console.log('Dry run: no browser launched, no LLM calls made.');
    return EXIT_OK;
  }

  // Nothing to generate: no browser, no LLM key required.
  if (work.length === 0) {
    console.log('Nothing to generate: no affected route is missing coverage.');
    return EXIT_OK;
  }

  // Fail fast on a missing API key before launching any browser, as `run` does.
  try {
    createModel(config.llm);
  } catch (error) {
    if (error instanceof MissingApiKeyError || error instanceof LlmHeaderError) {
      refuse(options.record, error.message);
      return EXIT_USAGE;
    }
    throw error;
  }

  const { model, provider, modelId } = createModel(config.llm);
  // Unconfigured (the common case) never binds. A composing caller (`test`) may
  // hand in an already-started budget so both phases share one allowance instead
  // of `plan` resolving a fresh one (spec run-budget counts test planning too).
  const budget = options.budget ?? new RunBudget(resolveBudgetOptions(config, options));
  const brain = createPlanner(model, undefined, budget);
  const base = options.routes && options.routes.length > 0 ? undefined : (options.base ?? 'main');
  console.log(
    `blastproof plan: ${work.length} route(s), provider=${provider} model=${modelId}, ${describeRunTarget(config)}`,
  );

  // Same scope as `run`: the auth credential plus every placeholder in the suite.
  const mask = new SecretsMask();
  // The default session: a route has no role to say which other it needs.
  const recipe = recipeOf(config.auth, undefined);
  registerAuth(mask, config, recipe ? [undefined] : []);
  for (const test of suite) {
    for (const step of [...(test.setup ?? []), ...test.steps]) mask.registerFrom(step);
  }

  const generated: string[] = [];
  const written: string[] = [];
  const failed: { route: string; reason: string }[] = [];
  // Set only by a budget/deadline stop (design D3): a route never reaches a real
  // failure once this is set, so `notAttempted` — not `failed` — is what remains.
  let incomplete: RunStoppedError | undefined;

  // Every unmet prerequisite reported together, before any of them is spent on
  // (design D2, spec preflight). The browser it launches is reused below rather
  // than launched a second time (task 2.4).
  const preflight = await runPreflight({ browser: true, model: true, baseUrl: true }, config);
  if (!preflight.ok) {
    printPreflightFailures(preflight.failures);
    options.record?.errors.push(...preflight.failures);
    return EXIT_USAGE;
  }
  const browser = preflight.browser!;
  // Origins whose frame content a snapshot left out, warned about once each
  // (design show-frames-from-declared-origins, D3).
  const hiddenFrames = new Set<string>();
  const onHiddenFrame = (origin: string) => hiddenFrames.add(origin);
  try {
    // The planner authenticates too (design D8): without a session it would snapshot
    // the login wall and draft a test for that instead of for the actual feature.
    let session: AuthSession | undefined;
    if (recipe) {
      try {
        console.log('Authenticating...');
        session = await authenticate({
          auth: recipe,
          role: undefined,
          cwd: options.cwd,
          environment: config.environment,
          baseUrl: config.base_url,
          allowedOrigins: config.allowed_origins,
          browser: browser as unknown as BrowserLike,
          brain: createBrain(createModel(config.llm).model, undefined, budget),
          maxRetries: config.max_retries_per_step,
          timeoutMs: config.browser.timeout_ms,
          maxSnapshotLines: config.browser.max_snapshot_lines,
          device: config.browser.device,
          mask,
          onEvent: printAuthEvent,
          onStaleSession: (why) => console.log(staleSessionLine(why)),
          onHiddenFrame,
        });
      } catch (error) {
        if (error instanceof RunStoppedError) {
          incomplete = error;
        } else if (error instanceof AuthError) {
          refuse(options.record, error.message);
          // A login form in an undeclared frame is the likeliest cause of this
          // failure, so the origin is named here too (design D3).
          for (const origin of hiddenFrames) emitWarning(hiddenFrameWarning(origin));
          return EXIT_USAGE;
        } else {
          throw error;
        }
      }
    }

    // The budget or deadline ran out during login: no route was ever attempted.
    for (const { route, changedFiles } of incomplete ? [] : work) {
      console.log(`\n> ${route}`);
      let draft: PlannedDraft;
      const context = await browser.newContext(contextOptions(session, config.browser.device));
      try {
        await seedContext(context, session);
        const page = await context.newPage();
        page.setDefaultTimeout(config.browser.timeout_ms);
        draft = await generateForRoute(page as unknown as PageLike, {
          route,
          baseUrl: config.base_url,
          changedFiles,
          brain,
          allowedOrigins: config.allowed_origins,
          onHiddenFrame,
          mask: (text) => mask.mask(text),
          maxSnapshotLines: config.browser.max_snapshot_lines,
          timeoutMs: config.browser.timeout_ms,
        });
      } catch (error) {
        if (error instanceof RunStoppedError) {
          // Not a route failure (design D3): the run's allowance ran out, so this
          // route and everything after it stop here rather than being misreported
          // as a generation defect.
          incomplete = error;
          break;
        }
        // Per-route isolation (design D9): report and keep going.
        failed.push({ route, reason: error instanceof Error ? error.message : String(error) });
        console.log(`  X failed: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      } finally {
        await context.close();
      }

      // Before the draft is written or previewed, so the warning sits next to the
      // file the reviewer is about to open (design
      // an-account-identifier-is-a-placeholder-too, D3). The address is printed:
      // it came from the model, not from the environment, and the reviewer needs
      // to see which line it is.
      for (const { step, address } of draft.unsourcedEmails) {
        console.error(
          `  warning: step ${step + 1} writes an email address the page does not show (${address}).\n` +
            '    If it is the account the test signs in as, use a placeholder like {{env.TEST_EMAIL}}.',
        );
      }

      generated.push(route);
      if (options.write) {
        try {
          const file = await writeDraft(options.cwd, draft, { route, base });
          written.push(path.relative(options.cwd, file));
          console.log(`  wrote ${path.relative(options.cwd, file)}`);
        } catch (error) {
          // Per-route isolation (design D9) covers persistence too, and does not
          // discriminate on the error's kind: every draft already cost a model call
          // against a live page, so one route that cannot be written must not
          // discard the routes still to come.
          generated.pop();
          const reason = error instanceof Error ? error.message : String(error);
          failed.push({ route, reason });
          console.log(`  X failed: ${reason}`);
          continue;
        }
      } else {
        console.log(`\n${renderTestYaml(draft, { route, base })}`);
      }
    }
  } finally {
    await browser.close();
  }

  for (const origin of hiddenFrames) emitWarning(hiddenFrameWarning(origin));

  const notAttempted = incomplete
    ? work.map((item) => item.route).filter((route) => !generated.includes(route) && !failed.some((f) => f.route === route))
    : [];

  console.log('\n--- Plan -------------------------------------------------------');
  console.log(`Generated: ${generated.length > 0 ? generated.join(', ') : 'none'}`);
  if (written.length > 0) {
    console.log('Written:');
    for (const file of written) console.log(`  ${file}`);
  }
  if (!options.write && generated.length > 0) {
    console.log('Preview only: no files written. Re-run with --write to persist.');
  }
  if (failed.length > 0) {
    console.log('Failed:');
    for (const { route, reason } of failed) console.log(`  ${route}: ${reason}`);
  }
  if (incomplete) {
    // Never a quiet success (design D4's reasoning applies here too): a budget or
    // deadline stop, or a provider refusal, is reported, not swallowed into
    // "nothing to generate". `Stopped:` names the cause; the line below must not
    // assume one (design stop-the-run-when-the-provider-refuses, D3).
    console.log(`Stopped: ${incomplete.message}`);
    if (notAttempted.length > 0) {
      console.log('Not attempted (run stopped):');
      for (const route of notAttempted) console.log(`  ${route}`);
    }
  }
  // Reported only when this command constructed the budget (design
  // report-what-it-spent, D2): when `test` handed one in, `test` reports the
  // single allowance once, after both phases.
  if (options.budget === undefined) console.log(formatSpendLine(budget.spend()));
  console.log('---------------------------------------------------------------');

  options.record?.errors.push(...failed.map(({ route, reason }) => `no draft for ${route}: ${reason}`));
  if (incomplete && options.record) options.record.incomplete ??= incomplete.message;

  return incomplete || failed.length > 0 ? EXIT_FAILED : EXIT_OK;
}
