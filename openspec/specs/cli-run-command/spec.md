# cli-run-command Specification

## Purpose

TBD - created by syncing change m1-yaml-runner. Update purpose after archive.

## Requirements

### Requirement: Test discovery
The `run` command SHALL discover all `.yaml`/`.yml` files under `.blastproof/tests/` recursively and execute them sequentially.

#### Scenario: Discovery
- **WHEN** `.blastproof/tests/` contains nested folders with YAML tests
- **THEN** all valid tests are discovered and executed in path order

### Requirement: Filters
The `run` command SHALL support `--tag <tag>` (repeatable), `--priority <P0|P1|P2>`, and `--query <text>` filters, executing only matching tests.

#### Scenario: Tag filter
- **WHEN** the user runs `blastproof run --tag smoke`
- **THEN** only tests tagged `smoke` execute

#### Scenario: Query filter
- **WHEN** the user runs `blastproof run --query "checkout"`
- **THEN** only tests whose summary contains "checkout" (case-insensitive) execute

### Requirement: Console reporting
The `run` command SHALL print per-step progress and a final summary table with per-test status, duration, and failure reasons; failure screenshots SHALL be written under `.blastproof/reports/<session>/`. A failed test SHALL list what the browser reported, when it reported anything.

#### Scenario: Summary output
- **WHEN** a run finishes
- **THEN** the console shows passed/failed counts and each failed test lists its failing step and reason

#### Scenario: The browser reported something
- **WHEN** a request of the failing step answered 500
- **THEN** the failed test lists that request under its reason

### Requirement: Exit codes
Without `--min-score`, the `run` command SHALL exit with code 0 when all executed tests pass and 1 when any test fails. With `--min-score <n>`, the threshold decides instead: exit 0 when the score is at least `n`, 1 otherwise. A run stopped by its budget or deadline SHALL exit 1 in both modes, since its result is incomplete rather than passing. Exit code 2 is reserved for usage/config errors in all modes.

#### Scenario: Failing test exits 1
- **WHEN** at least one executed test fails and no threshold was given
- **THEN** the process exits with code 1 after all tests complete

#### Scenario: Score below threshold exits 1
- **WHEN** the run is given `--min-score 80` and scores 60
- **THEN** the process exits with code 1

#### Scenario: Interrupted run exits 1
- **WHEN** a run is stopped by its budget or deadline, whatever the executed tests scored
- **THEN** the process exits with code 1

#### Scenario: Missing config exits 2
- **WHEN** `blastproof run` executes in a directory without `.blastproof/config.yaml`
- **THEN** the CLI exits with code 2 and an actionable error message

### Requirement: Impacted execution
The `run` command SHALL support `--impacted` with `--base <ref>` (default `main`), computing the PR diff and affected routes, and executing only tests whose declared `routes:` intersect the affected route set.

#### Scenario: Only impacted tests run
- **WHEN** the diff affects `/cart` and the suite contains tests covering `/cart` and `/login`
- **THEN** only the tests covering `/cart` execute

#### Scenario: Composition with filters
- **WHEN** `--impacted` is combined with `--tag`/`--priority`/`--query`
- **THEN** the impacted selection is further reduced by those filters

### Requirement: Unrouted tests under --impacted
Tests that declare no `routes:` SHALL NOT be executed by `--impacted`; they SHALL be reported as declaring no `routes:`, so the user can add coverage declarations.

#### Scenario: Unrouted test skipped and reported
- **WHEN** `--impacted` runs and a test has no `routes:` field
- **THEN** the test is not executed and is listed under the tests as declaring no `routes:`

### Requirement: Uncovered route reporting
When no executed test covers a route the diff reaches, the CLI SHALL report that route as covered by no selected test and exit with code 0.

#### Scenario: No impacted tests
- **WHEN** the diff reaches `/settings` and no test covers `/settings`
- **THEN** the output lists `/settings` as covered by no selected test, no tests execute, and the exit code is 0

