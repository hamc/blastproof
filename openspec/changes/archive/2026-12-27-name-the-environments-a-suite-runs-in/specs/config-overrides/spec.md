## ADDED Requirements

### Requirement: Named environments
The configuration SHALL accept an optional `environments` map from a name to `base_url` (required), `allowed_origins` and `auth`. A run SHALL select at most one, by the `--environment` flag or else by `BLASTPROOF_ENVIRONMENT`. Each setting the selected environment gives SHALL replace the top-level setting whole, and each it leaves out SHALL keep the top-level value. Every environment SHALL be validated on load, selected or not. A name the file does not define SHALL be a usage error that lists the names it defines.

#### Scenario: An environment selected
- **WHEN** the file defines `staging` with its own `base_url` and `auth`, and the run is given `--environment staging`
- **THEN** the run uses that URL and that `auth`, with nothing of the top-level `auth`, and every other setting from the top level

#### Scenario: No environment named
- **WHEN** neither the flag nor the variable is given
- **THEN** configuration resolves as if `environments` were absent

#### Scenario: An unknown name
- **WHEN** the run is given `--environment prod` and the file defines `staging` and `preview`
- **THEN** the command exits with code 2, naming `prod`, `staging` and `preview`, and no browser is launched

## MODIFIED Requirements

### Requirement: Precedence
Configuration SHALL resolve in the order CLI flag, then environment variable, then config file. A selected named environment is part of the config file.

#### Scenario: Flag beats environment
- **WHEN** `BLASTPROOF_BASE_URL=https://from-env.example.com` is set and the run is given `--url https://from-flag.example.com`
- **THEN** the run uses the flag value

#### Scenario: Environment beats the file
- **WHEN** the config file sets a `base_url` and `BLASTPROOF_BASE_URL` is set to a different URL
- **THEN** the run uses the environment value

#### Scenario: A variable beats a named environment
- **WHEN** `BLASTPROOF_BASE_URL` is set and the run is given `--environment staging`
- **THEN** the run uses the variable's URL with staging's `auth` and `allowed_origins`

#### Scenario: No variables set
- **WHEN** no `BLASTPROOF_*` override variable is set
- **THEN** configuration resolves exactly from the config file
