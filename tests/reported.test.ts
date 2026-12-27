import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentBrain } from '../src/llm/brain.js';
import { printSummary } from '../src/commands/run.js';
import { renderHtml } from '../src/report/html.js';
import { renderJUnit } from '../src/report/junit.js';
import type { PageLike } from '../src/runner/actions.js';
import { executeTest, type TestResult } from '../src/runner/executor.js';
import type { TestFile } from '../src/runner/testfile.js';
import { watchBrowserReports, type BrowserReports } from '../src/runner/reported.js';
import { SecretsMask } from '../src/runner/env.js';

const APP = 'http://localhost:3000';
const plain = (text: string): string => text;

function browser(): { context: EventEmitter; reports: BrowserReports } {
  const context = new EventEmitter();
  return { context, reports: watchBrowserReports({ context: () => context }, new Set([APP])) };
}
const page = { url: () => `${APP}/cart` };
const request = (url: string, method = 'GET', errorText = 'net::ERR_FAILED') => ({
  url: () => url,
  method: () => method,
  failure: () => ({ errorText }),
});
const respond = (context: EventEmitter, status: number, url: string, method = 'GET') =>
  context.emit('response', { status: () => status, request: () => request(url, method) });
const log = (context: EventEmitter, text: string, url = `${APP}/app.js`, type = 'error') =>
  context.emit('console', { type: () => type, text: () => text, location: () => ({ url }), page: () => page });
const raise = (context: EventEmitter, error: unknown, url = `${APP}/app.js`) =>
  context.emit('weberror', { error: () => error, location: () => ({ url }), page: () => page });

