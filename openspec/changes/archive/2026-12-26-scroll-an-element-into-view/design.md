## Context

`performResolvedAction` (`src/runner/actions.ts`) maps each targeted action to a Playwright call on the locator `resolveTarget` returns for the action's ref. `hover` (`openspec/changes/archive/2026-11-07-hover-over-an-element`) is the closest precedent: a targeted action with no value that changes what the page shows and not what the application holds. `StepRecovery` (`src/runner/recovery.ts`) decides what is a commit (`COMMIT_ACTIONS`: `click`, `press`, `upload`) and refuses a commit that repeats or is taken in a verification step. After an action, the executor compares the page before and after and appends a note to its result (`pageChangeNote`), including `(after it, the page did not change at all)`.

The snapshot is the whole document. An element below the fold is in it with a ref, and `click`, `hover`, `fill` and `select` scroll to it themselves through Playwright's actionability. The gap is content that does not exist until it is scrolled to.

## Goals / Non-Goals

**Goals:**

- A step about content that loads or renders on scroll can be carried out, in the window and in a scrolling box inside the page.
- Nothing about the existing actions changes.

**Non-Goals:**

- An untargeted scroll; a list cut by `max_snapshot_lines`; scrolling on the model's behalf; drag and drop (proposal).

## Decisions

### D1. `scroll` is a targeted action with no value

`case 'scroll'`: `requireTarget`, `resolveTarget`, `locator.scrollIntoViewIfNeeded()`, `ok: scrolled to <target>`. It is the `hover` case with another call, so it inherits the ref binding (`bindTarget`), the resolution timeout and the dialog race without new code. What happens after it is D7. A `value` sent with it is ignored, as it is for `click` and `hover`.

`scrollIntoViewIfNeeded` scrolls every scrolling ancestor of the element, which is why it reaches a box inside the page where `window.scrollBy` did not (proposal, measured). It moves nothing when the element is already in view. For a list whose sentinel sits after its last item, that case is one where the sentinel is in view too and the list has already loaded; the page-change note then says nothing changed, which is true.

`scrollIntoViewIfNeeded` takes no pointer event, so the obstruction translation does not apply to it. An overlay over the list does not stop a scroll, and the next action on an element under it is reported as obstructed, as today.

### D2. No untargeted scroll

A `scroll` with no target is refused by `requireTarget`, like every targeted action without one. An untargeted form was considered as "scroll the page down one screen" and rejected:

- `window.scrollBy` moves nothing when the page scrolls inside a box, measured, and the result would say `ok` over a page that did not move.
- The wheel scrolls whatever is under the pointer, which is wherever the last action left it. The same action would scroll different things on the same page depending on what came before.
- The snapshot does not show where the viewport is, so the model cannot know how far "one screen" went or what it brought into view. A target is something it read.

The step a user writes still reads naturally: "scroll to the end of the reviews" becomes a scroll to the last review the snapshot shows, and the next batch's last review is the next target.

### D3. `scroll` is not a commit

The same position as `hover` (archive, D2):

- It is not in `COMMIT_ACTIONS`. A repeat is allowed. In practice each scroll in a list is to a different element, the new last item, but refusing the same one again would leave no way back to it after the page moved.
- It is allowed in a verification step. "Verify the reviews include one by Priya" on a list that loads Priya's review on scroll can only be checked after a scroll. The verification rule exists so a check cannot produce what it checks (#139); loading a page of a list shows what the application already holds.
- A successful scroll counts as something done (`recovery.acted`), like a `hover`.

A page that writes on scroll ("mark as seen") is possible; the step's judgment still decides, the position `hover` and `fill` are in.

### D4. The prompt names it in one sentence

The system prompt's action line gains: `Use "scroll" to bring an element into view when more content loads or appears only once the page is scrolled, such as the rest of a list: target the last element shown.` No other prompt changes. The schema's `target` description already says null only for navigate, done, fail and an untargeted press, and the `value` description needs no entry.

### D5. Replay

`scroll` joins `PERFORMED_ACTIONS` in `replay.ts`, so a passing step's scroll is saved and replayed like a hover: found again by role and name, exactly one match or none. A saved scroll to `listitem "Review 10"` replays when the page shows the same first batch, which a demo or seeded application does; when it does not, the replay ends and the model decides, as for any saved action that finds nothing.

### D6. The demo app's reviews page

`reviews.html` shows "Customer reviews" and loads 30 reviews ten at a time, each batch when a sentinel after the list comes into view, after a short delay, inside a box with `overflow: auto`, so the box case of the proposal's table is the one the dogfood suite exercises. Each review is a list item with the reviewer's name and one sentence. The first batch is taller than the box, so nothing beyond it loads without a scroll.

