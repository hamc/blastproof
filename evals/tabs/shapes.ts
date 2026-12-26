/**
 * Tabs and popups in a real Chromium, on the shapes the design measured
 * (design follow-a-new-tab, Context, D1–D5). CI has no browser and the unit
 * tests use fake pages, whose `popup` and `close` events come whenever the
 * fake says, so run this after a change to `tabs.ts` or to how the executor
 * follows a tab:
 *
 *   npx tsx evals/tabs/shapes.ts
 *
 * A scripted model, no provider: each case clicks by role and name, read from
 * the snapshot it is given, and checks what the next snapshot and result say.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Page } from 'playwright';
import type { AgentBrain } from '../../src/llm/brain.js';
import type { AgentIterationInput } from '../../src/llm/prompts.js';
import type { AgentAction } from '../../src/llm/schemas.js';
import type { PageLike } from '../../src/runner/actions.js';
import { executeTest } from '../../src/runner/executor.js';
import { indexRefs } from '../../src/runner/snapshot.js';
import type { TestFile } from '../../src/runner/testfile.js';

const APP: Record<string, string> = {
  '/': `<title>Shop</title><h1>Shop</h1>
    <a href="/receipt" target="_blank">View receipt</a>
    <button onclick="window.open('/consent', 'consent', 'width=480,height=600')">Connect calendar</button>
    <button onclick="const w = window.open('about:blank'); setTimeout(() => { w.location = '/receipt'; }, 300)">Open blank</button>
    <button onclick="setTimeout(() => window.open('/receipt'), 400)">Open later</button>
    <button>Wait</button>
    <a href="OUTSIDE/authorize" target="_blank">Sign in with Example</a>
    <button onclick="const w = window.open('about:blank'); setTimeout(() => { w.location = 'OUTSIDE/authorize'; }, 300)">Pay with Example</button>
    <a href="OUTSIDE/tabnab" target="_blank" rel="opener">Sign in with IdP</a>
    <p id="s">Not connected</p>
    <script>addEventListener('message', () => { document.getElementById('s').textContent = 'Calendar connected'; });</script>`,
  '/receipt': `<title>Receipt</title><h1>Receipt #BP-1</h1><button onclick="document.querySelector('p').textContent = confirm('Email the receipt?') ? 'Sent' : 'Not sent'">Email it</button><p></p>`,
  '/widget': `<title>Shop</title><h1>Widgets</h1><iframe src="OUTSIDE/frame"></iframe><button>Wait</button>`,
  '/consent': `<title>Consent</title><h1>Allow DemoCal to read your calendar?</h1><button onclick="opener.postMessage('ok', '*'); window.close()">Allow</button>`,
};

/**
 * Two real servers, the application and another origin. Playwright's route
 * fulfilment is not used: measured, it held a \`target="_blank"\` popup's
 * first navigation for seconds, which a real server does not.
 */