### Requirement: Base URL override
The `run` command SHALL support `--url <url>`, overriding the config `base_url` for that run only.

#### Scenario: Run against a review environment
- **WHEN** the user runs `blastproof run --url https://preview-pr-42.example.com`
- **THEN** all navigation resolves against the given URL while the config file remains unchanged

### Requirement: Dry run
The `run` command SHALL support `--dry-run`, printing the impacted selection (the impact report, the selected tests) and the worst-case model-call count for that selection, without launching a browser or calling the LLM, exiting with code 0.

#### Scenario: Dry run output
- **WHEN** the user runs `blastproof run --impacted --dry-run`
- **THEN** the console shows the impact report and the tests that would run, and no browser is launched

#### Scenario: Dry run reports the ceiling
- **WHEN** a dry run reports its selection
- **THEN** it also reports the maximum number of model calls that selection could make

### Requirement: Score in the summary
The `run` command SHALL print the run score in the final summary on every run, whether or not a score threshold was given.

#### Scenario: Score line always present
- **WHEN** a run finishes
- **THEN** the summary includes the score alongside the passed/failed counts

### Requirement: Minimum score flag
The `run` command SHALL support `--min-score <n>`. When given, the threshold SHALL determine the run outcome in place of the all-tests-must-pass rule: the run succeeds when the score is at least `n`, and fails otherwise. A value outside 0–100 SHALL be rejected as a usage error.

#### Scenario: Gate blocks a weak run
- **WHEN** the user runs `blastproof run --min-score 80` and the run scores 60
- **THEN** the output states that the score is below the threshold and the process exits with code 1

#### Scenario: Threshold tolerates a low-priority failure
- **WHEN** the user runs `blastproof run --min-score 80`, a P2 test fails, every other test passes and the score is 85
- **THEN** the process exits with code 0 despite the failed test

#### Scenario: Invalid threshold
- **WHEN** the user passes `--min-score 150`
- **THEN** the CLI exits with code 2 and an actionable error

### Requirement: JUnit flag
The `run` command SHALL support `--junit [path]`, writing the run's JUnit XML report to `path` when given, or to `junit.xml` inside the report session directory when the flag is used without a value.

#### Scenario: Report written to an explicit path
- **WHEN** the user runs `blastproof run --junit build/e2e.xml`
- **THEN** the JUnit report is written to `build/e2e.xml` and the path is reported on the console

### Requirement: HTML flag
The `run` command SHALL support `--html [path]`, writing a self-contained HTML report to `path` when given, or to `report.html` inside the report session directory when the flag is used without a value.

#### Scenario: Report written to an explicit path
- **WHEN** the user runs `blastproof run --html build/report.html`
- **THEN** the HTML report is written to `build/report.html` and the path is reported on the console

#### Scenario: Both reports at once
- **WHEN** the user runs `blastproof run --junit junit.xml --html report.html`
- **THEN** both files are written and both paths are reported

### Requirement: Fail on unclassified files
The `run` command SHALL support `--fail-on-unmapped`, failing the run with exit code 1 when the diff contains a file matching neither a `routes:` glob nor an `ignore:` glob. The failure message SHALL name the unclassified files and state both resolutions: mapping them in `routes:` or declaring them irrelevant in `ignore:`. A file that mapped files import SHALL count as well, and the message SHALL name the routes it is imported from.

A file changed in the working tree but absent from the diff (staged, unstaged or untracked, with `.gitignore` applied) SHALL count toward the same failure when it matches neither a `routes:` glob nor an `ignore:` glob. The message SHALL name such a file as uncommitted. It SHALL also state that an uncommitted file that is not part of the change can be stashed or added to `.gitignore`. An uncommitted file matching a `routes:` glob or an `ignore:` glob SHALL NOT count.

When the flag is set and the working tree cannot be read, the run SHALL fail with exit code 1, stating that the working tree could not be read.

