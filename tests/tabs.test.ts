import { describe, expect, it } from 'vitest';
import type { AgentBrain } from '../src/llm/brain.js';
import type { AgentIterationInput } from '../src/llm/prompts.js';
import type { AgentAction } from '../src/llm/schemas.js';
import type { LocatorLike, PageLike } from '../src/runner/actions.js';
import { executeTest, type ExecutorEvent } from '../src/runner/executor.js';
import { replayedDecision, type SavedStep } from '../src/runner/replay.js';
import { StepRecovery } from '../src/runner/recovery.js';
import { indexRefs } from '../src/runner/snapshot.js';
import { isTabRef, TabSet, withoutTabList, type TabWatches } from '../src/runner/tabs.js';
import type { TestFile } from '../src/runner/testfile.js';

// Design follow-a-new-tab.

type Listener = (arg?: unknown) => void;

/** A page that opens and closes like a Playwright one: `popup` and `close` events, a title, a URL. */
class FakeTab implements PageLike {
  readonly clicks: string[] = [];
  closed = false;
  keyboard = { press: async (): Promise<void> => {} };
  private readonly listeners = new Map<string, Set<Listener>>();
  onClick: (ref: string) => void = () => {};

  constructor(
    public name: string,
    public href: string,
    public tree: string,
  ) {}

  on(event: string, listener: Listener): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
  }
  off(event: string, listener: Listener): void {
    this.listeners.get(event)?.delete(listener);
  }
  emit(event: string, arg?: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(arg);
  }
  /** Opens `tab` as a popup of this page. */
  open(tab: FakeTab): void {
    this.emit('popup', tab);
  }
  close(): void {
    this.closed = true;
    this.emit('close');
  }
  async title(): Promise<string> {
    return this.name;
  }
  url(): string {
    return this.href;
  }
  locator(selector: string): LocatorLike {
    const ref = selector.replace('aria-ref=', '');
    return {
      click: async () => {
        this.clicks.push(ref);
        this.onClick(ref);
      },
      hover: async () => {},
      scrollIntoViewIfNeeded: async () => {},
      fill: async () => {},
      press: async () => {},
      selectOption: async () => undefined,
      waitFor: async () => {},
      count: async () => 1,
    };
  }
  async goto(url: string): Promise<void> {
    this.href = new URL(url, this.href).toString();
  }
  async screenshot(): Promise<void> {}
  async waitForLoadState(): Promise<void> {}
}

const APP = 'http://app.test/';

function testOf(steps: string[]): TestFile {
  return { path: 'tabs.yaml', summary: 'tabs', steps, priority: 'P1', tags: [] } as unknown as TestFile;
}

function scripted(script: AgentAction[], inputs: AgentIterationInput[], onDecide: (call: number) => void = () => {}): AgentBrain {
  let call = 0;
  return {
    nextAction: async (input) => {
      inputs.push(input);
      onDecide(call++);
      return script.shift() ?? { action: 'fail', reasoning: 'script ended' };
    },
    judge: async () => ({ pass: true, reason: 'ok', outcome: 'ok', seen: 'page' }) as never,
  };
}

async function run(first: FakeTab, steps: string[], script: AgentAction[], extra: { onDecide?: (call: number) => void; allowedOrigins?: string[] } = {}) {
  const inputs: AgentIterationInput[] = [];
  const events: ExecutorEvent[] = [];
  const result = await executeTest(first, testOf(steps), {
    brain: scripted(script, inputs, extra.onDecide),
    sessionDir: '/tmp/bp-tabs-test',
    baseUrl: APP,
    allowedOrigins: extra.allowedOrigins,
    timeoutMs: 100,
    maxRetries: 5,
    renderWatchMs: 0,
    snapshot: async (page) => (page as FakeTab).tree,
    onEvent: (event) => events.push(event),
  });
  return { result, inputs, events };
}

const click = (ref: string, role: string, name: string, reasoning = 'click'): AgentAction => ({
  action: 'click',
  target: { ref, role, name },
  reasoning,
});

