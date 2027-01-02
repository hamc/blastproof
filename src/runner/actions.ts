import type { AgentAction, AgentTarget } from '../llm/schemas.js';
import type { DialogWatch } from './dialog.js';
import type { TabSet } from './tabs.js';
import type { FileChooserWatch } from './filechooser.js';
import type { DeclaredFile } from './testfile.js';
import type { SnapshotElement } from './snapshot.js';

/**
 * Narrow Playwright subset used by the runner. Real `Page`/`Locator` objects are
 * structurally compatible (cast once at the boundary) and tests use fakes.
 */
export interface LocatorLike {
  click(): Promise<void>;
  hover(): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
  fill(value: string): Promise<void>;
  press(key: string): Promise<void>;
  selectOption(option: { label: string }): Promise<unknown>;
  waitFor(options?: { state?: 'attached' | 'visible'; timeout?: number }): Promise<void>;
  count(): Promise<number>;
}

export interface PageLike {
  goto(url: string, options?: { timeout?: number }): Promise<unknown>;
  /**
   * Only ever called with `aria-ref=<ref>` (design act-on-the-element-the-model-read,
   * D1): the element the snapshot line the model read was printed from, or
   * nothing. There is no search by role, name or text to widen.
   */
  locator(selector: string): LocatorLike;
  keyboard: { press(key: string): Promise<void> };
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  url(): string;
  /**
   * Waits for the page to reach the given load state, bounded by `timeout`
   * (design D1/D2, trustworthy-verdicts). Signature matches Playwright's own
   * `page.waitForLoadState`, so a real `Page` satisfies this with no adapter.
   *
   * Required, not optional (design D2): `PageLike` is *implemented* by every
   * test double rather than passed as options, so an optional method here is
   * exactly the shape that let `timeoutMs` and `budget` go silently unset at
   * one call site while every other one set them — a no-op fake is at least
   * visible in that fake; an absent method is invisible everywhere. A page
   * double that cannot say when it settled cannot support a trustworthy
   * verdict.
   *
   * Rejects on timeout, exactly like Playwright — this primitive stays
   * honest about what happened. `executor.ts`'s settling helper is what
   * decides that exceeding the budget is normal and silent, not this method.
   */
  waitForLoadState(state: 'networkidle', options?: { timeout?: number }): Promise<void>;
}

export class ActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActionError';
  }
}

/**
 * An upload whose click landed and opened no file chooser (design
 * upload-a-file-the-test-declares, D1). The click may have done something,
 * such as submit a form, so the executor records it as the click it was and
 * the message says it was clicked (review).
 */
export class UploadClickedError extends ActionError {
  constructor(message: string) {
    super(message);
    this.name = 'UploadClickedError';
  }
}

export interface ActionContext {
  baseUrl: string;
  /**
   * The configured `browser.timeout_ms` (design D1: one knob, not two): bounds how
   * long resolution waits for each candidate element to become visible, and how
   * long `navigate` waits to load. Must be populated by the caller — a Playwright
   * locator's explicit per-call timeout always overrides `page.setDefaultTimeout()`,
   * so leaving this `undefined` silently reinstates a fixed two-second wait for
   * resolution (and thirty seconds for navigation) regardless of what
   * `browser.timeout_ms` says, which is exactly the defect this field once was.
   */
  resolveTimeoutMs?: number;
  /** Extra origins the agent may reach; `baseUrl`'s own is always allowed. */
  allowedOrigins?: string[];
  /** Resolves `{{env.*}}` in action payloads at the moment of acting (design D2). */
  resolveValue?: (value: string) => string;
  /**
   * The page's native dialogs (design answer-native-dialogs, D3): an action
   * whose ref names a control of the open dialog answers it, and never reaches
   * `aria-ref=`.
   */
  dialogs?: Pick<DialogWatch, 'answering' | 'perform'>;
  /**
   * The test's declared files and the page's file choosers (design
   * upload-a-file-the-test-declares, D1, D3). Without them an upload fails.
   */
  uploads?: { files: readonly DeclaredFile[]; choosers: Pick<FileChooserWatch, 'expect'> };
  /**
   * The test's tabs (design follow-a-new-tab, D3): a click on a tab of the
   * list switches to it, and never reaches `aria-ref=`.
   */
  tabs?: Pick<TabSet, 'switching' | 'switchTo'>;
}

