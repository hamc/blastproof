import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BudgetSpend } from '../runner/budget.js';
import type { TestResult } from '../runner/executor.js';
import { ReportError, fsReason } from './errors.js';
import { type RunWarning, warningText } from './warnings.js';
import { recoveredCount, recoveredLines } from './recovered.js';
import { isMixed, repeatedTests, runTag } from './repeated.js';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

/**
 * Single escaping choke point (design D6). Summaries, steps and failure reasons
 * are model- and user-authored, so any of them can carry XML-significant characters.
 */
export function escapeXml(text: string): string {
  // XML 1.0 has no way to write most control characters, escaped or not.
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '\uFFFD').replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

/** Minimal shape of a test skipped as unrouted under `--impacted`. */
export interface SkippedCase {
  path: string;
  summary: string;
}

export interface JUnitMeta {
  /** `undefined` when the run has none (design no-score-when-nothing-ran, D2). */
  score: number | undefined;
  durationMs: number;
  /** Repo root, so `classname` is repo-relative rather than absolute. */
  cwd?: string;
  /** The reason the run's budget or deadline stopped it, when it did (spec run-budget). */
  incomplete?: string;
  /**
   * What the run spent, when this report's caller owns the budget (design
   * report-what-it-spent). Taken from the same `RunBudget` the summary line
   * uses, so the report and the console cannot disagree about what a run cost.
   */
  spend?: BudgetSpend;
  /**
   * Every warning the run printed (design the-reports-carry-the-warnings, D2):
   * counted in a property, their text in the suite's `<system-err>`.
   */
  warnings?: RunWarning[];
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(3);
}

/**
 * Renders the run as a JUnit `testsuite` (design D7). Unrouted skipped tests are
 * emitted as `<skipped/>` cases so the coverage gap shows up in CI instead of
 * being absent from the report; tests the run's budget or deadline stopped before
 * they executed (`not-run`, spec run-budget) are emitted the same way, with the
 * limit named in the reason rather than the fixed unrouted-skip message. When the
 * run is incomplete, that is recorded as a run-level property, not folded into any
 * one testcase. The run's warnings are carried too, so the caveat on the
 * verdict reaches CI with it (#103). Pure — returns the XML, writes nothing.
 */
/** With replay on, how the run's steps were decided; nothing otherwise (spec junit-report). */
function replayProperties(results: TestResult[]): string[] {
  const decided = results.flatMap((result) => result.steps.map((step) => step.decidedBy));
  if (!decided.some((by) => by !== undefined)) return [];
  const count = (by: string): number => decided.filter((d) => d === by).length;
  const healed = count('healed');
  return [
    `    <property name="replayed_steps" value="${count('replayed')}"/>`,
    `    <property name="model_steps" value="${count('model') + healed}"/>`,
    `    <property name="healed_steps" value="${healed}"/>`,
  ];
}

/** Under `--repeat`, how many times each test ran and how many went both ways. */
function repeatProperties(results: TestResult[]): string[] {
  const of = results.find((result) => result.run)?.run?.of;
  if (of === undefined) return [];
  return [
    `    <property name="repeat" value="${of}"/>`,
    `    <property name="mixed_tests" value="${repeatedTests(results).filter(isMixed).length}"/>`,
  ];
}

/** A case's name, told apart from the same test's other runs. */
function caseName(result: TestResult): string {
  return result.run ? `${result.summary} (${runTag(result)})` : result.summary;
}