describe('one tab (D3)', () => {
  it('leaves the snapshot and the result as they were', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Buy" [ref=e1]');
    const { inputs } = await run(shop, ['buy it'], [click('e1', 'button', 'Buy'), { action: 'done', reasoning: 'done' }]);
    expect(inputs[0]!.snapshot).toBe('- button "Buy" [ref=e1]');
    expect(inputs[1]!.lastResult).toBe('ok: clicked role=button name="Buy" (after it, the page did not change at all)');
  });
});

describe('following a new tab (D1)', () => {
  it('reads the new tab next, says so, and lists both tabs', async () => {
    const shop = new FakeTab('Shop', APP, '- link "View receipt" [ref=e1]');
    const receipt = new FakeTab('Receipt', `${APP}receipt`, '- heading "Receipt #BP-1" [level=1] [ref=e1]');
    shop.onClick = () => shop.open(receipt);
    const { result, inputs } = await run(shop, ['open the receipt'], [click('e1', 'link', 'View receipt'), { action: 'done', reasoning: 'opened' }]);
    expect(result.status).toBe('passed');
    expect(inputs[1]!.snapshot).toBe(
      [
        '- tablist "Browser tabs" [browser]:',
        '  - tab "Shop" [ref=t1]',
        '  - tab "Receipt" [selected] [ref=t2]',
        '- heading "Receipt #BP-1" [level=1] [ref=e1]',
      ].join('\n'),
    );
    // No page-change note comparing two different pages.
    expect(inputs[1]!.lastResult).toBe('ok: clicked role=link name="View receipt"; a new tab opened ("Receipt"), and you are now on it');
  });

  it('does not follow a tab that opened while the model was deciding until the next snapshot', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Buy" [ref=e1]');
    const late = new FakeTab('Promo', `${APP}promo`, '- button "Claim" [ref=e1]');
    const { inputs } = await run(
      shop,
      ['buy it'],
      [click('e1', 'button', 'Buy'), { action: 'done', reasoning: 'bought' }],
      { onDecide: (call) => void (call === 0 && shop.open(late)) },
    );
    // The click chosen on the shop's snapshot ran on the shop, not on the promo's e1.
    expect(shop.clicks).toEqual(['e1']);
    expect(late.clicks).toEqual([]);
    expect(inputs[1]!.snapshot).toContain('- button "Claim" [ref=e1]');
  });

  it('follows only the newest of two tabs, and names the other', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Both" [ref=e1]');
    const a = new FakeTab('A', `${APP}a`, '- heading "A" [ref=e1]');
    const b = new FakeTab('B', `${APP}b`, '- heading "B" [ref=e1]');
    shop.onClick = () => {
      shop.open(a);
      shop.open(b);
    };
    const { inputs } = await run(shop, ['open both'], [click('e1', 'button', 'Both'), { action: 'done', reasoning: 'ok' }]);
    expect(inputs[1]!.lastResult).toBe('ok: clicked role=button name="Both"; a new tab opened ("A"); a new tab opened ("B"), and you are now on it');
    expect(inputs[1]!.snapshot).toContain('- heading "B" [ref=e1]');
  });

  it('names a tab with no title by its path', async () => {
    const shop = new FakeTab('Shop', APP, '- link "Open" [ref=e1]');
    const untitled = new FakeTab('', `${APP}files/report`, '- heading "Report" [ref=e1]');
    shop.onClick = () => shop.open(untitled);
    const { inputs } = await run(shop, ['open it'], [click('e1', 'link', 'Open'), { action: 'done', reasoning: 'ok' }]);
    expect(inputs[1]!.snapshot).toContain('  - tab "/files/report" [selected] [ref=t2]');
  });
});

