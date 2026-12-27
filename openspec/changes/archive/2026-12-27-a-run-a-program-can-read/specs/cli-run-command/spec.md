## ADDED Requirements

### Requirement: JSON flag
The `run` command SHALL support `--json [path]`, writing the JSON report to `path` when given, or to `.blastproof/reports/run.json` when the flag is used without a value. It SHALL be written under `--dry-run` too, and its path SHALL be reported on the console.

#### Scenario: The default path
- **WHEN** the user runs `blastproof run --json` twice
- **THEN** `.blastproof/reports/run.json` holds the second run

#### Scenario: A dry run
- **WHEN** the user runs `blastproof run --impacted --dry-run --json` with no API key
- **THEN** the report has the impact of the diff and the selected tests
