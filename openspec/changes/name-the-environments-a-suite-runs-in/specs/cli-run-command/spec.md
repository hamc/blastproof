## ADDED Requirements

### Requirement: Environment selection
The `run` command SHALL support `--environment <name>`, running in that named environment of the configuration, and SHALL print the name beside the base URL in the run's first line and in a dry run.

#### Scenario: Run against staging
- **WHEN** the user runs `blastproof run --environment staging`
- **THEN** the output names `staging` and its URL, and navigation resolves against that URL
