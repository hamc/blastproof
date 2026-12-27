## ADDED Requirements

### Requirement: Environment selection
The `plan` command SHALL support `--environment <name>`, with the meaning it carries on `run`.

#### Scenario: Plan against staging
- **WHEN** the user runs `blastproof plan --route /cart --environment staging`
- **THEN** the route is loaded from staging's `base_url`
