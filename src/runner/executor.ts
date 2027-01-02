import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { AgentBrain } from '../llm/brain.js';
import type { AgentAction, AssertJudgment } from '../llm/schemas.js';
import { RunStoppedError } from './budget.js';
import type { TestFile } from './testfile.js';
import {
  allowedOriginsFor,
  bindTarget,
  describeBoundary,
  isOriginAllowed,
  performAction,
  submitControlOf,
  UploadClickedError,
  type PageLike,
} from './actions.js';
import { referencedEnvVars } from './env.js';
import { indexRefs, snapshotCutAt, withoutRefs, type FrameBoundary } from './snapshot.js';
import { StepRecovery, describeAction, type StepHistoryEntry } from './recovery.js';
import { isDialogRef, watchDialogs } from './dialog.js';
import { watchFileChoosers } from './filechooser.js';
import { TabSet, withoutTabList } from './tabs.js';
import { watchBrowserReports, type BrowserReports } from './reported.js';
import { withNextCheck } from './authoring.js';
import {
  replayedDecision,
  stepKey,
  type DecidedBy,
  type ReplayOutcome,
  type SavedAction,
  type SavedClose,
  type SavedStep,
} from './replay.js';

/** Hard cap on LLM actions per step, when not overridden. Also the number the
 * dry-run ceiling (design D5, `estimateMaxModelCalls`) is derived from, so the
 * two never drift apart. */
export const DEFAULT_MAX_ITERATIONS_PER_STEP = 15;

/**
 * Bounds how long a single settling attempt waits for network idle before a
 * snapshot (design D1, trustworthy-verdicts). Deliberately its own short
 * budget, NOT `browser.timeout_ms`: only `networkidle` actually narrows the
 * window that produces a stale-snapshot false FAIL — `domcontentloaded` and
 * `load` were measured (task group 1's own demo-app reproduction) to return
 * in about a millisecond on the page still being replaced, so they do not
 * wait at all — but `networkidle` is also the load state most likely to
 * never arrive (a websocket, a poll, an SSE stream). Tying it to
 * `browser.timeout_ms` (30s by default) would let a single non-idling page
 * cost 30s on *every* snapshot; a 25-step run could spend twelve minutes
 * waiting to learn nothing.
 *
 * 2000ms is chosen because the group 1 reproduction needed roughly 1.1s to
 * settle (the demo app's real 600ms server delay plus Playwright's own
 * ~500ms network-idle debounce); doubling that leaves comfortable headroom
 * for a slower CI machine while keeping the worst case for a page that never
 * idles an order of magnitude below the old 30s bound.
 *
 * Exceeding it is normal, not an error: the snapshot is simply taken as it
 * is today. The asymmetry that makes a short, silent bound safe is that
 * waiting too little only reintroduces the defect for slower round-trips,
 * while waiting too long taxes every step of every run — so this fails
 * toward today's behaviour, never toward a hang.
 */
export const SETTLE_TIMEOUT_MS = 2_000;

/**
 * How long a `fail` with nothing done waits for the page to change before it
 * is accepted (design look-again-before-failing-on-a-page-still-rendering, D3).
 * `networkidle` arrives before the first paint of an app that renders from
 * local data, so the snapshot can catch a half-built page and the model gives
 * up on it (#14). Not a measurement: 1.5 times the settle bound.
 */
export const RENDER_WATCH_MS = 3_000;
const RENDER_POLL_MS = 250;

/**
 * Waits for the page to settle before the caller takes a snapshot, bounded by
 * {@link SETTLE_TIMEOUT_MS} (design D1). Applied unconditionally, before
 * every snapshot, rather than only after actions believed to navigate: the
 * accessibility tree cannot distinguish a click on a link, a submit button,
 * or a JS handler that may or may not navigate, so guessing which actions
 * need it reintroduces the defect on exactly the case guessed wrong.
 *
 * A single settle call is not always enough for the fetch-then-navigate shape
 * task group 1's reproduction uses (`fetch(...).then(() => location.href = …)`):
 * a wait started right after the triggering action can, in principle, observe
 * the fetch's own network activity go idle and resolve before the navigation
 * it schedules has started or fully landed. So if settling changed the URL,
 * it is applied once more, bounded by whatever remains of this call's own
 * budget — never exceeding {@link SETTLE_TIMEOUT_MS} in total, even when two
 * waits are needed to observe the destination page settle.
 */
export async function waitForSettled(page: PageLike): Promise<void> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  const urlBefore = page.url();
  await page.waitForLoadState('networkidle', { timeout: SETTLE_TIMEOUT_MS }).catch(() => {
    // Silent by design (see the budget comment above): today's behaviour —
    // a snapshot taken as-is — is what a timeout falls back to.
  });
  if (page.url() === urlBefore) return;
  const remaining = deadline - Date.now();
  if (remaining > 0) {
    await page.waitForLoadState('networkidle', { timeout: remaining }).catch(() => {});
  }
}

export interface StepResult {
  step: string;
  setup: boolean;
  status: 'passed' | 'failed';
  iterations: number;
  failedAttempts: number;
  reason?: string;
  durationMs: number;
  /** With replay on: how the step was decided (design replay-the-actions-of-a-passing-step, D9). */
  decidedBy?: DecidedBy;
  /**
   * A passed step that did not work as written the first time: how many of its
   * attempts failed on the page, and what the first one said, masked (design
   * show-a-step-that-recovered, D1/D2). Absent otherwise.
   */
  recovered?: { attempts: number; first: string };
  /**
   * What the agent did in a step that failed, in order, masked (design
   * a-run-a-program-can-read, D3). Absent on a step that passed.
   */
  actions?: StepAction[];
}

export interface StepAction {
  /** As the log prints it: `click button "Place order"`. */
  action: string;
  /** What an assertion claimed. */
  expectation?: string;
  result: string;
}

export interface TestResult {
  file: string;
  summary: string;
  priority: string;
  tags: string[];
  /**
   * `not-run` is a run stopped by its budget or deadline before this test executed
   * (design D3, spec run-budget) — distinct from `failed`, since exhaustion says
   * nothing about the application under test.
   */
  status: 'passed' | 'failed' | 'not-run';
  /** The device it ran as, when not the desktop default (spec device-emulation). */
  device?: string;
  /** Which of its runs this is, under `--repeat` (design run-a-test-n-times, D1). */
  run?: { number: number; of: number };
  /** The role it ran as, when not the default session (design sign-in-as-a-named-role, D3). */
  role?: string;
  steps: StepResult[];
  /** Failing step text + reason, for summary reporting. */
  failedStep?: string;
  reason?: string;
  screenshot?: string;
  /**
   * What the browser reported up to the failure, one printable line each,
   * masked (design say-what-the-browser-reported). Absent on a test that did
   * not fail, and when it reported nothing.
   */
  browserReported?: string[];
  durationMs: number;
  /** With replay on: what to save for this test (design replay-the-actions-of-a-passing-step, D6). */
  replay?: ReplayOutcome;
}

export type ExecutorEvent =
  | { type: 'step-start'; index: number; total: number; step: string; setup: boolean }
  | { type: 'action'; index: number; action: AgentAction; result: string }
  | { type: 'step-end'; index: number; status: 'passed' | 'failed'; reason?: string }
  /** A step's saved actions stopped working, and the model takes over (design replay-the-actions-of-a-passing-step, D4). */
  | { type: 'replay-ended'; index: number; reason: string };

