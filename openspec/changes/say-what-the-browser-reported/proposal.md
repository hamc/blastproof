## Why

When a step fails, the report has the step, the reason and a screenshot. It does not have what the browser said while it happened. `POST /api/orders` answered 500, or the page threw `TypeError: total is undefined`, and the reviewer learns it only by reproducing the failure with the developer tools open (#235). `src/` listens to none of it.

## What Changes

- While a test runs, the requests that failed or answered 4xx or 5xx, the uncaught exceptions and the `console.error` lines are kept by step.
- A failed test shows them in the console summary, in the JUnit `<failure>` body and in the HTML report. A failed sign-in shows them in its error.
- The failed requests and exceptions of the steps before the failing one are shown too, each with its step. The issue asked for the failing step only. The usual case is a click that passes, the request behind it answering 500, and the next step's check failing.
- It is evidence and decides nothing. No verdict, score or exit code changes, and neither the acting model nor the judge is told.
- An address is printed without its query, fragment and user name. Reports from an origin outside `base_url` and `allowed_origins` are counted by origin, with a request's method and status and no path or text.

## Non-goals

- Failing or warning on a passing test whose page logged errors. Many healthy pages do.
- Saying whether the application or the test was at fault (#53), or a written analysis (#13). Both can read this later.
- A network log or trace.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agentic-execution`: what the browser reported is kept, bounded, masked and never an input to a verdict.
- `cli-run-command`, `junit-report`, `html-report`: a failed test shows it.

## Impact

- `src/runner/reported.ts` (new), `src/runner/executor.ts`, `src/auth.ts`, `src/commands/run.ts`, `src/report/junit.ts`, `src/report/html.ts`.
- `evals/reported/shapes.ts`: the events of a real Chromium, which the unit tests only imitate.
- `docs/running.md`, `docs/ci.md`, `docs/trust-boundaries.md`, `AGENTS.md`, `CHANGELOG.md`.
- No new dependency, configuration or model call.