#### Scenario: Unclassified file blocks the run
- **WHEN** the user runs `blastproof run --impacted --fail-on-unmapped` and the diff changes `src/lib/money.ts`, which matches no glob
- **THEN** the process exits with code 1 and the output names that file and both ways to resolve it

#### Scenario: An unclassified uncommitted file blocks the run
- **WHEN** the user runs `blastproof run --impacted --fail-on-unmapped --dry-run`, the diff contains no unclassified file, and the untracked file `QA-TRASH.txt` matches no glob
- **THEN** the process exits with code 1, names `QA-TRASH.txt` as uncommitted, and states that it can be mapped, ignored, stashed or added to `.gitignore`

#### Scenario: A classified uncommitted file does not block
- **WHEN** the only uncommitted files match a `routes:` glob or an `ignore:` glob
- **THEN** the run is not failed by this flag

#### Scenario: A clean working tree
- **WHEN** the working tree has no changes, which is the case every CI checkout produces
- **THEN** the exit code and the output are what the diff alone gives

#### Scenario: The working tree cannot be read
- **WHEN** `--fail-on-unmapped` is set and the working tree's status cannot be read
- **THEN** the process exits with code 1 and says the working tree could not be read

#### Scenario: Ignored files do not block
- **WHEN** the diff changes only files matching `ignore:` globs
- **THEN** the run is not failed by this flag

#### Scenario: The flag is additive
- **WHEN** a run meets its `--min-score` threshold but the diff contains an unclassified file and `--fail-on-unmapped` is set
- **THEN** the process exits with code 1

#### Scenario: Without the flag
- **WHEN** the diff or the working tree contains an unclassified file and the flag is not set
- **THEN** the file is reported and the exit code is unaffected

#### Scenario: A shared module mapped files import
- **WHEN** the diff changes `src/lib/money.ts`, which matches no glob and is imported by a file mapped to `/cart`
- **THEN** the process exits with code 1 and names the file and `/cart`

### Requirement: Budget and deadline flags
The `run` command SHALL accept `--max-llm-calls <n>`, `--max-tokens <n>` and `--max-duration <seconds>`, each overriding the corresponding config value. A non-positive or non-numeric value SHALL be a usage error.

#### Scenario: Flag overrides config
- **WHEN** the config sets a maximum of 500 model calls and the run is given `--max-llm-calls 100`
- **THEN** the run is bounded at 100

#### Scenario: Invalid limit
- **WHEN** the run is given `--max-llm-calls 0` or a non-numeric value
- **THEN** the CLI exits with code 2 and an actionable message

### Requirement: Tests may run concurrently
`run` SHALL support executing several tests at once, bounded by a configured maximum. The maximum SHALL be configurable in `.blastproof/config.yaml` as `concurrency:` and overridable per invocation with `--concurrency <n>`, the flag taking precedence over the file. A value below 1 SHALL be rejected with an explanatory error rather than clamped.

The default SHALL be 1. Tests are journeys driven against one running application, and whether two of them can run at the same time is a property of the application and the tests, not of the runner — so concurrency is opted into by the person who knows, never assumed on their behalf.

Results SHALL be reported in selection order on every surface, regardless of the order in which tests finish.

#### Scenario: Concurrency is opted into
- **WHEN** no `concurrency:` is configured and no flag is given
- **THEN** tests run one at a time, as they do today

#### Scenario: Several tests at once
- **WHEN** `concurrency: 4` is configured and more than four tests are selected
- **THEN** at most four run at the same time, and the rest start as earlier ones finish

#### Scenario: The flag beats the file
- **WHEN** the config declares a concurrency and `--concurrency` is given
- **THEN** the flag's value is used

#### Scenario: An invalid concurrency is refused
- **WHEN** a concurrency below 1 is configured or passed
- **THEN** the run fails with an explanatory error instead of silently choosing a value