export interface ExecutorOptions {
  brain: AgentBrain;
  /** Session directory for failure screenshots, e.g. `.blastproof/reports/<session>`. */
  sessionDir: string;
  baseUrl: string;
  /** Extra origins the agent may navigate to; `baseUrl`'s own is always allowed. */
  allowedOrigins?: string[];
  /** Expands `{{env.*}}` in action payloads at action time, never before. */
  resolveValue?: (value: string) => string;
  /** Budget of failed attempts per step (self-healing retries). Default 3. */
  maxRetries?: number;
  /** Hard cap on LLM actions per step. Default 15. */
  maxIterationsPerStep?: number;
  /**
   * The configured `browser.timeout_ms` (design D1/D2): threaded into the
   * `ActionContext` built for every `performAction` call, so it bounds resolving a
   * target element and navigating, not only the click/fill that follows a
   * successful resolution.
   *
   * Required, not optional. There is no legitimate production reason to run
   * without it — both real callers (`run`, `auth`'s login journey) always have the
   * configured value on hand — and an unset value has no sensible "don't care"
   * meaning here the way an unbounded `RunBudget` does for `budget`: it would
   * silently fall back to `performAction`/`resolveTarget`'s own fixed defaults (2s
   * resolution, 30s navigation), quietly reinstating the exact defect this option
   * exists to close. This is the second time an optional field meant to close a
   * gap discovered at one call site was silently left unset at another (`budget`
   * missed `plan`, this once missed `auth`); making it required turns that class
   * of omission into a compile error instead of a silent regression.
   */
  timeoutMs: number;
  /** Masks secrets from every emitted/logged string. */
  mask?: (text: string) => string;
  /** Injectable snapshotter (defaults to live ariaSnapshot via {@link defaultSnapshot}). */
  snapshot?: (page: PageLike) => Promise<string>;
  /**
   * Injectable lookup of the button a press of Enter in a field activates
   * (defaults to {@link submitControlOf}, which asks the browser).
   */
  submitControl?: typeof submitControlOf;
  /**
   * Caps accessibility-tree lines sent to the model per snapshot (design: the
   * snapshot cap is configurable). Only applies to the default snapshotter above;
   * an injected `snapshot` fully replaces it. Undefined keeps `captureSnapshot`'s
   * own default (200 lines).
   */
  maxSnapshotLines?: number;
  /** How long a `fail` with nothing done watches the page; tests shorten it. */
  renderWatchMs?: number;
  onEvent?: (event: ExecutorEvent) => void;
  /** Told the origin of each frame whose content a snapshot left out (design show-frames-from-declared-origins, D3). */
  onHiddenFrame?: (origin: string) => void;
  /**
   * Told the origin of each native dialog dismissed unseen, `undefined` when
   * its frame could not be told (design answer-native-dialogs, D5).
   */
  onHiddenDialog?: (origin: string | undefined) => void;
  /**
   * Turns replay on, with the steps saved for this test (design
   * replay-the-actions-of-a-passing-step). A saved step's actions are the
   * step's decisions in place of the model's until one stops working.
   */
  replay?: { saved: SavedStep[] };
}

/**
 * Live snapshot via Playwright ariaSnapshot; kept here so tests can inject a fake.
 * `frames` is required: every caller must say which frames' content it may read
 * (design show-frames-from-declared-origins, D1).
 */
export async function defaultSnapshot(page: PageLike, maxLines: number | undefined, frames: FrameBoundary): Promise<string> {
  const { captureSnapshot } = await import('./snapshot.js');
  return captureSnapshot(page as never, { maxLines, frames });
}

function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'test';
}

/**
 * Returned to the model when it declares a step finished having accomplished
 * nothing (design close-a-step-on-what-was-done, D3).
 *
 * It instructs rather than complains, the standard `name-what-blocks-the-click`
 * set for this loop: a refusal the model cannot act on costs an attempt and
 * buys nothing.
 *
 * The second sentence is the whole design. A step can be legitimately empty —
 * "dismiss the cookie banner" against a page that has none — and from the
 * model's side "there was nothing to do" and "I could not do this" are the same
 * sentence. The executor cannot separate them and does not try; it asks for the
 * outcome to be *shown* rather than stated, and an assertion is how the model
 * shows it. Self-report becomes evidence, judged against the page.
 *
 * No page text, matching the other refusals here: this says what to do, not
 * what is on screen.
 */
const NOTHING_DONE_REFUSAL =
  'refused: nothing succeeded during this step, so it was NOT closed. A step closes on what was ' +
  'done in it, not on being declared finished. If the outcome already holds — there was nothing ' +
  'left to do — assert that it holds and let the judgment close the step; an assertion is evidence, ' +
  'a declaration is not. If the step cannot be carried out at all, fail it and say why.';

/**
 * The result a `fail` gets when the page changed after the snapshot it was
 * decided on (design look-again-before-failing-on-a-page-still-rendering, D3).
 */
const FAIL_ON_A_CHANGING_PAGE =
  'not accepted yet: the page changed after the snapshot you answered fail on, so it may still have been ' +
  'loading. Decide again on the page as it is now.';

const VERIFICATION_DONE_REFUSAL =
  'refused: this step only verifies, so it closes on a passing assertion, not on being declared finished. ' +
  'Assert what the page shows; if it does not show what the step names, fail the step and say why.';

class StepFailure extends Error {}

/**
 * Re-snapshots until the page differs from `seen`, for up to `withinMs`, and
 * returns the changed page, or `undefined` when it stayed still (design
 * look-again-before-failing-on-a-page-still-rendering, D3). Compared as the
 * model's judge reads it, masked and without refs, because refs are ids.
 */
async function pageChangedWithin(
  page: PageLike,
  takeSnapshot: (page: PageLike) => Promise<string>,
  view: (snapshot: string) => string,
  seen: string,
  withinMs: number,
): Promise<{ raw: string; page: string } | undefined> {
  // Monotonic, as `movedLate`'s watch is.
  const deadline = performance.now() + withinMs;
  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(RENDER_POLL_MS, Math.max(0, deadline - performance.now()))));
    const raw = await takeSnapshot(page);
    const current = view(raw);
    if (current !== seen) return { raw, page: current };
  }
  return undefined;
}

/** How many changed lines a page-change note lists; beyond it, the page speaks for itself (design D2). */
const NOTE_MAX_LINES = 4;

/**
 * What an action changed on the page, as a note for the acting model's record
 * (design tell-the-agent-what-its-action-did, D2). Both pages are masked and
 * without refs, so a secret cannot reach the note and a renumbered ref is not
 * a change. A line counts as changed when the other page has no such line, so
 * a reordering is not seen. On a snapshot cut at `max_snapshot_lines`, a change
 * in the part left out is not seen either. The wording and the limit are the
 * measured ones; a change to either is measured again.
 */
export function pageChangeNote(before: string, after: string): string | undefined {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const kept = { before: new Set(beforeLines), after: new Set(afterLines) };
  const removed = beforeLines.filter((line) => !kept.after.has(line));
  const added = afterLines.filter((line) => !kept.before.has(line));
  const changed = removed.length + added.length;
  if (changed === 0) return ' (after it, the page did not change at all)';
  if (changed > NOTE_MAX_LINES) return undefined;
  const lines = [...removed.map((line) => `- ${line.trim()}`), ...added.map((line) => `+ ${line.trim()}`)];
  return ` (after it, the only change on the page: ${lines.join('; ')})`;
}

/**
 * What answering a native dialog left on the page, compared with the page the
 * action that opened it was chosen on (design answer-native-dialogs, D4).
 * Focus aside, since the opener keeps it. A cancelled removal reads as the page
 * being as it was, which is what it should be, rather than as no change after
 * the answer, which reads as an answer that did nothing.
 */