describe('what the browser reported', () => {
  it('lists requests, exceptions and console errors, in that order', () => {
    const { context, reports } = browser();
    reports.startStep('place the order');
    log(context, 'order failed');
    raise(context, new TypeError('total is undefined'));
    respond(context, 500, `${APP}/api/orders`, 'POST');
    context.emit('requestfailed', request(`${APP}/api/stock`, 'GET', 'net::ERR_CONNECTION_REFUSED'));
    expect(reports.lines(plain)).toEqual([
      `POST ${APP}/api/orders answered 500`,
      `GET ${APP}/api/stock failed: net::ERR_CONNECTION_REFUSED`,
      'uncaught TypeError: total is undefined',
      'console.error: order failed',
    ]);
  });

  it('leaves out what is not a failure', () => {
    const { context, reports } = browser();
    reports.startStep('open the cart');
    respond(context, 200, `${APP}/`);
    respond(context, 304, `${APP}/app.js`);
    log(context, 'deprecated', `${APP}/app.js`, 'warning');
    log(context, 'Failed to load resource: the server responded with a status of 500 ()');
    context.emit('requestfailed', request(`${APP}/poll`, 'GET', 'net::ERR_ABORTED'));
    context.emit('requestfailed', request('data:text/plain,x'));
    context.emit('requestfailed', request(`blob:${APP}/1234`));
    expect(reports.lines(plain)).toEqual([]);
  });

  it('names the step an earlier failure belongs to, nearest first, without its console', () => {
    const { context, reports } = browser();
    respond(context, 404, `${APP}/logo.png`);
    reports.startStep('open the cart');
    reports.startStep('place the order');
    respond(context, 500, `${APP}/api/orders`, 'POST');
    log(context, 'noise');
    reports.startStep('verify the order is confirmed');
    raise(context, new Error('late'));
    expect(reports.lines(plain)).toEqual([
      'uncaught Error: late',
      `earlier, in "place the order": POST ${APP}/api/orders answered 500`,
      `earlier, in "open the cart": GET ${APP}/logo.png answered 404`,
    ]);
  });

  it('keeps a few of each kind and counts the rest, so a flood of one does not hide another', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    for (let i = 0; i < 1000; i++) log(context, `message ${i}`);
    for (let i = 0; i < 4; i++) respond(context, 503, `${APP}/poll?t=${i}`);
    expect(reports.lines(plain)).toEqual([
      `GET ${APP}/poll answered 503 (4 times)`,
      'console.error: message 0',
      'console.error: message 1',
      'console.error: message 2',
      'and 997 more during this step',
    ]);
    for (const step of ['b', 'c', 'd', 'e', 'f', 'h']) {
      reports.startStep(step);
      respond(context, 500, `${APP}/${step}`);
    }
    reports.startStep('g');
    expect(reports.lines(plain).map((line) => line.slice(0, 14))).toEqual([
      'earlier, in "h',
      'earlier, in "f',
      'earlier, in "e',
      'earlier, in "d',
      'and 6 more in ',
    ]);
  });

  it('does not let missing images hide the request that broke', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    const page = (): void => {
      for (const n of [1, 2, 3, 4]) respond(context, 404, `${APP}/${n}.png`);
    };
    page();
    respond(context, 400, `${APP}/api/orders`, 'POST');
    raise(context, new Error('boom'));
    expect(reports.lines(plain)).toEqual([
      `POST ${APP}/api/orders answered 400`,
      'uncaught Error: boom',
      `GET ${APP}/1.png answered 404`,
      `GET ${APP}/2.png answered 404`,
      `GET ${APP}/3.png answered 404`,
      'and 1 more during this step',
    ]);
    reports.startStep('b');
    page();
    reports.startStep('c');
    respond(context, 404, `${APP}/1.png`);
    expect(reports.lines(plain)).toEqual([
      `GET ${APP}/1.png answered 404`,
      `earlier, in "a": POST ${APP}/api/orders answered 400`,
      'earlier, in "a": uncaught Error: boom',
      `earlier, in "b": GET ${APP}/2.png answered 404`,
      `earlier, in "b": GET ${APP}/3.png answered 404`,
      'and 2 more in earlier steps',
    ]);
  });

  it('names another origin with the method and status, and shows no path or text of it', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    log(context, 'ad text', 'https://ads.example.com/ad.js');
    raise(context, new Error('ad error'), 'blob:https://ads.example.com/1234');
    for (const n of [1, 2, 3]) respond(context, 404, `https://n${n}.example.com/`);
    respond(context, 500, 'https://api.example.com/orders?token=abc', 'POST');
    expect(reports.lines((text) => text.replace('ads', 'masked'))).toEqual([
      'outside base_url and allowed_origins, so not shown in full: POST https://api.example.com answered 500, ' +
        'errors from https://masked.example.com (2 times), GET https://n1.example.com answered 404, and 2 more',
    ]);
    for (let n = 0; n < 1000; n++) respond(context, 404, `https://m${n}.example.com/`);
    expect(reports.lines(plain)[0]).toMatch(/, and 1002 more$/);
    respond(context, 502, 'https://late.example.com/');
    expect(reports.lines(plain)[0]).toContain('GET https://late.example.com answered 502');
  });

  it('takes a report with no address of its own as the page’s', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    raise(context, 'just a string', '');
    expect(reports.lines(plain)).toEqual(['uncaught just a string']);
  });

  it('prints no query, fragment or user name, of a request or inside a message', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    respond(context, 401, 'http://me:pw@localhost:3000/me?token=s3cr3t#frag');
    log(context, `GET ${APP}/x?token=s3cr3t "/y?sig=s3cr3t" api?key=s3cr3t https://me:pw@h.example/z#access_token=s3cr3t ok? yes`);
    const lines = reports.lines(plain);
    expect(lines).toEqual([
      `GET ${APP}/me answered 401`,
      `console.error: GET ${APP}/x "/y" api https://h.example/z ok? yes`,
    ]);
  });

  it('masks before it cuts, however the address had encoded the secret', () => {
    const mask = new SecretsMask();
    mask.add('p@ss word?1', 'PW');
    const { context, reports } = browser();
    reports.startStep('type p@ss word?1');
    respond(context, 404, `${APP}/u/p@ss%20word%3F1`);
    reports.startStep('b');
    log(context, `${'x'.repeat(190)} p@ss word?1`);
    log(context, `${APP}/x?a=p@ss word?1&token=other`);
    const text = reports.lines((value) => mask.mask(value)).join('\n');
    expect(text).toContain(`earlier, in "type [redacted PW]": GET ${APP}/u/[redacted PW] answered 404`);
    expect(text).toContain(`console.error: ${APP}/x\n`);
    expect(text).not.toMatch(/p@ss|word|other/);
  });

  it('masks a secret in the forms an address and JSON give it', () => {
    const mask = new SecretsMask();
    mask.add('P@ss word', 'PW');
    mask.add('a"b\\c-secret', 'QUOTED');
    const { context, reports } = browser();
    reports.startStep('a');
    respond(context, 500, `${APP}/u/P@ss%20word/%ff`);
    log(context, "Access to fetch at 'https://x.example/u/P@ss%20word' blocked");
    log(context, JSON.stringify({ key: 'a"b\\c-secret' }));
    log(context, 'at https://me:P@ss word@h.example/z');
    expect(reports.lines((text) => mask.mask(text))).toEqual([
      `GET ${APP}/u/[redacted PW]/\uFFFD answered 500`,
      "console.error: Access to fetch at 'https://x.example/u/[redacted PW]' blocked",
      'console.error: {"key":"[redacted QUOTED]"}',
      'console.error: at https://h.example/z',
    ]);
  });

  it('drops a value the browser had cut, which the mask cannot find', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    raise(context, new SyntaxError(`Unexpected token 'h', "hunter2-lo"... is not valid JSON`));
    log(context, `Response is not valid JSON: ..."a"b"... is not valid JSON, ..."er2-x" is not valid JSON`);
    log(context, '"undefined" is not valid JSON');
    log(context, 'login failed {token: eyJhbGci…A1b2C3d4, code: 7}');
    expect(reports.lines(plain)).toEqual([
      `uncaught SyntaxError: Unexpected token 'h', "…" is not valid JSON`,
      'console.error: Response is not valid JSON: "…" is not valid JSON, "…" is not valid JSON',
      'console.error: "undefined" is not valid JSON',
      'console.error: login failed {token: … code: 7}',
    ]);
  });

  it('drops a query the address had encoded', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    respond(context, 500, `${APP}/r/%2Fcb%3Ftoken%3Ds3cr3t`);
    log(context, `${APP}/x%3Ftoken%3Ds3cr3t`);
    expect(reports.lines(plain)).toEqual([`GET ${APP}/r//cb answered 500`, `console.error: ${APP}/x`]);
  });

  it('leaves a Windows path as it is', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    log(context, 'C:\\new\\table');
    expect(reports.lines(plain)).toEqual(['console.error: C:\\new\\table']);
  });

  it('does not show the half of a secret where a huge text was cut', () => {
    const mask = new SecretsMask();
    mask.add('hunter2-longer', 'PW');
    const { context, reports } = browser();
    reports.startStep('a');
    log(context, `${' '.repeat(63_980)}hunter2-longer`);
    expect(reports.lines((text) => mask.mask(text))).toEqual(['console.error:']);
  });

  it('drops the rest of a query that a space or a quote had split', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    log(context, `GET ${APP}/x?name=John Doe&token=s3cr3t`);
    log(context, "/x?q='a'&token='s3cr3t'");
    log(context, 'https://me:P@ss@h.example/z');
    expect(reports.lines(plain).join('\n')).not.toMatch(/s3cr3t|token|ss@|me:/);
  });

  it('breaks up what a CI runner would take as a command', () => {
    const { context, reports } = browser();
    reports.startStep('##[group]a');
    raise(context, new Error('##vso[task.setvariable]x'));
    reports.startStep(`b ${'y'.repeat(100)}`);
    raise(context, new Error('b'));
    reports.startStep('c');
    const text = reports.lines(plain).join('\n');
    expect(text).toContain('# #vso[task');
    expect(text).toContain('"# #[group]a"');
    expect(text).toContain(`"b ${'y'.repeat(78)}…"`);
  });

  it('keeps no more of a huge message than it could ever show', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    for (const end of ['1', '2']) log(context, 'x'.repeat(100_000) + end);
    expect(reports.lines(plain)).toEqual([expect.stringMatching(/^console\.error: x+… \(2 times\)$/)]);
  });

  it('puts each report on one bounded line a terminal cannot act on', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    log(context, `first\n::error::second\u001b[2J\u202e${'x'.repeat(500)}`);
    const [only, ...rest] = reports.lines(plain);
    expect(rest).toEqual([]);
    expect(only).toMatch(/^console\.error: first ::error::second\uFFFD\[2J\uFFFDx+…$/);
    expect(only!.length).toBe(201);
  });

  it('reads a message written to be slow in linear time', () => {
    for (const hostile of ['/', '//', '//a', '[redacted', '[redacted a', '[redacted]', '//[redacted]', '[redacted a]', '//[redacted a]', '"...', '..."', '?', '//a@', '//', '&a', '&a=', '%2', '%25', '\\\\', '"', '…', ' ', '\n']) {
      const { context, reports } = browser();
      reports.startStep('a');
      log(context, `//${hostile.repeat(200_000)}x`);
      const started = performance.now();
      expect(reports.lines(plain)).toHaveLength(1);
      expect(performance.now() - started, JSON.stringify(hostile)).toBeLessThan(1_000);
    }
  });

  it('survives an event it cannot read, and stops listening when closed', () => {
    const { context, reports } = browser();
    reports.startStep('a');
    context.emit('response', {});
    expect(context.listenerCount('response')).toBe(1);
    reports.close();
    expect(context.eventNames()).toEqual([]);
  });
});

