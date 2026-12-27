import { mkdir, writeFile } from 'node:fs/promises';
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
  routes: { route: string; covered: boolean }[];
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
  results: TestResult[];
  skipped: SkippedCase[];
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
    skipped: [],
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
      routes: impact.routes,
      testsWithoutRoutes: record.skipped.map((test) => ({ file: relative(test.path), summary: test.summary })),
    },
    selected: record.selected?.map((test) => ({ ...test, file: relative(test.file) })),
    tests: record.results.map((result) => ({
      file: relative(result.file),
      summary: result.summary,
      status: result.status,
      priority: result.priority,
      tags: result.tags,
      role: result.role,
      device: result.device,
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
        recovered,
        decidedBy,
        actions,
      })),
    })),
    warnings: record.warnings.map(({ kind, title, lines }) => ({ kind, title, lines })),
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

export function jsonTarget(option: string | true, cwd: string): string {
  return path.resolve(cwd, option === true ? JSON_REPORT : option);
}

/** Writes the report, creating missing parent directories. */
export async function writeJson(file: string, json: string): Promise<void> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, json, 'utf8');
  } catch (error) {
    throw new ReportError(
      `Cannot write JSON report to ${file}: ${fsReason(error)}. Check that the path is writable and is not a directory.`,
    );
  }
}
