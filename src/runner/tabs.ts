import type { AgentAction } from '../llm/schemas.js';
import { ActionError, isOriginAllowed, type PageLike } from './actions.js';
import type { DialogWatch } from './dialog.js';
import type { FileChooserWatch } from './filechooser.js';

/**
 * The tabs of one test (design follow-a-new-tab). Every tab a page of the test
 * opens is held here with its own dialog and file chooser watch (D5). The
 * current tab is the one the executor reads and acts on; it changes only when
 * the executor calls {@link TabSet.sync}, just before a snapshot, never between
 * a snapshot and the action decided on it (D1): a new page's refs start at
 * `e1`, as its opener's do, so an action chosen on one would act on the other's
 * element of the same number.
 */

/** The page events a tab is watched for. A page double without `on` is one tab forever. */
interface TabEvents {
  on(event: 'popup', listener: (page: PageLike) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  off(event: 'popup', listener: (page: PageLike) => void): unknown;
  off(event: 'close', listener: () => void): unknown;
  title(): Promise<string>;
  context(): { newCDPSession(page: unknown): Promise<CdpSession> };
}

interface CdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (event: never) => void): unknown;
  detach(): Promise<void>;
}

interface TargetInfo {
  targetId: string;
  openerId?: string;
  type?: string;
}

/**
 * How long a tab the browser announced is waited for before a snapshot (D1).
 * Playwright's `popup` comes once the new page has its first URL, measured
 * 20 ms after the click on a `target="_blank"` link returned, which is after
 * the settle wait; Chromium's `Target.targetCreated` came before it returned.
 */
export const TAB_OPEN_WAIT_MS = 5_000;

export interface TabWatches {
  dialogs: DialogWatch;
  choosers: FileChooserWatch;
}

interface Tab extends TabWatches {
  id: number;
  page: PageLike;
  closed: boolean;
  /**
   * What the tab is called, read only while it was inside the allowed origins
   * (D4): a tab that closed, left them or holds a dialog keeps this one.
   * Empty until then.
   */
  name: string;
  /** Not yet followed: a new tab is followed once, when it is first inside the allowed origins (D1, D4). */
  unfollowed: boolean;
  /** Whether the action that opened it has been told (D4). */
  announced: boolean;
  ready: Promise<void>;
  /** Its watches exist: a tab that opened while {@link TabSet.sync} ran waits for the next one. */
  isReady: boolean;
  /** Chromium's id for it, once its DevTools session has said (D1). */
  targetId?: string;
  opener?: Tab;
  stop: () => void;
}

/** Where a tab is, for following, listing and reading it (D4). */
type TabState = 'inside' | 'outside' | 'blank';

/** A tab's ref in the tab list: `t<n>`, never a page's `e<n>` or a dialog's `d<n>b<n>` (D3). */
const TAB_REF = /^t\d+$/;

/** How long a tab's title is waited for; a page that does not answer keeps the last one. */
const TITLE_TIMEOUT_MS = 1_000;

/** The first line of the tab list (D3). `[browser]` is no attribute a page's snapshot can print. */
export const TAB_LIST_HEADER = '- tablist "Browser tabs" [browser]:';

function bare(ref: string): string {
  return ref.trim().replace(/^\[/, '').replace(/^ref=/, '').replace(/\]$/, '');
}

export function isTabRef(ref: string | undefined): boolean {
  return ref !== undefined && TAB_REF.test(bare(ref));
}

/**
 * A snapshot without its tab list, for every comparison of one page with
 * another (D3, review): a background tab's title changing, or a dialog mark
 * appearing, is no change of the page the agent acted on.
 */
export function withoutTabList(snapshot: string): string {
  const lines = snapshot.split('\n');
  const at = lines.indexOf(TAB_LIST_HEADER);
  if (at < 0) return snapshot;
  let end = at + 1;
  while (end < lines.length && lines[end]!.startsWith('  - tab ')) end++;
  lines.splice(at, end - at);
  return lines.join('\n');
}

