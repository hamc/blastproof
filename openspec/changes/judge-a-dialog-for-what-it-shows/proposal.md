## Why

While a native `confirm()`, `alert()` or `prompt()` is open, the page behind it answers nothing. The snapshot every model call receives is then the dialog alone (#22, 0.36.0):

```
- alertdialog "Remove Mechanical Keyboard from the cart?" [native confirm]:
  - text: The page behind this dialog cannot be seen until the dialog is answered.
  - button "OK"
  - button "Cancel"
```

A step that checks the page, judged at that moment, has nothing to be judged on. Measured on that snapshot during #213's review, 3 judgments per model (#218):

| step | right verdict | `claude-haiku-4.5` | `gpt-6-luna` |
| --- | --- | --- | --- |
| verify the app asks before removing the Mechanical Keyboard | PASS | 3/3 | 3/3 |
| verify the Mechanical Keyboard is still in the cart | FAIL | 3/3 | 2/3 |

Luna passed the second step once, on the claim "The dialog names the Mechanical Keyboard, so it is in the cart". That is a wrong PASS. The sentence saying the page cannot be seen was already in the snapshot, and it did not stop it. `answer-native-dialogs` recorded this as a known risk and left it for the next change to the judge.

## What Changes

- **The judge is asked one more question, only when the snapshot is a native dialog:** is everything the step's outcome asks for shown by the dialog itself (its message, its buttons, its field, that it is open), or does any part of it concern the page behind? When the answer is the page, the judgment fails with a fixed reason: the page behind the dialog cannot be seen until the dialog is answered. When the answer is the dialog, the judgment is decided exactly as today.
- **The first judge is not asked about a dialog.** It passes without a reason, so a judgment on a dialog goes straight to the LLM judge.
- **The dialog is recognised from the snapshot itself**, by the line `dialog.ts` writes. A page cannot print that line, and a forgery could only make a judgment stricter, never pass it.
- **New cases in `evals/judge/`** for #218, replayed on both reference models.

A judgment on an ordinary page gets the same prompt, the same schema and the same answer as before. The existing corpus cases do not reach the new question.

## Non-goals

- **Judging the page behind the dialog.** It cannot be read while the dialog is open. Showing the page as it was before the dialog was considered and rejected (design D4).
- **A dialog answered by a check.** A check answers only an `alert`, as before.
- **#129**, the judge mistaking one HTML dialog for another. That is about a dialog element on the page, not a native dialog, and it is a different failure.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agentic-execution`: a judgment on a native dialog's snapshot fails a step whose outcome concerns the page behind it.
- `first-judge`: a judgment on a native dialog is not sent to the first judge.

The #218 cases are corpus data under the existing `judge-corpus` requirements and need no delta.

## Impact

- `src/runner/dialog.ts`: `isDialogSnapshot`, which recognises the line `lines()` writes.
- `src/llm/schemas.ts`: a second judgment schema for a dialog, with the question before `pass`.
- `src/llm/brain.ts`: `judge()` uses that schema on a dialog, applies the rule after the model's answer, and skips the first judge. Every caller that can read a dialog gets it: the executor's three judgment sites. The login check reads the page directly and never sees one.
- `src/llm/prompts.ts`: one paragraph for the dialog case, sent only then.
- `evals/judge/cases/issue-218.json`; `tests/` for the rule, the schema choice and the first-judge skip.
- No new dependency, and one model call per judgment as before.
