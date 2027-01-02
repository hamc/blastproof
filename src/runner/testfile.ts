import { execFile } from 'node:child_process';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { deviceSchema } from '../config.js';
import { parseYamlOrExplain, type CutText } from '../yaml.js';

export const TESTS_RELATIVE_DIR = path.join('.blastproof', 'tests');

const prioritySchema = z.enum(['P0', 'P1', 'P2']);
export type Priority = z.infer<typeof prioritySchema>;

const testFileSchema = z.object({
  summary: z.string().min(1),
  steps: z.array(z.string().min(1)).min(1),
  priority: prioritySchema.default('P1'),
  tags: z.array(z.string()).default([]),
  setup: z.array(z.string().min(1)).optional(),
  routes: z.array(z.string()).default([]),
  auth: z.union([z.boolean(), z.string().min(1)]).default(true),
  device: deviceSchema.optional(),
  files: z.array(z.string().min(1)).optional(),
});

export interface TestFile {
  /** Path relative to the project root, e.g. `.blastproof/tests/app-load.yaml`. */
  path: string;
  summary: string;
  steps: string[];
  priority: Priority;
  tags: string[];
  setup?: string[];
  /** Routes/URLs this test covers, used by `run --impacted` for impact matching. */
  routes: string[];
  /**
   * Whether this test runs with the configured authenticated session (default true).
   * A login test must set `false`, or it would start already signed in. A name is
   * a role under the config's `auth.roles` (design sign-in-as-a-named-role, D2).
   */
  auth: boolean | string;
  /** The device this test runs as instead of `browser.device` (spec device-emulation). */
  device?: string;
  /**
   * The files the test may upload, as written and where each is on disk
   * (design upload-a-file-the-test-declares, D2). Absent when it declares none.
   */
  files?: DeclaredFile[];
  /** Where a YAML comment cut a sentence short (design say-when-a-comment-cuts-a-step). Absent when none did. */
  cuts?: CutText[];
}

/** A `files:` entry: the path as the test wrote it, which the model names, and the checked file it resolves to. */
export interface DeclaredFile {
  declared: string;
  absolute: string;
}

export class TestFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TestFileError';
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
}

/** A test's own text. The schema drops every other key, so nothing under one runs. */
function isTestSentence(keys: readonly string[]): boolean {
  return keys.length === 1 && ['summary', 'setup', 'steps'].includes(keys[0]!);
}

/** Parses and validates a single YAML test file. Throws TestFileError naming file and field. */
export async function parseTestFile(filePath: string, root?: string): Promise<TestFile> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    throw new TestFileError(`Cannot read test file: ${filePath}`);
  }

  let data: unknown;
  let cuts: CutText[] = [];
  try {
    const parsed = parseYamlOrExplain(raw, filePath, isTestSentence);
    data = parsed.data;
    cuts = parsed.cuts;
    for (const warning of parsed.warnings) console.warn(`warning: ${warning}`);
  } catch (error) {
    throw new TestFileError((error as Error).message);
  }

  const result = testFileSchema.safeParse(data ?? {});
  if (!result.success) {
    throw new TestFileError(`Invalid test file ${filePath}:\n${formatIssues(result.error)}`);
  }

  const { files, ...fields } = result.data;
  const test: TestFile = { path: filePath, ...fields, ...(cuts.length > 0 ? { cuts } : {}) };
  if (files === undefined) return test;
  return { ...test, files: await checkFiles(files, filePath, root ?? projectRootOf(filePath)) };
}

/**
 * The project root a test file belongs to: the directory holding the
 * `.blastproof/tests` it is under, or the working directory for a file outside
 * one.
 */
function projectRootOf(filePath: string): string {
  const absolute = path.resolve(filePath);
  const marker = `${path.sep}${TESTS_RELATIVE_DIR}${path.sep}`;
  const at = absolute.lastIndexOf(marker);
  return at === -1 ? process.cwd() : absolute.slice(0, at);
}

/**
 * Checks each `files:` entry when the test loads (design
 * upload-a-file-the-test-declares, D2): relative, inside the project root once
 * symbolic links are followed, an existing regular file, and not repeated. An
 * upload sends the file's content to the application, and a test file can come
 * from a pull request, so nothing outside the repository can be named.
 */
async function checkFiles(entries: string[], filePath: string, root: string): Promise<DeclaredFile[]> {
  const refuse = (entry: string, why: string): never => {
    throw new TestFileError(`Invalid test file ${filePath}:\n  - files: "${entry}" ${why}`);
  };
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    throw new TestFileError(`Invalid test file ${filePath}:\n  - files: the project root ${root} cannot be read`);
  }
  const seen = new Set<string>();
  const checked: DeclaredFile[] = [];
  for (const entry of entries) {
    if (path.isAbsolute(entry)) refuse(entry, 'is an absolute path; give it relative to the project root');
    if (seen.has(entry)) refuse(entry, 'is listed twice');
    seen.add(entry);
    let absolute: string;
    try {
      absolute = await realpath(path.join(realRoot, entry));
    } catch {
      return refuse(entry, 'does not exist; paths are relative to the project root');
    }
    const relative = path.relative(realRoot, absolute);
    if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      refuse(entry, 'is outside the project; a test can upload only files inside it');
    }
    if (!(await stat(absolute)).isFile()) refuse(entry, 'is not a file');
    // Inside the project is not enough (review): `.env`, a captured session
    // and `.git/config` are there too, and git ignores all but the last.
    if (relative.split(path.sep).includes('.git')) refuse(entry, 'is inside .git; a test cannot upload it');
    if (await ignoredByGit(realRoot, relative)) {
      refuse(entry, 'is ignored by git, where credentials such as .env or a captured session live; upload a file the repository can hold');
    }
    checked.push({ declared: entry, absolute });
  }
  return checked;
}

const run = promisify(execFile);

/**
 * Whether git ignores `relative` in `root`'s repository. A file git tracks is
 * not ignored, whatever the patterns say. Outside a repository, or without
 * git, nothing is ignored, and the other checks still hold.
 */
async function ignoredByGit(root: string, relative: string): Promise<boolean> {
  try {
    await run('git', ['check-ignore', '-q', '--', relative], { cwd: root });
    return true;
  } catch {
    return false;
  }
}

/** Recursively discovers `.yaml`/`.yml` test files under `dir`, in sorted path order. */
export async function discoverTestFiles(root: string): Promise<string[]> {
  const found: string[] = [];

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (/\.ya?ml$/i.test(entry.name)) {
        found.push(full);
      }
    }
  }

  await walk(root);
  return found.sort();
}
