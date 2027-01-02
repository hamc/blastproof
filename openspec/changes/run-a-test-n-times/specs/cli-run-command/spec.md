## ADDED Requirements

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