/**
 * The longest an upload waits for the chooser its click opens (design
 * upload-a-file-the-test-declares, D1). A page may open one only within the
 * user activation a click grants, which Chromium ends after 5 s, so a longer
 * wait only delays the failure. Measured: an upload to a text beside the
 * picker waited the whole 30 s `browser.timeout_ms`.
 */
export const CHOOSER_WAIT_MS = 5_000;

/** The URL a fresh browser context shows before anything is loaded (design contained-navigation, D2). */
const BLANK_PAGE = 'about:blank';

/**
 * The origins the agent may be on: the application's own, plus whatever the
 * configuration declares. One construction, used by both checks (design
 * contained-navigation, D3) — this defect existed because the rule lived at one
 * call site while claiming to cover everything, and two copies of it that can
 * drift apart would be a poor way to fix that.
 */
export function allowedOriginsFor(baseUrl: string, allowedOrigins: string[] | undefined): Set<string> {
  const allowed = new Set<string>([new URL(baseUrl).origin]);
  for (const origin of allowedOrigins ?? []) {
    allowed.add(new URL(origin).origin);
  }
  return allowed;
}

/**
 * Whether `url` is inside the boundary.
 *
 * `about:blank` is inside it: the browser's own empty page carries no content
 * and is what a fresh context shows before the first `goto`. Everything else is
 * compared by origin, and a URL with no comparable origin — `file:`, `data:` —
 * is **not** allowed. Treating "no origin" as "fine" would be the same
 * permissiveness that produced this defect (design D2).
 */
export function isOriginAllowed(url: string, allowed: ReadonlySet<string>): boolean {
  if (url === BLANK_PAGE) return true;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return false;
  }
  if (origin === 'null') return false;
  return allowed.has(origin);
}

/** Describes the boundary the way both failure messages name it. */
export function describeBoundary(allowed: ReadonlySet<string>): string {
  return [...allowed].join(' or ');
}

/**
 * The one containment that does not depend on the model cooperating: an absolute
 * URL ignores the base entirely (`new URL('https://x/y', base)` is `https://x/y`),
 * so a page that can influence the agent could otherwise send it anywhere while it
 * holds a live session. Compared, not argued with (design D1).
 *
 * Refusing to make the request is strictly better than making it and objecting
 * afterwards, so this stays even though the executor now also checks where the
 * page ended up: the model is told its target is out of bounds and can choose
 * differently, rather than the step simply ending.
 */
function assertAllowedOrigin(url: URL, ctx: ActionContext): void {
  const allowed = allowedOriginsFor(ctx.baseUrl, ctx.allowedOrigins);
  if (!isOriginAllowed(url.toString(), allowed)) {
    throw new ActionError(
      `Refusing to navigate outside the application: ${url.origin} is not ${describeBoundary(allowed)}. ` +
        'Add it to allowed_origins in .blastproof/config.yaml if the app legitimately spans hosts.',
    );
  }
}

function describeTarget(target: AgentTarget): string {
  const parts: string[] = [];
  if (target.role) parts.push(`role=${target.role}`);
  if (target.name) parts.push(`name="${target.name}"`);
  return parts.join(' ') || '(no target)';
}

