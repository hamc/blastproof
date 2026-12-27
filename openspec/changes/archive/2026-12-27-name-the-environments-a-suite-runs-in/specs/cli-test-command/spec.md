## ADDED Requirements

### Requirement: Environment selection
The `test` command SHALL support `--environment <name>`, with the meaning it carries on `run`, for both of its phases.

#### Scenario: Both phases in one environment
- **WHEN** the user runs `blastproof test --environment staging`
- **THEN** the tests run and the drafts are read from staging's `base_url`
