import type { AgentAction } from '../llm/schemas.js';
import { ActionError, isOriginAllowed } from './actions.js';

/**
 * Native browser dialogs (design answer-native-dialogs). With no `dialog`
 * listener Playwright dismisses every one itself, so a `confirm()` was answered
 * "Cancel" before the model saw it. This holds the dialog open instead, shows
 * it as the snapshot (D2), and answers it only through an action of the model's
 * (D1, D3).
 *
 * Nothing on the page answers while a native dialog is open: a click, an
 * `evaluate`, even `ariaSnapshot()` waits for it (measured on 0.35.0). So every
 * page call the executor makes between an action and the next snapshot goes
 * through {@link DialogWatch.race}, which returns as soon as a dialog opens.
 */

export type DialogKind = 'alert' | 'confirm' | 'prompt' | 'beforeunload';

/** The part of Playwright's `Dialog` used here. */
export interface DialogLike {
  type(): string;
  message(): string;
  defaultValue(): string;
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
}

/** Chromium's `Page.javascriptDialogOpening`, the one source of a dialog's frame (D5). */
export interface DialogSource {
  url: string;
  message: string;
  type: string;
  /** The frame that opened it; how an `about:` frame is traced to the page that made it. */
  frameId?: string;
}

/** One frame of `Page.getFrameTree`, as much of it as attribution reads. */
interface FrameTreeNode {
  frame: { id: string; parentId?: string; url: string };
  childFrames?: FrameTreeNode[];
}

interface CdpSessionLike {
  send(method: string): Promise<unknown>;
  on(event: string, listener: (event: never) => void): unknown;
  detach(): Promise<void>;
}

interface DialogPage {
  on(event: 'dialog', listener: (dialog: DialogLike) => void): unknown;
  off(event: 'dialog', listener: (dialog: DialogLike) => void): unknown;
  context(): { newCDPSession(page: unknown): Promise<CdpSessionLike> };
}

/**
 * The page's frames, kept from DevTools events (design answer-native-dialogs,
 * D5). Kept rather than asked for: `Page.getFrameTree` does not answer while a
 * native dialog is open, measured, so it is asked once, before any dialog.
 */
export class FrameMap {
  private readonly frames = new Map<string, { parent?: string; url?: string }>();

  load(tree: FrameTreeNode, parent?: string): void {
    this.frames.set(tree.frame.id, { parent, url: tree.frame.url });
    for (const child of tree.childFrames ?? []) this.load(child, tree.frame.id);
  }

  attached(id: string, parent: string | undefined): void {
    const known = this.frames.get(id);
    this.frames.set(id, { ...known, parent });
  }

  navigated(id: string, parent: string | undefined, url: string): void {
    this.frames.set(id, { parent, url });
  }

  detached(id: string): void {
    this.frames.delete(id);
  }

  /**
   * The URL a frame's origin is judged by: its own, or for an `about:` frame,
   * or one created and not yet navigated, the first ancestor's that is not
   * `about:`. Such a frame inherits the origin of the page that made it, so a
   * frame of another origin could otherwise open a dialog from a child it
   * created and be judged as `about:blank`. `undefined` for an unknown frame.
   */
  urlFor(id: string): string | undefined {
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at !== undefined && !seen.has(at)) {
      seen.add(at);
      const frame = this.frames.get(at);
      if (!frame) return undefined;
      if (frame.url !== undefined && !frame.url.startsWith('about:')) return frame.url;
      // A page that never left `about:blank`, judged as navigation judges it.
      if (frame.parent === undefined) return frame.url;
      at = frame.parent;
    }
    return undefined;
  }
}

/**
 * How long a dialog waits for the DevTools event naming its frame. The two
 * events arrive separately and in no fixed order; unattributed after this, the
 * dialog is dismissed as if from outside the allowed origins (D5).
 */
export const DIALOG_ATTRIBUTION_MS = 1_000;

/** Chromium shows no page text for a `beforeunload`, so its line has a fixed name (D2). */
export const BEFOREUNLOAD_NAME = 'This page asks you to confirm that you want to leave';

const KINDS: ReadonlySet<string> = new Set(['alert', 'confirm', 'prompt', 'beforeunload']);

/** `d3b1`: dialog 3, control 1. Never an AI-mode ref (`e12`, `f1e3`), so never sent to `aria-ref=`. */
const DIALOG_REF = /^d\d+b\d+$/;

/** Whether a ref names a control of a native dialog rather than an element of the page. */
export function isDialogRef(ref: string | undefined): boolean {
  if (ref === undefined) return false;
  return DIALOG_REF.test(ref.trim().replace(/^\[/, '').replace(/^ref=/, '').replace(/\]$/, ''));
}

