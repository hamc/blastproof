## ADDED Requirements

### Requirement: Repeated runs in the JUnit report
Under `--repeat <n>` with n above 1, each run SHALL be a testcase whose name ends with its number, and the suite SHALL carry the properties `repeat` and `mixed_tests`, the number of tests that passed in some runs and failed in others.

#### Scenario: Cases told apart
- **WHEN** a test runs four times
- **THEN** the report has four testcases for it, from "(run 1 of 4)" to "(run 4 of 4)"
