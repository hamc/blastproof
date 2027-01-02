## ADDED Requirements

### Requirement: Repeated runs in the JSON report
Under `--repeat <n>` with n above 1, the document SHALL carry `repeat` and, for each test, `repeated` with how many runs passed, failed and were not run. `tests` SHALL have one entry for each run, with its number in `run`. Otherwise these fields SHALL be absent.

#### Scenario: One failed run of four
- **WHEN** a test fails the third of four runs
- **THEN** its `repeated` entry has 3 passed and 1 failed, and the failed entry in `tests` has `run` 3

## MODIFIED Requirements

### Requirement: The run as one JSON document
The JSON report SHALL be one document with a `version`, the run's `outcome`, its exit code, the errors that ended it or failed a gate, its warnings, and one entry per test, or per run of it under `--repeat`, with its status, its steps and, when it failed, the failing step, the reason, what the browser reported and the screenshot's path. It SHALL carry the score, what the run spent and why it is incomplete, when there is one. A field that does not apply SHALL be absent. Paths SHALL be relative to the project, with `/`.

`outcome` SHALL be `passed` for exit code 0, `incomplete` for a run stopped by its budget, its deadline or the model provider, `failed` for any other exit code 1, and `error` for exit code 2.

Under `--impacted` it SHALL carry the changed files, the ignored and the unclassified ones, the routes the imports of a file lead to, the affected routes with whether a selected test covers each, and the tests with no `routes:`. Under `--dry-run` it SHALL carry the selected tests and the worst case in model calls.

#### Scenario: A failed test
- **WHEN** a test fails under `--json`
- **THEN** `outcome` is `failed`, and its entry has the failing step and the reason the terminal prints

#### Scenario: A gate that is not a test
- **WHEN** every test passes and `--fail-on-unmapped` blocks on a file
- **THEN** `outcome` is `failed`, `errors` says why, and the file is among the unclassified ones

#### Scenario: A threshold that tolerates a failure
- **WHEN** a P2 test fails and the score still reaches `--min-score`
- **THEN** `outcome` is `passed` and that test's status is `failed`