#### Scenario: Report order does not depend on timing
- **WHEN** tests finish in a different order from the one they were selected in
- **THEN** the summary and every written report list them in selection order

### Requirement: Concurrent output stays readable
When more than one test can be in flight, each test's console output SHALL be presented as one contiguous block, printed when that test finishes, so that a step transcript can be read consecutively. When tests run one at a time, output SHALL stream as each event occurs, unchanged.

#### Scenario: Blocks, not interleaving
- **WHEN** several tests run at once
- **THEN** each test's header, steps and result appear together, not interleaved with another test's

#### Scenario: Live output is preserved when serial
- **WHEN** tests run one at a time
- **THEN** events print as they happen, exactly as before

### Requirement: Route drift warnings
The `run` command SHALL report route drift to standard error on every run — plain `run`, `--dry-run`, and `--impacted` — because drift is independent of the diff and of selection. Drift warnings SHALL be non-fatal and SHALL NOT change the exit code. Each warning SHALL name the test, the drifted route, and state that the route is declared by no `routes:` mapping and contributes nothing to `--impacted` selection.

#### Scenario: Plain run reports drifted routes
- **WHEN** the user runs `blastproof run` (no `--impacted`, no `--dry-run`) and a test declares a route no `routes:` mapping declares
- **THEN** the console warns on stderr about the drifted route, because drift is independent of the diff and of selection

#### Scenario: Dry run reports drifted routes
- **WHEN** the user runs `blastproof run --impacted --dry-run` and a test declares `/cart/` while config maps to `/cart`
- **THEN** the console warns on stderr that `/cart/` is declared by no `routes:` mapping and contributes nothing to `--impacted` selection, and the exit code is unaffected

#### Scenario: Impacted run reports drifted routes
- **WHEN** the user runs `blastproof run --impacted` and a test declares a route no mapping declares
- **THEN** the console warns on stderr naming the test and the route

#### Scenario: Dry run without --impacted reports drifted routes
- **WHEN** the user runs `blastproof run --dry-run` (no `--impacted`) and a test declares a route no `routes:` mapping declares
- **THEN** the console warns on stderr about the drifted route, because drift is independent of the diff

### Requirement: Authoring warnings

The `run` command SHALL report authoring findings to standard error on every run — plain `run`, `--dry-run`, and `--impacted` — because a step that names no value is independent of the diff and of selection. Warnings SHALL be non-fatal and SHALL NOT change the exit code. Each warning SHALL name the test, the step's position and its text, SHALL show the offending step rewritten with a value clause as the shape to follow, and SHALL state the consequence accurately: the executor is forbidden from inventing values by its prompt, but the prompt instructs rather than enforces, so the step passes over a value the model made up rather than failing. No warning SHALL describe such a step as one that cannot be carried out.

Text that a YAML comment cut short SHALL be reported on the same runs, under its own title, naming the test, the position and the line, and showing the text that is left with the values of referenced variables masked.

#### Scenario: Plain run reports an offending step
- **WHEN** the user runs `blastproof run` and a test declares `fill the note field`
- **THEN** the console warns on stderr naming the test and the step, and the exit code is unaffected

#### Scenario: Dry run reports an offending step
- **WHEN** the user runs `blastproof run --dry-run` and a test declares `fill the note field`
- **THEN** the console warns on stderr, and the exit code is unaffected

#### Scenario: Impacted run reports an offending step
- **WHEN** the user runs `blastproof run --impacted` and a test declares `fill the note field`
- **THEN** the console warns on stderr, whether or not that test is selected

#### Scenario: The warning shows the fix
- **WHEN** a warning is printed for `fill the note field`
- **THEN** it shows a corrected shape appending a value clause, and does not invent a value

#### Scenario: A clean suite prints nothing
- **WHEN** no step enters a value without naming one, and no text is cut short by a comment
- **THEN** no authoring output is written to stderr