`.blastproof/tests/reviews.yaml` (P2): navigate to /reviews; verify a review by a named reviewer in the third batch says a quoted sentence. A verification step, on purpose: it is the case D3 allows.

Mutant `reviews-stop-after-first` (literal): the batch limit changes so only the first batch loads. The step's review never appears, so a PASS is false.

### D7. The page is watched after a scroll that changed nothing yet

Measured on the demo page: right after `scrollIntoViewIfNeeded`, the settle wait returned in about 5 ms and the snapshot still held 10 reviews; 300 ms later it held 20. An IntersectionObserver runs on a later frame, so whatever it starts, a timer or a fetch, begins after `networkidle` has already been answered on a network that was idle. A fetch would be missed the same way. Left alone, the page-change note would say `the page did not change at all`, which is exactly what tells the model a list has ended.

So after a successful scroll whose snapshot shows no change from the page it was taken on, the executor watches the page the way it already watches a replayed action that had changed its page (`replay-the-actions-of-a-passing-step`, D4): a fresh snapshot every 250 ms, for up to the render watch (3 s). When the page moves, leaves the application, or the watch ends with nothing changed, the loop goes back to its top, where the page is settled and its origin checked before it is read, and the next snapshot is the one compared and shown. Going back even when nothing changed matters: Playwright resolves an `aria-ref` against the last snapshot taken, which is the watch's, so a model deciding on the snapshot from before the watch could name a ref that no longer resolves (review). The watch reads no page that left the allowed origins or turned blank, and its snapshots are only compared, never shown. Once per scroll, so the second pass is not watched again. The two watches share one helper, and the replay watch goes back to the top the same way.

The watch and the look before a `fail` time themselves on the monotonic clock (`performance.now()`): the wall clock was measured jumping 13 s back and forth on a WSL machine, which stretched a 300 ms watch past 13 s in the unit tests.

The cost is 3 s on a scroll that loads nothing, the end of a list, and nothing on any other action. A batch slower than 3 s is reported as no change, and the next scroll or judgment sees it.

### D8. A check borrowed by the step before it no longer fails that step's `done`

Found by the live runs, and not a scroll defect. The dogfood test is `navigate to /reviews` followed by `verify the review by Priya Raman says …`. Since `an-action-step-takes-the-next-check`, the navigation step's `done` is judged on `navigate to /reviews and verify the review by Priya Raman says …`, and the acting model is never told the check (that design's D2, which closed a false PASS). With the review further down the list, the judgment failed, the model, not knowing what was missing, answered `done` again, and the navigation step failed after its retries, 10 runs in 10 on Luna and Haiku 5.5 with the scroll action available. The check never ran. With the navigation moved to `setup:`, which is not joined, the same check passed 6 runs in 6, each with two scrolls. Any check that needs a look of its own after an action step has the same shape: a tooltip behind a hover, a tab to switch to.

