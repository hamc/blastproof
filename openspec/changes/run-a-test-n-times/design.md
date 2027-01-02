# Design

## D1: each run is a result of its own

A run of a test is a `TestResult` with `run: { number, of }`, so everything that reads results, screenshots and failure reasons included, works on it unchanged. The totals are derived from the results (`repeatedTests`), never kept beside them. Without `--repeat`, or with 1, no result has a `run` and every output is as before.

Screenshots of run k go under `run-k/`: the name comes from the test, so the runs would overwrite each other.

## D2: rounds

The whole selection runs, then the whole selection again. Each round is what a plain run would do, in the same order. A round ends before the next starts, so with `concurrency` above 1 a test never runs beside itself, which `concurrency` does not promise a suite is safe for: the demo app's notes test is the example in AGENTS.md.

## D3: the answer first, the runs as evidence

The summary has one row a test: `PASS`, `FAIL` or `MIXED`, and "4 of 5 passed", over the runs that executed. A run the budget or the provider stopped is counted beside it as not run, since it says nothing about the test. The failed runs follow, each with its number, step and reason.

## D4: the gate and the score

One failed run fails the command, as one failed test does. Passing because most runs passed would be a retry until green. `--min-score` replaces that rule here as it does elsewhere.

In the score a repeated test is one test, and it passed when every executed run of it did. The first version gave it the share of its runs that passed. Review showed what that does: a P0 test that fails once and then passes four times scores 0 in a plain run and 80 under `--repeat 5`, so `--min-score 80` went from red to green by running it again. The share is reported beside the score instead. Counting each run as a test was rejected for the same reason, and because a file that cannot be parsed has one result and would weigh a fifth of the others.

**100 means nothing failed.** `scoring` already says a threshold of 100 is strict, and rounding broke it: 300 P0 tests and one failed P2 scored 99.9, shown as 100. Repeating makes small shares common, so a score with a failure in it is at most 99.

## D5: state

blastproof cannot reset the application. A test that writes data meets what its earlier runs left, and can go both ways for that alone. When a test is mixed, the summary and the HTML report say to rule this out first. Refusing to repeat such tests was rejected: nothing in a test file says that it writes.

## D6: replay

A replayed step does not ask the model, so repeating it measures the saved path. Under `--repeat` the config's `replay: true` does not count, and the run says so. `--replay` still turns it on, for somebody who wants to know how steady the replay is.

## Rejected

- **A history kept between runs.** `actions/cache` saves only when the job succeeds, so in CI it would keep the passes and lose the failures. Between two runs the code, the data and the environment change too, and a mixed history would not say which did it.
- **Quarantine.** Left for later: it can be decided once instability is measured.
- **`--repeat` on `test`.** It is the pull request pipeline; measuring a test is done apart from it.

## D7: at most 1000

A number with a few zeros too many would otherwise end in the engine's own error. A budget is the way to bound a long measurement, and a stop leaves the rest not run, counted in the rows and not listed one by one.