#### Scenario: A step cut by a comment
- **WHEN** the user runs `blastproof run --dry-run` and a test has the unquoted step `verify the button "Refund order #BP-1001"`
- **THEN** the console warns on stderr showing `verify the button "Refund order`, says to quote the whole value, and the exit code is unaffected

### Requirement: --fail-on-authoring gate

The `run` command SHALL accept `--fail-on-authoring`, which promotes authoring findings from a warning to a failure. When the flag is passed and at least one finding exists, the command SHALL exit `EXIT_FAILED` (1) after parsing and before launching a browser, checking for an API key or making any model call. Without the flag, findings SHALL remain non-fatal. The flag SHALL require no other flag, because authoring is independent of the diff. Text cut short by a YAML comment SHALL count as a finding.

#### Scenario: Gate fails before anything is spent
- **WHEN** the user runs `blastproof run --fail-on-authoring` and a test declares `fill the note field`
- **THEN** the command exits 1 without launching a browser and without requiring an API key

#### Scenario: Gate passes on a clean suite
- **WHEN** the user runs `blastproof run --fail-on-authoring`, no step enters a value without naming one, and no text is cut short by a comment
- **THEN** the run proceeds normally and the exit code is decided as it would be without the flag

#### Scenario: Gate needs no companion flag
- **WHEN** the user runs `blastproof run --fail-on-authoring` without `--impacted`
- **THEN** the flag is accepted, unlike `--fail-on-unmapped` which requires a diff to classify

#### Scenario: Gate fails on a step cut by a comment
- **WHEN** the user runs `blastproof run --fail-on-authoring` and a comment cuts a step short
- **THEN** the command exits 1 before anything is spent, saying how many texts are cut short

### Requirement: A termination signal ends the process
SIGTERM SHALL end the process with exit code 143, and SIGHUP with 129, closing the browser, whatever the run is waiting on. No report is written.

#### Scenario: A cancelled CI job
- **WHEN** a run waiting on a model call receives SIGTERM
- **THEN** the process exits with code 143 within seconds, and no browser process is left running

### Requirement: Impact report layout
The `--impacted` report SHALL name the base ref it compared against, and SHALL open with one line stating what is not covered: the number of unclassified changed files, of routes the diff reaches that no selected test covers, and of tests that declare no `routes:`, or that nothing is uncovered. It SHALL then report changed files, the routes they reach and the tests, in that order, each subject once, with its gap marked where the subject is listed. Ignored files SHALL be counted and the first three named.

#### Scenario: The opening line counts the gaps
- **WHEN** the diff has one unclassified file, reaches one route no selected test covers, and the suite has one test with no `routes:`
- **THEN** the report's first line after its header counts one of each

#### Scenario: Nothing uncovered
- **WHEN** every changed file is classified, every route reached has a selected test, and every test declares `routes:`
- **THEN** the opening line says nothing is uncovered

#### Scenario: A route is listed once
- **WHEN** the diff reaches `/checkout` and no selected test covers it
- **THEN** `/checkout` appears once in the report, marked as covered by no selected test

#### Scenario: Ignored files are named
- **WHEN** an `ignore:` glob matches five changed files
- **THEN** the report counts five, names the first three, and says two more

### Requirement: Replay flags
`run` and `test` SHALL accept `--replay` and `--no-replay`, which turn replay on or off for that invocation and win over the config file and the environment. `--dry-run` SHALL NOT read or write saved actions, and its ceiling SHALL stay the cost of a run with nothing saved.

#### Scenario: A fresh path on demand
- **WHEN** the config has `replay: true` and `run --no-replay` is invoked
- **THEN** the model is asked for every action, and no saved file is read or written

