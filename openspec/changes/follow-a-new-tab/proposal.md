## Why

The executor holds one page. When an action opens a new tab or window, the agent never sees it: a link with `target="_blank"`, a "Connect your calendar" button that calls `window.open()`, a sign-in popup from an identity provider. The click reports `ok`, the page the model reads has not changed, and the step fails on a journey that worked (#22). The README tells users that a journey needing several tabs should stay in their existing suite.

Measured before writing this, in Chromium through Playwright, on a page with the three common shapes:

| shape | Playwright's `popup` event | URL at the event |
|---|---|---|
| a link with `target="_blank"` | 22 ms after `click()` returns | the link's URL |
| a button calling `window.open('/consent', …)` | before `click()` returns | `/consent` |
| `window.open('about:blank')`, then `location = '/receipt'` 300 ms later | before `click()` returns | `about:blank` |

A handler that opens the window 400 ms after the click fired the event after the page had settled. In each case the new page snapshots like any other, and its refs start again at `e1`, the same refs the page behind it uses. A consent window that posts to its opener and calls `window.close()` closed, and the opener showed the result.

## What Changes

- **The agent follows a new tab.** When a page of the test opens another, the executor makes the new one the page it reads and acts on, as a browser brings a new tab to the front. The switch happens only just before a snapshot, never between a snapshot and the action chosen on it, because refs from one page name other elements on another.
- **A closed tab returns the agent to the one that opened it.** A consent window that closes itself after "Allow" leaves the agent on the page that opened it, which is where the journey goes on.
- **The snapshot lists the tabs when there is more than one.** A tab list heads the snapshot: one line per tab, named by the page's title, with the current one marked. A `click` on a tab switches to it. It is not a commit, and a verification step may use it, since it changes what is seen and nothing in the application. With one tab the snapshot is unchanged byte for byte, so nothing measured before moves.
- **The action that opened a tab says so** in its result: `a new tab opened ("Receipt"), and you are now on it`. A tab that closes says where the agent is now.
- **A tab outside the allowed origins is not followed and not read.** It is listed without its title and without a ref, and the action that opened it says a new tab opened at that origin, outside the allowed origins, with the same remedy the navigation check gives (`allowed_origins`). It is checked again at each snapshot, so an OAuth window that returns to the application's own callback is followed from then on. The page the agent is on stays bound as now: if it leaves the allowed origins, the step fails.
- **Native dialogs and file choosers work in every tab.** Each tab gets its own dialog and file chooser watch from the moment the executor sees it. A dialog in a tab the agent is not on is held, and that tab's line says a dialog is open.
- **Replay** saves a tab switch with the tab's title, and replays it only while exactly one tab has that title.
- **The failure screenshot** is of the tab the agent was on.
- **The dogfood suite gains a popup journey.** The demo app gets a page with "Connect calendar", which opens a consent window. Its "Allow" tells the opener and closes the window, and the page then says the calendar is connected. A new test connects the calendar and checks that, and a reliability mutant makes "Allow" close the window without telling the opener, which the test must fail on.
- README and `docs/writing-tests.md` stop listing several tabs as unsupported, and `docs/writing-tests.md` documents how a step names a tab.

## Non-goals

- **Closing a tab**, and opening one without the application. No new action. The agent switches back instead, which is what a journey needs, and a tab the application opened is the application's to close.
- **Several browser contexts** in one test, such as two users at once. That is #12.
- **Following a tab another test opened.** Each test has its own browser context, as now.
- **`plan` exploring a new tab.** The planner reads the routes it is given.
- **The rest of #22**: scroll, drag and drop, and typing into the focused element.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agentic-execution`: the agent follows a new tab and returns from a closed one; the snapshot lists the tabs; a tab switch; the allowed origins for a tab; dialogs and file choosers in every tab.

## Impact

- `src/runner/tabs.ts` (new): the test's tabs, the current one, the tab list's lines and refs, the watches each tab holds, and a DevTools session per tab that counts the tabs it opens, so one Playwright hands over late is still followed before the next snapshot. It reads a page's `popup` and `close` events, `title()` and `context()` where the page has them, so `PageLike` and the fakes that implement it do not change.
- `src/runner/executor.ts`: the page the loop reads becomes the current tab, changed only before a snapshot; the notes on the action that opened or closed a tab; the screenshot of the current tab.
- `src/runner/actions.ts`: a click on a tab ref switches tabs, routed as a dialog's ref is.
- `src/runner/recovery.ts`: a tab switch is not a commit and is allowed in a verification step.
- `src/runner/replay.ts`: a saved tab switch carries the tab's title.
- `tests/`: the tab watch on fake pages, the switch rules, the refusals and replay; `evals/tabs/shapes.ts`, the shapes above in a real browser.
- `examples/demo-app/`: `connect.html`, `calendar-access.html` and their script in `app.js`; the server already serves them.
- `.blastproof/tests/connect-calendar.yaml`; one mutant in the reliability benchmark.
- `README.md`, `docs/writing-tests.md`, `skills/blastproof/references/authoring.md`, `CHANGELOG.md`, `AGENTS.md` (architecture line and a convention bullet). The site's "Not supported yet" list changes with the release, after preview.
- No new dependency.
