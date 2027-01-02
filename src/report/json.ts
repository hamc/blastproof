import { mkdir, writeFile } from 'node:fs/promises';
import { repeatedTests } from './repeated.js';
import path from 'node:path';
import type { ImportedFile } from '../impact.js';
import type { BudgetSpend } from '../runner/budget.js';
import type { TestResult } from '../runner/executor.js';
import { fsReason, ReportError } from './errors.js';
import type { SkippedCase } from './junit.js';
import type { RunWarning } from './warnings.js';

/**
 * The run as one JSON document, for a coding agent or a script (design
 * a-run-a-program-can-read). It says what the terminal says, so it is built
 * from the same results, warnings and messages, which are masked already.
 */

/** Raised when a field changes meaning or goes away; a new field does not raise it (D4). */
const VERSION = 1;

/** Where `--json` without a path writes: one fixed file, so the last run is always there (D2). */
export const JSON_REPORT = path.join('.blastproof', 'reports', 'run.json');

export interface ImpactRecord {
  base: string;
  changedFiles: string[];
  ignoredFiles: string[];
  /** In the diff, matched by no glob. */
  unclassifiedFiles: string[];
  /** In the working tree and not in the diff, matched by no glob. */
  uncommittedUnclassifiedFiles: string[];
  importedFrom: ImportedFile[];
  /** `covered` is not known in a run refused before its tests were selected. */
  routes: { route: string; covered?: boolean }[];
}

/** What a run has to say, filled in as it goes. */
export interface RunRecord {
  startedAt: Date;
  dryRun: boolean;
  /** Why the run was refused or its gate failed, as printed, beyond what a failed test says. */
  errors: string[];
  impact?: ImpactRecord;
  /** Dry run: what would have run. */
  selected?: { file: string; summary: string; priority: string; tags: string[] }[];
  /** Dry run: the worst case, a maximum and not a prediction. */
  maxModelCalls?: number;
  /** How many times each test was to run, under `--repeat`. */
  repeat?: number;
  results: TestResult[];
  /** Absent until the tests are selected. */
  skipped?: SkippedCase[];
  warnings: RunWarning[];
  score?: number;
  minScore?: number;
  incomplete?: string;
  spend?: BudgetSpend;
  secretsHeld: boolean;
}

export function newRecord(options: { dryRun?: boolean; minScore?: number }): RunRecord {
  return {
    startedAt: new Date(),
    dryRun: options.dryRun ?? false,
    minScore: options.minScore,
    errors: [],
    results: [],
    warnings: [],
    secretsHeld: false,
  };
}

/** The exit code in a word, with a stopped run told apart (D3). `undefined` is a run that has not ended. */
function outcomeOf(record: RunRecord, exitCode: number | undefined): string {
  if (exitCode === undefined) return 'unfinished';
  if (exitCode === 0) return 'passed';
  if (exitCode !== 1) return 'error';
  return record.incomplete === undefined ? 'failed' : 'incomplete';
}

