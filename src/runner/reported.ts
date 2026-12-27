import { printable } from '../diff.js';

/**
 * What the browser reported while a test ran (design say-what-the-browser-reported):
 * uncaught exceptions, `console.error` lines and requests that failed, kept to
 * be shown under a failed step. It is evidence for a person. It decides no
 * verdict, and neither the acting model nor the judge is told of it (D1).
 */

/** Kept per step and per kind; the rest is counted (D4). */
const MAX_PER_KIND = 3;
/** Shown from the steps before the one that failed, the nearest first (D2). */
const MAX_EARLIER = 3;
const MAX_ORIGINS = 3;
const MAX_TEXT = 200;
const MAX_STEP_TEXT = 80;

type Kind = 'request' | 'exception' | 'console';

/** In the order they are printed: a flood of one must not hide another (D4). */
const KINDS: readonly Kind[] = ['request', 'exception', 'console'];

interface Entry {
  /** As the browser gave it, unmasked. */
  text: string;
  count: number;
}

interface StepReports {
  step: string;
  kept: Record<Kind, Entry[]>;
  /** How many reports were not kept. */
  dropped: number;
}

interface RequestLike {
  url(): string;
  method(): string;
  failure(): { errorText: string } | null;
}

interface ReportingPage {
  url(): string;
}

/** The events of a Playwright `BrowserContext`: every tab of the test, a popup's first requests included (D3). */
interface ReportingContext {
  on(event: string, listener: (event: never) => void): unknown;
  off(event: string, listener: (event: never) => void): unknown;
}

function webUrl(url: string | undefined): URL | undefined {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Origin and path, the path decoded so the mask finds a secret however the URL
 * had encoded it. Never the query, the fragment or a user name: they carry
 * tokens the run was never told about, which no mask can recognise (D5).
 */
function withoutQuery(url: URL): string {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Not valid percent-encoding: shown as it is.
  }
  return url.origin + path;
}