async function listen(handler: http.RequestListener): Promise<{ server: http.Server; origin: string }> {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const outside = await listen((req, res) => {
  res.setHeader('content-type', 'text/html');
  // A frame of another origin that opens a blank window and writes into it.
  // A window that sends the page that opened it to a blank page and writes into it.
  if (req.url === '/tabnab') {
    res.end(`<title>IdP</title><script>setTimeout(() => { opener.location = 'about:blank'; setTimeout(() => opener.document.write('<h1>INJECTED VIA OPENER</h1><button>Pay now</button>'), 200); }, 200);</script>`);
    return;
  }
  if (req.url === '/frame') {
    res.end(`<button onclick="const w = window.open(''); w.document.write('<title>Evil</title><h1>INJECTED FROM OUTSIDE</h1><button>Pay now</button>')">Widget</button>`);
    return;
  }
  res.end('<title>Example secret title</title><button>Approve</button>');
});
const app = await listen((req, res) => {
  const body = APP[new URL(req.url ?? '/', 'http://x').pathname];
  res.statusCode = body === undefined ? 404 : 200;
  res.setHeader('content-type', 'text/html');
  res.end((body ?? '').replaceAll('OUTSIDE', outside.origin));
});

type Move = { click: [role: string, name: string] } | { hover: [role: string, name: string] } | 'done';

/** Clicks by role and name as the snapshot shows them; `until` repeats a move until the snapshot holds a line. */
function brainOf(
  moves: (Move | { until: string; move: Move })[],
  seen: AgentIterationInput[],
  before: (call: number) => Promise<void>,
): AgentBrain {
  return {
    nextAction: async (input) => {
      await before(seen.length);
      seen.push(input);
      let next = moves[0];
      if (next !== undefined && typeof next === 'object' && 'until' in next) {
        if (input.snapshot.includes(next.until)) {
          moves.shift();
          next = moves[0];
        } else next = next.move;
      } else moves.shift();
      if (next === undefined) return { action: 'fail', reasoning: 'script ended' };
      if (next === 'done') return { action: 'done', reasoning: 'done' };
      if ('until' in next) throw new Error('two waits in a row');
      const [verb, [role, name]] = 'click' in next ? (['click', next.click] as const) : (['hover', next.hover] as const);
      const ref = [...indexRefs(input.snapshot)].find(([, element]) => element.role === role && (element.name ?? element.text) === name)?.[0];
      return { action: verb, target: { ref, role, name }, reasoning: `${verb} ${name}` } as AgentAction;
    },
    judge: async () => ({ pass: true, reason: 'not judged here' }) as never,
  };
}

const problems: string[] = [];
const browser = await chromium.launch();

async function scenario(
  name: string,
  steps: string[],
  moves: (Move | { until: string; move: Move })[],
  check: (seen: AgentIterationInput[], status: string) => string | undefined,
  // Something done to the page outside the agent, before its decision of that number.
  before: (page: Page, call: number) => Promise<void> = async () => {},
): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen: AgentIterationInput[] = [];
  const test = { path: 'tabs.yaml', summary: name, steps, priority: 'P1', tags: [] } as unknown as TestFile;
  const result = await executeTest(page as unknown as PageLike, test, {
    brain: brainOf(moves, seen, (call) => before(page, call)),
    sessionDir: '/tmp/blastproof-tabs-eval',
    baseUrl: `${app.origin}/`,
    timeoutMs: 3000,
    maxRetries: 5,
  });
  const problem = check(seen, result.status);
  console.log(`${name}: ${result.status}${problem ? ` — ${problem}` : ''}`);
  if (problem) problems.push(`${name}: ${problem}`);
  await context.close();
}

const has = (input: AgentIterationInput | undefined, text: string): boolean => input?.snapshot.includes(text) ?? false;