describe('a test whose page reports errors', () => {
  /** Two checks on a page whose request fails during the first; `second` is the second's verdict. */
  async function run(second: boolean, extra: { mask?: (text: string) => string; allowedOrigins?: string[] } = {}) {
    const context = new EventEmitter();
    const inputs: unknown[] = [];
    const fake = {
      goto: async () => undefined,
      url: () => `${APP}/`,
      waitForLoadState: async () => undefined,
      screenshot: async () => undefined,
      context: () => context,
    } as unknown as PageLike;
    const brain: AgentBrain = {
      nextAction: async (input) => {
        inputs.push(input);
        return { action: 'assert', expectation: 'it holds', reasoning: 'look' };
      },
      judge: async (...args) => {
        inputs.push(args);
        if (args[0] === 'verify one') {
          respond(context, 500, `${APP}/api/orders?token=hunter2`, 'POST');
          if (extra.allowedOrigins) respond(context, 500, `${extra.allowedOrigins[0]}/pay`);
        }
        const pass = args[0] === 'verify one' || second;
        return { pass, reason: pass ? 'shown' : 'not shown' } as Awaited<ReturnType<AgentBrain['judge']>>;
      },
    };
    const test: TestFile = {
      path: '/repo/.blastproof/tests/order.yaml',
      summary: 'Order',
      steps: ['verify one', 'verify two'],
      priority: 'P0',
      tags: [],
      routes: [],
      auth: false,
    };
    const result = await executeTest(fake, test, {
      brain,
      sessionDir: path.join(tmpdir(), 'blastproof-reported'),
      baseUrl: APP,
      timeoutMs: 100,
      maxRetries: 1,
      snapshot: async () => '- heading "Order"',
      ...extra,
    });
    return { result, inputs: JSON.stringify(inputs), context };
  }
  const line = `earlier, in "verify one": POST ${APP}/api/orders answered 500`;

  it('carries them when it fails, and tells the model nothing', async () => {
    const { result, inputs, context } = await run(false);
    expect(result.status).toBe('failed');
    expect(result.browserReported).toEqual([line]);
    expect(inputs).not.toMatch(/api\/orders|answered 500/);
    expect(context.eventNames()).toEqual([]);
  });

  it('masks them with the run’s mask, and shows a declared origin', async () => {
    const mask = (text: string): string => text.replaceAll('orders', '[redacted X]');
    const { result } = await run(false, { mask, allowedOrigins: ['https://pay.example.com'] });
    expect(result.browserReported).toEqual([
      `earlier, in "verify one": POST ${APP}/api/[redacted X] answered 500`,
      'earlier, in "verify one": GET https://pay.example.com/pay answered 500',
    ]);
  });

  it('passes all the same, and carries nothing', async () => {
    const { result } = await run(true);
    expect(result.status).toBe('passed');
    expect(result).not.toHaveProperty('browserReported');
  });

  it('shows them in the summary, in JUnit and in the HTML report', async () => {
    const result: TestResult = { ...(await run(false)).result, screenshot: undefined, browserReported: [line, 'uncaught <b>'] };
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      printSummary([result]);
      expect(log.mock.calls.join('\n')).toContain(`  the browser reported:\n    ${line}\n    uncaught <b>`);
    } finally {
      log.mockRestore();
    }
    const xml = renderJUnit([result], [], { score: 0, durationMs: 1 });
    expect(xml).toContain('the browser reported:\n  earlier, in &quot;verify one&quot;: POST');
    expect(xml).toContain('uncaught &lt;b&gt;</failure>');
    expect(xml.match(/message="[^"]*"/)![0]).not.toContain('reported');
    const html = await renderHtml([result], [], { score: 0, durationMs: 1, screenshots: 'embed' });
    expect(html).toContain('<li>uncaught &lt;b&gt;</li>');
  });
});
