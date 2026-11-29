## Context

blastproof registers no `dialog` listener, so Playwright dismisses every native dialog itself: `confirm()` returns `false`, `prompt()` returns `null`, a `beforeunload` keeps the page. Nothing in the record, the log or the report says a dialog opened.

Measured on 0.35.0 with Playwright's Chromium:

- With no listener, a button whose handler writes `confirm(...) ? 'deleted' : 'kept'` to the page is clicked successfully and the page says `kept`.
- With a listener that holds the dialog, `locator.click()` does not return (still pending after 2 s), and neither do `locator('body').ariaSnapshot()` and `page.evaluate()`. Once the dialog is accepted, the page says `deleted`.
- A cross-origin iframe (`http://127.0.0.1:4391` inside `http://localhost:4390`) calling `alert()` raises a dialog on the page. Playwright's `Dialog` names only the page. Chromium's `Page.javascriptDialogOpening` event, through `newCDPSession`, carries the URL of the frame that opened it, `http://127.0.0.1:4391/`, and its `frameId`. When that iframe calls `alert()` through an `about:blank` child it created, the event's URL is `about:blank`; the frame tree places that frame under `http://127.0.0.1:4391/`. `Page.getFrameTree` does not answer while a native dialog is open.

Those three facts fix the shape: a dialog must be held to be answered, nothing else can be read while it is held, and its origin can be known.

## Goals / Non-Goals

**Goals:**

- A step that needs a `confirm` accepted, or cancelled, can be carried out, and the record says which.
- A dialog is never answered without the model having read it.
- The containment rules hold for a dialog as they do for a frame's content.

**Non-Goals:** the rest of #22; page-drawn dialogs; the planner; other browsers (proposal).

## Decisions

### D1. The model answers, and nothing answers for it

Four answers were considered.

- **Dismiss every dialog** is today's behaviour, and the defect.
- **Accept every dialog** makes the deletion test pass, and confirms "Delete your account?" on a step that said "open the account menu". It also makes a cancellation untestable.
- **A config key** (`dialogs: accept | dismiss`) answers every dialog of a suite the same way, so a test that cancels and a test that confirms cannot live in one suite, and the answer still comes from nobody who read the message.
- **The model answers**, from the message, as it would answer a page-drawn dialog.

The last is the only one where the answer follows from the step and appears in the record as an action. It costs one decision per dialog.

### D2. While a dialog is open, the snapshot is the dialog

The page behind a native dialog cannot be snapshotted (Context), and a modal dialog is also all a person can act on. So while one is open the snapshotter returns its lines instead of the page's:

```
- alertdialog "Remove Mechanical Keyboard from the cart?" [native confirm]:
  - text: The page behind this dialog cannot be seen until the dialog is answered.
  - button "OK" [ref=d1b1]
  - button "Cancel" [ref=d1b2]
```

- `alert`: one button, `OK`.
- `prompt`: a `textbox` named by the message, showing its default value, before `OK` and `Cancel`.
- `beforeunload`: Chromium shows no page text for it, so the name is fixed ("This page asks you to confirm that you want to leave"), with buttons `Leave` and `Stay`.

The refs are `d<dialog>b<control>`: `d1b1` is the first control of the test's first dialog, so a ref of an earlier dialog is in no later snapshot. The AI-mode refs of the page are `e<n>`, and `f<n>e<n>` in frames, so they cannot collide, and a dialog ref is never sent to `aria-ref=`, even once its dialog is gone. The `text` line is for the judge as much as the model: a claim about the page cannot pass on a snapshot that says the page is not in it. The lines come out of the snapshotter, so everything downstream reads them as it reads a page: the secrets mask, `withoutRefs` for the judge and the planner, the snapshot cap, the record.

Rejected: the dialog as a line *added to* the last page snapshot. That page is stale, and its refs would be offered to the model while every action on them hangs.

### D3. No new action

`click` on a dialog button answers it: `OK` and `Leave` accept, `Cancel` and `Stay` dismiss. `fill` on a prompt's textbox stores the value, and the next `OK` accepts with it. `actions.ts` sends a target with a dialog ref to the dialog watch instead of resolving it on the page.

Because these are the actions the model already has, `bindTarget` checks the role and name against the dialog's line, the value of a `fill` must come from the step, the page or an `{{env.*}}` placeholder like any other, and the record reads `click button "OK"` with the result `ok: accepted a native confirm dialog "Remove Mechanical Keyboard from the cart?" (clicked "OK")`.

Rejected: `accept` and `dismiss` actions. They add two words to the action line for the model to weigh on every step, and they would need the ref binding, the value rule for `prompt` and replay's lookup restated for them.

### D4. The action that opens a dialog returns when it opens

