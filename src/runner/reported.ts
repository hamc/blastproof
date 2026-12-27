import { printable } from '../diff.js';

/**
 * What the browser reported while a test ran (design say-what-the-browser-reported):
 * uncaught exceptions, `console.error` lines and requests that failed, kept to
 * be shown under a failed step. It is evidence for a person. It decides no
 * verdict, and neither the acting model nor the judge is told of it (D1).
 */

/** Kept per step and per kind; the rest is counted (D4). */
const MAX_PER_KIND = 3;
/** Shown from the steps before the one that failed (D2). */
const MAX_EARLIER = 4;
/** Kept, and shown, of what came from other origins (D3). */
const MAX_OUTSIDE_KEPT = 50;
const MAX_OUTSIDE = 3;
const SERVER_ERROR = / answered 5\d\d$/;
const MAX_TEXT = 200;
const MAX_STEP_TEXT = 80;
/** What is kept of one text until the test ends; far past what is shown, so the cut is not in it. */
const MAX_KEPT_TEXT = 64_000;

/**
 * In the order they are printed (D4). A request is `broken` when it failed, was
 * answered 5xx, or was meant to change something; a GET answered 4xx is
 * `refused`, which a missing image is, and must not hide the first.
 */
const KINDS = ['broken', 'exception', 'refused', 'console'] as const;
type Kind = (typeof KINDS)[number];

interface Entry {
  /** As the browser gave it, unmasked. */
  text: string;
  count: number;
}

interface StepReports {
  step: string;
  kept: Record<Kind, Entry[]>;
  /** How many reports of each kind were not kept. */
  dropped: Record<Kind, number>;
}