function normaliseName(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** `f1e25`, however the model wrapped it: `[ref=f1e25]`, `ref=f1e25`. */
function bareRef(ref: string): string {
  return ref.trim().replace(/^\[/, '').replace(/^ref=/, '').replace(/\]$/, '');
}

function describeElement(element: SnapshotElement): string {
  const name = element.name ?? element.text;
  return name === undefined ? element.role : `${element.role} "${name}"`;
}

/**
 * Whether `said` is the text shown on `element` instead of its name, and no
 * other element of the role goes by it (design
 * name-an-element-by-its-visible-text, D2). Another that does may be the one
 * the model meant, with this one's ref copied by mistake.
 */
function namedByItsText(
  said: string | undefined,
  element: SnapshotElement,
  refs: ReadonlyMap<string, SnapshotElement>,
): boolean {
  const name = normaliseName(said);
  if (name === '' || normaliseName(element.visible) !== name) return false;
  for (const other of refs.values()) {
    if (other === element || normaliseName(other.role) !== normaliseName(element.role)) continue;
    if (normaliseName(other.name ?? other.text) === name || normaliseName(other.visible) === name) return false;
  }
  return true;
}

/**
 * Binds an action's target to the element its ref names in the snapshot the
 * model was given (design act-on-the-element-the-model-read, D2/D5). The ref
 * alone decides the element; the role and name the model wrote are checked
 * against that element's line, so a ref copied from the neighbouring line is
 * refused instead of clicking the neighbour. The returned action carries the
 * snapshot's own role and name, which is what the record, the reports and the
 * commit-repeat identity read: the element acted on, never the model's words.
 * The text a user reads on the element is accepted for its name (#258).
 *
 * Throws {@link ActionError}, one failed attempt, on a missing, unknown or
 * mismatched ref. An action with no target (navigate, a bare press) is
 * returned unchanged.
 */
export function bindTarget(action: AgentAction, refs: ReadonlyMap<string, SnapshotElement>): AgentAction {
  const target = action.target;
  // An empty target is no target: a press of the focused element sends one.
  if (!target || (!target.ref && !target.role && !target.name)) return { ...action, target: undefined };
  const fix = 'Use the [ref=…] on the line of the element you mean in the current snapshot.';
  if (!target.ref) {
    throw new ActionError(`refused: the target names no ref, so nothing was done. ${fix}`);
  }
  const ref = bareRef(target.ref);
  const element = refs.get(ref);
  if (!element) {
    throw new ActionError(`refused: no element in the current snapshot has ref "${ref}". ${fix}`);
  }
  const shown = element.name ?? element.text;
  const sameRole = normaliseName(target.role) === normaliseName(element.role);
  const sameName = normaliseName(target.name) === normaliseName(shown) || namedByItsText(target.name, element, refs);
  if (!sameRole || !sameName) {
    const said = [target.role ?? '(no role)', target.name === undefined ? '' : `"${target.name}"`]
      .filter(Boolean)
      .join(' ');
    // The ref may be the right one and only the words wrong, and a model told
    // just to look for another ref repeated itself until the step failed (#258).
    throw new ActionError(
      `refused: ref ${ref} is ${describeElement(element)}, not ${said}, so nothing was done. ` +
        `If ${describeElement(element)} is the element you mean, answer with the same ref and exactly that role and name. ` +
        'If not, use the [ref=…] on the line of the element you mean in the current snapshot.',
    );
  }
  return { ...action, target: { ref, role: element.role, name: shown } };
}

/**
 * Resolves the element a ref names (design act-on-the-element-the-model-read,
 * D1/D4), and nothing else: Playwright's `aria-ref` locator answers with the
 * element the snapshot line was printed from or with none. None means the page
 * changed since the snapshot (the element was replaced, or the page navigated,
 * which Playwright reports as an invalid frame), and fails at once instead of
 * waiting `browser.timeout_ms` for an element that cannot come back. A resolved
 * element is still waited on to be visible, bounded by `resolveTimeoutMs`.
 */
export async function resolveTarget(
  page: PageLike,
  target: AgentTarget,
  resolveTimeoutMs = 2_000,
): Promise<LocatorLike> {
  if (!target.ref) throw new ActionError(`Element not found: ${describeTarget(target)} has no ref`);
  const ref = bareRef(target.ref);
  const locator = page.locator(`aria-ref=${ref}`);
  let count: number;
  try {
    count = await locator.count();
  } catch {
    count = 0;
  }
  if (count === 0) {
    throw new ActionError(
      `Element not found: ${describeTarget(target)} (ref ${ref}) is no longer on the page; it changed since the ` +
        'snapshot. Choose the element again from the fresh snapshot.',
    );
  }
  try {
    await locator.waitFor({ state: 'visible', timeout: resolveTimeoutMs });
  } catch {
    throw new ActionError(
      `Element not found: ${describeTarget(target)} (ref ${ref}) is on the page but did not become visible ` +
        `within ${resolveTimeoutMs}ms.`,
    );
  }
  return locator;
}

function requireTarget(action: AgentAction): AgentTarget {
  if (!action.target?.ref) {
    throw new ActionError(`Action "${action.action}" requires a target (its ref in the snapshot)`);
  }
  return action.target;
}

/** Expands `{{env.*}}` only now, so the value was never in a prompt (design D2). */
function resolve(value: string, ctx: ActionContext): string {
  return ctx.resolveValue ? ctx.resolveValue(value) : value;
}

function requireValue(action: AgentAction): string {
  if (action.value === undefined || action.value === '') {
    throw new ActionError(`Action "${action.action}" requires a value`);
  }
  return action.value;
}

/**
 * Playwright's own words for "the target was fine and something else took the
 * click", written into the call log of an action that then times out
 * (design name-what-blocks-the-click, D2).
 *
 * Quoted rather than re-derived: asking the page which element sits at the
 * target's coordinates costs a second round trip, at the moment an action has
 * just spent the whole browser timeout failing, to recompute what the error
 * already carries.
 *
 * Playwright renders the blocker as a whole element — `<div class="…"></div>`
 * — so the capture takes the **opening** tag and the rest of the rendering is
 * skipped up to the phrase. Bounded to one line, because the call log holds a
 * second element a few lines above (`locator resolved to <button …>`, the
 * target itself) and a pattern allowed to cross newlines names that one
 * instead: the wrong element, and the one this message exists to exonerate.
 *
 * This pattern is the coupling this translation rests on. If Playwright ever
 * rewords the line, the translation stops firing and behaviour reverts to the
 * raw timeout — which is why `tests/actions.test.ts` pins a real call log
 * verbatim rather than a hand-written approximation.
 */
const INTERCEPTS_POINTER = /(<[^>\n]{1,400}>)[^\n]{0,400}?intercepts pointer events/;

/** A framework's overlay class list is long, decorative, and about to be paid for by the token. */
const MAX_BLOCKER_LENGTH = 80;

function truncateBlocker(tag: string): string {
  return tag.length <= MAX_BLOCKER_LENGTH ? tag : `${tag.slice(0, MAX_BLOCKER_LENGTH)}…>`;
}

/**
 * Translates an interception into an obstruction the model can act on, or
 * returns `undefined` for any other failure (design D1/D3).
 *
 * The message leads with the fact that inverts the model's default reading. A
 * bare `locator.click: Timeout 30000ms exceeded` says the target is the
 * problem, so a model given one does the only thing that message supports: it
 * re-resolves the same element under a different accessible name. That was
 * measured against a real application — three attempts, three names, all
 * resolving to the correct element, the whole retry budget spent while the
 * dialog on top of it was never touched. So the first thing this says is that
 * the target was found and is fine, and the last thing it says is that trying
 * another name cannot help.
 *
 * The captured tag is markup, and the model is forbidden from targeting by CSS
 * everywhere else. It is named here as *what took the click* and never as a
 * handle: the route to the overlay is the accessibility snapshot, where the
 * dialog and its close control appear as roles and names.
 */
function obstructionFor(error: unknown, action: AgentAction): ActionError | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const match = INTERCEPTS_POINTER.exec(message);
  if (!match) return undefined;
  const where = action.target ? ` on ${describeTarget(action.target)}` : '';
  return new ActionError(
    `blocked: the ${action.action}${where} was NOT performed. The target was found and is visible, ` +
      `enabled and stable — nothing about it is wrong. ${truncateBlocker(match[1]!)} is on top of it and ` +
      `received the pointer event instead. Something is covering the page: find it in the snapshot — a ` +
      `dialog, a cookie banner, an onboarding overlay — and dismiss it first, using its own close or ` +
      `accept control, or by pressing Escape with no target. Then act on this target again. Choosing a ` +
      `different name for the same target cannot help.`,
  );
}