An action is raced against the dialog's opening. When a dialog opens first, the action returns `ok: click button "Remove Mechanical Keyboard", which opened a native confirm dialog "…"` and the step continues with the dialog's snapshot. The action's own promise is kept: it settles once the dialog is answered, and is awaited, with its error if it has one appended to the answer's result, before the next snapshot of the page.

This covers more than `click`. A `press` of Enter that submits a form whose `onsubmit` asks to confirm opens the dialog too, and `press`'s probes (`submitControlOf`, which asks the page whether its button was clicked, #205) call `evaluate`, which would hang on an open dialog. Holding the rest of the action until the answer keeps those probes after it, unchanged. The probe that runs after a press that returned is raced too: a submit handler can open its confirm after an asynchronous request, once the press is over. A press during which a dialog opened is counted as the click of the button it activates, the direction that refuses a second submit.

A dialog that opens on its own (a timer, a page's load) while the executor waits for the page to settle or takes a snapshot ends that wait, and the snapshot is the dialog. What was interrupted is kept and settled after the answer, like an action's rest, so a late snapshot cannot renumber refs after the next one. A page action the model chose on a page, refused because a dialog opened after that snapshot, costs no attempt: the model could not have known.

The answer's note in the record compares the page behind the dialog with the last page read before the dialog took its place, whatever opened it and in whichever step, not with the dialog, focus aside: a cancel reads "the dialog is closed, and the page behind it is as it was before the dialog opened", and an accept lists what changed since. Measured on Haiku, with only "dismissed the dialog" in the record, the model clicked Remove again after a Cancel "to open it once more", 5 runs in 5; with the note, it closed the step, 5 in 5.

### D5. A dialog from outside the allowed origins is dismissed, unseen

A frame from another origin has its content replaced by one line (`show-frames-from-declared-origins`), because its text is not the application's and can address the model. A dialog it raises is the same text in a more prominent place. So every dialog is attributed by the URL in `Page.javascriptDialogOpening`, matched to Playwright's `Dialog` by type and message, and compared with the boundary navigation uses. An `about:` frame inherits the origin of the page that made it, so its URL is traced to the first ancestor that is not `about:`, as `captureSnapshot` judges an `about:` frame by its container; untraceable, it is unattributed. The frames are kept from `Page.frameAttached`, `Page.frameNavigated` and `Page.frameDetached`, seeded by one `Page.getFrameTree` when the test starts: asked for while the dialog is open, the tree never came, and the first version of this hung there in a real browser. One outside the boundary, or one that cannot be attributed within a short wait, is dismissed and never shown; the run says once which origin raised it, as it does for a frame. An announcement older than twice the wait is dropped, so it cannot vouch for a later dialog with the same text, and a dialog still being attributed when the watch closes is dismissed.

This is the only use of the DevTools protocol, and it is why the change is Chromium-only. When another browser is added, it needs another source for the frame, or this rule refuses every dialog there.

### D6. Answering is not a commit, and a check answers only an alert

The commit is the click that opened the dialog, and it is already recorded and refused as a repeat by the existing rule. An answer is not added to `COMMIT_ACTIONS`: a step that removes two items answers two dialogs whose `OK` buttons have the same role and name, and refusing the second would fail it. An answer cannot be repeated anyway, since the dialog it answered is gone. A successful answer counts as something done (`recovery.acted`).

A step does not close on `done` while a `confirm`, `prompt` or `beforeunload` is open: teardown would dismiss it, cancelling what the step opened, and a judgment of the step would read only the dialog. An `alert` decides nothing and may be left. A judgment may still pass with a dialog open, since "verify the app asks before removing the item" is decided on the dialog.

In a verification step, which may not click, a dialog can only have opened on its own. Its `alert` may be answered: one button, no choice, no state the answer decides. A `confirm`, `prompt` or `beforeunload` answered there would change the application on a step that only looks (#139), so the click is refused with the same message as any click in a check, and the step fails visibly rather than passing.

### D7. A saved answer replays only on its own dialog

An answer is saved with the dialog's name, masked, as `dialog`. Found by role and name alone, three wrong answers were possible, all found in review: a saved answer to "Remove the keyboard?" accepting "Delete your account?", a saved page `OK` accepting a native confirm the application had since added, and a saved answer clicking a page `OK` once the opener stopped opening its dialog. So a saved answer is replayed only while a dialog of that name is open, and a saved page action never while one is; anything else ends the replay and the model takes over. Inside those bounds a saved answer is found by role and name like any element, and a saved `fill` of a prompt keeps its value or its placeholder.

### D8. A dialog left open is dismissed at teardown

A test that ends (pass, fail, budget stop) with a dialog open dismisses it before the page closes, so closing does not wait on it. A dialog left open at the end of a step stays, and the next step's first snapshot is the dialog. A step leaves one open only by closing on a passing judgment, or with an alert, since `done` is refused while another kind is open (D6). The refusal says how: a step that names the answer clicks it, and one that does not ("click Remove", followed by "accept the confirmation dialog") asserts that the dialog is shown and leaves the answer to the step that names it. Told only to click "the button the step calls for", a model would answer in the first step and leave the second with nothing to do (second review).

### D9. The judge reads the dialog

The judge gets the dialog's lines without refs, so "verify the app asks before removing the item" can pass on them and fail on a page with no dialog. No judge prose changes, so the judge corpus is not replayed for this change.

## Risks / Trade-offs

- [A page call made while a dialog is open hangs] → every page call between an action and the next snapshot goes through the watch (D4). The unit tests' fake page blocks every call while a dialog is open, as a browser does, so a missed call shows as a timeout; removing the race around the press probe made its test time out. A call added later without the race is caught only if a test drives it.
- [A dialog opens on its own while a click waits for its target] → the click is reported as the opener and its rest runs after the answer, on a page that may have changed since the model chose it. Not handled: telling the two apart needs knowing which script opened the dialog.
- [An `alert` in a loop] → each one is an action against the step's action limit, so the loop ends the step.
- [The frame cannot be attributed] → treated as outside the boundary (D5): a dialog lost is a visible failure, a dialog from an unknown origin shown to the model is not.
- [A model accepts where the step meant to cancel] → the next check judges the page. The cancel-then-confirm test exists to measure it.
- [A claim about the page judged on the dialog] → the dialog snapshot says the page behind it cannot be seen. Measured on the dialog alone, 3 judgments per model: "verify the app asks before removing the Mechanical Keyboard" passed 3/3 on both; "verify the Mechanical Keyboard is still in the cart", which the dialog cannot establish, failed 3/3 on Haiku and passed 1 in 3 on Luna. It is reached only with a dialog open at a check: one that opened on its own, or one a step left by closing on a judgment. Not closed here; a judge case for it belongs with the next change to the judge, which replays the corpus.

## Verification

Unit tests for the watch, the rendering, the routing of a `d` ref, the race in D4, the verification rule's exception, attribution and teardown.

Live, on `anthropic/claude-haiku-4.5` and `openai/gpt-6-luna`, 5 runs each:

- `cart-remove.yaml`: add the keyboard, open the cart, remove it and cancel, verify it is still there, remove it and confirm, verify the cart is empty. Expected on 0.35.0: fails at the confirm on every run. With the change: passes.
- A fixture page whose cross-origin iframe calls `alert()`: the dialog is not shown, and the run names the origin.
- The reliability mutant that removes the item whatever the answer is caught at the step after the cancel.
- The dogfood suite cold and warm with replay: Score 100 and the replay floor met.

Result, 2026-11-29, through OpenRouter:

| | `claude-haiku-4.5` | `gpt-6-luna` |
| --- | --- | --- |
| `cart-remove.yaml` on 0.35.0 | 0/5 | 0/5 |
| with the change, before the answer's note (D4) | 5/5, 2 or 3 refused clicks per run | 5/5 |
| with the change | 5/5, none refused | 5/5, none refused |
| `remove-ignores-cancel` mutant | caught 5/5 | caught 5/5 |

On 0.35.0 every run failed at "accept the confirmation dialog": the dialog had been dismissed unseen, and Luna's reason named it, "no confirmation dialog is present to accept and the item remains". The step before it, "cancel the confirmation dialog", passed there with nothing cancelled by the agent.

The cross-origin fixture, in real Chromium with a scripted model: the iframe's `alert()` was dismissed unseen and `http://127.0.0.1:4391` reported; the page's own `confirm()` was shown and accepted. An `alert()` on load and a `prompt()` filled with a value were answered the same way.

The dogfood suite on Haiku, cold and then warm with replay: Score 100 both times. Cold, 130 calls and 289k tokens, 0 of 46 steps replayed. Warm, 57 calls and 110k tokens, 44 replayed and 2 healed.

After the second review (the `text` line, the `done` refusal, the replay binding, `about:` tracing), on commit ee9ab18: `cart-remove.yaml` 5/5 on Haiku and 5/5 on Luna, none refused; the dogfood suite cold (132 calls, 293k tokens, 0 of 46 replayed) and warm (58 calls, 112k tokens, 44 replayed, 2 healed), Score 100 both times. In real Chromium, a third-party iframe's `about:blank` child calling `alert()` was dismissed unseen and `http://127.0.0.1:4393` reported. The changes after that commit (the refusal's wording, no note over a chained dialog, a late error in the record) do not arise on that test's path, and are covered by unit tests.
