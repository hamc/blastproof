## ADDED Requirements

### Requirement: Repeated runs in the JUnit report
Under `--repeat <n>` with n above 1, each run SHALL be a testcase whose name ends with its number, and the suite SHALL carry the properties `repeat` and `mixed_tests`, the number of tests that passed in some runs and failed in others.

#### Scenario: Cases told apart
- **WHEN** a test runs four times
- **THEN** the report has four testcases for it, from "(run 1 of 4)" to "(run 4 of 4)"

## MODIFIED Requirements

### Requirement: JUnit XML structure
The system SHALL emit a single `testsuite` element for the run, carrying `tests`, `failures`, `skipped` and total `time` attributes, containing one `testcase` per test, or per run of it under `--repeat`, with `classname` set to the repo-relative test file path, `name` set to the test summary, and `time` in seconds.

#### Scenario: Passing test emitted as a bare case
- **WHEN** a test passes
- **THEN** its `testcase` element has no `failure` or `skipped` child

#### Scenario: Suite counts match its cases
- **WHEN** a run produces two passing tests, one failure and one skipped test
- **THEN** the suite attributes report 3 tests, 1 failure and 1 skipped
