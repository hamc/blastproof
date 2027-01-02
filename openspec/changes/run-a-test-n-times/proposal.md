# Run a test n times

## Why

The same test on the same code can pass in one run and fail in the next. In the 0.44.2 reliability run each reference model failed a correct page once in 80 test runs. Somebody who sees a red gate cannot tell that from a broken application, and learns to run it again until it is green. Nothing answers "how steady is this test?" (#263).

## What Changes

- `run --repeat <n>` runs the selection n times on the same code, and reports for each test how many runs passed, with the step and reason of each that failed.
- A test that passed in some runs and failed in others is `MIXED`. Any failed run fails the command.
- The dry-run ceiling counts the runs. Replay is off unless the flag asks for it.
- JSON, JUnit and HTML carry each run and the totals.
- A score is 100 only when nothing failed.

## Impact

- Specs: `cli-run-command`, `scoring`, `json-report`, `junit-report`, `html-report`, `run-budget`
- Code: `src/commands/run.ts`, `src/cli.ts`, `src/report/`