So when the `done` of a joined step is judged and fails, the step closes on that `done`, as it did before the join, with the result `the check after this step does not hold yet: <reason>; the step closes on its done, and the check runs as its own step`. The check then runs as its own step, where the model reads it, may scroll, hover or switch tabs, and cannot click (`a-verification-step-only-looks`). A passing judgment still closes the step on the judgment, and a step about to fail is still judged on the check first (that design's D3), so every case it measured as passing passes the same way.

**The check is then held to the page the step left** (second review). A check may navigate, since what it names can be on another page, and the judge decides the outcome, not the means (#121). Before this decision a joined step whose check did not hold failed, so the check never ran on such a page. Now it does, and a check that navigates could produce its own outcome: in `menu-cart-goes-home`, the mutant written for this shape, the Cart link goes home, the click step closes on `done`, and `navigate to /cart` would make `verify the page heading is "Your cart"` true. So the check that follows a step closed this way may look (assert, scroll, hover, switch tabs, answer an alert) and may not navigate, type, press a key, select or upload; a click is refused to every check already. Every key, not only the Enter and Space every check refuses: a key types into a focused field, moves a native select, or is a page's shortcut to another page (third review). `scroll` stands in for PageDown and End, and Escape is the one key lost. The refusal says why, and a refused click in a held check is not told to navigate instead. The system prompt still tells every check it may navigate to another page: the hold is a state of one step at run time, and the refusal is where the model learns it, since prompt wording is measured and this one was not changed.

A tab switch stays allowed. A tab an earlier step opened that already shows the outcome could pass the held check; a tab the step's own action opened is followed at once, so a switch matters only for an older tab or the return to an opener in a popup flow, the case tab switching in a check exists for. That residual is accepted. Measured before the hold on that mutant: caught 6 in 6, no model navigated, but the prompt allows it, so the hold is what makes it a guarantee.

Why it creates no false PASS: the joined step's outcome becomes the model's `done`, which is what it was before the join; the test's verdict still needs the check to pass as its own step; and that check is decided on the page the step produced, with only actions that change nothing in the application. What changes is where a check that does not hold is reported: at the check, where the author wrote it, instead of one step early at the action. The archived design's risks noted that seven reliability mutants could be caught one step early; those caught through a judged `done` are now caught at their target step. A step with its own check clause (`save … and verify …`) is unchanged: its check is its own, and its failing `done` still fails it.

Only a judged `done` closes this way. An `assert` the acting model makes in a joined step is still judged on the joined sentence and still counts a failed attempt when it fails, as before: an `assert` can come before the step's action, and closing the step on it would skip the action. The judgment before failing (that design's D3) is unchanged.

Replay: a step closed this way is saved with `close: {by: 'done'}`. Replayed, its `done` is judged on the joined sentence as any joined `done` is; a failing judgment closes it on the `done` again, decided by the replay, where before this decision it ended the replay and handed the step to the model. The check is held to its page again.

What it gives up: a check whose outcome is on another page after a step closed this way (`add the keyboard to the cart`, then `verify the cart lists the keyboard`, on a page with no cart) now fails at the check, held; on `main` the joined step already failed at the action, so the test fails either way, one step later. A joined step whose `done` was judged false also used to cost the model retries, and on the way the judge's reason could lead it to the action it had missed. That path is the one that never reached the check here. It also no longer saves the check step's model call on a failing test.

### Rejected

- **An untargeted scroll** (D2).
- **Scroll before every snapshot.** Loads a different amount of content per run on a page that loads on scroll, makes every snapshot longer, and changes what every existing test sees.
- **Reading the scroll position into the result** ("the list is at its end"). The position of which scroller? The element's ancestors may be several. The page-change note already tells the model whether anything appeared, which is the question it has.
- **`press End` or `PageDown`.** Already possible, and they scroll the focused element's scroller or the window. They do not reach a box the focus is not in, and the model cannot see which one has focus.

## Risks / Trade-offs

- [The model scrolls where a click was meant] → a scroll changes nothing in the application, and the step's judgment still decides.
- [A batch that arrives after the scroll's snapshot] → measured, and handled by the watch in D7. A batch slower than its 3 s is reported as no change; the next scroll or the next judgment sees it.
- [A scroll at the end of a list costs 3 s] → once per scroll that loads nothing (D7).
- [D8 changes a verdict path the whole suite uses] → nine dogfood steps are joined. `npm run eval:reliability` runs before merge, as `an-action-step-takes-the-next-check` did.
- [Endless scrolling on an infinite list] → bounded by the step's 15 actions, as any loop is.

## Verification

Unit tests for the schema, the action, the recovery rules and the replay. Live, on `openai/gpt-6-luna` and `anthropic/claude-haiku-5-5` through OpenCode Go, 5 runs each: the reviews test on `main` (expected to fail, unless a model scrolls with `press End`, which the box defeats) and with the change. Then the full dogfood suite on both, the mutant 3 runs each, expected caught, and, because of D8, `npm run eval:reliability` on both.

Result, through OpenCode Go:

| | Luna | Haiku 5.5 |
| --- | --- | --- |
| reviews test, `main` | 0/5 | 0/5 |
| reviews test, the scroll alone (D1–D7) | 0/5, all at the navigation step | 0/5, all at the navigation step |
| the check alone (navigation in `setup:`), D1–D7 | 3/3, two scrolls each | 3/3, two scrolls each |
| reviews test, with D8 | 5/5 | 5/5 |
| reviews test, with the hold | 2/2 | 2/2 |
| `menu-cart-goes-home`, D8 before the hold | caught 3/3, no navigation | caught 3/3, no navigation |
| `menu-cart-goes-home`, with the hold | caught 3/3 | caught 3/3 |
| `reviews-stop-after-first`, with the hold | caught 3/3 | caught 3/3 |
| `npm run eval:reliability`, 5 samples, final build: unmodified suite | false FAIL 0/70 (≤ 5.2% at 95%) | false FAIL 0/70 (≤ 5.2% at 95%) |
| the same run: literal mutants | false PASS 0/65 (≤ 5.6%) | false PASS 0/65 (≤ 5.6%) |
| the same run: subtle mutants | false PASS 0/40 (≤ 8.8%) | false PASS 0/40 (≤ 8.8%) |

No run was incomplete. The reviews test and `reviews-stop-after-first` are in those counts.
