import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';

export class DiffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiffError';
  }
}

/**
 * A file name safe to print. One can hold a terminal's escape codes or reverse
 * the text around it, and a pull request chooses the names in its diff. No
 * `routes:` or `ignore:` glob is written with such a character.
 */
export function printable(file: string): string {
  return file.replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\uFFFD');
}

function toDiffError(error: unknown, baseRef: string): DiffError {
  const message = error instanceof Error ? error.message : String(error);
  if (/not a git repository/i.test(message)) {
    return new DiffError(
      'Cannot compute diff: not inside a git repository. Run blastproof from within your project repository.',
    );
  }
  if (/no merge base/i.test(message)) {
    return new DiffError(
      `Cannot compute diff against '${baseRef}': no common merge-base with HEAD (shallow clone?). Fetch more history, e.g. \`git fetch --deepen\` or set fetch-depth: 0 in actions/checkout.`,
    );
  }
  if (/unknown revision|ambiguous argument|bad revision|invalid object name/i.test(message)) {
    return new DiffError(
      `Cannot compute diff: base ref '${baseRef}' does not exist in this repository. Fetch it first (e.g. \`git fetch origin ${baseRef}\`) or pass a valid --base ref.`,
    );
  }
  return new DiffError(`Cannot compute diff against '${baseRef}': ${message}`);
}

/**
 * Returns the sorted repo-relative paths of files changed on the current branch
 * relative to `baseRef` (`git diff <baseRef>...HEAD`, three-dot merge-base
 * semantics): added, modified, deleted and renamed files, paths only.
 * Throws DiffError with an actionable message on invalid refs, non-repo cwd
 * or a missing merge-base (e.g. shallow CI clone).
 */
export async function getChangedFiles(
  baseRef: string,
  cwd: string = process.cwd(),
): Promise<string[]> {
  try {
    const summary = await simpleGit({ baseDir: cwd, config: ['core.quotepath=off'] }).diffSummary(['--name-only', `${baseRef}...HEAD`]);
    return summary.files.map((file) => printable(file.file)).sort();
  } catch (error) {
    throw toDiffError(error, baseRef);
  }
}

/**
 * Returns the sorted repo-relative paths changed in the working tree: staged,
 * unstaged, untracked and renamed, with `.gitignore` already applied by git.
 *
 * These are exactly the paths `getChangedFiles` cannot see. `<base>...HEAD`
 * compares two commits, so nothing that has not been committed is in it — which
 * is the right comparison in CI, where everything is, and the wrong one on the
 * machine the change is being written on (#99).
 *
 * A rename contributes both of its paths (`from` and `to`): a page that moved
 * changes what covers the route it left as much as the route it arrived at.
 *
 * Resolves to `{ unreadable }` rather than throwing (design D7). Callers reach
 * this after `getChangedFiles` has already succeeded, so the repository exists
 * and the ref resolved. The warning reads a failure as nothing to report, since
 * a warning must never end a run. `--fail-on-unmapped` reads it as a block,
 * because a list it could not read cannot back its claim that nothing is
 * unclassified (fail-on-unmapped-sees-the-working-tree D3).
 *
 * `except`, an absolute path, is left out: the report this run is writing.
 */
export async function getUncommittedFiles(cwd: string = process.cwd(), except?: string): Promise<UncommittedFiles> {
  try {
    const status = await simpleGit(cwd).status();
    const own = except === undefined ? undefined : await repositoryPath(cwd, except);
    const paths = new Set<string>();
    for (const file of status.files) {
      paths.add(printable(file.path.replace(/\\/g, '/')));
      // simple-git carries the pre-rename path here and nowhere else in `files`.
      const from = (file as { from?: string }).from;
      if (from) paths.add(printable(from.replace(/\\/g, '/')));
    }
    if (own !== undefined) paths.delete(own);
    return [...paths].sort();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { unreadable: message.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? 'git status failed' };
  }
}

/** `file` as `git status` names it: from the repository's root, wherever in it the project is, with links resolved. */
async function repositoryPath(cwd: string, file: string): Promise<string> {
  const root = await realpath((await simpleGit(cwd).revparse(['--show-toplevel'])).trim());
  const real = path.join(await realpath(path.dirname(file)), path.basename(file));
  return printable(path.relative(root, real).split(path.sep).join('/'));
}

/** The working tree's changed paths, or why they could not be read. */
export type UncommittedFiles = string[] | { unreadable: string };

/** The paths of `files`, or none when the working tree could not be read. */
export function uncommittedPaths(files: UncommittedFiles): string[] {
  return Array.isArray(files) ? files : [];
}