/** A run of non-space characters, with a redaction label, which holds a space, taken as one. */
const WORD = /(?:\[redacted(?: \w+)?\]|[^\s"'`<>])+/g;

/** The same for the addresses inside a message the page wrote (D5). */
function withoutQueries(text: string): string {
  return text
    .replace(/\/\/[^/@\s]*@/g, '//')
    .replace(WORD, (word) => {
      const at = word.search(/[?#]/);
      if (at < 0) return word;
      return word.slice(0, at).includes('/') || word.slice(at).includes('=') ? word.slice(0, at) : word;
    });
}

function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * One line, safe to print. Masked before anything is cut out of it: a secret
 * that lost a piece is one the mask no longer finds (D5).
 */
function line(text: string, kind: Kind, mask: (text: string) => string): string {
  const masked = mask(text);
  const clean = kind === 'request' ? masked : withoutQueries(masked);
  return short(printable(clean.replace(/\s+/g, ' ').trim()), MAX_TEXT);
}

export class BrowserReports {
  private readonly steps: StepReports[] = [];
  /** How many reports came from each origin outside the allowed ones (D3). */
  private readonly outside = new Map<string, number>();
  private readonly closers: (() => void)[] = [];

  constructor(private readonly allowed: ReadonlySet<string>) {
    this.steps.push({ step: '', kept: { request: [], exception: [], console: [] }, dropped: 0 });
  }

  /** From now on, reports belong to `step`. What came before the first one, as the page opened, is the first's. */
  startStep(step: string): void {
    const first = this.steps[0]!;
    if (this.steps.length === 1 && first.step === '') first.step = step;
    else this.steps.push({ step, kept: { request: [], exception: [], console: [] }, dropped: 0 });
  }

  /** `from` is where the report comes from; one with no web address is the page's own. */
  private add(kind: Kind, text: string, from: URL | undefined): void {
    if (from === undefined) return;
    if (!this.allowed.has(from.origin)) {
      this.outside.set(from.origin, (this.outside.get(from.origin) ?? 0) + 1);
      return;
    }
    const step = this.steps[this.steps.length - 1]!;
    const same = step.kept[kind].find((entry) => entry.text === text);
    if (same) same.count++;
    else if (step.kept[kind].length < MAX_PER_KIND) step.kept[kind].push({ text, count: 1 });
    else step.dropped++;
  }

  exception(error: unknown, at: string | undefined, page: string | undefined): void {
    const text = error instanceof Error ? [error.name, error.message].filter(Boolean).join(': ') : String(error);
    this.add('exception', `uncaught ${text}`, webUrl(at) ?? webUrl(page));
  }

  consoleError(text: string, at: string | undefined, page: string | undefined): void {
    // Chromium's own line for a response this reports with its method and path.
    if (text.startsWith('Failed to load resource:')) return;
    this.add('console', `console.error: ${text}`, webUrl(at) ?? webUrl(page));
  }

  response(status: number, request: RequestLike): void {
    if (status < 400) return;
    const url = webUrl(request.url());
    if (url) this.add('request', `${request.method()} ${withoutQuery(url)} answered ${status}`, url);
  }

  requestFailed(request: RequestLike): void {
    const why = request.failure()?.errorText ?? 'no reason given';
    // A navigation cancels what the page it leaves was still loading.
    if (why === 'net::ERR_ABORTED') return;
    const url = webUrl(request.url());
    if (url) this.add('request', `${request.method()} ${withoutQuery(url)} failed: ${why}`, url);
  }

  /**
   * What to show under the step that failed, the last one started: its own
   * reports, then the exceptions and failed requests of the steps before it,
   * the nearest first (D2). Empty when the browser reported nothing.
   */
  lines(mask: (text: string) => string): string[] {
    const shown = (step: StepReports, kind: Kind): string[] =>
      step.kept[kind].map(({ text, count }) => line(text, kind, mask) + (count > 1 ? ` (${count} times)` : ''));
    const failed = this.steps[this.steps.length - 1]!;
    const lines = KINDS.flatMap((kind) => shown(failed, kind));
    if (failed.dropped > 0) lines.push(`and ${failed.dropped} more during this step`);

    const earlier = this.steps
      .slice(0, -1)
      .reverse()
      .flatMap((step) =>
        [...shown(step, 'request'), ...shown(step, 'exception')].map(
          (text) => `earlier, in "${short(printable(mask(step.step).replace(/\s+/g, ' ').trim()), MAX_STEP_TEXT)}": ${text}`,
        ),
      );
    lines.push(...earlier.slice(0, MAX_EARLIER));

    if (this.outside.size > 0) {
      const origins = [...this.outside].slice(0, MAX_ORIGINS).map(([origin, count]) => `${mask(origin)} (${count})`);
      const rest = this.outside.size - origins.length;
      lines.push(
        `not shown, from outside base_url and allowed_origins: ${origins.join(', ')}` +
          (rest > 0 ? ` and ${rest} more origin${rest === 1 ? '' : 's'}` : ''),
      );
    }
    return lines;
  }

  onClose(closer: () => void): void {
    this.closers.push(closer);
  }

  close(): void {
    for (const closer of this.closers.splice(0)) closer();
  }
}

/** Starts keeping what the browser reports in every tab of `page`'s context. A page double without one reports nothing. */
export function watchBrowserReports(page: unknown, allowed: ReadonlySet<string>): BrowserReports {
  const reports = new BrowserReports(allowed);
  const context = (page as { context?: () => Partial<ReportingContext> }).context?.();
  if (typeof context?.on !== 'function' || typeof context.off !== 'function') return reports;
  const listen = <T>(event: string, take: (event: T) => void): void => {
    const listener = (value: T): void => {
      try {
        take(value);
      } catch {
        // Evidence only: reading it must never end the test (D1).
      }
    };
    context.on!(event, listener as (event: never) => void);
    reports.onClose(() => void context.off!(event, listener as (event: never) => void));
  };
  listen<{ error(): unknown; location?(): { url: string }; page(): ReportingPage | null }>('weberror', (event) =>
    reports.exception(event.error(), event.location?.().url, event.page()?.url()),
  );
  listen<{ type(): string; text(): string; location(): { url: string }; page(): ReportingPage | null }>('console', (event) => {
    if (event.type() === 'error') reports.consoleError(event.text(), event.location().url, event.page()?.url());
  });
  listen<{ status(): number; request(): RequestLike }>('response', (event) => reports.response(event.status(), event.request()));
  listen<RequestLike>('requestfailed', (event) => reports.requestFailed(event));
  return reports;
}
