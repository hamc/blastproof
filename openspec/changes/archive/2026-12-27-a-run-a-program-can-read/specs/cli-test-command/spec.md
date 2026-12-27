## MODIFIED Requirements

### Requirement: Composed flags
The `test` command SHALL accept `--url`, `--min-score`, `--junit [path]`, `--html [path]` and `--json [path]`, with the same meaning they carry on `run`. The JSON report SHALL carry the outcome of the whole command, the reason of a draft that failed included, and the tests that ran; it SHALL NOT carry the drafts.

#### Scenario: Gate applies to the pipeline
- **WHEN** `blastproof test --min-score 80` executes tests scoring 60
- **THEN** the command exits 1 and the output states the score and the threshold

#### Scenario: Reports written
- **WHEN** `blastproof test --junit junit.xml --html report.html` finishes
- **THEN** both files are written and their paths reported

#### Scenario: A config error
- **WHEN** `blastproof test --json` exits 2 because the config is invalid
- **THEN** the JSON report has the outcome `error` and the message

#### Scenario: The drafts fail after the tests pass
- **WHEN** the tests pass under `blastproof test --json` and a route's draft then fails
- **THEN** the report has the outcome `failed`, the exit code 1 and an error naming the route
