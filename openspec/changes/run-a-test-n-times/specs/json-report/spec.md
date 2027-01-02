## ADDED Requirements

### Requirement: Repeated runs in the JSON report
Under `--repeat <n>` with n above 1, the document SHALL carry `repeat` and, for each test, `repeated` with how many runs passed, failed and were not run. `tests` SHALL have one entry for each run, with its number in `run`. Otherwise these fields SHALL be absent.

#### Scenario: One failed run of four
- **WHEN** a test fails the third of four runs
- **THEN** its `repeated` entry has 3 passed and 1 failed, and the failed entry in `tests` has `run` 3