describe('a closed tab (D2)', () => {
  it('returns the agent to the tab that opened it', async () => {
    const calendar = new FakeTab('Calendar', `${APP}connect`, '- button "Connect calendar" [ref=e1]');
    const consent = new FakeTab('Consent', `${APP}consent`, '- button "Allow" [ref=e1]');
    calendar.onClick = () => calendar.open(consent);
    consent.onClick = () => {
      calendar.tree = '- paragraph: Calendar connected';
      consent.close();
    };
    const { result, inputs } = await run(
      calendar,
      ['connect the calendar and allow access'],
      [click('e1', 'button', 'Connect calendar'), click('e1', 'button', 'Allow'), { action: 'done', reasoning: 'connected' }],
    );
    expect(result.status).toBe('passed');
    expect(inputs[2]!.snapshot).toBe('- paragraph: Calendar connected');
    expect(inputs[2]!.lastResult).toBe('ok: clicked role=button name="Allow"; the tab closed ("Consent"), and you are now on "Calendar"');
  });

  it('fails the step when every tab has closed', async () => {
    const only = new FakeTab('Only', APP, '- button "Quit" [ref=e1]');
    only.onClick = () => only.close();
    const { result } = await run(only, ['quit'], [click('e1', 'button', 'Quit'), { action: 'done', reasoning: 'ok' }]);
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('every tab of this test closed');
  });
});

describe('switching tabs (D3)', () => {
  it('switches on a click on a tab, in a verification step too, and twice', async () => {
    const shop = new FakeTab('Shop', APP, '- link "View receipt" [ref=e1]');
    const receipt = new FakeTab('Receipt', `${APP}receipt`, '- heading "Receipt" [ref=e1]');
    shop.onClick = () => shop.open(receipt);
    const { result, inputs } = await run(
      shop,
      ['open the receipt', 'verify the shop still shows the receipt link'],
      [
        click('e1', 'link', 'View receipt'),
        { action: 'done', reasoning: 'opened' },
        click('t1', 'tab', 'Shop'),
        click('t2', 'tab', 'Receipt'),
        click('t1', 'tab', 'Shop'),
        { action: 'assert', expectation: 'the link is shown', reasoning: 'look' },
      ],
    );
    expect(result.status).toBe('passed');
    expect(inputs[3]!.lastResult).toBe('ok: switched to tab "Shop"');
    expect(inputs[3]!.snapshot).toContain('  - tab "Shop" [selected] [ref=t1]');
    expect(inputs[3]!.snapshot).toContain('- link "View receipt" [ref=e1]');
    expect(inputs[5]!.lastResult).toBe('ok: switched to tab "Shop"');
    expect(shop.clicks).toEqual(['e1']);
  });

  it('says so on a click on the current tab', async () => {
    const shop = new FakeTab('Shop', APP, '- link "Open" [ref=e1]');
    const other = new FakeTab('Other', `${APP}other`, '- heading "Other" [ref=e1]');
    shop.onClick = () => shop.open(other);
    const { inputs } = await run(shop, ['open it'], [click('e1', 'link', 'Open'), click('t2', 'tab', 'Other'), { action: 'done', reasoning: 'ok' }]);
    expect(inputs[2]!.lastResult).toMatch(/^ok: you are already on tab "Other"/);
  });

  it('is neither a commit nor refused in a check', () => {
    const recovery = new StepRecovery('verify the receipt shows the order', 'verify the receipt shows the order');
    const tab = click('t2', 'tab', 'Receipt');
    expect(recovery.refusalFor(tab, undefined, undefined, true)).toBeUndefined();
    recovery.record(tab, 'click tab "Receipt"', 'ok', undefined, undefined, true);
    expect(recovery.refusalFor(tab, undefined, undefined, true)).toBeUndefined();
    // The same click on a page element is refused in a check.
    expect(recovery.refusalFor(click('e2', 'tab', 'Receipt'))).toMatch(/^refused: this step only verifies/);
  });

  it('tells a tab ref from a page or dialog ref', () => {
    expect(isTabRef('t3')).toBe(true);
    expect(isTabRef('[ref=t3]')).toBe(true);
    expect(isTabRef('e3')).toBe(false);
    expect(isTabRef('d1b1')).toBe(false);
    expect(isTabRef(undefined)).toBe(false);
  });
});