export function dialogAnswerNote(before: string, after: string): string | undefined {
  const unfocused = (page: string): string => page.replace(/ \[active\]/g, '');
  const note = pageChangeNote(unfocused(before), unfocused(after));
  return note === ' (after it, the page did not change at all)'
    ? ' (the dialog is closed, and the page behind it is as it was before the dialog opened)'
    : note?.replace(' (after it, the only change on the page:', ' (the dialog is closed; the only change on the page since before it opened:');
}

/**
 * Whether an action changed the page, for a replay (design
 * replay-the-actions-of-a-passing-step, D4): by lines, order aside, and focus
 * aside. A snapshot marks the focused element `[active]`, and a click moves the
 * focus to what it clicked, so with the mark left in every click "changes" the
 * page, and one that does nothing closed a replayed step in a real browser.
 */
export function pageDiffers(before: string, after: string): boolean {
  const lines = (page: string): Set<string> => new Set(page.replace(/ \[active\]/g, '').split('\n'));
  const a = lines(before);
  const b = lines(after);
  if (a.size !== b.size) return true;
  for (const line of a) if (!b.has(line)) return true;
  return false;
}

/**
 * Executes one test against a page from a fresh browser context.
 * The loop per step: snapshot → LLM action → perform → repeat, until
 * done/fail or budget exhaustion (design D3, spec agentic-execution).
 */
export async function executeTest(page: PageLike, test: TestFile, options: ExecutorOptions): Promise<TestResult> {
  // Held for the whole test, and let go of whatever ends it (design
  // answer-native-dialogs, D8): a dialog left open would keep the page from
  // closing.
  // Every file chooser too (design upload-a-file-the-test-declares, D5). Each
  // tab the test opens gets its own of both (design follow-a-new-tab, D5).
  const boundary = allowedOriginsFor(options.baseUrl, options.allowedOrigins);
  const tabs = await TabSet.start(page, boundary, async (opened) => ({
    dialogs: await watchDialogs(opened, boundary, options.onHiddenDialog),
    choosers: watchFileChoosers(opened),
  }));
  const reports = watchBrowserReports(page, boundary);
  try {
    return await runTest(tabs, reports, test, options);
  } finally {
    reports.close();
    await tabs.close();
  }
}

/**
 * Added to the result of an action that opened a file chooser no upload asked
 * for (design upload-a-file-the-test-declares, D5): the snapshot shows a file
 * control as a plain button, and the click otherwise reads as having worked.
 */
export const UNREQUESTED_CHOOSER_NOTE =
  '; a file chooser opened and nothing was chosen. To choose a file, use upload on this element.';