/** Pure: returns the document's text, writes nothing. A field that does not apply is absent, never `null`. */
export function renderJson(record: RunRecord, exitCode: number | undefined, cwd: string): string {
  const relative = (file: string): string => path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join('/');
  const { impact, spend } = record;
  const imported = (entry: ImportedFile | undefined) =>
    entry?.through.map(({ path: chain, routes }) => ({ importedBy: chain.slice(1), routes }));

  const document = {
    version: VERSION,
    outcome: outcomeOf(record, exitCode),
    exitCode,
    startedAt: record.startedAt.toISOString(),
    durationMs: exitCode === undefined ? undefined : Date.now() - record.startedAt.getTime(),
    dryRun: record.dryRun,
    errors: record.errors,
    incomplete: record.incomplete,
    score: record.score,
    minScore: record.minScore,
    spend: spend && {
      modelCalls: spend.calls,
      // Absent when no call reported usage: 0 would be a claim (design report-what-it-spent).
      tokens: spend.callsWithUsage > 0 ? spend.tokens : undefined,
    },
    maxModelCalls: record.maxModelCalls,
    repeat: record.repeat,
    // The same tests as in `tests`, which then has one entry for each run.
    repeated:
      record.repeat === undefined || record.dryRun
        ? undefined
        : repeatedTests(record.results).map(({ file, summary, passed, failed, notRun }) => ({
            file: relative(file),
            summary,
            passed,
            failed,
            notRun,
          })),
    impact: impact && {
      base: impact.base,
      changedFiles: impact.changedFiles,
      ignoredFiles: impact.ignoredFiles,
      unclassifiedFiles: [
        ...impact.unclassifiedFiles.map((file) => ({
          file,
          reaches: imported(impact.importedFrom.find((entry) => entry.file === file)),
        })),
        ...impact.uncommittedUnclassifiedFiles.map((file) => ({ file, uncommitted: true })),
      ],
      // The mapping decides, and the code disagrees with it.
      mappingLeavesOut: impact.importedFrom
        .filter((entry) => entry.declared !== undefined)
        .map((entry) => ({ file: entry.file, mappedTo: entry.declared, reaches: imported(entry) })),
      routes: impact.routes.map(({ route, covered }) => ({ route, covered })),
      testsWithoutRoutes: record.skipped?.map((test) => ({ file: relative(test.path), summary: test.summary })),
    },
    selected: record.selected?.map(({ file, summary, priority, tags }) => ({ file: relative(file), summary, priority, tags })),
    tests: record.results.map((result) => ({
      file: relative(result.file),
      summary: result.summary,
      status: result.status,
      priority: result.priority,
      tags: result.tags,
      role: result.role,
      device: result.device,
      run: result.run?.number,
      durationMs: result.durationMs,
      failedStep: result.failedStep,
      reason: result.reason,
      browserReported: result.browserReported,
      screenshot: result.screenshot && relative(result.screenshot),
      // A screenshot cannot be masked: whoever opens it, a model included, sees what was on the page (D5).
      screenshotMayShowSecrets: result.screenshot && record.secretsHeld ? true : undefined,
      steps: result.steps.map(({ step, setup, status, durationMs, reason, recovered, decidedBy, actions }) => ({
        step,
        setup,
        status,
        durationMs,
        reason,
        recovered: recovered && { attempts: recovered.attempts, first: recovered.first },
        decidedBy,
        actions: actions?.map(({ action, expectation, result: said }) => ({ action, expectation, result: said })),
      })),
    })),
    warnings: record.warnings.map(({ kind, title, lines }) => ({ kind, title, lines })),
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** Where the report goes, or `undefined` when none was asked for. An empty path, an unset variable in a script, is the default. */
export function jsonTarget(options: { cwd: string; json?: string | boolean }): string | undefined {
  if (options.json === undefined || options.json === false) return undefined;
  return path.resolve(options.cwd, options.json === true || options.json === '' ? JSON_REPORT : options.json);
}

/** Written in place and not renamed into it: the path may be a link, a pipe or `/dev/stdout`, which a rename replaces. */
async function writeJson(file: string, json: string): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, json, 'utf8');
  } catch (error) {
    throw new ReportError(
      `Cannot write JSON report to ${file}: ${fsReason(error)}. Check that the path is writable and is not a directory.`,
    );
  }
}

/**
 * Runs `command` with its report written before anything else, as unfinished,
 * and again however it ends (design a-run-a-program-can-read, D2): a reader must
 * never take an earlier run's results for this one's, and a path that cannot be
 * written is better known before the model is paid. For the command the user
 * ran, and not a phase of it: only that one knows the exit code.
 */
export async function reported(
  options: { cwd: string; json?: string | boolean },
  record: RunRecord,
  command: () => Promise<number>,
): Promise<number> {
  const target = jsonTarget(options);
  if (target === undefined) return command();
  const write = (exitCode?: number): Promise<void> => writeJson(target, renderJson(record, exitCode, options.cwd));
  const finish = async (exitCode: number): Promise<void> => {
    await write(exitCode);
    console.log(`JSON report: ${path.relative(options.cwd, target)}`);
  };
  await write();
  let exitCode: number;
  try {
    exitCode = await command();
  } catch (error) {
    // The CLI prints it and exits 2.
    record.errors.push(error instanceof Error ? error.message : String(error));
    await finish(2);
    throw error;
  }
  await finish(exitCode);
  return exitCode;
}

/** Prints an error that ends the run, and keeps it for the report when there is one. */
export function refuse(record: RunRecord | undefined, message: string): void {
  console.error(`error: ${message}`);
  record?.errors.push(message);
}