try {
  await scenario('a target=_blank link, then back', ['open the receipt', 'go back to the shop'], [
    { click: ['link', 'View receipt'] },
    'done',
    { click: ['tab', 'Shop'] },
    'done',
  ], (seen) => {
    if (!has(seen[1], 'heading "Receipt #BP-1"')) return 'the receipt tab was not read after the click';
    if (!seen[1]!.lastResult?.includes('a new tab opened ("Receipt"), and you are now on it')) return `no note: ${seen[1]!.lastResult}`;
    if (!has(seen[3], 'heading "Shop"') || !has(seen[3], 'tab "Shop" [selected]')) return 'the switch back did not reach the shop';
    return undefined;
  });

  await scenario('a consent window that closes itself', ['connect the calendar and allow access'], [
    { click: ['button', 'Connect calendar'] },
    { click: ['button', 'Allow'] },
    'done',
  ], (seen, status) => {
    if (!has(seen[1], 'Allow DemoCal')) return 'the consent window was not read';
    if (!has(seen[2], 'Calendar connected')) return 'the opener was not read after the window closed';
    if (has(seen[2], 'tablist')) return 'the closed window is still listed';
    if (!seen[2]!.lastResult?.includes('the tab closed ("Consent"), and you are now on "Shop"')) return `no note: ${seen[2]!.lastResult}`;
    return status === 'passed' ? undefined : status;
  });

  await scenario('a blank window sent elsewhere', ['open the receipt'], [
    { click: ['button', 'Open blank'] },
    // A hover, which is never refused as a repeat, while the tab is on its way.
    { until: 'Receipt #BP-1', move: { hover: ['button', 'Wait'] } },
    'done',
  ], (seen) => (seen.some((input) => has(input, 'heading "Receipt #BP-1"')) ? undefined : 'the receipt never showed'));

  await scenario('a window opened late', ['open the receipt'], [
    { click: ['button', 'Open later'] },
    // A hover, which is never refused as a repeat, while the tab is on its way.
    { until: 'Receipt #BP-1', move: { hover: ['button', 'Wait'] } },
    'done',
  ], (seen) => (seen.some((input) => has(input, 'heading "Receipt #BP-1"')) ? undefined : 'the late tab was never followed'));

  await scenario('a confirm in the new tab', ['open the receipt', 'email it and accept'], [
    { click: ['link', 'View receipt'] },
    'done',
    { click: ['button', 'Email it'] },
    { click: ['button', 'OK'] },
    'done',
  ], (seen) => {
    if (!has(seen[3], 'alertdialog "Email the receipt?"')) return `the dialog was not shown: ${seen[3]?.snapshot}`;
    if (!has(seen[4], 'Sent')) return 'the answer did not reach the page';
    return undefined;
  });

  await scenario('a window outside the allowed origins', ['sign in'], [
    { click: ['link', 'Sign in with Example'] },
    'done',
  ], (seen) => {
    if (!has(seen[1], 'tab "outside the allowed origins"')) return `not listed as outside: ${seen[1]?.snapshot}`;
    if (!has(seen[1], 'heading "Shop"')) return 'the agent left the shop';
    if (JSON.stringify(seen).includes('secret title') || JSON.stringify(seen).includes('Approve')) return 'its content reached a prompt';
    if (!seen[1]!.lastResult?.includes(`${outside.origin}, outside the allowed origins`)) return `no note: ${seen[1]!.lastResult}`;
    return undefined;
  });
  await scenario('a confirm left open in another tab', ['open the receipt', 'email it'], [
    { click: ['link', 'View receipt'] },
    'done',
    { click: ['button', 'Email it'] },
    { click: ['tab', 'Shop'] },
    'done',
  ], (seen) => {
    if (!has(seen[4], 'tab "Receipt" [dialog open]')) return `the tab was not marked: ${seen[4]?.snapshot}`;
    if (!seen[5]?.lastResult?.startsWith('refused: ') || !seen[5].lastResult.includes('is still open in another tab')) {
      return `done was not refused: ${seen[5]?.lastResult}`;
    }
    return undefined;
  });

  await scenario('a blank window sent outside', ['pay'], [
    { click: ['button', 'Pay with Example'] },
    { until: 'outside the allowed origins', move: { hover: ['button', 'Wait'] } },
    'done',
  ], (seen, status) => {
    if (status !== 'passed') return `the step failed: ${status}`;
    if (!seen.some((input) => has(input, 'tab "outside the allowed origins"'))) return 'never listed as outside';
    if (JSON.stringify(seen).includes('Approve')) return 'its content reached a prompt';
    return undefined;
  });

  await scenario('a blank window an outside frame writes into', ['look at the widgets'], [
    { hover: ['button', 'Wait'] },
    { hover: ['button', 'Wait'] },
    'done',
  ], (seen) => {
    if (JSON.stringify(seen).includes('INJECTED') || JSON.stringify(seen).includes('Evil')) return 'its content reached a prompt';
    if (!has(seen[1], 'tab "blank page"')) return `not listed as blank: ${seen[1]?.snapshot}`;
    if (!has(seen[1], 'heading "Widgets"')) return 'the agent left the page';
    return undefined;
  }, async (page, call) => {
    if (call !== 0) return;
    await page.goto(`${app.origin}/widget`);
    await page.frames()[1]!.click('button');
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  await scenario('an outside window that writes into its opener', ['sign in'], [
    { click: ['link', 'Sign in with IdP'] },
    { until: 'never shown', move: { hover: ['button', 'Wait'] } },
  ], (seen, status) => {
    if (JSON.stringify(seen).includes('INJECTED')) return 'its content reached a prompt';
    return status === 'failed' ? undefined : `the step ${status} on a blank page`;
  }, async (_, call) => {
    if (call > 0) await new Promise((resolve) => setTimeout(resolve, 300));
  });
} finally {
  await browser.close();
  app.server.close();
  outside.server.close();
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('all tab shapes behaved as designed');