/**
 * Performs one agent action on the page. `assert`/`done`/`fail` are control
 * actions handled by the executor and rejected here.
 * Returns a short human-readable result string fed back into the next prompt.
 *
 * The obstruction translation is guarded here, over the whole action path,
 * rather than at the five call sites that touch a locator (design D1).
 * `click`, `hover`, `fill`, `select` and a targeted `press` all wait for the
 * same actionability and can all be intercepted; wrapping each of them is five
 * places to forget the sixth, which is this codebase's named recurring defect
 * — a guarantee implemented at a call site instead of over its scope.
 */
export async function performAction(
  page: PageLike,
  action: AgentAction,
  ctx: ActionContext,
): Promise<string> {
  try {
    return await performResolvedAction(page, action, ctx);
  } catch (error) {
    // Conditional on the error text, so anything that is not an interception
    // reaches the model byte-identical to before.
    throw obstructionFor(error, action) ?? error;
  }
}

async function performResolvedAction(
  page: PageLike,
  action: AgentAction,
  ctx: ActionContext,
): Promise<string> {
  if (ctx.dialogs?.answering(action) !== undefined) {
    return ctx.dialogs.perform(action, action.value === undefined ? undefined : resolve(action.value, ctx));
  }
  if (ctx.tabs?.switching(action)) return ctx.tabs.switchTo(action);
  switch (action.action) {
    case 'navigate': {
      const value = resolve(requireValue(action), ctx);
      const url = new URL(value, ctx.baseUrl);
      assertAllowedOrigin(url, ctx);
      // Same knob as resolution (design D1): a slow app is waited for, not just
      // the elements on the page it eventually renders.
      await page.goto(url.toString(), { timeout: ctx.resolveTimeoutMs ?? 30_000 });
      // Where it landed, when that is not where it was asked to go (design
      // judge-sees-the-record, D1). The executor has both facts and used to
      // discard one, which left every later reader — the model, the step
      // record, the judge, and whoever reads the log afterwards — believing a
      // redirected navigation had arrived at the requested URL.
      const landed = page.url();
      return landed === url.toString()
        ? `ok: navigated to ${url.toString()}`
        : `ok: navigated to ${url.toString()}, which redirected to ${landed}`;
    }
    case 'click': {
      const target = requireTarget(action);
      const locator = await resolveTarget(page, target, ctx.resolveTimeoutMs);
      await locator.click();
      return `ok: clicked ${describeTarget(target)}`;
    }
    case 'hover': {
      // Not a commit (design hover-over-an-element, D2): it changes what the
      // page shows, never what the application holds.
      const target = requireTarget(action);
      const locator = await resolveTarget(page, target, ctx.resolveTimeoutMs);
      await locator.hover();
      return `ok: hovered ${describeTarget(target)}`;
    }
    case 'scroll': {
      // Brings into the page what loads only once it is scrolled to (design
      // scroll-an-element-into-view, D1). Every scrolling ancestor moves, so a
      // box inside the page is reached where `window.scrollBy` moves nothing,
      // measured. Always targeted (D2), and not a commit (D3).
      const target = requireTarget(action);
      const locator = await resolveTarget(page, target, ctx.resolveTimeoutMs);
      await locator.scrollIntoViewIfNeeded();
      return `ok: scrolled to ${describeTarget(target)}`;
    }
    case 'upload': {
      // The click a user makes, answered by the chooser it opens (design
      // upload-a-file-the-test-declares, D1): it reaches a hidden input behind
      // a label or a button, which has no ref of its own. The value is a
      // declared path, never substituted (D3).
      const target = requireTarget(action);
      const declared = requireValue(action);
      const file = ctx.uploads?.files.find((one) => one.declared === declared);
      if (ctx.uploads === undefined || file === undefined) {
        throw new ActionError(`"${declared}" is not one of this test's files, so nothing was uploaded.`);
      }
      const locator = await resolveTarget(page, target, ctx.resolveTimeoutMs);
      const waiting = ctx.uploads.choosers.expect();
      try {
        await locator.click();
      } catch (error) {
        waiting.cancel();
        throw error;
      }
      waiting.start(Math.min(ctx.resolveTimeoutMs ?? CHOOSER_WAIT_MS, CHOOSER_WAIT_MS));
      const chooser = await waiting.chooser;
      if (chooser === undefined) {
        throw new UploadClickedError(
          `${describeTarget(target)} was clicked and opened no file chooser, so nothing was uploaded. ` +
            'Whatever that click did on the page has happened. Upload to the element that opens a file chooser.',
        );
      }
      await chooser.setFiles(file.absolute);
      return `ok: uploaded ${declared} to ${describeTarget(target)}`;
    }
    case 'fill': {
      const target = requireTarget(action);
      const value = resolve(requireValue(action), ctx);
      const locator = await resolveTarget(page, target, ctx.resolveTimeoutMs);
      await locator.fill(value);
      return `ok: filled ${describeTarget(target)}`;
    }
    case 'press': {
      const key = action.value ? resolve(action.value, ctx) : 'Enter';
      if (action.target?.ref) {
        const locator = await resolveTarget(page, action.target, ctx.resolveTimeoutMs);
        await locator.press(key);
        return `ok: pressed ${key} on ${describeTarget(action.target)}`;
      }
      await page.keyboard.press(key);
      return `ok: pressed ${key}`;
    }
    case 'select': {
      const target = requireTarget(action);
      const value = resolve(requireValue(action), ctx);
      const locator = await resolveTarget(page, target, ctx.resolveTimeoutMs);
      await locator.selectOption({ label: value });
      return `ok: selected "${value}" in ${describeTarget(target)}`;
    }
    case 'assert':
    case 'done':
    case 'fail':
      throw new ActionError(`Action "${action.action}" is handled by the executor, not the page`);
  }
}

