/**
 * What a real Chromium reports, through the executor (design
 * say-what-the-browser-reported, D2–D5). The unit tests imitate its events, so
 * run this after a change to `reported.ts`:
 *
 *   npx tsx evals/reported/shapes.ts
 *
 * A scripted model, no provider: the first step clicks one button, and the
 * second fails.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import type { AgentBrain } from '../../src/llm/brain.js';
import type { PageLike } from '../../src/runner/actions.js';
import { executeTest } from '../../src/runner/executor.js';
import { indexRefs } from '../../src/runner/snapshot.js';
import type { TestFile } from '../../src/runner/testfile.js';

const BUTTONS: Record<string, string> = {
  Order: "fetch('/api/orders?token=s3cr3t', { method: 'POST' })",
  Throw: 'setTimeout(() => { const cart = undefined; cart.total })',
  'Throw text': "setTimeout(() => { throw 'plain text' })",
  Reject: "Promise.reject(new RangeError('out of stock'))",
  Log: "console.error('checkout failed', { code: 7 }, new Error('inner'))",
  'Long token': "console.error('failed', { token: 'k3y'.repeat(80) })",
  'Not JSON': "setTimeout(() => JSON.parse('hunter2-longer-than-v8-quotes-whole-in-its-message'))",
  Images: "for (const n of [1, 2, 3, 4]) new Image().src = '/404/' + n; setTimeout(() => fetch('/api/orders', { method: 'POST' }), 50)",
  Refused: "fetch('/drop').catch(() => {})",
  Foreign: "const s = document.createElement('script'); s.src = 'OUTSIDE/ad.js'; document.body.append(s)",
  'Foreign API': "fetch('OUTSIDE/api').catch(() => {})",
  Popup: "window.open('/popup')",
  Leave: "fetch('/slow'); location.href = '/next'",
};

async function listen(handler: http.RequestListener): Promise<{ server: http.Server; origin: string }> {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const outside = await listen((req, res) => {
  if (req.url === '/ad.js') {
    res.setHeader('content-type', 'text/javascript');
    res.end("console.error('AD TEXT'); throw new Error('AD ERROR')");
    return;
  }
  res.statusCode = 500;
  res.end();
});
const app = await listen((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://x');
  if (pathname === '/drop') return void req.socket.destroy();
  if (pathname === '/slow') return void setTimeout(() => res.end(), 1_000);
  res.setHeader('content-type', 'text/html');
  if (pathname === '/') {
    const buttons = Object.entries(BUTTONS).map(([name, code]) => `<button onclick="${code}">${name}</button>`);
    res.end(`<h1>Shop</h1>${buttons.join('')}`.replaceAll('OUTSIDE', outside.origin));
    return;
  }
  if (pathname === '/next') return void res.end('<h1>Next</h1>');
  res.statusCode = pathname === '/popup' || pathname.startsWith('/404/') ? 404 : 500;
  res.end('<h1>Error</h1>');
});

const EXPECTED: Record<string, string[]> = {
  Order: [`POST ${app.origin}/api/orders answered 500`],
  Throw: ["uncaught TypeError: Cannot read properties of undefined (reading 'total')"],
  'Throw text': ['uncaught plain text'],
  Reject: ['uncaught RangeError: out of stock'],
  Log: [],
  'Long token': [],
  'Not JSON': [`uncaught SyntaxError: Unexpected token 'h', "…" is not valid JSON`],
  Refused: [`GET ${app.origin}/drop failed: net::ERR_EMPTY_RESPONSE`],
  Foreign: [],
  'Foreign API': [],
  Popup: [`GET ${app.origin}/popup answered 404`],
  Leave: [],
  Images: [],
};
/** Console lines, shown for the failing step only (D2). A blocked call is logged by the application's own page. */
const CONSOLE: Record<string, string[]> = {
  'Long token': ['console.error: failed {token: …'],
  Log: ['console.error: checkout failed {code: 7} Error: inner'],
  'Foreign API': [`console.error: Access to fetch at '${outside.origin}/api' from origin '${app.origin}' has been blocked by CORS`],
};
const OUTSIDE: Record<string, string> = {
  Foreign: `errors from ${outside.origin} (2 times)`,
  'Foreign API': `GET ${outside.origin} failed: net::ERR_FAILED`,
};

const browser = await chromium.launch();
let problems = 0;
async function scenario(name: string, sameStep: boolean): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  let clicked = false;
  const brain: AgentBrain = {
    nextAction: async (input) => {
      if (input.step === 'verify it') return { action: 'fail', reasoning: 'not there' };
      // Reports arrive when the network says so; the step waits, so each is its own.
      if (clicked) await new Promise((resolve) => setTimeout(resolve, 500));
      if (clicked) return { action: sameStep ? 'fail' : 'done', reasoning: 'clicked' };
      clicked = true;
      const ref = [...indexRefs(input.snapshot)].find(([, element]) => element.name === name)?.[0];
      return { action: 'click', target: { ref, role: 'button', name }, reasoning: 'click' };
    },
    judge: async () => ({ pass: false, reason: 'not there' }) as never,
  };
  const test = { path: 'reported.yaml', summary: name, steps: ['press the button', 'verify it'], priority: 'P1', tags: [] };
  const result = await executeTest(page as unknown as PageLike, test as unknown as TestFile, {
    brain,
    sessionDir: '/tmp/blastproof-reported-eval',
    baseUrl: `${app.origin}/`,
    timeoutMs: 3000,
    renderWatchMs: 300,
  });
  const own = CONSOLE[name] ?? EXPECTED[name]!;
  const foreign = OUTSIDE[name];
  const last = foreign ? [`outside base_url and allowed_origins, so not shown in full: ${foreign}`] : [];
  const expected = sameStep
    ? [...own, ...last]
    : [...EXPECTED[name]!.map((text) => `earlier, in "press the button": ${text}`), ...last];
  const got = result.browserReported ?? [];
  if (name === 'Images') {
    // Four 404s in any order: the request behind them comes first, whatever they do.
    expected.splice(0, expected.length, ...got);
    expected[0] = `${sameStep ? '' : 'earlier, in "press the button": '}POST ${app.origin}/api/orders answered 500`;
  }
  // A console line is Chromium's own rendering of its arguments, with a stack: only its start is ours to say.
  const ok = got.length === expected.length && got.every((text, i) => text.startsWith(expected[i]!));
  if (!ok) problems++;
  console.log(`${ok ? 'ok     ' : 'PROBLEM'} ${name}${sameStep ? ', same step' : ''}: ${JSON.stringify(got)}`);
  await context.close();
}
try {
  await Promise.all(Object.keys(BUTTONS).flatMap((name) => [scenario(name, true), scenario(name, false)]));
} finally {
  await browser.close();
  app.server.close();
  outside.server.close();
}
process.exitCode = problems > 0 ? 1 : 0;
