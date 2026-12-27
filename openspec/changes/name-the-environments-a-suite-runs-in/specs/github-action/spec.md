## ADDED Requirements

### Requirement: Environment input
The action SHALL accept an `environment` input and pass it to every command as `--environment`, so that a CLI pinned to a version without named environments refuses to run rather than testing the top-level application. When the input is absent, a `BLASTPROOF_ENVIRONMENT` set on the job SHALL still apply.

#### Scenario: Staging in a workflow
- **WHEN** a workflow sets `environment: staging`
- **THEN** the run uses the `staging` environment of the committed config

#### Scenario: A pinned older CLI
- **WHEN** a workflow sets `environment: staging` and `version` names a CLI without named environments
- **THEN** the run fails with a usage error, and no application is tested
