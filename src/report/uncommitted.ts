import type { BlastproofConfig } from '../config.js';
import { mapImpact } from '../impact.js';
import type { ImportGraph } from '../imports.js';
import { emitWarning, type RunWarning } from './warnings.js';

/**
 * Prints the working-tree changes the diff excluded, to stderr (design D2).
 *
 * `--impacted` selects from `git diff <base>...HEAD`, which sees only commits.
 * A run against a dirty tree therefore reports no affected routes, selects
 * nothing and exits 0 without ever saying what it did not look at (#99).
 * `--fail-on-unmapped` reads the diff's files, so it now also counts what
 * `unclassifiedUncommitted` returns (fail-on-unmapped-sees-the-working-tree).
 *
 * The report names routes and decides nothing (design D2). `-> /login` tells a
 * reader that a journey they have tests for went untested; the file name alone
 * leaves them to work that out. Selecting from the working tree is a separate
 * decision (#99's second half) and this deliberately does not make it.
 *
 * Two classes stay silent (design D3), because a warning that fires on every
 * run stops being read:
 *
 * - a file `ignore:` matches — the user has already declared it cannot affect a
 *   page, and re-reporting it here would contradict our own vocabulary
 * - a file already in the diff — `--impacted` selects at route granularity, so
 *   its routes are in the selection regardless of an extra uncommitted edit
 *
 * Classification goes through `mapImpact` one file at a time, the same idiom
 * `plan` already uses to attribute files to routes. Reusing the one classifier
 * is what makes it impossible for this warning to disagree with the impact
 * report printed beside it.
 *
 * Non-fatal: the warning changes no exit code and no selection. The one gate
 * that reads the same files is `--fail-on-unmapped`, which takes them from
 * `unclassifiedUncommitted`, not from this warning. `run` passes its
 * list of warnings so the reports carry it too; `plan` writes no report.
 */
export function printUncommitted(
  uncommitted: string[],
  changedFiles: string[],
  config: Pick<BlastproofConfig, 'routes' | 'ignore'>,
  baseRef: string,
  into?: RunWarning[],
  graph?: ImportGraph,
): void {
  emitWarning(uncommittedWarning(uncommitted, changedFiles, config, baseRef, graph), into);
}

/** The warning `printUncommitted` prints, or none when nothing was left out. */
export function uncommittedWarning(
  uncommitted: string[],
  changedFiles: string[],
  config: Pick<BlastproofConfig, 'routes' | 'ignore'>,
  baseRef: string,
  graph?: ImportGraph,
): RunWarning | undefined {
  const findings = classifyUncommitted(uncommitted, changedFiles, config, graph);
  if (findings.length === 0) return undefined;

  return {
    kind: 'uncommitted',
    title: `warning: ${findings.length} file(s) changed in the working tree are not in the diff against '${baseRef}':`,
    lines: [
      ...findings.map(({ file, impact }) =>
        impact.affectedRoutes.length > 0
          ? `  ${file} -> ${impact.affectedRoutes.join(', ')}${impact.unmappedFiles.length > 0 ? '  (by import; matched by no routes: or ignore: glob)' : ''}`
          : `  ${file}  (matched by no routes: or ignore: glob)`,
      ),
      'Nothing above was considered. Commit or stash them to include them.',
    ],
    spaced: true,
  };
}

/**
 * The uncommitted files no `routes:` or `ignore:` glob classifies: the ones the
 * warning names as "matched by no routes: or ignore: glob", and the ones
 * `--fail-on-unmapped` counts (fail-on-unmapped-sees-the-working-tree D1). One
 * classification for both, so the warning and the gate cannot disagree.
 */
export function unclassifiedUncommitted(
  uncommitted: string[],
  changedFiles: string[],
  config: Pick<BlastproofConfig, 'routes' | 'ignore'>,
): string[] {
  return classifyUncommitted(uncommitted, changedFiles, config)
    .filter(({ impact }) => impact.unmappedFiles.length > 0)
    .map(({ file }) => file);
}

/** Uncommitted files outside the diff and outside `ignore:`, each with its impact. */
function classifyUncommitted(
  uncommitted: string[],
  changedFiles: string[],
  config: Pick<BlastproofConfig, 'routes' | 'ignore'>,
  graph?: ImportGraph,
): { file: string; impact: ReturnType<typeof mapImpact> }[] {
  const inDiff = new Set(changedFiles.map((file) => file.replace(/\\/g, '/')));
  const routes = config.routes ?? {};
  const ignore = config.ignore ?? [];
  return uncommitted
    .filter((file) => !inDiff.has(file))
    .map((file) => ({ file, impact: mapImpact([file], routes, ignore, graph) }))
    .filter(({ impact }) => impact.ignoredFiles.length === 0);
}
