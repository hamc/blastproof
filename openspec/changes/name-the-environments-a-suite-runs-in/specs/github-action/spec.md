## ADDED Requirements

### Requirement: Environment input
The action SHALL accept an `environment` input and pass it to the CLI as `BLASTPROOF_ENVIRONMENT`, so that a pinned older CLI is not given a flag it does not know.

#### Scenario: Staging in a workflow
- **WHEN** a workflow sets `environment: staging`
- **THEN** the run uses the `staging` environment of the committed config