/** A value held in the page, as Playwright hands it back. */
interface ProbeHandle {
  evaluate<R>(fn: (value: never) => R): Promise<R>;
  dispose(): Promise<void>;
}

/** The Playwright calls the default-button lookup needs, beyond {@link PageLike}. */
interface FormProbePage {
  evaluateHandle(fn: () => unknown): Promise<ProbeHandle>;
  locator(selector: string): {
    count(): Promise<number>;
    elementHandle(options?: { timeout?: number }): Promise<ProbeHandle | null>;
    evaluate(
      fn: (element: DomControl, arg: { field: DomControl | null; enter: boolean }) => boolean,
      arg: { field: unknown; enter: boolean },
      options?: { timeout?: number },
    ): Promise<boolean>;
    evaluateHandle(fn: (element: DomControl) => unknown): Promise<ProbeHandle>;
  };
}

/** The DOM a control is read through in the page; this build has no DOM types. */
interface DomControl {
  tagName: string;
  type?: string;
  disabled?: boolean;
  form?: DomControl | null;
  getRootNode(): { querySelectorAll(selector: string): ArrayLike<DomControl> };
  addEventListener(type: string, listener: () => void, options: { capture: boolean; once: boolean }): void;
}

/** Enter submits a form; Space in a field types a space. */
const SUBMIT_KEYS: ReadonlySet<string> = new Set(['Enter', 'NumpadEnter']);
/** The keys that activate a focused button. */
const ACTIVATING_KEYS: ReadonlySet<string> = new Set([...SUBMIT_KEYS, ' ', 'Space', 'Spacebar']);

