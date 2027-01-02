## ADDED Requirements

### Requirement: The worst case counts every repeated run
Under `--repeat <n>`, the reported worst case SHALL count each selected test n times and the sessions once. The run's budget SHALL cover all the runs together.

#### Scenario: A repeated dry run
- **WHEN** `run --dry-run --repeat 5` is invoked on a selection that needs no session
- **THEN** the worst case is five times that of the same dry run without `--repeat`
