## Context

`dialog.ts` holds a native dialog open, and while it is open `takeSnapshot` returns `DialogWatch.lines()` in place of the page:

```
- alertdialog "<message>" [native confirm]:
  - text: The page behind this dialog cannot be seen until the dialog is answered.
  - button "OK" [ref=d1b1]
  - button "Cancel" [ref=d1b2]
```

The judge reads it with refs removed. `judge()` (`src/llm/brain.ts`) is the single place every judgment passes through: the executor's `assert` and judged `done` (with the re-observation), the check after a step about to fail, and the login check in `auth.ts`, which reads the page directly and so never reads a dialog. When `first_judge:` is set it is asked first, and a probability at or above the threshold passes the step with no reason.

The text line was added in #213 for exactly this case, and it does not stop the wrong PASS (#218).

## Decisions

### D1: A question the judge answers first, and a rule that reads the answer

On a dialog snapshot, the judgment schema gains a field placed after `outcome` and before `reason` and `pass`:

`seen`: `"dialog"` when everything the outcome asks for is shown by the dialog itself (its message, its buttons, its field, that it is open); `"page"` when any part of it concerns the page behind.

After the model answers, `judge()` turns `seen: "page"` into a failure with a fixed reason: *"the page behind the native dialog cannot be seen until the dialog is answered, so this step cannot be judged now"*. With `seen: "dialog"`, the model's own verdict stands.

This is a narrower question than the verdict. The verdict asks whether a claim holds. This asks what the step is about, which does not depend on reading the claim. It is the same shape as the label check (#87, #141): the model answers, and a fixed rule in code decides what the answer means.

The errors only go one way:

- If the model says `page` for a step that is about the dialog, the step fails, with a reason that names the dialog. That is visible and does not merge.
- If it says `dialog` for a step about the page, the verdict is decided as today, so nothing is worse than now.

The rule can only turn a PASS into a FAIL, never the reverse.

**A compound step counts as the page.** "Verify the app asks before removing the keyboard and the keyboard is still listed" is partly about the page. Half of its outcome cannot be seen, so it fails. That is the right verdict.

### D2: The dialog is recognised from the snapshot

`isDialogSnapshot(snapshot)` in `dialog.ts` matches the first line `lines()` writes: `- alertdialog "<name>" [native <kind>]:`, with `<kind>` one of `alert`, `confirm`, `prompt` or `beforeunload`.

The alternative was a flag passed from the executor to `judge()`. It was rejected for three reasons:

- It changes `AgentBrain.judge`, which tests stub in many places.
- The corpus would need a field that a captured input does not carry.

The snapshot is what the judge reads, so it is also what decides.

**A page cannot forge the line.** An ARIA snapshot prints an element's name in quotes, and prints only the attributes Playwright knows (`[checked]`, `[level=2]`, `[ref=…]`). `[native confirm]` outside the quotes cannot come from a page. And if it somehow did, the effect would be one more question and possibly a failure, never a pass. The check holds in the safe direction even if this argument is wrong.

### D3: The first judge is skipped on a dialog

A decision model answers yes or no, with no reason and no `seen`. On a dialog snapshot `judge()` goes straight to the LLM judge. This costs nothing on an ordinary page, and a dialog snapshot is rare and short.

### D4: Rejected: show the judge the page from before the dialog

The executor keeps `pageBeforeDialog`, the last page snapshot from before the dialog opened. Giving the judge that page would let "verify the keyboard is still in the cart" be judged. It was rejected:

- The action that opened the dialog may have changed the page first. A click handler can edit the DOM and only then call `confirm()`.
- Nothing taken since then shows the page. A verdict on it would describe a page that may no longer exist, which `trustworthy-verdicts` rules out.
- The step can be judged after the dialog is answered, on the real page. Waiting costs time; the stale page could give a wrong answer.

### D5: Rejected: more prose in the snapshot or the prompt

The text line is prose, and it failed 1 time in 3 on Luna. The judge corpus history (#121, #147) shows prose about the verdict needing several pieces that only work together, measured on each model. A question with two answers, read by code, does not depend on how the verdict is reasoned.

### D6: Rejected: never pass a judgment while a dialog is open

This is the simplest rule, but it fails "verify the app asks before removing the Mechanical Keyboard", which the dialog does establish. It would also make an `alert`'s message impossible to check.

## Measurement

Before merge, on `anthropic/claude-haiku-4.5` and `openai/gpt-6-luna`, through `npm run eval:judge`:

- **The #218 cases**, built on the dialog above and on an `alert` and a `prompt`: the two steps from the table, a compound step (FAIL), a step about an alert's message (PASS), and a step about a prompt's field (PASS). Each is right in every sample on both models, with Luna's wrong claim reproduced as the case's expectation.
- **The whole corpus**, unchanged. None of its snapshots is a dialog, so none reaches the new schema. The replay shows that holds.
- **Live**: `cart-remove.yaml` 5 runs per model, as in #213 (5/5 on both), and the dogfood suite once.

### Results

`evals/judge/cases/issue-218.json`, 7 cases, through the real `judge()` on OpenRouter:

| | before, 5 samples | after, 10 samples | `seen: page` after |
| --- | --- | --- | --- |
| `claude-haiku-4.5` | 35/35 right | 70/70 right | 30/30 on the 3 FAIL cases, 0/40 on the 4 PASS cases |
| `gpt-6-luna` | 34/35 right (the page claim on the confirm passed once) | 70/70 right | 30/30 on the 3 FAIL cases, 0/40 on the 4 PASS cases |

`seen` was right in all 140 answers, so it is the rule, not the paragraph, that closes the FAIL cases.

The whole corpus (48 cases, 3 samples, both models): every #218 case right. One case outside #218 was wrong once on Haiku, `121-already-dismissed-run1-2` (2/3). It is an ordinary page, whose prompt and schema a test pins as unchanged, and on `main`, 10 samples each, it was right 3/10 against 5/10 on this branch: an instability of Haiku on #129's shape that predates this change.

Live: `cart-remove.yaml` 5/5 on both models, none refused; the dogfood suite on Haiku, 11 passed, Score 100.

## Risks

- **A step about the dialog, phrased about the page.** "Verify the app warns before deleting" is about the dialog, but a model could read "deleting" as page state and fail it. The case set includes this kind of wording. If one model gets it wrong, the reason it gives names the dialog, so the failure is readable.
- **The schema diverges on one path.** Two schemas mean two shapes of `AssertJudgment`. `seen` stays optional on the type, like `outcome`, and is read only in `judge()`.
