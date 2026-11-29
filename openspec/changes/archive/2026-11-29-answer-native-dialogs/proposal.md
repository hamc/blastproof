## Why

A native `confirm()` is answered "Cancel" before anyone sees it. With no `dialog` listener, Playwright dismisses every native dialog on its own, and blastproof registers none: a delete button guarded by `confirm('Delete this note?')` is clicked, the dialog is dismissed, nothing is deleted, and the step fails with a reason about a page where the note is still there. Neither the model nor the report ever learns a dialog opened, so the failure points at the application (#22).

Measured on 0.35.0, with a button whose handler writes the answer of `confirm()` to the page: the click succeeds and the page says "kept". A step that needs the deletion cannot pass, and a step that expects the cancellation passes without the agent having chosen it.

Native dialogs are the next row of #22 after hover, and `docs/writing-tests.md` lists them as unsupported.

## What Changes

- A native dialog (`alert`, `confirm`, `prompt`, `beforeunload`) is held open instead of dismissed, and while it is open the snapshot **is** the dialog: one `dialog` line with its message, and its buttons (and for a `prompt`, its textbox), each with a ref. The page behind it cannot be read anyway: a snapshot taken while a native dialog is open never returns.
- The model answers it with the actions it already has: `click` on `OK` or `Cancel`, and `fill` on a prompt's textbox before `OK`. No new action. Every rule that holds for a click holds for these: the ref binding, the value source, replay by role and name.
- The action that opened the dialog is reported as succeeded when the dialog opens, saying which dialog it opened, instead of waiting on a click that only returns once the dialog is answered.
- A dialog from a frame outside the allowed origins is dismissed without being shown, and the run says so once, as it does for a frame's content. The browser tells which frame opened a dialog only through Chromium's DevTools protocol, which the change uses for that one fact.
- In a verification step only an `alert` may be answered: it has one button and no choice. A `confirm`, `prompt` or `beforeunload` answered there would change the application on a step that only looks.
- A dialog still open when the test ends is dismissed so the page can close.
- The demo app's cart gets a Remove button guarded by `confirm()`, the dogfood suite a test that cancels and then confirms, and the reliability benchmark a subtle mutant that removes the item whatever the answer.
- `docs/writing-tests.md` stops listing native dialogs as unsupported, and says how a step names the answer.

## Non-goals

- **The rest of #22.** Upload, tabs, scroll and drag and drop stay there.
- **Answering for the model.** Accepting every dialog would confirm "Delete your account?" with nobody having read it; dismissing every one is today's defect. The answer is the model's choice and the record's line.
- **Dialogs drawn by the page.** A `<dialog>` element or a modal built from `div`s is already in the accessibility snapshot and already handled; this is only about the browser's own.
- **The planner.** It reads pages and never clicks, so the dialogs it can meet open by themselves on load; it keeps Playwright's dismissal.
- **Browsers other than Chromium.** The frame of a dialog is read through Chromium's DevTools protocol; the MVP runs Chromium only.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agentic-execution`: a native dialog is shown to the model and answered by it.
- `agent-containment`: a dialog from outside the allowed origins is not shown.

## Impact

- `src/runner/dialog.ts` (new): holds the open dialog of a page, attributes it to a frame's origin, renders it as snapshot lines, and answers it.
- `src/runner/executor.ts`: the watch is attached once per test; an action races the dialog's opening; the snapshot returns the dialog's lines while one is open; teardown dismisses one left open.
- `src/commands/run.ts`, `src/auth.ts`, `src/report/warnings.ts`: one warning per origin whose dialog was dismissed unseen.
- `src/runner/actions.ts`: a target whose ref is a dialog's goes to the watch, not to `aria-ref=`.
- `src/runner/recovery.ts`: the verification rule's exception for an `alert`.
- `src/llm/prompts.ts`: one sentence in the action line.
- `examples/demo-app/`, `.blastproof/tests/cart-remove.yaml`, `evals/reliability/mutants.json`.
- `docs/writing-tests.md`, `docs/trust-boundaries.md`, `CHANGELOG.md`, `AGENTS.md` (a convention line and the architecture line for `dialog.ts`). The site's list changes with the release, since `site/` deploys by hand.
- No new dependency: the DevTools session is Playwright's own `newCDPSession`.