### Requirement: A recovered step is listed in the summary
A step that passed after an action of it raised or was refused, a `done` of it was refused, or a judgment of it failed, SHALL be reported as recovered, and so SHALL a step the executor had failed that passed on the judgment of the check after it. An answer from the model that could not be parsed, a judgment that gave no answer, and the refusal of a page action because a native dialog opened after the snapshot the model chose on, SHALL NOT make a step recovered. A failed judgment that passed when the settled page was judged again SHALL NOT make a step recovered.

After the failed tests, the summary SHALL list each test with a recovered step, naming the step, how many attempts failed, and the result of the first one. The passed and failed counts SHALL be unchanged, and a recovered step SHALL count as passed in the score.

#### Scenario: A step that reached its target another way
- **WHEN** a step's judgment fails because a navigation landed elsewhere, and the step then passes after other actions
- **THEN** the test passes, and the summary lists the step as passed after 1 failed attempt, with that judgment's reason

#### Scenario: A malformed answer
- **WHEN** a step's only failed attempt is an answer from the model that could not be parsed
- **THEN** the step is not listed as recovered

#### Scenario: A step rescued by the check after it
- **WHEN** a step fails and then passes on the judgment of the check that follows it
- **THEN** the step is listed as recovered, with the reason it had failed if nothing else failed before

#### Scenario: A page still settling
- **WHEN** a judgment fails, and passes when the settled page is judged again
- **THEN** the step is not listed as recovered

#### Scenario: The score
- **WHEN** a test passes with a recovered step
- **THEN** its weight in the score is the same as a test that passed without one

### Requirement: Environment selection
The `run` command SHALL support `--environment <name>`, running in that named environment of the configuration, and SHALL print the name beside the base URL in the run's first line and in a dry run.

#### Scenario: Run against staging
- **WHEN** the user runs `blastproof run --environment staging`
- **THEN** the output names `staging` and its URL, and navigation resolves against that URL

### Requirement: JSON flag
The `run` command SHALL support `--json [path]`, writing the JSON report to `path` when given, or to `.blastproof/reports/run.json` when the flag is used without a value. It SHALL be written under `--dry-run` too, and its path SHALL be reported on the console.

#### Scenario: The default path
- **WHEN** the user runs `blastproof run --json` twice
- **THEN** `.blastproof/reports/run.json` holds the second run

#### Scenario: A dry run
- **WHEN** the user runs `blastproof run --impacted --dry-run --json` with no API key
- **THEN** the report has the impact of the diff and the selected tests

### Requirement: Repeat flag
The `run` command SHALL accept `--repeat <n>`, an integer from 1 to 1000, which runs each selected test n times. The runs SHALL be made in rounds of the whole selection, one round ending before the next starts. The session SHALL be made once. Each run's header line and each failure SHALL name the run. A failed run SHALL fail the command as a failed test does. With `--repeat 1` the output SHALL be that of a run without the flag.

#### Scenario: A test never meets itself
- **WHEN** `run --repeat 3 --concurrency 4` is invoked on two tests
- **THEN** no test runs while another run of the same test is in progress

#### Scenario: Replay while repeating
- **WHEN** the config has `replay: true` and `run --repeat 5` is invoked without `--replay`
- **THEN** the model is asked for every action, no saved file is read or written, and the output says replay is off

### Requirement: The summary of a repeated run
Under `--repeat`, the summary SHALL have one row for each test, with how many of its executed runs passed and its label: `PASS` when all did, `FAIL` when none did, `MIXED` when some did. Runs that a stop left out SHALL be counted as not run, and SHALL NOT change the label. When a test is mixed, the output SHALL say that a test which writes data meets what its earlier runs left.

#### Scenario: A test that goes both ways
- **WHEN** `run --repeat 5` is invoked and a test passes four runs and fails the third
- **THEN** its row says `MIXED` and "4 of 5 passed", the failure names run 3 with its step and reason, and the exit code is 1

#### Scenario: A stop in the middle
- **WHEN** the budget runs out in a test's second of three runs
- **THEN** the run is incomplete, and the test is reported as 1 of 1 passed with 2 not run
