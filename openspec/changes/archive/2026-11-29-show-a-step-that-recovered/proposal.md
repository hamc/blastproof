## Why

A step that passed on its first try and a step that failed, tried something else and then passed read the same everywhere a person looks: `PASS` in the summary, the same weight in the score, nothing in JUnit or the HTML report. The difference is only in the per-step log, which nobody reads on a green run.

The case in #78, on OWASP Juice Shop with Haiku: "verify the login page shows a heading containing "Login"…". `navigate /login` landed on the home page, the judgment failed, the agent opened the account menu, clicked "Go to login page", and the step passed. Read plainly, the run had found that the deep link to `/login` does not work, and the report said `PASS`, Score 100.

The executor already counts the attempts that failed in each step (`StepResult.failedAttempts`). Nothing reads it.

## What Changes

- A step that passed after one of its attempts failed is **recovered**: an action that raised, an action the executor refused, or a judgment that failed. A malformed answer from the model, or a judgment that gave no answer, is not counted: it says nothing about the page. A judgment that failed and passed when the settled page was looked at again is not counted either, since it is one attempt.
- `StepResult` keeps, for a recovered step, how many attempts failed and the result of the first one, masked like every other reported string.
- The console summary lists each test with a recovered step after the failures, with the step and what failed first. The counts line is unchanged.
- JUnit: a suite property `recovered_steps`, and a `<system-out>` on each passing test case that has one, naming the step and what failed first.
- HTML: a recovered step carries a note with what failed first.
- **The verdict does not change.** A recovered step still passes, and weighs in the score as before.

## Non-goals

- **Whether a recovered step should weigh less, or fail the gate.** That is the open question of #78 and of #14, and it needs evidence of how often recovery hides a defect against how often it absorbs a slow page. This change produces that evidence; it does not decide.
- **Telling a deviation from a retry.** A step that failed once on a page still rendering and a step that reached its target by another route are both recovered here. Which is which is for the person reading the first failure.
- **Replay.** A step whose replay ended and that the model then finished is already labelled healed; a replay ending is not a failed attempt and does not make a step recovered.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-run-command`: the summary lists recovered steps.
- `junit-report`: `recovered_steps`, and the step and first failure on the test case.
- `html-report`: a recovered step is labelled.

## Impact

- `src/runner/executor.ts`: the first failed attempt kept per step, at the sites that count one, except a malformed answer and a judgment with no answer.
- `src/commands/run.ts`, `src/report/junit.ts`, `src/report/html.ts`: the three readers.
- `tests/`: executor, summary, JUnit and HTML tests.
- `docs/running.md` (what the summary says), `docs/ci.md` (the property), `CHANGELOG.md`.
- No new dependency, no model call, no change to the score.