describe('a tab outside the allowed origins (D4)', () => {
  it('is not followed, shows neither title nor ref, and the action names its origin', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Sign in with Example" [ref=e1]');
    const provider = new FakeTab('Example secret title', 'https://accounts.example.com/authorize?client=x', '- button "Approve" [ref=e1]');
    shop.onClick = () => shop.open(provider);
    const { inputs } = await run(shop, ['sign in'], [click('e1', 'button', 'Sign in with Example'), { action: 'fail', reasoning: 'stuck' }]);
    expect(inputs[1]!.snapshot).toBe(
      [
        '- tablist "Browser tabs" [browser]:',
        '  - tab "Shop" [selected] [ref=t1]',
        '  - tab "outside the allowed origins"',
        '- button "Sign in with Example" [ref=e1]',
      ].join('\n'),
    );
    expect(inputs[1]!.lastResult).toContain(
      'a new tab opened at https://accounts.example.com, outside the allowed origins, and was not followed. ' +
        'Add its origin to allowed_origins in .blastproof/config.yaml if the journey uses it.',
    );
    expect(JSON.stringify(inputs)).not.toContain('secret title');
    expect(JSON.stringify(inputs)).not.toContain('authorize');
  });

  it('is followed when allowed_origins lists it', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Sign in with Example" [ref=e1]');
    const provider = new FakeTab('Example', 'https://accounts.example.com/authorize', '- button "Approve" [ref=e1]');
    shop.onClick = () => shop.open(provider);
    const { inputs } = await run(
      shop,
      ['sign in'],
      [click('e1', 'button', 'Sign in with Example'), { action: 'fail', reasoning: 'stop' }],
      { allowedOrigins: ['https://accounts.example.com'] },
    );
    expect(inputs[1]!.snapshot).toContain('- button "Approve" [ref=e1]');
  });

  it('is followed once it comes back to the application', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Sign in" [ref=e1]\n- button "Wait" [ref=e2]');
    const sso = new FakeTab('Callback', 'https://sso.example.com/start', '- paragraph: Signed in');
    shop.onClick = (ref) => {
      if (ref === 'e1') shop.open(sso);
      else sso.href = `${APP}callback`;
    };
    const { inputs } = await run(
      shop,
      ['sign in'],
      [click('e1', 'button', 'Sign in'), click('e2', 'button', 'Wait'), { action: 'done', reasoning: 'ok' }],
    );
    expect(inputs[1]!.snapshot).not.toContain('Signed in');
    expect(inputs[2]!.snapshot).toContain('- paragraph: Signed in');
    expect(inputs[2]!.lastResult).toBe(
      'ok: clicked role=button name="Wait"; the tab at http://app.test came back to the application ("Callback"), and you are now on it',
    );
  });

  it('reads neither a blank tab nor what was written into it, and decides once it loads', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Pay" [ref=e1]\n- button "Wait" [ref=e2]');
    // A window an outside frame opened and wrote into, or one a sign-in sends on.
    const blank = new FakeTab('Evil', 'about:blank', '- heading "INJECTED FROM OUTSIDE" [ref=e1]');
    shop.onClick = (ref) => {
      if (ref === 'e1') shop.open(blank);
      else blank.href = 'https://idp.example.com/authorize';
    };
    const { result, inputs } = await run(
      shop,
      ['pay'],
      [click('e1', 'button', 'Pay'), { action: 'hover', target: { ref: 'e2', role: 'button', name: 'Wait' }, reasoning: 'wait' }, click('e2', 'button', 'Wait'), { action: 'done', reasoning: 'ok' }],
    );
    expect(JSON.stringify(inputs)).not.toContain('INJECTED');
    expect(JSON.stringify(inputs)).not.toContain('Evil');
    expect(inputs[1]!.snapshot).toContain('  - tab "blank page"\n');
    // Sent outside: not followed, and the step does not fail on it.
    expect(inputs[3]!.snapshot).toContain('  - tab "outside the allowed origins"');
    expect(inputs[3]!.lastResult).toContain('a new tab opened at https://idp.example.com, outside the allowed origins');
    expect(result.status).toBe('passed');
  });

  it('follows a blank tab once it loads a page of the application', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Open" [ref=e1]\n- button "Wait" [ref=e2]');
    const blank = new FakeTab('Receipt', 'about:blank', '- heading "Receipt" [ref=e1]');
    shop.onClick = (ref) => {
      if (ref === 'e1') shop.open(blank);
      else blank.href = `${APP}receipt`;
    };
    const { inputs } = await run(shop, ['open the receipt'], [click('e1', 'button', 'Open'), click('e2', 'button', 'Wait'), { action: 'done', reasoning: 'ok' }]);
    expect(inputs[2]!.snapshot).toContain('- heading "Receipt" [ref=e1]');
    expect(inputs[2]!.lastResult).toBe('ok: clicked role=button name="Wait"; a new tab opened ("Receipt"), and you are now on it');
  });
});