/** The button a press activates, and whether the press did. */
export interface SubmitControl {
  role: string;
  name: string;
  /**
   * Whether the button was clicked, or its form submitted, since the lookup:
   * asked after the press. Enter in a field whose own handler takes the key
   * (an autocomplete, a tag input) does neither, and must not be recorded as
   * the button's click. Asking also lets go of what the lookup held in the
   * page, so it is asked for a press that was not performed too.
   */
  activated(): Promise<boolean>;
}

/**
 * The button a press activates, as the snapshot shows it (design
 * refuse-the-same-submit-twice, D2): for Enter in a field, the default submit
 * button of the field's form; for Enter or Space with no target, also the
 * focused button itself. The field is the press's target, or the focused
 * element for a press with no target. `undefined` when the page names no such
 * button, when the snapshot does not show it, when the lookup takes longer than
 * `timeoutMs`, and on any failure: the press is then identified as before, and
 * this never fails a step.
 *
 * Implicit submission is a fact about the page that the accessibility snapshot
 * does not carry, since it has no form membership, so the browser is asked.
 * The rule is the one measured in Chromium: Enter in an `<input>` clicks the
 * first submit button its form owns, in tree order, an image button included,
 * and does nothing when that button is disabled. The button is found by asking
 * each `button` line's element, by its ref, whether it is that one. Matching it
 * by its text would be the search by name that
 * act-on-the-element-the-model-read removed.
 */
