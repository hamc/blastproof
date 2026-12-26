## Context

`executeTest` receives one Playwright page and every part of the loop reads it: the settle wait, the origin check, the snapshot, the action, the dialog and file chooser watches, the failure screenshot. Each test has its own browser context (`auth.ts`), so the pages a test opens are that test's alone.

Playwright fires `popup` on a page when it opens another, through a `target="_blank"` link, `window.open()`, or a form with a `target`. The event comes once the new page has its first URL. Measured in Chromium (the proposal's table):

- a `target="_blank"` link fired it 22 ms after `click()` returned, and a delayed `window.open()` 400 ms after the click, once the page had settled;
- `window.open()` fired it before `click()` returned;
- a window opened at `about:blank` and sent elsewhere fired it at `about:blank`;
- the new page's AI-mode snapshot starts its refs at `e1`, as the opener's does;
- a `confirm()` held in one tab did not slow a snapshot of another (5 ms);
- a consent window that calls `opener.postMessage()` and `window.close()` fired `close`, and the opener showed the result.

One more measurement bounds D6. With no dialog listener, an `alert()` in a new page's load script was dismissed by Playwright unseen, and the page loaded. With a context-level listener, the page was held by the dialog.

## Decisions

### D1: The agent follows a new tab, and only just before a snapshot

The executor keeps the test's tabs (`tabs.ts`) and a current one, starting with the page it was given. Every tab it holds is watched for `popup`, so a window opened from a popup is seen too. A new tab inside the allowed origins becomes the current one, as a browser brings it to the front.

The switch happens at one point: after the settle wait, before the origin check and the snapshot. Never between a snapshot and the action decided on it. The refs of a new page start at `e1`, the same as the opener's (Context), so an action chosen on one page and run on the other would act on whatever element the other page numbered the same. `bindTarget` compares the role and name the model gave with the snapshot's line, not with the page the action runs on, so it would not catch this.

After a switch the new tab is settled before its snapshot, by the same wait.

Playwright's `popup` is too late for that point on the commonest shape. Measured, a `target="_blank"` link's `popup` came about 20 ms after `click()` returned, after the settle wait had already returned on a page that did not navigate, so the snapshot after the click was the opener's and the new tab was read one action late (found in the real-browser check, `evals/tabs/shapes.ts`). Chromium's `Target.targetCreated`, with the tab as `openerId`, came before `click()` returned on all three shapes. So each tab holds a DevTools session that learns the tabs it opens, by target id, and the sync waits, for up to 5 s, until each is held, which is when its own session names it. A target already held is not counted again (`setDiscoverTargets` replays the existing ones), and one destroyed before it was handed over, a download, stops being waited for (review). When nothing opened, nothing is waited for. Without a DevTools session (another browser), nothing is counted, and the late tab is followed at the snapshot after.

A tab opened later still, by a timer after the snapshot, is seen at the next pass of the loop, before the next snapshot, and followed then.

A tab that opens while the sync is running is not ready yet, its watches still being made, and waits for the next sync.

**Rejected: wait a fixed time after every action for a `popup`.** It costs every action of every run, and a fixed time is either too short on a slow machine or too long everywhere else.

**Rejected: stay on the opener and let the model switch.** Every journey through a popup would need a step the test author must write and the model must remember, and the step that opened the window would read as having done nothing. A browser does not ask either.

**Rejected: a `switch_tab` action with the tab's title as value.** A title is page text the model would type into an action, and a new action grows the vocabulary for what a click on a listed element already says. D3 uses the click.

### D2: A closed tab returns the agent to its opener

When the current tab closes, the current one becomes the tab that opened it, or, if that is closed too, the tab that was current most recently and is still open. The result of the action that closed it gains `; the tab closed ("Consent"), and you are now on "Calendar"`. If the tab closes on its own, between actions, the note goes on the last action of the step, as the chooser note does.

A consent window that closes itself after "Allow" is the common shape, and the journey goes on in the opener. If every tab of the test is closed, the step fails: `every tab of this test closed`.

### D3: The tab list heads the snapshot when there is more than one tab

With two or more tabs open, the snapshot starts with:

```
- tablist "Browser tabs" [browser]:
  - tab "Calendar" [ref=t3]
  - tab "Consent" [selected] [ref=t4]
```

and the current tab's own snapshot follows, unchanged. While a native dialog is open, the list follows the dialog instead, so the dialog's line stays first, where the judge recognises it (`isDialogSnapshot`). With one tab there is no list, so a single-tab test's prompts are byte for byte what they are now, and nothing measured on the judge or the benchmark moves.

A tab is named by its page's title, as a browser's tab strip is, or by its URL's path when the title is empty. A tab ref is `t<n>`, numbered once per tab for the whole test, so it cannot be taken for a page's `e<n>` or a dialog's `d<n>b<n>`, and a tab keeps its ref when another opens.

A `click` on a tab ref switches to that tab. It is routed in `actions.ts` before the page is touched, as a dialog's ref is (`answer-native-dialogs`, D3), and `bindTarget` checks it against the tab's line like any target. Its result is `ok: switched to tab "Calendar"`. It is not a commit, and a verification step may use it: it changes what the agent sees and nothing in the application, as `hover` does. A click on the current tab does nothing and says so.

The judge reads the list too, without refs, so "verify the receipt opened in a new tab" can be decided on the page it opened.

The system prompt is not changed. A list named "Browser tabs" with a `[selected]` tab and refs is read as what it is, and a sentence there would reach every run, including the ones with one tab. Whether the models switch tabs on it unprompted is measured on the dogfood journey (tasks 4.2).

A tab's title is read at each sync while two or more tabs are open, raced against its dialog watch and bounded by 1 s, and kept only if the tab is still inside the allowed origins once it answers. A tab with a dialog open, one that left, and one that closed keep the name last read, so a closed tab's note never names a page outside (review).

The tab list is part of what the model and the judge read, and of nothing that compares one page with another: the page-change note, the dialog note, the replay's `changed` mark and its watch for a late change, and the look again before a `fail` all compare the page without it (`withoutTabList`). With it, a background tab whose title counts unread mail made a dead click read as a change, and a replayed action that did nothing could close a step (review).

**Rejected: show every tab's content at once.** A snapshot of several pages is several times the tokens on every call, and the model acts on one page at a time.

### D4: A tab outside the allowed origins is listed and never read

The allowed origins bound where the agent's page is (`contained-navigation`). A new tab is held to them the same way, checked on its URL at each snapshot, as a frame's content is (`show-frames-from-declared-origins`):

- A new tab outside them is not followed. It is listed as `- tab "outside the allowed origins"` with no ref, so nothing from it, not even its title, reaches a prompt, and the agent cannot switch to it.
- The result of the action that opened it gains `; a new tab opened at https://accounts.example.com, outside the allowed origins, and was not followed. Add its origin to allowed_origins in .blastproof/config.yaml if the journey uses it.` The origin, never the path, as the navigation refusal names it.
- A tab at `about:blank` is neither followed nor read until it loads a page of its own, and is listed as `- tab "blank page"` with no ref. Found in review, in two ways, both reproduced in Chromium. A frame from outside the allowed origins, hidden in the snapshot, opened a blank window and wrote into it; counted as its opener tab's origin, it was followed, and the frame's content reached the prompt. And a sign-in that opens a blank window in the click and sends it to the provider a moment later was followed while blank, so the step failed when it left. A window an application writes into itself is therefore never read; that is the cost.
- An outside tab that later comes back inside, such as an OAuth window returning to the application's callback, is listed with its title and ref from then on, and is followed if it is the newest tab, as it would have been at first.
- The current tab stays under the check that exists today: if it leaves the allowed origins, the step fails with the same message. Once the test has opened the application, a blank current page fails it too (second review, both reproduced in Chromium): an outside frame can send a tab the agent followed to `about:blank` and write into it, and an outside window opened without `noopener` can do the same to its opener, the first tab included. `isOriginAllowed` admits `about:blank` for a fresh context that has loaded nothing, and the executor's check (`inPage`) no longer does after the opening navigation. This was open before this change for the first page, since popups always existed.
- The repeat rule's "the page moved" exception compares the page alone too (second review): a click on "Place order" that opens an outside payment tab changes the tab list and not the page, and with the list counted the same click straight after it was allowed.

**Rejected: fail the step when any tab leaves the allowed origins.** A page that opens an unrelated window, a help page or a share dialog, would fail a test that passes today, where the window is ignored.

### D5: The executor's watches belong to the current tab

Each tab gets its own `DialogWatch` and `FileChooserWatch` when the executor first sees it, and loses them when it closes or the test ends. The loop's `dialogs` and `choosers` are always the current tab's, so every race, note and answer from `answer-native-dialogs` and `upload-a-file-the-test-declares` holds in the tab the agent is on with nothing restated.

A dialog in a tab the agent is not on is held, not answered, since only the model answers a dialog. It does not block the current tab (Context). That tab's line gains `[dialog open]`, and switching to it shows the dialog. A step does not close on `done`, nor on an `assert`, while a `confirm`, `prompt` or page-leave dialog is held in another tab the agent can switch to, as it does not on `done` in the current one: the model could otherwise switch away from a confirm its click opened and close the step, and the end of the test would cancel what the step asked for (review). A file chooser in such a tab is left empty, as any chooser no upload asked for is. The tab's dialog is dismissed when the test ends, as one in the first tab is.

### D6: A dialog while a new tab loads

A dialog a new page opens in its load script, before the `popup` event reaches the executor, has no listener on that page yet. Measured, Playwright then dismisses it unseen, and the page loads. That is what happens to every dialog in a popup today. Registering the dialog listener on the context instead would hold it, but then every page call on that tab waits on a dialog no watch has shown (Context), which is the hang `answer-native-dialogs` D8 exists to prevent.

So a dialog on load in a new tab is dismissed unseen, as today, and documented. Measured during the implementation: a listener registered synchronously in the `popup` handler does see such a dialog. But a `DialogWatch` can hold a dialog only once it knows which frame opened it (`answer-native-dialogs`, D5), which needs the DevTools session it opens before listening, and that is asynchronous. A dialog held before then could not be told from one a frame outside the allowed origins opened, so it is left to Playwright, which dismisses it.

### D7: Replay saves a tab switch by the tab's name

With `replay` on, a tab switch is saved as a click with the tab's role and name, the same two things every saved action carries, and `tab: true`. It replays only while the tab list has exactly one tab of that name, found by role and name, never by position (#60, #132). The mark keeps it apart from an application's own `tab` element, which has the same role: a saved switch is found only among the list's refs, and a saved page action never among them (review). A saved page action replays on whatever tab is current, as it does on the single page now: the switch that precedes it is in the saved actions if the model made one, and D1 makes the same switch otherwise.

### D8: The failure screenshot and the report

The failure screenshot is of the current tab, the page the model and the judge last read. The report's text is unchanged: the record already carries the notes D2 and D4 add.

### D9: The dogfood suite covers a popup that closes itself

The demo app gets `/connect`, with "Connect calendar" calling `window.open('calendar-access.html', 'calendar-access', 'width=480,height=600')`. (`consent.html` is taken, by the obstruction journey.) The window asks "Allow Blastproof Demo Shop to add events to your calendar?" with "Allow" and "Deny". "Allow" posts to its opener and calls `window.close()`, and the connect page, which accepts the message only from its own origin, then shows "Calendar connected". The routes in `config.yaml` map both pages.

`.blastproof/tests/connect-calendar.yaml`:

```yaml
summary: Connecting the calendar through its consent window marks it connected
priority: P1
routes: ["/connect"]
steps:
  - navigate to /connect
  - click "Connect calendar" and allow access in the window that opens
  - verify the page says the calendar is connected
```

It covers D1, D2 and the tab list, and fails on `main`, where the consent window is never seen.

A reliability mutant, `consent-not-sent` (literal), removes the `postMessage` call: "Allow" closes the window and the page stays "Calendar not connected". The test must fail on it.

## Risks / Trade-offs

- **The switch is not the model's choice.** A journey where the application opens a tab the step does not care about, and the next action belongs to the opener, now needs a click on the opener's tab. The note on the action and the tab list say where the agent is, and D4 keeps an outside tab from taking it anywhere. A test that passes today because a popup was ignored may need that click. The CHANGELOG says so.
- **Tokens.** The tab list is a few lines, only while two tabs are open.
- **Ref reuse across tabs** is the failure to watch for: D1 keeps switches out of the gap between a snapshot and its action, and a unit test pins that a popup opened during an action is not followed until the next snapshot.
