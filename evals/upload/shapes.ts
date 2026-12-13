/**
 * The upload action in a real Chromium, on the three shapes of file control
 * the design measured (design upload-a-file-the-test-declares, Context, D1,
 * D5). CI has no browser and the unit tests use a fake page, whose chooser
 * behaves however the fake says, so run this after a change to
 * `filechooser.ts`, the `upload` case or the chooser note:
 *
 *   npx tsx evals/upload/shapes.ts
 *
 * A scripted model, no provider: for each shape it uploads straight away, and
 * clicks first and then uploads. It fails when the input does not receive the
 * file, or when the note on the click differs from what the design records
 * (on the first two shapes, and not on the third).
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import type { AgentBrain } from '../../src/llm/brain.js';
import type { AgentAction } from '../../src/llm/schemas.js';
import type { PageLike } from '../../src/runner/actions.js';
import { executeTest, UNREQUESTED_CHOOSER_NOTE } from '../../src/runner/executor.js';
import { parseTestFile } from '../../src/runner/testfile.js';

const PAGE = `<label>Avatar <input type="file" id="a"></label>
<label class="btn">Import CSV<input type="file" id="h" style="display:none" multiple></label>
<button onclick="setTimeout(() => document.getElementById('x').click(), 0)">Attach file</button><input type="file" id="x" hidden>
<div id="out" role="status"></div>
<script>for (const id of ['a', 'h', 'x']) document.getElementById(id).addEventListener('change', (e) => {
  document.getElementById('out').textContent += id + ':' + [...e.target.files].map((f) => f.name).join(',') + ' ';
});</script>`;

/** Each shape, the input it fills, and whether a click on it is noted (design D5, measured). */
const SHAPES = [
  { role: 'button', name: 'Avatar', input: 'a', noted: true },
  { role: 'generic', name: 'Import CSV', input: 'h', noted: true },
  { role: 'button', name: 'Attach file', input: 'x', noted: false },
] as const;

const project = await mkdtemp(path.join(tmpdir(), 'blastproof-upload-'));
const browser = await chromium.launch();
const problems: string[] = [];
try {
  await mkdir(path.join(project, '.blastproof', 'tests'), { recursive: true });
  await writeFile(path.join(project, 'a.txt'), 'hello');
  const file = path.join(project, '.blastproof', 'tests', 'upload.yaml');
  await writeFile(file, 'summary: upload\nsteps:\n  - upload a.txt\nfiles: ["a.txt"]\n');
  const test = await parseTestFile(file, project);

  for (const shape of SHAPES) {
    for (const clickFirst of [false, true]) {
      const page = await browser.newPage();
      await page.route('http://app.test/**', (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
      const results: string[] = [];
      let step = 0;
      const brain: AgentBrain = {
        nextAction: async (input) => {
          if (input.lastResult) results.push(input.lastResult);
          const line = input.snapshot.split('\n').find((one) => one.includes(`${shape.role}`) && one.includes(shape.name));
          const target = { ref: /\[ref=(\w+)\]/.exec(line ?? '')?.[1], role: shape.role, name: shape.name };
          const upload: AgentAction = { action: 'upload', target, value: 'a.txt', reasoning: 'choose the file' };
          const script: AgentAction[] = [
            ...(clickFirst ? [{ action: 'click', target, reasoning: 'open the picker' } as AgentAction] : []),
            upload,
            { action: 'done', reasoning: 'uploaded' },
          ];
          return script[step++]!;
        },
        judge: async () => ({ pass: true, reason: 'not judged here' }) as never,
      };
      const result = await executeTest(page as unknown as PageLike, test, {
        brain,
        sessionDir: project,
        baseUrl: 'http://app.test/',
        timeoutMs: 3000,
      });
      const out = (await page.locator('#out').textContent()) ?? '';
      const label = `${shape.name}${clickFirst ? ', click first' : ''}`;
      console.log(`${label}: ${result.status}, ${out.trim() || 'no file received'}`);
      if (result.status !== 'passed' || !out.includes(`${shape.input}:a.txt`)) problems.push(`${label}: the input did not receive the file`);
      if (clickFirst && results[0]!.endsWith(UNREQUESTED_CHOOSER_NOTE) !== shape.noted) {
        problems.push(`${label}: the click was ${shape.noted ? 'not ' : ''}noted, which the design records otherwise`);
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
  await rm(project, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('all shapes uploaded');