export async function submitControlOf(
  page: PageLike,
  action: AgentAction,
  refs: ReadonlyMap<string, SnapshotElement>,
  timeoutMs = 2_000,
): Promise<SubmitControl | undefined> {
  if (action.action !== 'press') return undefined;
  // `||`, as `performAction` reads it: an empty key is Enter too.
  const key = action.value || 'Enter';
  const enter = SUBMIT_KEYS.has(key);
  // Space activates only a button that has the focus; on a named target the
  // record already knows whether it is a button.
  if (!enter && !(ACTIVATING_KEYS.has(key) && !action.target?.ref)) return undefined;
  if (action.target?.role !== undefined && action.target.role.trim().toLowerCase() === 'button') return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    return await Promise.race([findSubmitControl(page as unknown as FormProbePage, action, enter, refs, timeoutMs), late]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function findSubmitControl(
  probe: FormProbePage,
  action: AgentAction,
  enter: boolean,
  refs: ReadonlyMap<string, SnapshotElement>,
  timeoutMs: number,
): Promise<SubmitControl | undefined> {
  let field: ProbeHandle | null;
  if (action.target?.ref) {
    const locator = probe.locator(`aria-ref=${bareRef(action.target.ref)}`);
    if ((await locator.count()) === 0) return undefined;
    field = await locator.elementHandle({ timeout: timeoutMs });
  } else {
    field = await probe.evaluateHandle(
      () => (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement,
    );
  }
  try {
    for (const [ref, element] of refs) {
      if (element.role !== 'button') continue;
      const locator = probe.locator(`aria-ref=${ref}`);
      let clicks: ProbeHandle;
      try {
        if ((await locator.count()) === 0) continue;
        const isIt = await locator.evaluate(
          (button, arg) => {
            const candidate = arg.field;
            if (candidate === null) return false;
            // The focused element is this button: the key activates it.
            if (candidate === button) return true;
            // Enter in an input its form owns. A textarea takes Enter as a new line.
            if (!arg.enter || candidate.tagName !== 'INPUT' || !candidate.form) return false;
            if (['button', 'submit', 'reset', 'image', 'file', 'color', 'range', 'hidden'].includes(candidate.type ?? 'text')) {
              return false;
            }
            const form = candidate.form;
            const owned = Array.from(form.getRootNode().querySelectorAll('button, input'));
            const first = owned.find((control) => control.form === form && (control.type === 'submit' || control.type === 'image'));
            // A disabled default button means Enter submits nothing.
            return first === button && !first.disabled;
          },
          { field, enter },
          { timeout: timeoutMs },
        );
        if (!isIt) continue;
        clicks = await locator.evaluateHandle((button) => {
          // No named function in here: this body is sent to the page as text,
          // and a compiler's name helper would not exist there.
          const seen = { clicked: false };
          button.addEventListener('click', () => { seen.clicked = true; }, { capture: true, once: true });
          // A key handler that calls `requestSubmit()` itself clicks nothing
          // and submits all the same.
          button.form?.addEventListener('submit', () => { seen.clicked = true; }, { capture: true, once: true });
          return seen;
        });
      } catch {
        // Another frame's element, or one that went away: not this button.
        continue;
      }
      return {
        role: element.role,
        name: element.name ?? element.text ?? '',
        activated: async () => {
          try {
            return await clicks.evaluate((seen: { clicked: boolean }) => seen.clicked);
          } catch {
            // The page that held the answer is gone: the press navigated.
            return true;
          } finally {
            await clicks.dispose().catch(() => undefined);
          }
        },
      };
    }
    return undefined;
  } finally {
    await field?.dispose().catch(() => undefined);
  }
}