function stepReports(step: string): StepReports {
  return {
    step,
    kept: { broken: [], exception: [], refused: [], console: [] },
    dropped: { broken: 0, exception: 0, refused: 0, console: 0 },
  };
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

/** The origin a report comes from, or `undefined` for an address that has none. A `blob:` has its maker's. */
function originOf(url: string | undefined): string | undefined {
  try {
    const { origin } = new URL(url ?? '');
    return /^https?:/.test(origin) ? origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A redaction label with a name holds a space, and is part of the address
 * around it. The name is not optional here: one without it is matched by the
 * other alternative too, and the two together backtrack exponentially (review).
 */
const LABEL = String.raw`\[redacted \w+\]`;
const WORD = new RegExp(String.raw`(?:${LABEL}|[^\s"'\x60<>])+`, 'g');
const USER = new RegExp(String.raw`//(?:${LABEL}|[^/\s?#])*@`, 'g');
const PARAMETER = new RegExp(String.raw`&[\w.\-[\]%]+=["'\x60]?(?:${LABEL}|[^\s"'\x60<>&])*`, 'g');

/**
 * The addresses in a text without their query, fragment and user name, which
 * carry tokens the run was never told about and no mask can recognise (D5). A
 * parameter left behind by a query with a space or a quote in it goes too.
 */
function withoutQueries(text: string): string {
  return text
    .replace(USER, '//')
    .replace(WORD, (word) => {
      const at = word.search(/[?#]/);
      if (at < 0) return word;
      return word.slice(0, at).includes('/') || word.slice(at).includes('=') ? word.slice(0, at) : word;
    })
    .replace(PARAMETER, '');
}

/** V8's quotation of about 20 characters around what is not JSON, when it is less than the whole. */
const QUOTED_PIECE = /(?:\.\.\.)?"[^]{0,60}?"\.\.\.|\.\.\."[^]{0,60}?"(?= is not valid JSON)/g;

/**
 * Without the pieces of a value the browser itself had cut, which the mask
 * cannot find (D5): Chromium shortens a long string of a logged object around a
 * `…`, and V8 quotes the start of what is not JSON.
 */
function withoutPieces(text: string): string {
  return text.replace(QUOTED_PIECE, '"…"').replace(WORD, (word) => (word.includes('…') ? '…' : word));
}

/** As `JSON.stringify` had them before it escaped them. */
function unescaped(text: string): string {
  return text.replace(/\\(["\\/nrt])/g, (_match, char: string) => ('nrt'.includes(char) ? ' ' : char));
}

/** Percent-encoding undone, whatever part of it is valid. */
function decoded(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replace(/%/g, ''), 'hex').toString('utf8'));
}

/** Without the word it ends in, when it was cut: half a secret is one the mask does not find. */
function bounded(text: string): string {
  if (text.length <= MAX_KEPT_TEXT) return text;
  const cut = text.slice(0, MAX_KEPT_TEXT);
  const space = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('\n'));
  return space > MAX_KEPT_TEXT / 2 ? cut.slice(0, space) : cut;
}

function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * One line, safe to print. The mask runs before anything is cut out, since it
 * finds a secret only whole, and again on each form the text is brought to:
 * an address encodes some characters of a secret and leaves others (D5).
 */
function line(text: string, mask: (text: string) => string, max = MAX_TEXT): string {
  const masked = mask(text);
  const plain = unescaped(masked);
  const found = mask(plain);
  // The unescaped form only when it held a secret: it spoils a Windows path.
  const whole = found === plain ? masked : found;
  // Queries go again once decoded: a `%3F` is a query's start by then.
  const clean = withoutQueries(mask(decoded(withoutQueries(withoutPieces(whole)))));
  // `##[` is a command to GitHub's runner anywhere in a line, and `##vso[` to Azure's.
  return short(printable(clean.replace(/\s+/g, ' ').trim()).replace(/##(?=\[|vso\[)/g, '# #'), max);
}

export class BrowserReports {
  private readonly steps: StepReports[] = [stepReports('')];
  /** What came from outside the allowed origins: who and what, never its text or path (D3). */
  private readonly outside = new Map<string, number>();
  private outsideDropped = 0;
  private readonly closers: (() => void)[] = [];

  constructor(private readonly allowed: ReadonlySet<string>) {}

  /** From now on, reports belong to `step`. What came before the first one, as the page opened, is the first's. */
  startStep(step: string): void {
    const first = this.steps[0]!;
    if (this.steps.length === 1 && first.step === '') first.step = step;
    else this.steps.push(stepReports(step));
  }

  private add(kind: Kind, whole: string): void {
    const text = bounded(whole);
    const step = this.steps[this.steps.length - 1]!;
    const same = step.kept[kind].find((entry) => entry.text === text);
    if (same) same.count++;
    else if (step.kept[kind].length < MAX_PER_KIND) step.kept[kind].push({ text, count: 1 });
    else step.dropped[kind]++;
  }

  private addOutside(what: string): void {
    const count = this.outside.get(what);
    // Those listed first have as many places again, so the rest cannot take them all.
    const places = SERVER_ERROR.test(what) ? 2 * MAX_OUTSIDE_KEPT : MAX_OUTSIDE_KEPT;
    if (count === undefined && this.outside.size >= places) this.outsideDropped++;
    else this.outside.set(what, (count ?? 0) + 1);
  }

  /** A script's report belongs to the script's origin, or to its page's when it has no address of its own. */
  private fromScript(kind: Kind, text: string, at: string | undefined, page: string | undefined): void {
    const origin = originOf(at) ?? originOf(page);
    if (origin === undefined) return;
    if (this.allowed.has(origin)) this.add(kind, text);
    else this.addOutside(`errors from ${origin}`);
  }

  exception(error: unknown, at: string | undefined, page: string | undefined): void {
    const text = error instanceof Error ? [error.name, error.message].filter(Boolean).join(': ') : String(error);
    this.fromScript('exception', `uncaught ${text}`, at, page);
  }

  consoleError(text: string, at: string | undefined, page: string | undefined): void {
    // Chromium's own line for a response this reports with its method and path.
    if (text.startsWith('Failed to load resource:')) return;
    this.fromScript('console', `console.error: ${text}`, at, page);
  }

  private request(kind: Kind, request: RequestLike, outcome: string): void {
    const origin = originOf(request.url());
    // A `blob:` or `data:` address is the page's own memory, not a request to a server.
    if (origin === undefined || !request.url().startsWith('http')) return;
    // The path without the query and the user name (D5).
    if (this.allowed.has(origin)) this.add(kind, `${request.method()} ${origin}${new URL(request.url()).pathname} ${outcome}`);
    else this.addOutside(`${request.method()} ${origin} ${outcome}`);
  }

  response(status: number, request: RequestLike): void {
    if (status < 400) return;
    this.request(status >= 500 || request.method() !== 'GET' ? 'broken' : 'refused', request, `answered ${status}`);
  }

  requestFailed(request: RequestLike): void {
    const why = request.failure()?.errorText ?? 'no reason given';
    // A navigation cancels what the page it leaves was still loading.
    if (why !== 'net::ERR_ABORTED') this.request('broken', request, `failed: ${why}`);
  }

  /**
   * What to show under the step that failed, the last one started: its own
   * reports, then those of the steps before it without their console lines
   * (D2). Empty when the browser reported nothing.
   */
  lines(mask: (text: string) => string): string[] {
    const times = (count: number): string => (count > 1 ? ` (${count} times)` : '');
    const failed = this.steps[this.steps.length - 1]!;
    const own = KINDS.flatMap((kind) => failed.kept[kind]);
    const lines = own.map(({ text, count }) => line(text, mask) + times(count));
    const more = KINDS.reduce((sum, kind) => sum + failed.dropped[kind], 0);
    if (more > 0) lines.push(`and ${more} more during this step`);

    // The nearest step first, each report once, and a GET answered 4xx after
    // everything else: a logo missing from every page hides nothing.
    const seen = new Set(own.map((entry) => entry.text));
    const before = this.steps.slice(0, -1).reverse();
    const earlier = [['broken', 'exception'] as const, ['refused'] as const].flatMap((kinds) =>
      before.flatMap(({ step, kept }) =>
        kinds.flatMap((kind) =>
          kept[kind].flatMap((entry) => {
            if (seen.has(entry.text)) return [];
            seen.add(entry.text);
            return [{ step, ...entry }];
          }),
        ),
      ),
    );
    for (const { step, text, count } of earlier.slice(0, MAX_EARLIER)) {
      lines.push(`earlier, in "${line(step, mask, MAX_STEP_TEXT)}": ${line(text, mask)}${times(count)}`);
    }
    const hidden =
      earlier.slice(MAX_EARLIER).reduce((sum, entry) => sum + entry.count, 0) +
      before.reduce((sum, { dropped }) => sum + dropped.broken + dropped.exception + dropped.refused, 0);
    if (hidden > 0) lines.push(`and ${hidden} more in earlier steps`);

    if (this.outside.size > 0) {
      // A server that answered 5xx first: an API nobody declared, more often than an advert.
      const all = [...this.outside].sort(([a], [b]) => Number(SERVER_ERROR.test(b)) - Number(SERVER_ERROR.test(a)));
      const rest = all.slice(MAX_OUTSIDE).reduce((sum, [, count]) => sum + count, this.outsideDropped);
      lines.push(
        'outside base_url and allowed_origins, so not shown in full: ' +
          all.slice(0, MAX_OUTSIDE).map(([what, count]) => line(what, mask) + times(count)).join(', ') +
          (rest > 0 ? `, and ${rest} more` : ''),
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
