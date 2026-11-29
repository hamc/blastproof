import type { TestResult } from '../runner/executor.js';

/**
 * What a passed test's recovered steps say, one pair of lines per step (design
 * show-a-step-that-recovered, D3): the console and JUnit print the same words,
 * so the two cannot disagree. Empty for a test with none.
 */
export function recoveredLines(result: TestResult): string[] {
  if (result.status !== 'passed') return [];
  return result.steps.flatMap((step) =>
    step.recovered === undefined
      ? []
      : [
          `step passed after ${attempts(step.recovered.attempts)}: ${step.step}`,
          // Its first line: a browser error carries a call log under it,
          // which the HTML report keeps (design D2).
          `first: ${step.recovered.first.split(/\r?\n/).find((line) => line.trim() !== '') ?? ''}`,
        ],
  );
}

/** "1 failed attempt", "2 failed attempts". */
export function attempts(count: number): string {
  return `${count} failed attempt${count === 1 ? '' : 's'}`;
}

/** How many steps of the run are recovered. */
export function recoveredCount(results: TestResult[]): number {
  return results.reduce((sum, result) => sum + (result.status === 'passed' ? result.steps.filter((step) => step.recovered).length : 0), 0);
}
