import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';

// design run-a-test-n-times (#263): the flag reaches the run, and its limit holds.

const CLI = path.resolve('dist/cli.js');
const exec = promisify(execFile);
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-repeat-cli-'));
  await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
  await writeFile(
    path.join(dir, '.blastproof', 'config.yaml'),
    'base_url: http://localhost:1\nllm:\n  provider: openai\n  api_key_env: NONE\n',
  );
  await writeFile(path.join(dir, '.blastproof', 'tests', 'a.yaml'), 'summary: Cart\nsteps:\n  - verify it\n');
});

afterAll(() => rm(dir, { recursive: true, force: true }));

const cli = (repeat: string) => exec(process.execPath, [CLI, 'run', '--dry-run', '--repeat', repeat], { cwd: dir });

it('passes --repeat on to the run', async () => {
  expect((await cli('3')).stdout).toContain('3 runs each');
}, 30_000);

it('refuses more runs than the limit', async () => {
  await expect(cli('1001')).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('at most 1000') });
}, 30_000);
