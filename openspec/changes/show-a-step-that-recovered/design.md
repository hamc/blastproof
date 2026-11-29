## Context

The executor's per-step loop counts failed attempts in `failedAttempts`, against `max_retries_per_step`. It is incremented at these sites in `src/runner/executor.ts`:

- an answer from the model that could not be parsed (`nextAction` threw);
- a `done` refused: nothing done, a verification step, a dialog still open;
- a judgment that gave no answer (`judge` threw);
- a judgment that failed, after the settled page was judged again;
- an action refused: `bindTarget` (a ref that does not match) or `recovery.refusalFor` (a repeated commit, a value with no source, a click in a check);
- an action that raised.

`StepResult` carries the count, and no report reads it. The step's events (`ExecutorEvent`) carry every result as it happened, and the console prints them as they come, so the information exists only in the scroll of a run.

## Goals / Non-Goals

**Goals:**

- A person reading the summary, the JUnit report or the HTML report of a green run can see which steps did not work as written, and what went wrong first.
- Nothing about the verdict or the score changes.

**Non-Goals:** weighing a recovered step; telling a deviation from a retry; replay (proposal).

## Decisions

### D1. Recovered means a failure about the page, then a pass

A step is recovered when it passed and at least one of these happened in it: an action that raised, an action refused, a `done` refused, a judgment that failed. Two kinds of failed attempt are left out:

- **An answer that could not be parsed**, and **a judgment that gave no answer.** They are the model's or the provider's, and say nothing about whether the step worked as written. Counted, every run on an open-weight model would list steps that went exactly as written.

The judgment that fails and then passes when the settled page is judged again is one attempt that passed (`trustworthy-verdicts`), so it is not a recovery: the page was still loading, which is what the second look is for.

Two more cases, found in review. A step the executor had failed that then passes on the judgment of the check after it (`an-action-step-takes-the-next-check`, D3) is recovered, whatever failed it, a retry budget, a `fail` or the action ceiling: the executor itself had said it did not work. With nothing kept before, its failure reason is the first. And an action that opened a native dialog and failed once the dialog was answered counts as an action that raised, a replayed one included: unlike a replayed action that raises at once, which only ends the replay, its failure arrives after the answer, when the step has already moved on. The refusal of a page action because a dialog opened after the snapshot the model chose on is not counted, as it costs no attempt (`answer-native-dialogs`): the model could not have known.

On the demo app's notes test this rescue is what passes the split form on Haiku, so that test may be listed as recovered on many runs. That is accurate: the acting model failed the step, and the check passed it.

A `done` refused counts, though it is the model's word that was refused rather than the page's: a model that declared a step finished with nothing done, and then did something, did not do the step as written the first time.

Rejected: reading `failedAttempts > 0`. It is the same number less the two exclusions, and the exclusions are the point; the count itself stays what it is, a budget.

### D2. The first failure is kept, not all of them

`StepResult.recovered = { attempts, first }`: how many qualifying attempts failed, and the result string of the first, masked at the point it is kept as every reported string is. The first, because it is the one that says what the step met when it did what it was told: in #78, "the page displays a product listings view … instead of a login form". The later ones are the route around it, and the log has them.

Rejected: every failure. A step that grinds through its retry budget would put three paragraphs into a summary line, and the HTML report already exists for a person who wants the whole step. For the same reason the console and JUnit print the first line of the first failure: a browser error carries Playwright's call log under it. The HTML report shows it whole.

### D3. Three readers, one source

- **Console.** After the block of failed tests, one block per test with a recovered step:

  ```
  ~ User reaches the login form (.blastproof/tests/login.yaml)
    step passed after 1 failed attempt: Verify the login page shows a heading containing "Login" …
    first: assertion failed: The page displays a product listings view with 'All Products' heading …
  ```

  The counts line (`10 passed, 0 failed, 10 total`) is unchanged: it is read by people's scripts, and a recovered step is a passed step.
- **JUnit.** A suite property `recovered_steps`, always present (0 is a true claim, as for `warnings`). A passing test case with a recovered step gets a `<system-out>` with the same lines as the console. `<system-out>` rather than a test-case property, because CI viewers show it and most ignore test-case properties.
- **HTML.** The step gets a note, "(passed after 1 failed attempt: …)", beside the replay labels. Escaped like every string in the report.

### D4. The verdict and the score are untouched

A recovered step passes and weighs as it did. The proposal says why: deciding a weight needs the evidence this change starts to produce. A later change that wants the gate to read it has `recovered_steps` to read.

## Risks / Trade-offs

- [Noise on an app whose first paint is slow] → a failed judgment on a page still rendering is re-observed once before it counts (D1), so only a page that stayed wrong after a second settle is reported. A suite that lists many recovered steps is reporting something real about how often its first try fails.
- [A secret in the first failure] → masked where it is kept, before any reader (D2); the same mask every result string passes.
- [The note is mistaken for a failure] → the summary keeps it out of the failure block and the counts; it reads "passed after".

## Verification

Unit tests: which attempts make a step recovered and which do not (each site in Context); `first` is the first qualifying failure and is masked; a failed step is never recovered; the console block, the JUnit property and `<system-out>`, and the HTML note, each present for a recovered step and absent otherwise. No model call changes, so no live series and no judge corpus run.
