import type { TestResult } from '../runner/executor.js';

/**
 * How one test's runs under `--repeat` came out (design run-a-test-n-times, D3).
 * `not-run` ones were stopped by the budget or the provider, and say nothing
 * about how steady the test is.
 */
export interface RepeatedTest {
  file: string;
  summary: string;
  priority: string;
  passed: number;
  failed: number;
  notRun: number;
  /** Of the runs that executed. */
  meanMs: number;
}

/** The repeated tests of a run, in the order they first ran; empty without `--repeat`. */
export function repeatedTests(results: readonly TestResult[]): RepeatedTest[] {
  const byFile = new Map<string, TestResult[]>();
  for (const result of results) {
    if (!result.run) continue;
    const runs = byFile.get(result.file);
    if (runs) runs.push(result);
    else byFile.set(result.file, [result]);
  }
  return [...byFile.values()].map((runs) => {
    const count = (status: TestResult['status']): number => runs.filter((run) => run.status === status).length;
    const [passed, failed, notRun] = [count('passed'), count('failed'), count('not-run')];
    const { file, summary, priority } = runs[0]!;
    const executed = runs.filter((run) => run.status !== 'not-run');
    const meanMs = executed.length === 0 ? 0 : executed.reduce((sum, run) => sum + run.durationMs, 0) / executed.length;
    return { file, summary, priority, passed, failed, notRun, meanMs };
  });
}

/** Passed in one run and failed in another: what `--repeat` is there to find. */
export function isMixed(test: RepeatedTest): boolean {
  return test.passed > 0 && test.failed > 0;
}

/** PASS, FAIL or MIXED over the runs that executed; NOT RUN when none did. */
export function repeatedLabel(test: RepeatedTest): 'PASS' | 'FAIL' | 'MIXED' | 'NOT RUN' {
  if (isMixed(test)) return 'MIXED';
  if (test.failed > 0) return 'FAIL';
  return test.passed > 0 ? 'PASS' : 'NOT RUN';
}

/** `4 of 5 passed`, over the runs that executed, and how many did not. */
export function repeatedCounts(test: RepeatedTest): string {
  const executed = test.passed + test.failed;
  if (executed === 0) return `${test.notRun} not run`;
  return `${test.passed} of ${executed} passed${test.notRun > 0 ? `, ${test.notRun} not run` : ''}`;
}

/** `run 3 of 5`, or nothing for a test that ran once. */
export function runTag(result: Pick<TestResult, 'run'>): string {
  return result.run ? `run ${result.run.number} of ${result.run.of}` : '';
}

/** Said when a test is mixed: the commonest cause that is not the verdict (D5). */
export const STATE_NOTE =
  'A test that writes data meets what its earlier runs left. If the application is not reset between runs, rule that out first.';
