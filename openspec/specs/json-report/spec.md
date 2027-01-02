# json-report Specification

## Purpose
The run as one JSON document, for a coding agent or a script to read instead of the terminal text: what is in it, and when it is written.

## Requirements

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

### Requirement: What the agent did in a failed step
The entry of a failed step SHALL list the agent's actions in order, each with its result and, for an assertion, what it claimed. Other steps SHALL NOT carry them.

#### Scenario: A click before a failed check
- **WHEN** a step clicks a button and its assertion then fails until the step fails
- **THEN** the step's actions are the click and each assertion, with their results

### Requirement: The report is never another run's
The report SHALL be written with the outcome `unfinished` before the run does anything else, and again when the run ends, whatever ends it. When it cannot be written, the command SHALL exit 2 before any browser or model call.

#### Scenario: A refused run
- **WHEN** a run exits 2 because its config is invalid, and the file held an earlier run
- **THEN** the file holds this run's `error` outcome and its message

#### Scenario: A killed run
- **WHEN** the process is killed during a test
- **THEN** the file's outcome is `unfinished`

#### Scenario: A path inside the repository
- **WHEN** the report's path is not ignored by git and the run uses `--impacted --fail-on-unmapped`
- **THEN** the report itself is not reported as an uncommitted file

### Requirement: Secrets in the JSON report
Everything in the report SHALL be masked as in the other reports. When the run held a `{{env.*}}` value, an entry with a screenshot SHALL say that the image may show secrets.

#### Scenario: A secret typed in the failed step
- **WHEN** the failed step typed `{{env.PASSWORD}}`
- **THEN** no part of the report holds its value, and the entry says the screenshot may show secrets

### Requirement: Repeated runs in the JSON report
Under `--repeat <n>` with n above 1, the document SHALL carry `repeat` and, for each test, `repeated` with how many runs passed, failed and were not run. `tests` SHALL have one entry for each run, with its number in `run`. Otherwise these fields SHALL be absent.

#### Scenario: One failed run of four
- **WHEN** a test fails the third of four runs
- **THEN** its `repeated` entry has 3 passed and 1 failed, and the failed entry in `tests` has `run` 3