async function runTest(
  tabs: TabSet,
  reports: BrowserReports,
  test: TestFile,
  options: ExecutorOptions,
): Promise<TestResult> {
  // The current tab and its watches (design follow-a-new-tab, D1, D5),
  // changed only by `followTabs`, just before a snapshot.
  let page = tabs.current;
  let dialogs = tabs.dialogs;
  let choosers = tabs.choosers;
  const {
    brain,
    sessionDir,
    baseUrl,
    allowedOrigins,
    resolveValue,
    maxRetries = 3,
    maxIterationsPerStep = DEFAULT_MAX_ITERATIONS_PER_STEP,
    timeoutMs,
    mask = (s: string) => s,
    snapshot,
    maxSnapshotLines,
    renderWatchMs = RENDER_WATCH_MS,
    onEvent = () => {},
    onHiddenFrame,
    submitControl = submitControlOf,
    replay,
  } = options;
  const savedByKey = new Map((replay?.saved ?? []).map((entry) => [entry.key, entry]));
  // The files an upload may name, as the test wrote them (design
  // upload-a-file-the-test-declares, D3).
  const declaredFiles = (test.files ?? []).map((file) => file.declared);
  // What this run hands back for saving: the passing steps as performed now,
  // and the saved steps whose replay ended (design D6).
  const replayOutcome: ReplayOutcome = { steps: [], ended: [] };
  // Built once for the test: the same allowed set `performAction` compares a
  // navigate target against, and frames are shown by, so the checks cannot
  // drift (design D3; show-frames-from-declared-origins, D1).
  const boundary = allowedOriginsFor(baseUrl, allowedOrigins);
  // Whether the page the agent is on may be read: inside the allowed origins
  // and not blank (design follow-a-new-tab, D4; second review). Checked from
  // the first step on, after the test has opened the application.
  const inPage = (url: string): boolean => isOriginAllowed(url, boundary) && !url.startsWith('about:');
  // A snapshot taken outside the loop's own check, by the judgment's second
  // look and the look again before a `fail` (third review): the page may
  // have left during the wait before it.
  const checkedSnapshot = async (page: PageLike): Promise<string> => {
    if (!inPage(page.url())) {
      throw new StepFailure(
        page.url().startsWith('about:')
          ? 'The page left the application: it is a blank page, which any origin can write into, so it is not read.'
          : `The page left the application: ${page.url()} is outside ${describeBoundary(boundary)}. ` +
              'Add it to allowed_origins in .blastproof/config.yaml if the app legitimately spans hosts.',
      );
    }
    return takeSnapshot(page);
  };
  // The default snapshotter alone honours `maxSnapshotLines`; an injected fake
  // (every unit test) fully replaces it and ignores the cap, as before.
  const pageSnapshot =
    snapshot ??
    ((page: PageLike) => defaultSnapshot(page, maxSnapshotLines, { allowed: boundary, onHidden: onHiddenFrame }));
  // While a native dialog is open it is the snapshot (design
  // answer-native-dialogs, D2): the page behind it cannot be read, and a
  // snapshot started before it opened would never return.
  // The last page read before a dialog took its place, masked and without
  // refs, for the note after the answer (D4): whatever opened the dialog, an
  // action or the page itself, and in whichever step.
  let lastPageView: string | undefined;
  let pageBeforeDialog: string | undefined;
  // The tab list heads the snapshot while more than one tab is open (design
  // follow-a-new-tab, D3). Under a dialog it follows it, so the dialog's own
  // line stays first, where the judge recognises it.
  const withTabs = (body: string, dialog: boolean): string => {
    const list = tabs.lines();
    if (list === undefined) return body;
    return dialog ? `${body}\n${list}` : `${list}\n${body}`;
  };
  const takeSnapshot = async (page: PageLike): Promise<string> => {
    const shown = dialogs.lines();
    if (shown !== undefined) {
      pageBeforeDialog ??= lastPageView;
      return withTabs(shown, true);
    }
    const raced = await dialogs.race(pageSnapshot(page));
    if (raced.opened) {
      // Settled before the page is read again, so a late snapshot cannot
      // renumber refs after the next one (second review).
      dialogs.keep(raced.rest);
      pageBeforeDialog ??= lastPageView;
      return withTabs(dialogs.lines()!, true);
    }
    // The page alone, for comparing it with the page after a dialog (review).
    lastPageView = withoutRefs(mask(raced.value));
    return withTabs(raced.value, false);
  };
  // What the executor last read in each tab, for the dialog note when it
  // comes back to one (design follow-a-new-tab, D5).
  const views = new Map<PageLike, string | undefined>();
  // Makes the tab the set says is current the one read and acted on, and
  // returns what changed for the record (design follow-a-new-tab, D1, D2).
  // Called after the settle wait and before the origin check and the
  // snapshot, and nowhere else: never between a snapshot and its action.
  const followTabs = async (): Promise<{ notes: string[]; switched: boolean }> => {
    const { notes, allClosed } = await tabs.sync();
    if (allClosed) throw new StepFailure('every tab of this test closed');
    if (tabs.current === page) return { notes, switched: false };
    views.set(page, lastPageView);
    page = tabs.current;
    dialogs = tabs.dialogs;
    choosers = tabs.choosers;
    lastPageView = views.get(page);
    pageBeforeDialog = undefined;
    await settle();
    return { notes, switched: true };
  };
  // Every wait for the page first lets the rest of an action a dialog
  // interrupted finish, and ends when a dialog opens (design D4). Returns what
  // that rest failed with, for the record.
  const settle = async (): Promise<string | undefined> => {
    const late = await dialogs.drain();
    if (!dialogs.isOpen) {
      const raced = await dialogs.race(waitForSettled(page));
      if (raced.opened) dialogs.keep(raced.rest);
    }
    return late;
  };

  const startedAt = Date.now();
  const stepResults: StepResult[] = [];
  const allSteps = [
    ...(test.setup ?? []).map((step) => ({ step, setup: true })),
    ...test.steps.map((step) => ({ step, setup: false })),
  ];

  let stepActions: StepAction[] = [];
  const emitAction = (index: number, action: AgentAction, result: string): void => {
    // The payload may contain substituted secrets — mask before it reaches any output channel.
    const maskedAction: AgentAction = {
      ...action,
      value: action.value === undefined ? undefined : mask(action.value),
      reasoning: mask(action.reasoning),
      expectation: action.expectation === undefined ? undefined : mask(action.expectation),
    };
    // The target too, although its name is read off a masked snapshot: this leaves the process.
    stepActions.push({
      action: mask(describeAction(maskedAction)),
      ...(maskedAction.expectation === undefined ? {} : { expectation: maskedAction.expectation }),
      result: mask(result),
    });
    onEvent({ type: 'action', index, action: maskedAction, result: mask(result) });
  };

  let failure: { step: string; reason: string } | undefined;

  // Every test starts from the configured base_url (spec: browser lifecycle).
  // A dialog on load ends the wait, and the first snapshot is the dialog.
  const opening = await dialogs.race(page.goto(new URL(baseUrl).toString()));
  if (opening.opened) dialogs.keep(opening.rest);

  // The `{{env.*}}` variables used in the actions of finished steps (design
  // a-secret-used-earlier-in-the-test-counts, D2). The label check accounts for a
  // secret a later step names without typing it again — a "log in with … and
  // verify" step when the login already happened (#141). Names only, from the
  // masked record, where placeholders survive as written; never prompt input.
  const usedEarlier = new Set<string>();
  // Whether the step before closed on its `done` with the check it borrowed
  // not holding (design scroll-an-element-into-view, D8). That check is then
  // decided on the page the step produced: it may look, never move or enter
  // anything, or it could produce its own outcome, as a `navigate` to the cart
  // would after a Cart link that went home (`menu-cart-goes-home`, review).
  let checkHeldToPage = false;

  for (let index = 0; index < allSteps.length; index++) {
    const { step: written, setup } = allSteps[index]!;
    // What the judge reads: an action step that names no outcome takes the
    // check right after it in the same list (design
    // an-action-step-takes-the-next-check, D1). The acting model reads the step
    // as written (D2), and so does everything a person reads and the source of
    // typeable values (D4).
    const following = allSteps[index + 1];
    const step = withNextCheck(written, following?.setup === setup ? following.step : undefined);
    const stepStartedAt = Date.now();
    reports.startStep(written);
    stepActions = [];
    onEvent({ type: 'step-start', index, total: allSteps.length, step: mask(written), setup });

    let iterations = 0;
    let failedAttempts = 0;
    // The failed attempts that say something about the page, and the first of
    // them, masked (design show-a-step-that-recovered, D1/D2): an action that
    // raised or was refused, a `done` refused, a judgment that failed. Not a
    // malformed answer or a judgment with no answer, which are the model's or
    // the provider's. A passed step with any is reported as recovered.
    let failuresOnPage = 0;
    let firstFailure: string | undefined;
    const failedOnPage = (result: string | undefined): void => {
      failuresOnPage++;
      firstFailure ??= mask(result ?? '');
    };
    let lastResult: string | undefined;
    let stepFailedReason: string | undefined;
    // The last snapshot this step read, so a failure on a cut one can say so.
    let lastSnapshot: string | undefined;
    // Whether this step's one look at a page still rendering has been spent.
    let lookedAgain = false;
    // One instance per step: constructing it here IS the "does not cross steps"
    // rule (design contained-recovery, D1) — there is no reset to forget. The
    // step's own text is its first readable source: a value the step names is
    // one the model may type (design refuse-an-invented-value, D3).
    const recovery = new StepRecovery(written, step, declaredFiles);
    if (checkHeldToPage) recovery.holdToThePage();
    checkHeldToPage = false;
    // The acting model's record: the recovery's, plus the checks that failed
    // and what each action changed on the page (design
    // tell-the-agent-what-its-action-did, D1). The judge keeps the recovery's.
    const agentRecord: StepHistoryEntry[] = [];
    // The page the last successful action was chosen on, until the next
    // snapshot is compared with it (design D2).
    let pageActedOn: string | undefined;
    // Whether the last action answered a native dialog, so its note compares
    // the page behind the dialog with the page before it, not with the dialog
    // (design answer-native-dialogs, D4). Measured on Haiku: told only that it
    // dismissed the dialog, it clicked Remove again to reopen it, 5 runs in 5.
    let answeredDialog = false;
    // Whether the agent moved to another tab since the last action, whose
    // page-change note would compare two different pages (design
    // follow-a-new-tab, D1).
    let switchedTab = false;
    // The step's saved entry while it still works (design
    // replay-the-actions-of-a-passing-step, D1): the source of the next
    // decision in place of the model. Dropped at the first thing that goes
    // otherwise than it went, and never taken up again (D4).
    const key = stepKey(index, setup, written, step);
    let live = replay ? savedByKey.get(key) : undefined;
    const hadSaved = live !== undefined;
    let replayAt = 0;
    // What this step performed and how it closed, for saving (D2).
    const performed: SavedAction[] = [];
    let closed: SavedClose | undefined;
    // Whether the last performed action came from the replay, and whether the
    // page had differed after it when it was saved.
    let lastReplayed: SavedAction | undefined;
    // How many actions had been performed when the page was last watched for
    // a late change, so each action is watched once.
    let watchedAfter = -1;
    // Whether the page moved from `before` within the render watch, or left
    // the application, by the end of it too. The watch reads no page that
    // left. Its callers go back to the top of the loop either way, where the
    // page is settled and its origin checked before anything reads it, so the
    // model never decides on a snapshot older than the watch: a ref resolves
    // against the last snapshot taken, which is the watch's (review).
    // On the monotonic clock: the wall clock was measured jumping 13 s back
    // and forth on a WSL machine, which stretched a 300 ms watch past 13 s.
    const movedLate = async (before: string): Promise<boolean> => {
      const deadline = performance.now() + renderWatchMs;
      while (performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(RENDER_POLL_MS, Math.max(0, deadline - performance.now()))));
        if (!inPage(page.url())) return true;
        if (pageDiffers(before, withoutTabList(withoutRefs(mask(await takeSnapshot(page)))))) return true;
      }
      return !inPage(page.url());
    };
    const endReplay = (why: string): void => {
      if (live === undefined) return;
      live = undefined;
      lastReplayed = undefined;
      replayOutcome.ended.push(key);
      onEvent({ type: 'replay-ended', index, reason: mask(why) });
    };

    try {
      while (true) {
        if (iterations >= maxIterationsPerStep) {
          throw new StepFailure(`step exceeded ${maxIterationsPerStep} actions without completing`);
        }

        // A verdict must describe the page the previous action produced, not
        // one still mid-navigation (design D1): wait for the page to settle
        // before every snapshot, unconditionally — see `waitForSettled` for
        // why this cannot be applied only to actions believed to navigate.
        const late = await settle();
        if (late !== undefined && lastResult !== undefined) {
          // In the record too, where the model reads (design
          // tell-the-agent-what-its-action-did, D2).
          const failed = `; after the dialog was answered, the action that opened it failed: ${mask(late)}`;
          // An action that raised, late (design show-a-step-that-recovered, D1).
          failedOnPage(`error: ${late}`);
          lastResult += failed;
          const acted = agentRecord[agentRecord.length - 1];
          if (acted !== undefined) acted.result += failed;
        }
        // A tab opened or closed since the last snapshot is followed here, and
        // the action that caused it says so (design follow-a-new-tab, D1, D2,
        // D4). A tab opened by a timer goes on the step's last action.
        const followed = await followTabs();
        if (followed.switched) switchedTab = true;
        if (followed.notes.length > 0) {
          const note = mask(`; ${followed.notes.join('; ')}`);
          const acted = agentRecord[agentRecord.length - 1];
          if (acted !== undefined && lastResult !== undefined) {
            acted.result += note;
            lastResult += note;
          }
        }
        // The boundary constrains where the page IS, not only where an action
        // asked to go (design contained-navigation, D1). Checked here, at the
        // one point the page's content crosses into a prompt, because that
        // covers every way a URL can change — a redirect, a click on a foreign
        // link, a form submit, a script setting `location`, an action added to
        // the vocabulary later — without anyone having to remember to add a
        // call. Enumerating the actions that can navigate would be the same
        // mistake this exists to fix, moved somewhere new: the accessibility
        // tree cannot tell you whether a button navigates.
        //
        // Before `takeSnapshot`, never after: the request has already gone out
        // by the time we find out, so the property still available — and the
        // one that matters — is that the response never reaches the model.
        if (!isOriginAllowed(page.url(), boundary)) {
          throw new StepFailure(
            `The page left the application: ${page.url()} is outside ${describeBoundary(boundary)}. ` +
              'Add it to allowed_origins in .blastproof/config.yaml if the app legitimately spans hosts.',
          );
        }
        // A blank page once the test has opened the application (design
        // follow-a-new-tab, D4; second review): its content is whatever a
        // script wrote into it, and the script can be a frame from outside the
        // allowed origins, or an outside tab that sent its opener there.
        if (!inPage(page.url())) {
          throw new StepFailure(
            'The page left the application: it is a blank page, which any origin can write into, so it is not read.',
          );
        }
        const snap = await takeSnapshot(page);
        // A replayed action is quicker than a model's, so a page that had
        // changed after it and has not yet is watched before the replay is
        // given up (design D4, rule 4). A replayed action that does nothing
        // must not close a step. Once per action. A page that moved goes back
        // to the top of the loop, so it is settled and its origin checked
        // before anything reads it: the watch itself reads no page that left
        // the application.
        if (pageActedOn !== undefined && lastReplayed?.changed && !pageDiffers(pageActedOn, withoutTabList(withoutRefs(mask(snap))))) {
          if (watchedAfter !== performed.length) {
            watchedAfter = performed.length;
            if (!(await movedLate(pageActedOn))) endReplay('the page did not change after an action that had changed it');
            continue;
          }
          endReplay('the page did not change after an action that had changed it');
        }
        // What a scroll brings arrives after it (design
        // scroll-an-element-into-view, D7): an IntersectionObserver runs on a
        // later frame, so the fetch or the timer it starts begins after the
        // settle wait has returned on a network already idle, measured. Without
        // this, the note would say the page did not change, which is how the
        // model learns a list has ended. Watched the same way, once per scroll.
        if (
          pageActedOn !== undefined &&
          performed[performed.length - 1]?.action === 'scroll' &&
          watchedAfter !== performed.length &&
          !pageDiffers(pageActedOn, withoutTabList(withoutRefs(mask(snap))))
        ) {
          watchedAfter = performed.length;
          await movedLate(pageActedOn);
          continue;
        }
        lastSnapshot = snap;
        // Recorded at the one point a snapshot crosses into a prompt, masked
        // exactly as the model receives it (design refuse-an-invented-value,
        // D2/D4): what the model was shown is what it may quote from, and a
        // value it reads here stays quotable after the page has moved on.
        const maskedSnap = mask(snap);
        // The model chooses elements by ref and reads them here; everything
        // else, the judge included, reads the page without them (design
        // act-on-the-element-the-model-read, D3). A ref is not something the
        // page says, so it is not a value the model may type either.
        const refs = indexRefs(maskedSnap);
        const pageSnap = withoutRefs(maskedSnap);
        // The page alone, for every comparison with another page: a tab list
        // that changed is no change of the page acted on (design
        // follow-a-new-tab, D3; review). The model and the judge read it all.
        const pageView = withoutTabList(pageSnap);
        // The page alone, too, for the repeat rule's "the page moved" (second
        // review): a tab that opened is no move of the page a submit was on.
        recovery.observe(pageView);
        if (pageActedOn !== undefined) {
          const acted = performed[performed.length - 1];
          if (acted !== undefined) acted.changed = pageDiffers(pageActedOn, pageView);
          lastReplayed = undefined;
        }
        if (pageActedOn !== undefined) {
          // In the record, not only in `lastResult`: placed after the snapshot,
          // the same note changed nothing on Haiku (design D2, measured).
          // An answer that opened the next dialog closed nothing the model can
          // see: no note, rather than "the dialog is closed" over a dialog.
          const note = switchedTab
            ? undefined
            : answeredDialog
              ? dialogs.isOpen
                ? undefined
                : dialogAnswerNote(pageActedOn, pageView)
              : pageChangeNote(pageActedOn, pageView);
          answeredDialog = false;
          switchedTab = false;
          const acted = agentRecord[agentRecord.length - 1];
          if (note !== undefined && acted !== undefined && lastResult !== undefined) {
            acted.result += note;
            lastResult += note;
          }
          // A chooser the action opened, read after the settle and the
          // snapshot, since a handler can open one after the action returned
          // (design upload-a-file-the-test-declares, D5).
          if (choosers.takeUnrequested() && acted !== undefined && lastResult !== undefined) {
            acted.result += UNREQUESTED_CHOOSER_NOTE;
            lastResult += UNREQUESTED_CHOOSER_NOTE;
          }
          pageActedOn = undefined;
        }

        let action: AgentAction;
        // Whether this decision came from the replay: one that stops working
        // ends the replay and spends none of the step's attempts (design D4).
        const saved = live === undefined ? undefined : replayedDecision(live, replayAt, refs, dialogs.isOpen ? mask(dialogs.name()!) : undefined);
        if (live !== undefined && saved === undefined) endReplay('a saved element is not on the page exactly once');
        const replayed = saved !== undefined;
        if (saved !== undefined) action = saved;
        else try {
          // One choke point for everything crossing into the prompt. Masking each
          // assignment site was tried and got it wrong: `select` and `navigate`
          // embed the resolved value in their result string, so a secret reached
          // the model through `lastResult` while the display channel looked clean.
          // The page can render a secret too, so the snapshot is masked as well.
          action = await brain.nextAction({
            // As written, never joined (design an-action-step-takes-the-next-check,
            // D2): a model told the check acts to make it true (#139).
            step: written,
            isSetup: setup,
            ...(declaredFiles.length > 0 ? { files: declaredFiles } : {}),
            snapshot: maskedSnap,
            lastResult: lastResult === undefined ? undefined : mask(lastResult),
            // Already masked when recorded, on the same boundary as everything
            // else crossing into a prompt (design contained-recovery, D2).
            stepHistory: agentRecord.map((entry) => ({ ...entry })),
            retriesLeft: maxRetries - failedAttempts,
            iterationsLeft: maxIterationsPerStep - iterations,
          });
        } catch (error) {
          // A stop of the run — its budget or deadline, or a provider that gave no
          // response (design stop-the-run-when-the-provider-refuses, D2) — ends the
          // run, not this attempt (design D3): it must not be spent from the retry
          // budget or reported as a bad model response, so it bypasses this handler.
          if (error instanceof RunStoppedError) throw error;
          // Malformed model output counts as a failed attempt (spec: structured output).
          failedAttempts++;
          lastResult = `error: ${error instanceof Error ? error.message : String(error)}`;
          if (failedAttempts >= maxRetries) {
            throw new StepFailure(`retry budget exhausted (${maxRetries}): ${lastResult}`);
          }
          continue;
        }
        iterations++;
        // Set when a `done` is judged as an `assert`: the record still shows a `done`.
        let judgingDone = false;
        const shown = (): AgentAction => (judgingDone ? { ...action, action: 'done' } : action);

        // In another tab too (design follow-a-new-tab, D5; review): the model
        // may switch away from a confirm and close the step on `done`.
        // An `assert` too, which closes the step when it passes (second review).
        const closing = action.action === 'done' || action.action === 'assert';
        const heldElsewhere = closing && !dialogs.isOpen ? tabs.heldElsewhere() : undefined;
        if (heldElsewhere !== undefined) {
          lastResult =
            `refused: ${heldElsewhere.describe()} is still open in another tab, so the step was NOT closed. Switch to ` +
            'the tab the list marks [dialog open], and answer it as the step says.';
          if (replayed) {
            endReplay('its saved close came while a dialog was open in another tab');
            lastResult = undefined;
            continue;
          }
          failedAttempts++;
          failedOnPage(lastResult);
          emitAction(index, action, lastResult);
          if (failedAttempts >= maxRetries) throw new StepFailure(lastResult);
          continue;
        }

        if (action.action === 'done' && dialogs.isOpen && dialogs.kind() !== 'alert') {
          // A confirm, prompt or page-leave left open would be dismissed at
          // teardown, cancelling what the step asked for, and a judgment of
          // the step would read only the dialog (design D6, second review).
          lastResult =
            `refused: ${dialogs.describe()} is still open, so the step was NOT closed. If this step says how to ` +
            'answer it, click that button. If it does not, assert that the dialog is shown, and leave the answer ' +
            'to the step that names it.';
          if (replayed) {
            endReplay('its saved close came while a dialog was open');
            lastResult = undefined;
            continue;
          }
          failedAttempts++;
          failedOnPage(lastResult);
          emitAction(index, action, lastResult);
          if (failedAttempts >= maxRetries) throw new StepFailure(lastResult);
          continue;
        }

        if (action.action === 'done') {
          // A step closes on what was done, not on being declared done (design
          // close-a-step-on-what-was-done, D1/D2). Without this, a step the
          // agent could not carry out passes while its own reasoning says it
          // could not — and the priority weight of a step that accomplished
          // nothing reaches the score `--min-score` gates merges with (#76).
          //
          // `recovery.acted` is "something succeeded", not "something was
          // tried": an action that raised is not evidence. And a passing
          // assertion breaks out of the loop above before reaching here, so
          // this covers a step that verified nothing by the same rule, with no
          // separate case for verification steps (#72's deferred half).
          // A step that only checks closes on a passing judgment and nothing
          // else (design a-verification-step-only-looks, D3): after a click, a
          // model closed one on its own sentence, never judged (#139).
          if (!recovery.acted || recovery.verifies) {
            lastResult = recovery.verifies ? VERIFICATION_DONE_REFUSAL : NOTHING_DONE_REFUSAL;
            if (replayed) {
              endReplay('its saved close is not allowed for this step');
              lastResult = undefined;
              continue;
            }
            failedAttempts++;
            failedOnPage(lastResult);
            emitAction(index, action, lastResult);
            if (failedAttempts >= maxRetries) {
              throw new StepFailure(lastResult);
            }
            continue;
          }
          if (!recovery.checksAfterActing) {
            emitAction(index, action, action.reasoning);
            closed = { by: 'done' };
            break;
          }
          // A step that acts and then asks for a check closes on a judgment
          // (design judge-a-done-that-closes-a-check, D1): the `done`'s
          // sentence about the page is the claim, decided below exactly as an
          // `assert`'s is, re-observation included. Otherwise the check is the
          // acting model's word alone (#172).
          judgingDone = true;
          action = { ...action, action: 'assert', expectation: action.reasoning };
        }

        if (action.action === 'fail') {
          // A `fail` with nothing done may have been decided on a page still
          // rendering (design look-again-before-failing-on-a-page-still-rendering,
          // D2): nothing the step did can explain what it saw. Once per step,
          // and a still page costs no model call.
          if (!recovery.acted && !lookedAgain) {
            lookedAgain = true;
            const moved = await pageChangedWithin(
              page,
              checkedSnapshot,
              (snap) => withoutTabList(withoutRefs(mask(snap))),
              pageView,
              renderWatchMs,
            );
            if (moved !== undefined) {
              lastSnapshot = moved.raw;
              recovery.observe(moved.page);
              lastResult = FAIL_ON_A_CHANGING_PAGE;
              emitAction(index, action, `${action.reasoning} :: ${FAIL_ON_A_CHANGING_PAGE}`);
              continue;
            }
          }
          emitAction(index, action, action.reasoning);
          throw new StepFailure(action.reasoning);
        }

        if (action.action === 'assert') {
          const expectation = action.expectation ?? action.reasoning;
          // The step is the question; the expectation is only the claim
          // offered in support of it (design judge-the-step, D1) — a passing
          // expectation that does not establish the step's own outcome must
          // not close the step. Same masking boundary as everything else that
          // crosses into a prompt: the step text too (design D1, task 2.5).
          // The judge decides with the step's record in view (design
          // judge-sees-the-record, D2): without it, it could not tell a
          // navigation the server redirected from one that never happened.
          // Both judgments are one attempt, and so is an error from either: a
          // malformed answer is a failed attempt the step can recover from, as
          // it is for `nextAction`, never a failed step on its own (design
          // count-a-malformed-judgment-as-an-attempt, D1). A stop of the run is
          // not an answer at all and still ends it.
          let judgment: AssertJudgment;
          try {
            judgment = await brain.judge(
              mask(step),
              mask(expectation),
              pageSnap,
              recovery.stepHistory(),
              [...usedEarlier],
            );
            if (!judgment.pass) {
              // Re-observe before handing control back to the model (design D3):
              // the settle wait above is bounded and can time out silently, so a
              // failed judgment can still land on a page mid-navigation. Look
              // again — a fresh settle wait, a fresh snapshot, the SAME step and
              // expectation re-judged — before concluding it really failed. This
              // is the loop doing what its own comment used to only claim: the
              // old code said a failed judgment "may just mean the page hasn't
              // settled" and then returned straight to `nextAction` anyway, which
              // is what let the model invent an action instead of looking again.
              await settle();
              const freshSnap = await checkedSnapshot(page);
              lastSnapshot = freshSnap;
              const maskedFresh = withoutRefs(mask(freshSnap));
              // Every snapshot that crosses into a prompt during this step, not
              // only the ones the acting model sees: the judge's reason comes back
              // through `lastResult`, so this page has entered the step's record
              // either way (design refuse-an-invented-value, D2).
              recovery.observe(withoutTabList(maskedFresh));
              judgment = await brain.judge(
                mask(step),
                mask(expectation),
                maskedFresh,
                recovery.stepHistory(),
                [...usedEarlier],
              );
            }
          } catch (error) {
            if (error instanceof RunStoppedError) throw error;
            lastResult = `error: ${error instanceof Error ? error.message : String(error)}`;
            emitAction(index, shown(), lastResult);
            if (replayed) {
              endReplay('its judgment gave no answer');
              continue;
            }
            failedAttempts++;
            if (failedAttempts >= maxRetries) {
              throw new StepFailure(lastResult);
            }
            continue;
          }
          // A check borrowed from the next step can pass this one, never fail
          // it (design scroll-an-element-into-view, D8): the acting model is
          // never told it (an-action-step-takes-the-next-check, D2), so it
          // cannot do what the check alone needs, a scroll or a hover, and it
          // repeated `done` until the step failed, 10 runs in 10. The step
          // closes on its `done`, as it did before the join, and the check runs
          // as its own step, where the model reads it and may look for it.
          if (!judgment.pass && judgingDone && step !== written) {
            lastResult = `the check after this step does not hold yet: ${judgment.reason}; the step closes on its done, and the check runs as its own step`;
            emitAction(index, shown(), lastResult);
            closed = { by: 'done' };
            checkHeldToPage = true;
            break;
          }
          const result = judgment.pass
            ? `ok: assertion passed: ${judgment.reason}`
            : `assertion failed: ${judgment.reason}`;
          if (!judgment.pass) {
            // Failed on a settled page, so it reaches the model: in its record
            // too, where it reads (design D1). Never in the judge's.
            agentRecord.push({ action: `assert "${mask(expectation)}"`, result: mask(result) });
          }
          emitAction(index, shown(), result);
          if (judgment.pass) {
            // Terminate here, exactly as `done` does. The extra turn this used to
            // spend asking for a further action is what let the model contradict
            // its own passing assertion by emitting `fail` next (see design D1) —
            // don't reintroduce it by turning this back into a `continue`.
            lastResult = result;
            closed = { by: 'judgment', claim: mask(expectation) };
            break;
          }
          if (replayed) {
            // The saved claim does not hold on this page. Not an attempt of the
            // model's, which now looks for itself (design D4, rule 5).
            lastResult = result;
            endReplay('the judgment of its saved claim failed');
            continue;
          }
          // Failed against a freshly settled page, not merely a stale one: this
          // is a real retry, one unit of the existing budget — re-observation
          // above is not a second retry unit of its own, so it cannot loop
          // beyond that budget (design D3, task 3.3).
          failedAttempts++;
          failedOnPage(result);
          lastResult = result;
          if (failedAttempts >= maxRetries) {
            throw new StepFailure(judgment.reason);
          }
          continue;
        }

        // The element is the one the model's ref names, checked against what
        // it said that element is (design act-on-the-element-the-model-read,
        // D2). From here on the action carries the snapshot's role and name, so
        // the repeat check, the record and the log describe what is acted on.
        try {
          action = bindTarget(action, refs);
        } catch (error) {
          lastResult = error instanceof Error ? error.message : String(error);
          if (replayed) {
            endReplay(`a saved action was refused (${lastResult})`);
            lastResult = undefined;
            continue;
          }
          failedAttempts++;
          failedOnPage(lastResult);
          emitAction(index, action, lastResult);
          if (failedAttempts >= maxRetries) {
            throw new StepFailure(lastResult);
          }
          continue;
        }

        // Whether it answers a native dialog (design answer-native-dialogs,
        // D6), which the step's rules treat apart from a page action.
        const answers = dialogs.answering(action);
        // A click on a tab of the list switches tabs (design follow-a-new-tab,
        // D3): it touches no page, so a dialog open on this one does not stop
        // it, as a browser lets a tab with a dialog be left.
        const switches = tabs.switching(action);
        // The button a press of Enter in a field activates, asked of the page
        // (design refuse-the-same-submit-twice, D2), so the press is the same
        // commit as that button's click, before and after. Not asked while a
        // dialog is open: the page answers nothing then.
        let activates: Awaited<ReturnType<typeof submitControl>>;
        if (answers === undefined && !switches && !dialogs.isOpen) {
          const looked = await dialogs.race(submitControl(page, action, refs));
          activates = looked.opened ? undefined : looked.value;
          if (looked.opened) void looked.rest.then((control) => control?.activated());
        }
        // Nothing behind a native dialog can be reached, by a click, a key or
        // a navigation, until it is answered (design D2).
        const refusal =
          answers === undefined && !switches && dialogs.isOpen
            ? `refused: ${dialogs.describe()} is open, and nothing on the page can be reached until it is answered, ` +
              'so nothing was done. Click the dialog button the step calls for.'
            : recovery.refusalFor(action, activates, answers, switches);
        if (refusal && replayed) {
          void activates?.activated();
          endReplay(`a saved action was refused (${refusal})`);
          continue;
        }
        if (refusal) {
          void activates?.activated();
          // Not a malformed response and not a browser failure — the executor
          // declining. Counted as one failed attempt so a model that insists
          // terminates on the existing retry budget rather than grinding to the
          // per-step iteration ceiling. Except for a dialog that opened after
          // the snapshot the model chose on, which it could not have known of.
          const unseenDialog = answers === undefined && dialogs.isOpen && ![...refs.keys()].some(isDialogRef);
          if (!unseenDialog) {
            failedAttempts++;
            failedOnPage(refusal);
          }
          lastResult = refusal;
          emitAction(index, action, refusal);
          if (failedAttempts >= maxRetries) {
            throw new StepFailure(refusal);
          }
          continue;
        }

        // The dialog an answer is for, saved with it (design D7).
        const answeredName = answers === undefined ? undefined : dialogs.name();
        try {
          // A chooser left over from before this action is not this action's.
          choosers.takeUnrequested();
          const performing = performAction(page, action, {
            baseUrl,
            allowedOrigins,
            resolveValue,
            resolveTimeoutMs: timeoutMs,
            dialogs,
            uploads: { files: test.files ?? [], choosers },
            tabs,
          });
          // An action that opens a native dialog returns when it opens, and
          // the rest of it settles after the answer (design
          // answer-native-dialogs, D4). A press that opened one is counted as
          // the click of the button it activates, which refuses a second
          // submit rather than allowing it.
          // An answer is not raced: its own dialog is open while it runs.
          const raced =
            answers === undefined && !switches ? await dialogs.race(performing) : { opened: false as const, value: await performing };
          let result: string;
          let activated: typeof activates;
          if (raced.opened) {
            result = `ok: ${describeAction(action)}, which opened ${dialogs.describe()}`;
            activated = activates;
            dialogs.keep(
              raced.rest.then(
                () => activates?.activated(),
                (error: unknown) => {
                  // An upload whose click asked first and then opened no
                  // chooser clicked the control all the same (design
                  // upload-a-file-the-test-declares, D1; third review).
                  if (error instanceof UploadClickedError) recovery.clickedWithoutChooser(action);
                  throw error;
                },
              ),
            );
          } else {
            result = raced.value;
            // Recorded as the button's click only when the press clicked it: Enter
            // in a field whose own handler takes the key submits nothing. Asked
            // of the page, so raced too: a submit handler that opens a confirm
            // after the press returned would hold the question (second review).
            if (activates === undefined) {
              activated = undefined;
            } else {
              const asked = await dialogs.race(activates.activated());
              if (asked.opened) dialogs.keep(asked.rest);
              activated = asked.opened || asked.value ? activates : undefined;
            }
          }
          if (answers !== undefined) {
            // What the action the dialog interrupted did after the answer.
            const after = await dialogs.drain();
            if (after !== undefined) {
              result += `; after the answer, the action that opened it failed: ${after}`;
              failedOnPage(`error: ${after}`);
            }
          }
          lastResult = result;
          // Masked at the point the record is built, not only where it is
          // rendered: the value may have been substituted from `{{env.*}}`, and
          // `select`/`navigate` embed the resolved value in their result string.
          recovery.record(action, mask(describeAction(action)), mask(result), activated, answers, switches);
          agentRecord.push({ action: mask(describeAction(action)), result: mask(result) });
          pageActedOn = pageView;
          if (answers !== undefined && pageBeforeDialog !== undefined && !dialogs.isOpen) {
            pageActedOn = pageBeforeDialog;
            pageBeforeDialog = undefined;
            answeredDialog = true;
          }
          emitAction(index, action, result);
          // Saved as the snapshot named it and as the model wrote it, masked
          // like everything else that leaves the process (design D2). The
          // name too, although it was read from a masked snapshot: once it was
          // not masked there, for a secret the snapshot escaped (#245).
          performed.push({
            action: action.action,
            ...(action.target?.role === undefined ? {} : { role: action.target.role }),
            ...(action.target?.name === undefined ? {} : { name: mask(action.target.name) }),
            ...(action.value === undefined ? {} : { value: mask(action.value) }),
            changed: false,
            ...(answeredName === undefined ? {} : { dialog: mask(answeredName) }),
            ...(switches ? { tab: true } : {}),
          });
          if (replayed && live !== undefined) {
            lastReplayed = live.actions[replayAt];
            replayAt++;
          }
        } catch (error) {
          // Self-healing: fresh snapshot next iteration, up to the retry budget.
          void activates?.activated();
          lastResult = `error: ${error instanceof Error ? error.message : String(error)}`;
          emitAction(index, action, lastResult);
          if (error instanceof UploadClickedError) {
            // The click landed (design upload-a-file-the-test-declares, D1):
            // clicking or uploading to that control again is a repeat, and
            // nothing counts as done (review).
            recovery.clickedWithoutChooser(action);
          }
          if (replayed) {
            endReplay(`a saved action failed (${lastResult})`);
            continue;
          }
          failedAttempts++;
          failedOnPage(lastResult);
          if (failedAttempts >= maxRetries) {
            throw new StepFailure(lastResult);
          }
        }
      }
    } catch (error) {
      // A stop of the run is not a step failure (design D3, spec
      // agentic-execution): let it propagate out of executeTest so the caller can
      // record this test — and the rest of the run's selection — as not run,
      // rather than manufacturing a defect that does not exist.
      if (error instanceof RunStoppedError) throw error;
      // Mask everything that reaches logs/reports, regardless of throw site.
      stepFailedReason = mask(error instanceof Error ? error.message : String(error));
      // Judged once before failing (design an-action-step-takes-the-next-check,
      // D3): a step that acted and is followed by a check may have done its
      // work on a page that came back reset, which the acting model, never told
      // the check, reads as nothing sent (#44). Only for a step whose action
      // succeeded, never on a page outside the boundary, whose content must
      // not reach a prompt (design contained-navigation, D1).
      if (step !== written && error instanceof StepFailure && recovery.acted) {
        const check = following!.step;
        try {
          await settle();
          if (inPage(page.url())) {
            const snap = await takeSnapshot(page);
            lastSnapshot = snap;
            const pageSnap = withoutRefs(mask(snap));
            recovery.observe(withoutTabList(pageSnap));
            const judgment = await brain.judge(mask(step), mask(check), pageSnap, recovery.stepHistory(), [
              ...usedEarlier,
            ]);
            const asked: AgentAction = {
              action: 'assert',
              expectation: check,
              reasoning: 'judged on the check that follows before failing',
            };
            if (judgment.pass) {
              emitAction(index, asked, `ok: the check after this step holds: ${judgment.reason}`);
              // The executor had failed the step, so it did not work as
              // written (design show-a-step-that-recovered, D1), whatever
              // ended it: a retry budget, a `fail`, the action ceiling.
              if (failuresOnPage === 0) failedOnPage(stepFailedReason);
              stepFailedReason = undefined;
              const acted = performed[performed.length - 1];
              if (acted !== undefined && pageActedOn !== undefined) {
                acted.changed = pageDiffers(pageActedOn, withoutTabList(pageSnap));
              }
              closed = { by: 'judgment', claim: mask(check) };
            } else {
              emitAction(index, asked, `the check after this step does not hold either: ${judgment.reason}`);
            }
          }
        } catch (judgeError) {
          // A stop of the run still ends it; anything else leaves the step's
          // own failure in place, which is the conservative direction.
          if (judgeError instanceof RunStoppedError) throw judgeError;
        }
      }
      // A hint, not a verdict change (design keep-the-open-dialog-in-the-snapshot,
      // D3): a false FAIL caused by the cap should read as one in the report.
      const cutAt = lastSnapshot === undefined ? undefined : snapshotCutAt(lastSnapshot);
      if (stepFailedReason !== undefined && cutAt !== undefined) {
        stepFailedReason +=
          ` (The page's snapshot was cut at max_snapshot_lines (${cutAt}); ` +
          'what the step looks for may be in the part left out.)';
      }
    }

    // Only actions that succeeded are recorded, so "used" means performed.
    for (const entry of recovery.stepHistory()) {
      for (const name of referencedEnvVars(entry.action)) usedEarlier.add(name);
    }

    const status = stepFailedReason ? ('failed' as const) : ('passed' as const);
    // A replay that ran to the end closed the step; one that ended left it to
    // the model, which healed it if the step passed (design D9).
    // A step that failed with its replay still live (the page left the
    // application) is not replayed again either.
    if (status === 'failed' && live !== undefined) replayOutcome.ended.push(key);
    const decidedBy: DecidedBy | undefined = !replay
      ? undefined
      : hadSaved && live !== undefined && status === 'passed'
        ? 'replayed'
        : hadSaved && status === 'passed'
          ? 'healed'
          : 'model';
    if (replay && status === 'passed' && closed !== undefined) {
      replayOutcome.steps.push({ key, actions: performed, close: closed });
    }
    stepResults.push({
      step: mask(written), // results are a report channel — never store substituted secrets
      setup,
      status,
      iterations,
      failedAttempts,
      reason: stepFailedReason,
      durationMs: Date.now() - stepStartedAt,
      ...(decidedBy ? { decidedBy } : {}),
      ...(status === 'passed' && failuresOnPage > 0 ? { recovered: { attempts: failuresOnPage, first: firstFailure! } } : {}),
      ...(status === 'failed' && stepActions.length > 0 ? { actions: stepActions } : {}),
    });
    onEvent({ type: 'step-end', index, status, reason: stepFailedReason });

    if (stepFailedReason) {
      failure = { step: mask(written), reason: stepFailedReason };
      break; // stop at the first failing step; remaining steps are not executed
    }
  }

  let screenshot: string | undefined;
  if (failure) {
    // A screenshot waits on an open native dialog like any page call (D8).
    await dialogs.dismissOpen();
    try {
      await mkdir(sessionDir, { recursive: true });
      // The slug alone collides when two tests share a summary (or its first 60
      // chars), silently overwriting one failure's evidence with another's.
      const stem = `${slugify(test.summary)}-${slugify(path.basename(test.path))}`;
      const file = path.join(sessionDir, `${stem}.png`);
      await page.screenshot({ path: file, fullPage: true });
      screenshot = file;
    } catch {
      // never let a screenshot failure mask the real test failure
    }
  }

  const browserReported = failure ? reports.lines(mask) : [];
  return {
    file: test.path,
    summary: test.summary,
    priority: test.priority,
    tags: test.tags,
    status: failure ? 'failed' : 'passed',
    steps: stepResults,
    failedStep: failure?.step,
    reason: failure?.reason,
    screenshot,
    ...(browserReported.length > 0 ? { browserReported } : {}),
    ...(replay ? { replay: replayOutcome } : {}),
    durationMs: Date.now() - startedAt,
  };
}