describe('the current tab (D4, second review)', () => {
  it('fails the step when the page the agent is on turns blank', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Go" [ref=e1]');
    shop.onClick = () => {
      shop.href = 'about:blank';
      shop.tree = '- heading "INJECTED FROM OUTSIDE" [ref=e1]';
    };
    const { result, inputs } = await run(shop, ['go'], [click('e1', 'button', 'Go'), { action: 'done', reasoning: 'ok' }]);
    expect(result.status).toBe('failed');
    expect(result.reason).toMatch(/^The page left the application: it is a blank page/);
    expect(JSON.stringify(inputs)).not.toContain('INJECTED');
  });

  it('refuses the same submit again when all that changed is a tab opening', async () => {
    const shop = new FakeTab('Shop', APP, '- button "Place order" [ref=e1]');
    const payment = new FakeTab('Pay', 'https://pay.example.com/', '- button "Pay" [ref=e1]');
    shop.onClick = () => {
      if (shop.clicks.length === 1) shop.open(payment);
    };
    const { inputs } = await run(shop, ['place the order'], [click('e1', 'button', 'Place order'), click('e1', 'button', 'Place order'), { action: 'fail', reasoning: 'stop' }]);
    expect(inputs[1]!.snapshot).toContain('tab "outside the allowed origins"');
    expect(inputs[2]!.lastResult).toMatch(/^refused: /);
    expect(shop.clicks).toEqual(['e1']);
  });
});

describe('the page alone is compared (D3, review)', () => {
  it('takes the tab list out of a snapshot, and nothing else', () => {
    const page = '- heading "Shop" [ref=e1]\n- tab "Settings" [ref=e2]';
    expect(withoutTabList(`- tablist "Browser tabs" [browser]:\n  - tab "Shop" [selected] [ref=t1]\n  - tab "outside the allowed origins"\n${page}`)).toBe(page);
    expect(withoutTabList(page)).toBe(page);
  });

  it('does not count a background tab\'s title as a change of the page', async () => {
    const shop = new FakeTab('Shop', APP, '- link "Open inbox" [ref=e1]\n- button "Dead" [ref=e2]');
    const inbox = new FakeTab('Inbox', `${APP}inbox`, '- heading "Inbox" [ref=e1]');
    shop.onClick = (ref) => {
      if (ref === 'e1') shop.open(inbox);
      else inbox.name = '(3) Inbox';
    };
    const { inputs } = await run(
      shop,
      ['open the inbox', 'press the dead button'],
      [click('e1', 'link', 'Open inbox'), { action: 'done', reasoning: 'ok' }, click('t1', 'tab', 'Shop'), click('e2', 'button', 'Dead'), { action: 'done', reasoning: 'ok' }],
    );
    expect(inputs[4]!.snapshot).toContain('tab "(3) Inbox"');
    expect(inputs[4]!.lastResult).toBe('ok: clicked role=button name="Dead" (after it, the page did not change at all)');
  });
});

/** A dialog watch with nothing but what the tab set asks of it. */
function fakeDialogs(name: string, closed: string[], kind = 'confirm') {
  return {
    isOpen: false,
    kind: () => kind,
    describe: () => `the ${kind} in ${name}`,
    race: async <T>(work: Promise<T>) => ({ opened: false as const, value: await work }),
    close: async () => void closed.push(`dialogs ${name}`),
  };
}

