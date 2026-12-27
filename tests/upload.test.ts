import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentBrain } from '../src/llm/brain.js';
import { agentSystemPrompt, agentUserPrompt, type AgentIterationInput } from '../src/llm/prompts.js';
import { agentActionSchema, parseAgentAction, type AgentAction } from '../src/llm/schemas.js';
import { performAction, type LocatorLike, type PageLike } from '../src/runner/actions.js';
import { executeTest, UNREQUESTED_CHOOSER_NOTE, type ExecutorEvent } from '../src/runner/executor.js';
import { FileChooserWatch, watchFileChoosers, type FileChooserLike } from '../src/runner/filechooser.js';
import { StepRecovery } from '../src/runner/recovery.js';
import { parseTestFile, TestFileError, type TestFile } from '../src/runner/testfile.js';

// Design upload-a-file-the-test-declares.

let root: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bp-upload-'));
  outside = await mkdtemp(path.join(tmpdir(), 'bp-outside-'));
  await mkdir(path.join(root, '.blastproof', 'tests'), { recursive: true });
  await mkdir(path.join(root, '.blastproof', 'fixtures'), { recursive: true });
  await writeFile(path.join(root, '.blastproof', 'fixtures', 'avatar.png'), 'png');
  await writeFile(path.join(root, '.blastproof', 'fixtures', 'other.png'), 'png');
  await writeFile(path.join(outside, 'id_rsa'), 'secret');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

async function testWithFiles(files: unknown): Promise<string> {
  const file = path.join(root, '.blastproof', 'tests', 'upload.yaml');
  await writeFile(file, `summary: upload\nsteps:\n  - upload the avatar\nfiles: ${JSON.stringify(files)}\n`);
  return file;
}

describe('files: in a test file (D2)', () => {
  it('is absent when the test declares none', async () => {
    const file = path.join(root, '.blastproof', 'tests', 'plain.yaml');
    await writeFile(file, 'summary: plain\nsteps:\n  - open the page\n');
    expect((await parseTestFile(file)).files).toBeUndefined();
  });

  it('resolves each entry against the project root, keeping it as written', async () => {
    const test = await parseTestFile(await testWithFiles(['.blastproof/fixtures/avatar.png']));
    expect(test.files).toHaveLength(1);
    expect(test.files![0]!.declared).toBe('.blastproof/fixtures/avatar.png');
    expect(test.files![0]!.absolute.endsWith(path.join('.blastproof', 'fixtures', 'avatar.png'))).toBe(true);
  });

  it('takes the root the caller gives', async () => {
    const elsewhere = await mkdtemp(path.join(tmpdir(), 'bp-test-'));
    try {
      const file = path.join(elsewhere, 'upload.yaml');
      await writeFile(file, 'summary: upload\nsteps:\n  - upload\nfiles: [".blastproof/fixtures/avatar.png"]\n');
      expect((await parseTestFile(file, root)).files).toHaveLength(1);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  const refused: [string, () => unknown, RegExp][] = [
    ['an absolute path', () => [path.join(outside, 'id_rsa')], /absolute path/],
    ['a path that leaves the project', () => [path.relative(root, path.join(outside, 'id_rsa'))], /outside the project/],
    ['a file that does not exist', () => ['.blastproof/fixtures/missing.png'], /does not exist/],
    ['a directory', () => ['.blastproof/fixtures'], /is not a file/],
    ['an entry listed twice', () => ['.blastproof/fixtures/avatar.png', '.blastproof/fixtures/avatar.png'], /listed twice/],
    ['the project root itself', () => ['.'], /outside the project/],
  ];
  for (const [what, files, reason] of refused) {
    it(`refuses ${what}, naming the test file and the entry`, async () => {
      const file = await testWithFiles(files());
      const error = await parseTestFile(file).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TestFileError);
      expect((error as Error).message).toContain(file);
      expect((error as Error).message).toMatch(reason);
    });
  }

  it('refuses a symbolic link to a file outside the project', async () => {
    await symlink(path.join(outside, 'id_rsa'), path.join(root, '.blastproof', 'fixtures', 'key.png'));
    const error = await parseTestFile(await testWithFiles(['.blastproof/fixtures/key.png'])).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/outside the project/);
  });

  it('refuses a file git ignores, and one inside .git', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, '.gitignore'), '.env\n');
    await writeFile(path.join(root, '.env'), 'TOKEN=secret');
    const ignored = await parseTestFile(await testWithFiles(['.env'])).catch((e: unknown) => e);
    expect((ignored as Error).message).toMatch(/ignored by git/);
    const config = await parseTestFile(await testWithFiles(['.git/config'])).catch((e: unknown) => e);
    expect((config as Error).message).toMatch(/inside \.git/);
    expect((await parseTestFile(await testWithFiles(['.blastproof/fixtures/avatar.png']))).files).toHaveLength(1);
  });

  it('accepts a file whose name starts with two dots', async () => {
    await writeFile(path.join(root, '..notes.csv'), 'a,b');
    expect((await parseTestFile(await testWithFiles(['..notes.csv']))).files).toHaveLength(1);
  });
});

