## Why

Content that is rendered only once it is scrolled to cannot be reached. The accessibility snapshot reads the whole document, not the viewport, so an element below the fold that already exists is in it, and Playwright scrolls an element into view before it clicks it. What is missing is the rest: a list that loads its next page when its end comes into view, a section that renders once it is reached, "load more on scroll". Those elements do not exist until the page is scrolled, and no action scrolls, so a step about them fails on a page that works (#22). `docs/writing-tests.md` lists scroll-to among what is not supported.

Measured in Chromium, on a list that loads ten more items when a sentinel after its last item comes into view, scrolled two ways: as the window, and as a box with `overflow: auto` inside the page, the shape of most application shells.

| | window | box inside the page |
|---|---|---|
| `window.scrollBy` one viewport | loads | moves nothing |
| mouse wheel | loads | loads only with the pointer over the box |
| `scrollIntoViewIfNeeded()` on the last item, by its ref | loads | loads |

Only the targeted form reaches both, and it is the only one the model can aim from the snapshot, which shows elements and not where the viewport is.

## What Changes

- A new action, `scroll`, with a target and no value: the executor resolves the target by its ref, like every targeted action, and calls `locator.scrollIntoViewIfNeeded()`. The result is `ok: scrolled to <role> "<name>"`.
- `scroll` is not a commit. It is never refused as a repeat, and it is allowed in a verification step, where it can bring into the page what the step checks without changing anything in the application.
- After a scroll whose page has not changed yet, the executor watches the page for up to 3 s, since what a scroll loads starts after the settle wait has already returned, measured on the demo page (design D7).
- When the scroll loads nothing, the note the executor already adds after an action says so (`after it, the page did not change at all`), which is how the model learns it reached the end of a list.
- The agent's system prompt names it in the line that describes each action.
- A check borrowed by the action step before it, since #44, can pass that step and no longer fail it. When the action step's `done` is judged on the check and fails, the step closes on its `done` and the check runs as its own step, where the model reads it and can scroll. Without this, `navigate to /reviews` followed by a check of a review further down failed at the navigation, 10 runs in 10, because the acting model is never told the check (design D8).
- The demo app gets a reviews page that loads its reviews ten at a time as the list is scrolled, a dogfood test that checks a review in the third batch, and a reliability mutant that stops loading after the first batch.
- `docs/writing-tests.md` stops listing scroll-to as unsupported.

## Non-goals

- **A scroll without a target.** Measured above: it does not reach a box inside the page, and the model cannot see where the viewport is. See design D2.
- **A long list cut by `max_snapshot_lines`.** An element left out of a cut snapshot has no ref to scroll to. That is the snapshot's limit, unchanged here.
- **Scrolling on the model's behalf.** Nothing in the runner scrolls before a snapshot. A page that loads content on scroll would load a different amount on every run.
- **Drag and drop**, the last row of #22, which stays there.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agentic-execution`: `scroll` joins the supported actions; an action step followed by a check is no longer failed by that check (D8).

## Impact

- `src/llm/schemas.ts`: `scroll` in `ACTION_NAMES`.
- `src/runner/actions.ts`: `scrollIntoViewIfNeeded` on `LocatorLike` and the `scroll` case.
- `src/runner/replay.ts`: `scroll` in `PERFORMED_ACTIONS`.
- `src/runner/executor.ts`: the watch after a scroll, sharing the replay watch's loop (design D7); a borrowed check's failing judgment closes the step on its `done` (D8).
- `src/llm/prompts.ts`: one sentence in the system prompt's action line.
- `examples/demo-app/`: `reviews.html` and its script in `app.js`, unlinked like `connect.html`; `.blastproof/config.yaml` routes; `.blastproof/tests/reviews.yaml`; a mutant in `evals/reliability/mutants.json`.
- `tests/`: schema, action, recovery (not a commit, allowed in a verification step) and replay tests.
- `docs/writing-tests.md`, `skills/blastproof/references/authoring.md` if it lists the actions, `CHANGELOG.md`, `AGENTS.md` (the architecture line for `actions.ts`). The site's "Not supported yet" list changes with the release, since `site/` deploys by hand.
- No new dependency.