interface Control {
  ref: string;
  role: 'button' | 'textbox';
  name: string;
  /** What clicking it does; a textbox is filled, not clicked. */
  answer?: 'accept' | 'dismiss';
}

interface OpenDialog {
  dialog: DialogLike;
  kind: DialogKind;
  message: string;
  /** Numbers its refs, so a ref of an earlier dialog is not in this one's snapshot. */
  seq: number;
  /** A prompt's value: its default until the model fills it. */
  value: string;
}

/** How a dialog's answer is treated by the step's rules (D6). */
export type DialogAnswer = 'alert' | 'dialog';

/**
 * Whether a snapshot is a native dialog, as `DialogWatch.lines()` writes one
 * (design judge-a-dialog-for-what-it-shows, D2). Read from the first line:
 * an ARIA snapshot prints a page element's name in quotes and only the
 * attributes Playwright knows, so `[native confirm]` after the name cannot
 * come from a page, and a page's snapshot starts with its `url:` line anyway.
 * A forgery would only add a question that can fail a judgment, never pass one.
 *
 * Loose on purpose: the judge reads the line masked, and a secret ending in a
 * backslash leaves the closing quote escaped, while one equal to a kind word
 * replaces it with its label. Strict, either would hide the dialog and skip the
 * rule; loose, the only cost is the safe direction above.
 */
export function isDialogSnapshot(snapshot: string): boolean {
  const first = snapshot.split('\n', 1)[0] ?? '';
  return /^- alertdialog ".*" \[native .+\]:$/.test(first);
}

