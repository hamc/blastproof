## ADDED Requirements

### Requirement: Repeated runs in the HTML report
Under `--repeat <n>` with n above 1, the report SHALL show, before the runs one by one, a table with each test's label and how many of its runs passed, and SHALL name the run on each of them.

#### Scenario: The totals come first
- **WHEN** a test passes three of four runs
- **THEN** the report shows `MIXED` and "3 of 4 passed" for it above the table of runs