/** As the snapshot prints a name, on one line. */
function quoted(text: string): string {
  return `"${text.replace(/\s*\n\s*/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'an address that is not a web origin';
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export interface TabSync {
  /** Notes for the action that opened or closed a tab (D2, D4), unmasked. */
  notes: string[];
  /** Every tab of the test has closed (D2). */
  allClosed: boolean;
}

export class TabSet {
  private readonly tabs: Tab[] = [];
  private nextId = 1;
  private currentTab!: Tab;
  /** Tabs in the order they were current, the last most recently (D2). */
  private readonly recent: Tab[] = [];
  /** Tabs Chromium announced that are not held yet, by target id (D1). */
  private readonly pending = new Set<string>();
  /** The target ids of the tabs held. */
  private readonly known = new Set<string>();
  private readonly openWaiters = new Set<() => void>();

  private constructor(
    private readonly allowed: ReadonlySet<string>,
    private readonly watch: (page: PageLike) => Promise<TabWatches>,
    private readonly openWaitMs: number,
  ) {}

  /** Holds `first` as the current tab, and every tab it or its tabs open from now on. */
  static async start(
    first: PageLike,
    allowed: ReadonlySet<string>,
    watch: (page: PageLike) => Promise<TabWatches>,
    openWaitMs = TAB_OPEN_WAIT_MS,
  ): Promise<TabSet> {
    const set = new TabSet(allowed, watch, openWaitMs);
    const tab = set.add(first, undefined);
    await tab.ready;
    tab.unfollowed = false;
    tab.announced = true;
    set.currentTab = tab;
    set.recent.push(tab);
    return set;
  }

  get current(): PageLike {
    return this.currentTab.page;
  }

  get dialogs(): DialogWatch {
    return this.currentTab.dialogs;
  }

  get choosers(): FileChooserWatch {
    return this.currentTab.choosers;
  }

  /**
   * A dialog that decides something, held in a tab the agent is not on (D5,
   * review): a step must not close on `done` while it waits, since the end of
   * the test dismisses it and cancels what the step asked for.
   */
  heldElsewhere(): DialogWatch | undefined {
    // Only a tab the agent can switch to (second review): one outside or blank
    // has no ref, and refusing on it would only spend the step's attempts.
    return this.open().find(
      (tab) =>
        tab !== this.currentTab && this.state(tab) === 'inside' && tab.dialogs.isOpen && tab.dialogs.kind() !== 'alert',
    )?.dialogs;
  }

  private wake(): void {
    for (const wake of this.openWaiters) wake();
  }

  private add(page: PageLike, opener: Tab | undefined): Tab {
    const events = page as Partial<TabEvents>;
    const tab: Tab = {
      id: this.nextId++,
      page,
      closed: false,
      name: '',
      unfollowed: true,
      announced: false,
      dialogs: undefined as never,
      choosers: undefined as never,
      ready: Promise.resolve(),
      isReady: false,
      opener,
      stop: () => undefined,
    };
    this.tabs.push(tab);
    if (typeof events.on !== 'function' || typeof events.off !== 'function') {
      tab.ready = this.watch(page).then((watches) => void Object.assign(tab, watches, { isReady: true }));
      return tab;
    }
    const onPopup = (opened: PageLike): void => {
      this.add(opened, tab);
      this.wake();
    };
    const onClose = (): void => {
      tab.closed = true;
      // The page is gone: nothing is left to answer or to choose.
      void tab.ready.then(() => {
        tab.choosers.close();
        return tab.dialogs.close();
      });
      this.wake();
    };
    events.on('popup', onPopup);
    events.on('close', onClose);
    tab.stop = () => {
      events.off!('popup', onPopup);
      events.off!('close', onClose);
    };
    const announcing = this.announceOpens(tab, events);
    tab.ready = Promise.all([this.watch(page), announcing]).then(([watches, detach]) => {
      const stop = tab.stop;
      tab.stop = () => {
        stop();
        void detach?.().catch(() => undefined);
      };
      Object.assign(tab, watches, { isReady: true });
      if (tab.closed) {
        watches.choosers.close();
        return watches.dialogs.close();
      }
    });
    return tab;
  }

  /**
   * Learns the tabs Chromium says this tab opens (D1), through a DevTools
   * session: `Target.targetCreated` with this tab as opener comes before the
   * click that opened it returns, and Playwright's `popup` after. Counted by
   * target id: a tab already held (`setDiscoverTargets` replays the existing
   * ones) is not counted, and one destroyed before it was handed over, a
   * download say, stops being waited for. A tab is held once its own session
   * names it. Without a session (another browser) nothing is counted, and a
   * tab Playwright hands over late is followed at the snapshot after.
   */
  private async announceOpens(tab: Tab, events: Partial<TabEvents>): Promise<(() => Promise<void>) | undefined> {
    if (typeof events.context !== 'function') return undefined;
    let session: CdpSession;
    try {
      session = await events.context().newCDPSession(tab.page);
    } catch {
      return undefined;
    }
    try {
      const { targetInfo } = (await session.send('Target.getTargetInfo')) as { targetInfo: TargetInfo };
      tab.targetId = targetInfo.targetId;
      this.known.add(targetInfo.targetId);
      this.pending.delete(targetInfo.targetId);
      this.wake();
      session.on('Target.targetCreated', (event: { targetInfo: TargetInfo }) => {
        const created = event.targetInfo;
        if (created.openerId !== tab.targetId || (created.type ?? 'page') !== 'page') return;
        if (this.known.has(created.targetId)) return;
        this.pending.add(created.targetId);
      });
      session.on('Target.targetDestroyed', (event: { targetId: string }) => {
        if (this.pending.delete(event.targetId)) this.wake();
      });
      await session.send('Target.setDiscoverTargets', { discover: true });
    } catch {
      // Counted as nothing, as without a session.
    }
    return () => session.detach();
  }

  /** Waits for every announced tab to be held, or for the bound (D1). */
  private async waitForAnnounced(): Promise<void> {
    const deadline = Date.now() + this.openWaitMs;
    while (this.pending.size > 0) {
      const left = deadline - Date.now();
      if (left <= 0) {
        // Given up on: one that comes later is followed at a later snapshot.
        this.pending.clear();
        return;
      }
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          this.openWaiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, left);
        this.openWaiters.add(wake);
      });
    }
  }

  /**
   * Where the tab is (D4). A tab at `about:blank` is neither followed nor read
   * until it loads a page of its own (review): a blank window takes the origin
   * of whatever made it, which can be a frame from outside the allowed
   * origins writing into it, and the window a sign-in opens blank is sent to
   * the provider a moment later.
   */
  private state(tab: Tab): TabState {
    const url = tab.page.url();
    if (url.startsWith('about:')) return 'blank';
    return isOriginAllowed(url, this.allowed) ? 'inside' : 'outside';
  }

  private async readName(tab: Tab): Promise<void> {
    // A tab with a dialog open cannot answer, and one outside the allowed
    // origins is never read (D4).
    if (tab.closed || tab.dialogs.isOpen || this.state(tab) !== 'inside') return;
    const events = tab.page as Partial<TabEvents>;
    if (typeof events.title !== 'function') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reading = tab.dialogs.race(events.title().catch(() => undefined));
    const read = await Promise.race([
      reading,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), TITLE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (read === undefined || read.opened || read.value === undefined) return;
    // Read again where the tab is now: it may have left while it answered.
    if (this.state(tab) !== 'inside') return;
    const title = read.value.trim();
    tab.name = title === '' ? pathOf(tab.page.url()) : title;
  }

  private nameOf(tab: Tab): string {
    if (tab.name !== '') return tab.name;
    return this.state(tab) === 'inside' && !tab.closed ? pathOf(tab.page.url()) : 'a tab';
  }

  private open(): Tab[] {
    return this.tabs.filter((tab) => !tab.closed && tab.isReady);
  }

  private makeCurrent(tab: Tab): void {
    this.currentTab = tab;
    const at = this.recent.indexOf(tab);
    if (at >= 0) this.recent.splice(at, 1);
    this.recent.push(tab);
  }

  /**
   * Brings the tabs up to date, just before a snapshot (D1): follows the
   * newest tab that opened inside the allowed origins, returns from a closed
   * current tab to its opener (D2), and says so in notes for the action.
   */
  async sync(): Promise<TabSync> {
    await this.waitForAnnounced();
    // A popup handler adds a tab while this runs; take every one it added.
    for (let seen = 0; seen < this.tabs.length; ) {
      const pending = this.tabs.slice(seen);
      seen = this.tabs.length;
      await Promise.all(pending.map((tab) => tab.ready));
    }
    // Names are shown only in the list, which needs two tabs (review: no page
    // call on a test that never opens one).
    if (this.open().length > 1) await Promise.all(this.open().map((tab) => this.readName(tab)));
    const notes: string[] = [];

    if (this.currentTab.closed) {
      const gone = this.currentTab;
      let back: Tab | undefined = gone.opener;
      while (back !== undefined && back.closed) back = back.opener;
      back ??= [...this.recent].reverse().find((tab) => !tab.closed);
      if (back === undefined) return { notes, allClosed: true };
      this.makeCurrent(back);
      notes.push(`the tab closed (${quoted(this.nameOf(gone))}), and you are now on ${quoted(this.nameOf(back))}`);
    }

    let follow: Tab | undefined;
    const newest = this.open().at(-1);
    for (const tab of this.open()) {
      if (!tab.unfollowed) continue;
      const state = this.state(tab);
      // Not loaded yet: decided once it is (review).
      if (state === 'blank') continue;
      if (state === 'outside') {
        if (!tab.announced) {
          tab.announced = true;
          notes.push(
            `a new tab opened at ${originOf(tab.page.url())}, outside the allowed origins, and was not followed. ` +
              'Add its origin to allowed_origins in .blastproof/config.yaml if the journey uses it.',
          );
        }
        continue;
      }
      // A tab first seen outside is followed when it comes back only if no
      // tab opened after it (D4).
      if (tab.announced && tab !== newest) {
        tab.unfollowed = false;
        continue;
      }
      if (follow !== undefined) {
        follow.unfollowed = false;
        follow.announced = true;
        notes.push(`a new tab opened (${quoted(this.nameOf(follow))})`);
      }
      follow = tab;
    }
    if (follow !== undefined) {
      const returned = follow.announced;
      follow.unfollowed = false;
      follow.announced = true;
      this.makeCurrent(follow);
      notes.push(
        returned
          ? `the tab at ${originOf(follow.page.url())} came back to the application (${quoted(this.nameOf(follow))}), and you are now on it`
          : `a new tab opened (${quoted(this.nameOf(follow))}), and you are now on it`,
      );
    }
    return { notes, allClosed: false };
  }

  /**
   * The tab list that heads the snapshot while more than one tab is open (D3),
   * or `undefined` with one. A tab outside the allowed origins, or still
   * blank, shows neither its title nor a ref (D4).
   */
  lines(): string | undefined {
    const open = this.open();
    if (open.length < 2) return undefined;
    const lines = [TAB_LIST_HEADER];
    for (const tab of open) {
      const marks = `${tab === this.currentTab ? ' [selected]' : ''}${tab.dialogs.isOpen ? ' [dialog open]' : ''}`;
      const state = this.state(tab);
      lines.push(
        state === 'inside'
          ? `  - tab ${quoted(this.nameOf(tab))}${marks} [ref=t${tab.id}]`
          : `  - tab ${state === 'blank' ? '"blank page"' : '"outside the allowed origins"'}${marks}`,
      );
    }
    return lines.join('\n');
  }

  /** Whether `action` is a click on a tab of the list (D3), routed before the page is touched. */
  switching(action: AgentAction): boolean {
    return action.action === 'click' && isTabRef(action.target?.ref);
  }

  /** Switches to the tab `action` names (D3). Takes effect at the next {@link sync}. */
  switchTo(action: AgentAction): string {
    const id = Number(bare(action.target!.ref!).slice(1));
    const tab = this.tabs.find((candidate) => candidate.id === id);
    if (tab === undefined || tab.closed || this.state(tab) !== 'inside') {
      throw new ActionError('refused: that tab is no longer open, so nothing was done. Use a tab the current snapshot lists.');
    }
    if (tab === this.currentTab) return `ok: you are already on tab ${quoted(this.nameOf(tab))}`;
    this.makeCurrent(tab);
    return `ok: switched to tab ${quoted(this.nameOf(tab))}`;
  }

  /** Lets go of every tab's watches at the end of the test; a dialog still open is dismissed. */
  async close(): Promise<void> {
    await Promise.all(
      this.tabs.map(async (tab) => {
        // After its watches exist, so the DevTools session they add is let go too.
        await tab.ready.catch(() => undefined);
        tab.stop();
        tab.choosers?.close();
        await tab.dialogs?.close();
      }),
    );
  }
}