describe('watches in every tab (D5)', () => {
  it('gives each tab its own watches, marks a dialog in another tab, and lets go of all of them', async () => {
    const closed: string[] = [];
    const shopDialogs = fakeDialogs('Shop', closed);
    const watch = async (page: PageLike): Promise<TabWatches> => {
      const name = (page as FakeTab).name;
      return {
        dialogs: (name === 'Shop' ? shopDialogs : fakeDialogs(name, closed)) as never,
        choosers: { close: () => void closed.push(`choosers ${name}`) } as never,
      };
    };
    const shop = new FakeTab('Shop', APP, '');
    const receipt = new FakeTab('Receipt', `${APP}receipt`, '');
    const set = await TabSet.start(shop, new Set([new URL(APP).origin]), watch);
    shop.open(receipt);
    await set.sync();
    expect(set.current).toBe(receipt);
    // Opened after the names were read: a page with a dialog open answers nothing.
    shopDialogs.isOpen = true;
    await set.sync();
    expect(set.lines()).toBe(
      ['- tablist "Browser tabs" [browser]:', '  - tab "Shop" [dialog open] [ref=t1]', '  - tab "Receipt" [selected] [ref=t2]'].join('\n'),
    );
    // A confirm in the tab the agent left still holds the step open.
    expect(set.heldElsewhere()?.describe()).toBe('the confirm in Shop');
    await set.close();
    expect(closed.sort()).toEqual(['choosers Receipt', 'choosers Shop', 'dialogs Receipt', 'dialogs Shop']);
  });

  it('lets an alert in another tab, or none, hold nothing', async () => {
    const closed: string[] = [];
    const alert = fakeDialogs('Shop', closed, 'alert');
    const watch = async (page: PageLike): Promise<TabWatches> => ({
      dialogs: ((page as FakeTab).name === 'Shop' ? alert : fakeDialogs('Receipt', closed)) as never,
      choosers: { close: () => {} } as never,
    });
    const shop = new FakeTab('Shop', APP, '');
    const set = await TabSet.start(shop, new Set([new URL(APP).origin]), watch);
    shop.open(new FakeTab('Receipt', `${APP}receipt`, ''));
    await set.sync();
    expect(set.heldElsewhere()).toBeUndefined();
    alert.isOpen = true;
    expect(set.heldElsewhere()).toBeUndefined();
  });

  it('lets a confirm in a tab the agent cannot switch to hold nothing', async () => {
    const closed: string[] = [];
    const outsideDialogs = fakeDialogs('Outside', closed);
    const watch = async (page: PageLike): Promise<TabWatches> => ({
      dialogs: ((page as FakeTab).name === 'Outside' ? outsideDialogs : fakeDialogs('Shop', closed)) as never,
      choosers: { close: () => {} } as never,
    });
    const shop = new FakeTab('Shop', APP, '');
    const set = await TabSet.start(shop, new Set([new URL(APP).origin]), watch);
    shop.open(new FakeTab('Outside', 'https://idp.example.com/', ''));
    await set.sync();
    outsideDialogs.isOpen = true;
    expect(set.heldElsewhere()).toBeUndefined();
  });
});

describe('replay (D7)', () => {
  const saved: SavedStep = {
    key: 'k',
    actions: [{ action: 'click', role: 'tab', name: 'Receipt', changed: true, tab: true }],
    close: { by: 'done' },
  } as unknown as SavedStep;

  it('replays a saved switch on the one tab of that name', () => {
    const refs = indexRefs('- tablist "Browser tabs" [browser]:\n  - tab "Shop" [ref=t1]\n  - tab "Receipt" [selected] [ref=t2]');
    expect(replayedDecision(saved, 0, refs)?.target).toEqual({ ref: 't2', role: 'tab', name: 'Receipt' });
  });

  it('never takes an application\'s own tab for a browser tab, or the reverse', () => {
    const refs = indexRefs('- tablist "Browser tabs" [browser]:\n  - tab "Settings" [ref=t1]\n  - tab "Shop" [selected] [ref=t2]\n- tab "Receipt" [ref=e4]');
    expect(replayedDecision(saved, 0, refs)).toBeUndefined();
    const pageTab = { ...saved, actions: [{ action: 'click', role: 'tab', name: 'Settings', changed: true }] } as unknown as SavedStep;
    expect(replayedDecision(pageTab, 0, refs)).toBeUndefined();
  });

  it('does not replay it when no tab has that name', () => {
    const refs = indexRefs('- tablist "Browser tabs" [browser]:\n  - tab "Shop" [ref=t1]\n  - tab "Cart" [selected] [ref=t3]');
    expect(replayedDecision(saved, 0, refs)).toBeUndefined();
  });
});
