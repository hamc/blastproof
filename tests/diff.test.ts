import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DiffError, getChangedFiles, getUncommittedFiles, uncommittedPaths } from '../src/diff.js';

let dir: string;
let git: SimpleGit;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-diff-'));
  git = simpleGit(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeRepoFile(relative: string, content: string): Promise<void> {
  const file = path.join(dir, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function commitAll(message: string): Promise<void> {
  await git.add('.');
  await git.commit(message);
}

/** Creates a repo with a base commit on the default branch; returns the base ref name. */
async function initRepo(): Promise<string> {
  await git.init();
  await git.addConfig('user.email', 'test@blastproof.dev');
  await git.addConfig('user.name', 'blastproof test');
  await writeRepoFile('src/cart/discount.ts', 'export const discount = 0;\n');
  await writeRepoFile('src/cart/old.ts', 'export const old = true;\n');
  await writeRepoFile('README.md', '# demo\n');
  await commitAll('base commit');
  const branches = await git.branchLocal();
  return branches.current;
}

describe('getChangedFiles', () => {
  it('returns repo-relative paths changed on the branch, including deletions', async () => {
    const base = await initRepo();
    await git.checkoutBranch('feature', base);
    await writeRepoFile('src/cart/discount.ts', 'export const discount = 20;\n');
    await rm(path.join(dir, 'src', 'cart', 'old.ts'));
    await writeRepoFile('src/cart/new.ts', 'export const fresh = true;\n');
    await commitAll('feature work');

    const files = await getChangedFiles(base, dir);
    expect(files).toEqual(['src/cart/discount.ts', 'src/cart/new.ts', 'src/cart/old.ts']);
  });

  it('reports renamed files by their new path', async () => {
    const base = await initRepo();
    await git.checkoutBranch('feature', base);
    await git.mv('src/cart/old.ts', 'src/cart/renamed.ts');
    await commitAll('rename old module');

    const files = await getChangedFiles(base, dir);
    expect(files).toEqual(['src/cart/renamed.ts']);
  });

  it('ignores files changed on the base ref after the branch point (three-dot)', async () => {
    const base = await initRepo();
    await git.checkoutBranch('feature', base);
    await writeRepoFile('src/cart/discount.ts', 'export const discount = 20;\n');
    await commitAll('feature work');

    await git.checkout(base);
    await writeRepoFile('docs/guide.md', '# unrelated base-side change\n');
    await commitAll('base moved on');
    await git.checkout('feature');

    const files = await getChangedFiles(base, dir);
    expect(files).toEqual(['src/cart/discount.ts']);
  });

  it('returns an empty list when the branch has no changes', async () => {
    const base = await initRepo();
    await git.checkoutBranch('feature', base);
    await expect(getChangedFiles(base, dir)).resolves.toEqual([]);
  });

  it('throws DiffError naming the ref for an invalid base ref', async () => {
    await initRepo();
    const err = await getChangedFiles('nonexistent-ref', dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DiffError);
    expect((err as Error).message).toContain('nonexistent-ref');
  });

  it('throws DiffError when cwd is not a git repository', async () => {
    const err = await getChangedFiles('main', dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DiffError);
    expect((err as Error).message).toMatch(/git repository/);
  });
});

describe('getUncommittedFiles', () => {
  it('sees a staged file, an unstaged edit and an untracked file', async () => {
    await initRepo();
    await writeRepoFile('src/cart/staged.ts', 'export const staged = true;\n');
    await git.add('src/cart/staged.ts');
    await writeRepoFile('src/cart/discount.ts', 'export const discount = 20;\n');
    await writeRepoFile('src/cart/untracked.ts', 'export const loose = true;\n');

    await expect(getUncommittedFiles(dir)).resolves.toEqual([
      'src/cart/discount.ts',
      'src/cart/staged.ts',
      'src/cart/untracked.ts',
    ]);
  });

  it('reports both paths of a rename', async () => {
    // A page that moved changes what covers the route it left as much as the
    // route it arrived at, and `status.files` carries the old path nowhere else.
    await initRepo();
    await git.mv('src/cart/old.ts', 'src/cart/moved.ts');

    await expect(getUncommittedFiles(dir)).resolves.toEqual([
      'src/cart/moved.ts',
      'src/cart/old.ts',
    ]);
  });

  it('does not report a gitignored file', async () => {
    await initRepo();
    await writeRepoFile('.gitignore', 'secrets/\n');
    await commitAll('ignore secrets');
    await writeRepoFile('secrets/key.txt', 'shh\n');

    await expect(getUncommittedFiles(dir)).resolves.toEqual([]);
  });

  it('is empty on a clean tree, which is every CI checkout', async () => {
    await initRepo();
    await expect(getUncommittedFiles(dir)).resolves.toEqual([]);
  });

  it('resolves to the failure rather than throwing outside a repository', async () => {
    // Design D7: a warning is an accessory to a run that has already computed
    // its diff, and must never be the thing that ends it. The gate needs to
    // know the tree was not read (fail-on-unmapped-sees-the-working-tree D3),
    // so the failure is returned, on one line.
    const loose = await mkdtemp(path.join(tmpdir(), 'blastproof-norepo-'));
    try {
      const result = await getUncommittedFiles(loose);
      expect(result).toEqual({ unreadable: expect.stringMatching(/not a git repository/i) });
      expect(uncommittedPaths(result)).toEqual([]);
      expect((result as { unreadable: string }).unreadable).not.toContain('\n');
    } finally {
      await rm(loose, { recursive: true, force: true });
    }
  });
});