export function renderJUnit(
  results: TestResult[],
  skipped: SkippedCase[],
  meta: JUnitMeta,
): string {
  const relative = (file: string): string =>
    meta.cwd ? path.relative(meta.cwd, file) : file;

  const warnings = meta.warnings ?? [];
  const failures = results.filter((result) => result.status === 'failed').length;
  const notRun = results.filter((result) => result.status === 'not-run');
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="blastproof" tests="${results.length + skipped.length}" failures="${failures}" skipped="${skipped.length + notRun.length}" time="${seconds(meta.durationMs)}">`,
    '  <properties>',
    // Absent rather than a placeholder (design no-score-when-nothing-ran, D2):
    // the action reads this property as its `score` output, and an empty output
    // is how it already says "no score". A sentinel would be a number to compare.
    ...(meta.score === undefined ? [] : [`    <property name="score" value="${meta.score}"/>`]),
    ...(meta.spend ? [`    <property name="llm_calls" value="${meta.spend.calls}"/>`] : []),
    // Omitted rather than emitted as zero when no call reported usage: a
    // property carrying 0 would be read by a pipeline as "this run spent no
    // tokens", which is a different claim from "the provider did not say".
    ...(meta.spend && meta.spend.callsWithUsage > 0
      ? [`    <property name="llm_tokens" value="${meta.spend.tokens}"/>`]
      : []),
    ...(meta.incomplete !== undefined
      ? [
          '    <property name="incomplete" value="true"/>',
          `    <property name="incomplete_reason" value="${escapeXml(meta.incomplete)}"/>`,
        ]
      : []),
    // Emitted as 0 too (design D2): unlike a token count nobody reported, 0 is
    // a true claim here, that the run printed no warning.
    ...replayProperties(results),
    ...repeatProperties(results),
    // Always, as `warnings` (design show-a-step-that-recovered, D3): 0 is a
    // true claim.
    `    <property name="recovered_steps" value="${recoveredCount(results)}"/>`,
    `    <property name="warnings" value="${warnings.length}"/>`,
    '  </properties>',
  ];

  for (const result of results) {
    if (result.status === 'not-run') {
      lines.push(
        `  <testcase classname="${escapeXml(relative(result.file))}" name="${escapeXml(caseName(result))}" time="0.000">`,
        `    <skipped message="${escapeXml(result.reason ?? 'not run: the run stopped before this test executed')}"/>`,
        '  </testcase>',
      );
      continue;
    }
    const open = `  <testcase classname="${escapeXml(relative(result.file))}" name="${escapeXml(caseName(result))}" time="${seconds(result.durationMs)}"`;
    if (result.status === 'passed') {
      // A recovered step is said where CI viewers show it (design D3).
      const recovered = recoveredLines(result);
      if (recovered.length === 0) {
        lines.push(`${open}/>`);
      } else {
        lines.push(`${open}>`);
        lines.push(`    <system-out>${escapeXml(recovered.join('\n'))}</system-out>`);
        lines.push('  </testcase>');
      }
      continue;
    }
    const reason = result.reason ?? 'test failed';
    const body = [
      ...(result.failedStep ? [`failing step: ${result.failedStep}`] : []),
      reason,
      // In the body only: the message is the verdict's reason (design say-what-the-browser-reported, D6).
      ...(result.browserReported ? ['', 'the browser reported:', ...result.browserReported.map((line) => `  ${line}`)] : []),
    ].join('\n');
    lines.push(`${open}>`);
    lines.push(`    <failure message="${escapeXml(reason)}">${escapeXml(body)}</failure>`);
    lines.push('  </testcase>');
  }

  for (const test of skipped) {
    lines.push(
      `  <testcase classname="${escapeXml(relative(test.path))}" name="${escapeXml(test.summary)}" time="0.000">`,
      '    <skipped message="no routes: declared, skipped by --impacted"/>',
      '  </testcase>',
    );
  }

  // After the cases, where the schema puts a suite's output; `system-err`
  // because that is where the run printed them.
  if (warnings.length > 0) {
    lines.push(`  <system-err>${escapeXml(warnings.map(warningText).join('\n\n'))}</system-err>`);
  }

  lines.push('</testsuite>', '');
  return lines.join('\n');
}

/** Writes the report, creating missing parent directories. Returns the path written. */
export async function writeJUnit(file: string, xml: string): Promise<string> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, xml, 'utf8');
    return file;
  } catch (error) {
    throw new ReportError(
      `Cannot write JUnit report to ${file}: ${fsReason(error)}. Check that the path is writable and is not a directory.`,
    );
  }
}