function quoted(text: string): string {
  // As the snapshot prints a name, on one line.
  return `"${text.replace(/\s*\n\s*/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function controlsOf(open: OpenDialog): Control[] {
  const ref = (n: number): string => `d${open.seq}b${n}`;
  switch (open.kind) {
    case 'alert':
      return [{ ref: ref(1), role: 'button', name: 'OK', answer: 'accept' }];
    case 'confirm':
      return [
        { ref: ref(1), role: 'button', name: 'OK', answer: 'accept' },
        { ref: ref(2), role: 'button', name: 'Cancel', answer: 'dismiss' },
      ];
    case 'prompt':
      return [
        { ref: ref(1), role: 'textbox', name: open.message },
        { ref: ref(2), role: 'button', name: 'OK', answer: 'accept' },
        { ref: ref(3), role: 'button', name: 'Cancel', answer: 'dismiss' },
      ];
    case 'beforeunload':
      return [
        { ref: ref(1), role: 'button', name: 'Leave', answer: 'accept' },
        { ref: ref(2), role: 'button', name: 'Stay', answer: 'dismiss' },
      ];
  }
}

function nameOf(open: OpenDialog): string {
  return open.kind === 'beforeunload' ? BEFOREUNLOAD_NAME : open.message;
}

export class DialogWatch {
  private open: OpenDialog | undefined;
  private seq = 0;
  private readonly openers = new Set<() => void>();
  private sources: (DialogSource & { at: number })[] = [];
  /** Dialogs still being attributed, so a dismissal can wait for them (finding 6). */
  private readonly attributing = new Set<Promise<void>>();
  private closed = false;
  private readonly sourceWaiters = new Set<() => void>();
  /** The rest of each action a dialog interrupted (D4), settled after the answer. */
  private pending: Promise<string | undefined>[] = [];
  private readonly closers: (() => unknown)[] = [];

  constructor(
    private readonly allowed: ReadonlySet<string>,
    private readonly onHidden?: (origin: string | undefined) => void,
    private readonly attributionMs = DIALOG_ATTRIBUTION_MS,
    /** Traces an `about:` frame to the page that made it; without it, such a dialog is unattributed. */
    private readonly resolveFrame?: (frameId: string) => string | undefined,
  ) {}

  get isOpen(): boolean {
    return this.open !== undefined;
  }

  /** Records the frame Chromium says opened a dialog (D5). */
  noteSource(source: DialogSource): void {
    this.sources.push({ ...source, at: Date.now() });
    for (const wake of this.sourceWaiters) wake();
  }

  /** Playwright's `dialog` event: hold it, or dismiss it unseen (D5). */
  receive(dialog: DialogLike): Promise<void> {
    const receiving = this.hold(dialog);
    this.attributing.add(receiving);
    void receiving.finally(() => this.attributing.delete(receiving));
    return receiving;
  }

  private async hold(dialog: DialogLike): Promise<void> {
    const kind = dialog.type();
    const url = await this.sourceOf(dialog);
    // Closed while it was being attributed: nobody is left to answer it.
    if (this.closed) {
      await dialog.dismiss().catch(() => undefined);
      return;
    }
    if (!KINDS.has(kind) || url === undefined || !isOriginAllowed(url, this.allowed)) {
      this.onHidden?.(url === undefined ? undefined : originOf(url));
      await dialog.dismiss().catch(() => undefined);
      return;
    }
    // A dialog is modal: a second cannot open while one is held, so this
    // replaces nothing. Should one somehow be held, it is dismissed, never
    // left for the page to wait on.
    const previous = this.open;
    this.seq++;
    this.open = { dialog, kind: kind as DialogKind, message: dialog.message(), seq: this.seq, value: dialog.defaultValue() };
    if (previous) await previous.dialog.dismiss().catch(() => undefined);
    for (const wake of this.openers) wake();
  }

  private async sourceOf(dialog: DialogLike): Promise<string | undefined> {
    const deadline = Date.now() + this.attributionMs;
    while (true) {
      // A source older than the window belongs to a dialog already given up
      // on; left in, it could vouch for a later one with the same text.
      const stale = Date.now() - 2 * this.attributionMs;
      this.sources = this.sources.filter((source) => source.at >= stale);
      const at = this.sources.findIndex((source) => source.type === dialog.type() && source.message === dialog.message());
      if (at >= 0) {
        const source = this.sources.splice(at, 1)[0]!;
        if (!source.url.startsWith('about:')) return source.url;
        if (source.frameId === undefined || this.resolveFrame === undefined) return undefined;
        return this.resolveFrame(source.frameId);
      }
      const left = deadline - Date.now();
      if (left <= 0) return undefined;
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          this.sourceWaiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, left);
        this.sourceWaiters.add(wake);
      });
    }
  }

  /**
   * Waits for `work`, or for a dialog to open, whichever comes first (D4). When
   * a dialog opens, `work` is left running and handed back as `rest`: it
   * settles once the dialog is answered.
   */
  async race<T>(work: Promise<T>): Promise<{ opened: false; value: T } | { opened: true; rest: Promise<T> }> {
    if (this.open) {
      work.catch(() => undefined);
      return { opened: true, rest: work };
    }
    let wake: () => void = () => undefined;
    const opened = new Promise<'opened'>((resolve) => {
      wake = () => resolve('opened');
      this.openers.add(wake);
    });
    try {
      const first = await Promise.race([work.then((value) => ({ value })), opened]);
      if (first === 'opened') {
        work.catch(() => undefined);
        return { opened: true, rest: work };
      }
      return { opened: false, value: first.value };
    } finally {
      this.openers.delete(wake);
    }
  }

  /** Keeps the rest of an interrupted action, to settle after the answer (D4). */
  keep(rest: Promise<unknown>): void {
    this.pending.push(
      rest.then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
    );
  }

  /**
   * Settles the rest of every interrupted action, unless another dialog opens
   * first, and returns what any of them failed with. Called after an answer and
   * before every wait for the page, so nothing of an action is still running
   * when the page is read (D4).
   */
  async drain(): Promise<string | undefined> {
    if (this.pending.length === 0 || this.open) return undefined;
    const waiting = this.pending;
    const raced = await this.race(Promise.all(waiting));
    if (raced.opened) return undefined;
    this.pending = this.pending.filter((entry) => !waiting.includes(entry));
    const errors = raced.value.filter((error): error is string => error !== undefined);
    return errors.length === 0 ? undefined : errors.join('; ');
  }

  /** The open dialog as snapshot lines, or `undefined` when none is open (D2). */
  lines(): string | undefined {
    const open = this.open;
    if (!open) return undefined;
    const out = [
      `- alertdialog ${quoted(nameOf(open))} [native ${open.kind}]:`,
      // Context for every model. Not the guarantee: a claim about the page passed
      // on it (#218), so `judge()` fails one by rule (`isDialogSnapshot`,
      // `behindTheDialog`).
      '  - text: The page behind this dialog cannot be seen until the dialog is answered.',
    ];
    for (const control of controlsOf(open)) {
      const value = control.role === 'textbox' && open.value !== '' ? `: ${open.value.replace(/\s*\n\s*/g, ' ')}` : '';
      out.push(`  - ${control.role} ${quoted(control.name)} [ref=${control.ref}]${value}`);
    }
    return out.join('\n');
  }

  /** The open dialog's name, as its line shows it. */
  name(): string | undefined {
    return this.open ? nameOf(this.open) : undefined;
  }

  /** The kind of the open dialog. */
  kind(): DialogKind | undefined {
    return this.open?.kind;
  }

  /** The open dialog, as an action's result names it. */
  describe(): string {
    const open = this.open;
    return open ? `a native ${open.kind} dialog ${quoted(nameOf(open))}` : 'a native dialog';
  }

  /**
   * How the step's rules treat `action` (D6): `'alert'` or `'dialog'` when it
   * answers the open dialog, `undefined` when it acts on the page.
   */
  answering(action: AgentAction): DialogAnswer | undefined {
    if (!isDialogRef(action.target?.ref)) return undefined;
    // A ref of a dialog no longer open still goes to `perform`, which says so,
    // never to `aria-ref=` on the page.
    return this.open?.kind === 'alert' ? 'alert' : 'dialog';
  }

  /**
   * Performs an action on the open dialog (D3): a click on a button answers it,
   * a fill of a prompt's textbox sets the value its OK will send. `value` is
   * already resolved from its placeholder.
   */
  async perform(action: AgentAction, value: string | undefined): Promise<string> {
    const open = this.open;
    const ref = action.target?.ref?.trim().replace(/^\[/, '').replace(/^ref=/, '').replace(/\]$/, '');
    const control = open ? controlsOf(open).find((candidate) => candidate.ref === ref) : undefined;
    if (!open || !control) {
      throw new ActionError(
        `Element not found: ref ${ref ?? '(none)'} belonged to a native dialog that is no longer open. ` +
          'Choose the element again from the fresh snapshot.',
      );
    }
    if (action.action === 'fill' && control.role === 'textbox') {
      open.value = value ?? '';
      return `ok: filled the textbox of ${this.describe()}`;
    }
    if (action.action === 'click' && control.answer !== undefined) {
      const described = this.describe();
      // Cleared first: answering can open the next dialog at once.
      this.open = undefined;
      if (control.answer === 'accept') {
        await open.dialog.accept(open.kind === 'prompt' ? open.value : undefined);
        return `ok: accepted ${described} (clicked "${control.name}")`;
      }
      await open.dialog.dismiss();
      return `ok: dismissed ${described} (clicked "${control.name}")`;
    }
    throw new ActionError(
      `${action.action} cannot act on ${control.role} "${control.name}" of ${this.describe()}: a native dialog is ` +
        `answered by clicking one of its buttons${open.kind === 'prompt' ? ', after filling its textbox if the step gives a value' : ''}.`,
    );
  }

  /** Dismisses a dialog still open, so the page can close or be captured (D8). */
  async dismissOpen(): Promise<void> {
    // A dialog still being attributed is held a moment later; wait for it.
    await Promise.all([...this.attributing]);
    const open = this.open;
    if (!open) return;
    this.open = undefined;
    await open.dialog.dismiss().catch(() => undefined);
  }

  /** Dismisses what is open and stops listening (D8). */
  async close(): Promise<void> {
    this.closed = true;
    await this.dismissOpen();
    for (const closer of this.closers.splice(0)) {
      try {
        await closer();
      } catch {
        // The page or its session is already gone.
      }
    }
  }

  /** Registers what {@link close} undoes. */
  onClose(closer: () => unknown): void {
    this.closers.push(closer);
  }
}

function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * Starts holding the native dialogs of `page` (D2, D5). A page double with no
 * `on` gets a watch that never sees a dialog; a real Playwright page always has
 * one. Without a DevTools session (another browser), no dialog can be
 * attributed, so every one is dismissed and reported (D5).
 */
export async function watchDialogs(
  page: unknown,
  allowed: ReadonlySet<string>,
  onHidden?: (origin: string | undefined) => void,
  attributionMs = DIALOG_ATTRIBUTION_MS,
): Promise<DialogWatch> {
  const target = page as Partial<DialogPage>;
  if (typeof target.on !== 'function') return new DialogWatch(allowed, onHidden, attributionMs);
  let session: CdpSessionLike | undefined;
  try {
    session = await target.context!().newCDPSession(page);
  } catch {
    // No attribution: D5 dismisses every dialog unseen.
  }
  const frames = new FrameMap();
  const watch = new DialogWatch(allowed, onHidden, attributionMs, session ? (id) => frames.urlFor(id) : undefined);
  if (session) {
    watch.onClose(() => session!.detach());
    try {
      session.on('Page.javascriptDialogOpening', (source: DialogSource) => watch.noteSource(source));
      session.on('Page.frameAttached', (event: { frameId: string; parentFrameId?: string }) =>
        frames.attached(event.frameId, event.parentFrameId),
      );
      session.on('Page.frameNavigated', (event: { frame: { id: string; parentId?: string; url: string } }) =>
        frames.navigated(event.frame.id, event.frame.parentId, event.frame.url),
      );
      session.on('Page.frameDetached', (event: { frameId: string }) => frames.detached(event.frameId));
      await session.send('Page.enable');
      const { frameTree } = (await session.send('Page.getFrameTree')) as { frameTree: FrameTreeNode };
      frames.load(frameTree);
    } catch {
      // As above.
    }
  }
  const listener = (dialog: DialogLike): void => void watch.receive(dialog);
  target.on('dialog', listener);
  watch.onClose(() => target.off?.('dialog', listener));
  return watch;
}