describe('the upload action in the schema', () => {
  it('is an action the model may return', () => {
    const wire = agentActionSchema.parse({
      action: 'upload',
      target: { ref: 'e1', role: 'button', name: 'Avatar' },
      value: 'a.png',
      reasoning: 'r',
      expectation: null,
    });
    expect(parseAgentAction(wire).success).toBe(true);
  });

  it('is named in the system prompt', () => {
    expect(agentSystemPrompt()).toContain('Use "upload" to choose a file');
  });
});

const upload = (value: string | undefined, name = 'Avatar'): AgentAction => ({
  action: 'upload',
  target: { role: 'button', name },
  ...(value === undefined ? {} : { value }),
  reasoning: 'r',
});

describe('which uploads are refused (D3, D4)', () => {
  const files = ['fixtures/a.png', 'fixtures/b.png'];

  it('refuses every upload in a test with no files, saying so', () => {
    expect(new StepRecovery('upload the avatar').refusalFor(upload('fixtures/a.png'))).toMatch(/declares no files/);
  });

  it('refuses a file the test does not declare, listing the declared ones', () => {
    const refusal = new StepRecovery('upload the avatar', undefined, files).refusalFor(upload('fixtures/c.png'));
    expect(refusal).toMatch(/not one of this test's files/);
    expect(refusal).toContain('fixtures/a.png, fixtures/b.png');
  });

  it('refuses a value that differs from the declared one only in case', () => {
    expect(new StepRecovery('upload', undefined, files).refusalFor(upload('Fixtures/a.png'))).toBeDefined();
  });

  it('allows a declared file', () => {
    expect(new StepRecovery('upload the avatar', undefined, files).refusalFor(upload('fixtures/a.png'))).toBeUndefined();
  });

  it('refuses the same file to the same control twice in a step', () => {
    const recovery = new StepRecovery('upload the avatar', undefined, files);
    recovery.record(upload('fixtures/a.png'), 'upload', 'ok');
    expect(recovery.refusalFor(upload('fixtures/a.png'))).toMatch(/refused/);
  });

  it('refuses the same upload again on a page the first one changed', () => {
    const recovery = new StepRecovery('upload the avatar', undefined, files);
    recovery.observe('- generic: Add a photo\n- text: No photo chosen');
    recovery.record(upload('fixtures/a.png'), 'upload', 'ok');
    recovery.observe('- generic: Add a photo\n- text: "Chosen: a.png"');
    expect(recovery.refusalFor(upload('fixtures/a.png'))).toMatch(/refused/);
  });

  it('allows another file to the same control, and the same file to another control', () => {
    const recovery = new StepRecovery('upload both files', undefined, files);
    recovery.record(upload('fixtures/a.png'), 'upload', 'ok');
    expect(recovery.refusalFor(upload('fixtures/b.png'))).toBeUndefined();
    expect(recovery.refusalFor(upload('fixtures/a.png', 'Cover'))).toBeUndefined();
  });

  it('refuses an upload in a verification step', () => {
    const refusal = new StepRecovery('verify the avatar shows a.png', undefined, files).refusalFor(upload('fixtures/a.png'));
    expect(refusal).toMatch(/only verifies/);
  });
});

describe('the step prompt (D3)', () => {
  const input: AgentIterationInput = { step: 'upload the avatar', snapshot: '- button "Avatar"', retriesLeft: 3, iterationsLeft: 10 };

  it('lists the declared files', () => {
    const prompt = agentUserPrompt({ ...input, files: ['fixtures/a.png', 'fixtures/b.png'] });
    expect(prompt).toContain('Files this test can upload');
    expect(prompt).toContain('- fixtures/a.png\n- fixtures/b.png');
  });

  it('is unchanged for a test with none', () => {
    expect(agentUserPrompt({ ...input, files: [] })).toBe(agentUserPrompt(input));
    expect(agentUserPrompt(input)).toBe(
      'Current step: upload the avatar\n\nPage accessibility snapshot:\n- button "Avatar"\n\n' +
        'Budget: 3 failed attempts left, 10 actions left for this step.\nWhat is the single next action?',
    );
  });
});

/** A page whose one button opens a chooser on click, now or in a later task, or never. */
class ChooserPage implements PageLike {
  readonly chosen: string[] = [];
  listener: ((chooser: FileChooserLike) => void) | undefined;
  opens: 'now' | 'later' | 'never' = 'now';
  clickMs = 0;
  clicks = 0;
  keyboard = { press: async (): Promise<void> => {} };

  private open(): void {
    const chooser: FileChooserLike = { setFiles: async (file) => void this.chosen.push(file) };
    if (this.opens === 'now') this.listener?.(chooser);
    if (this.opens === 'later') setTimeout(() => this.listener?.(chooser), 20);
  }

  on(event: string, listener: (chooser: FileChooserLike) => void): void {
    if (event === 'filechooser') this.listener = listener;
  }
  off(event: string): void {
    if (event === 'filechooser') this.listener = undefined;
  }
  locator(): LocatorLike {
    return {
      click: async () => {
        this.clicks++;
        if (this.clickMs > 0) await new Promise((resolve) => setTimeout(resolve, this.clickMs));
        this.open();
      },
      hover: async () => {},
      scrollIntoViewIfNeeded: async () => {},
      fill: async () => {},
      press: async () => {},
      selectOption: async () => undefined,
      waitFor: async () => {},
      count: async () => 1,
    };
  }
  async goto(): Promise<void> {}
  async screenshot(): Promise<void> {}
  url(): string {
    return 'http://app.test/';
  }
  async waitForLoadState(): Promise<void> {}
}

describe('performing an upload (D1)', () => {
  const files = [{ declared: 'fixtures/a.png', absolute: '/abs/fixtures/a.png' }];
  const ctx = (page: ChooserPage, timeout = 200) => ({
    baseUrl: 'http://app.test/',
    resolveTimeoutMs: timeout,
    uploads: { files, choosers: watchFileChoosers(page) },
  });
  const action: AgentAction = { ...upload('fixtures/a.png'), target: { ref: 'e1', role: 'button', name: 'Avatar' } };

  it('gives the chooser the click opens the declared file', async () => {
    const page = new ChooserPage();
    expect(await performAction(page, action, ctx(page))).toBe('ok: uploaded fixtures/a.png to role=button name="Avatar"');
    expect(page.chosen).toEqual(['/abs/fixtures/a.png']);
  });

  it('waits for a chooser opened after the click returns', async () => {
    const page = new ChooserPage();
    page.opens = 'later';
    await performAction(page, action, ctx(page));
    expect(page.chosen).toEqual(['/abs/fixtures/a.png']);
  });

  it('bounds the wait from when the click returns, not from before it', async () => {
    const page = new ChooserPage();
    page.opens = 'later';
    page.clickMs = 80;
    await performAction(page, action, ctx(page, 40));
    expect(page.chosen).toEqual(['/abs/fixtures/a.png']);
  });

  it('fails when the element opens no chooser', async () => {
    const page = new ChooserPage();
    page.opens = 'never';
    await expect(performAction(page, action, ctx(page, 30))).rejects.toThrow(/was clicked and opened no file chooser, so nothing was uploaded/);
  });

  it('fails without the declared files', async () => {
    const page = new ChooserPage();
    await expect(performAction(page, action, { baseUrl: 'http://app.test/' })).rejects.toThrow(/nothing was uploaded/);
    expect(page.chosen).toEqual([]);
  });

  it('does not substitute a placeholder in the value', async () => {
    const page = new ChooserPage();
    const placeholder = { ...action, value: '{{env.FILE}}' };
    await expect(
      performAction(page, placeholder, { ...ctx(page), resolveValue: () => 'fixtures/a.png' }),
    ).rejects.toThrow(/not one of this test's files/);
  });
});

describe('a chooser nobody asked for (D5)', () => {
  it('is noted once and given no file', () => {
    const watch = new FileChooserWatch();
    let chosen = false;
    watch.receive({ setFiles: async () => void (chosen = true) });
    expect(watch.takeUnrequested()).toBe(true);
    expect(watch.takeUnrequested()).toBe(false);
    expect(chosen).toBe(false);
  });

  it('is told to the model after the click that opened it, and an upload then answers the next', async () => {
    const page = new ChooserPage();
    page.opens = 'now';
    const inputs: AgentIterationInput[] = [];
    const script: AgentAction[] = [
      { action: 'click', target: { ref: 'e1', role: 'button', name: 'Avatar' }, reasoning: 'open it' },
      { action: 'upload', target: { ref: 'e1', role: 'button', name: 'Avatar' }, value: '.blastproof/fixtures/avatar.png', reasoning: 'choose' },
      { action: 'done', reasoning: 'uploaded' },
    ];
    const brain: AgentBrain = {
      nextAction: async (input) => {
        inputs.push(input);
        return script.shift()!;
      },
      judge: async () => ({ pass: true, reason: 'ok', outcome: 'ok', seen: 'page' }) as never,
    };
    const test: TestFile = {
      ...(await parseTestFile(await testWithFiles(['.blastproof/fixtures/avatar.png']))),
    };
    const events: ExecutorEvent[] = [];
    const result = await executeTest(page, test, {
      brain,
      sessionDir: root,
      baseUrl: 'http://app.test/',
      timeoutMs: 500,
      renderWatchMs: 0,
      snapshot: async () => '- button "Avatar" [ref=e1]',
      onEvent: (event) => events.push(event),
    });
    expect(result.status).toBe('passed');
    expect(inputs[0]!.files).toEqual(['.blastproof/fixtures/avatar.png']);
    expect(inputs[1]!.lastResult).toBe(`ok: clicked role=button name="Avatar" (after it, the page did not change at all)${UNREQUESTED_CHOOSER_NOTE}`);
    expect(inputs[2]!.lastResult).toEqual(expect.stringMatching(/^ok: uploaded \.blastproof\/fixtures\/avatar\.png to role=button name="Avatar"/));
    expect(page.chosen).toHaveLength(1);
    expect(page.chosen[0]!.endsWith(path.join('.blastproof', 'fixtures', 'avatar.png'))).toBe(true);
  });
});

describe('an upload whose click opened no chooser', () => {
  it('refuses clicking or uploading to that element again, and a done with nothing uploaded', async () => {
    const page = new ChooserPage();
    page.opens = 'never';
    const inputs: AgentIterationInput[] = [];
    const target = { ref: 'e1', role: 'button', name: 'Request return' };
    const script: AgentAction[] = [
      { action: 'upload', target, value: '.blastproof/fixtures/avatar.png', reasoning: 'r' },
      { action: 'click', target, reasoning: 'submit' },
      { action: 'upload', target, value: '.blastproof/fixtures/avatar.png', reasoning: 'again' },
      { action: 'done', reasoning: 'uploaded' },
      { action: 'fail', reasoning: 'stop' },
    ];
    const brain: AgentBrain = {
      nextAction: async (input) => {
        inputs.push(input);
        return script.shift()!;
      },
      judge: async () => ({ pass: true, reason: 'ok' }) as never,
    };
    const test = await parseTestFile(await testWithFiles(['.blastproof/fixtures/avatar.png']));
    await executeTest(page, test, {
      brain,
      sessionDir: root,
      baseUrl: 'http://app.test/',
      timeoutMs: 50,
      maxRetries: 10,
      renderWatchMs: 0,
      snapshot: async () => '- button "Request return" [ref=e1]',
    });
    expect(inputs[1]!.lastResult).toMatch(/was clicked and opened no file chooser/);
    expect(inputs[2]!.lastResult).toMatch(/^refused: nothing was done, because your upload to this element already clicked it/);
    expect(inputs[3]!.lastResult).toMatch(/^refused: nothing was uploaded, because this element was already clicked/);
    // Nothing was uploaded, so the step does not close on the model's word.
    expect(inputs[4]!.lastResult).toMatch(/^refused: nothing succeeded during this step/);
    expect(page.clicks).toBe(1);
  });
});
