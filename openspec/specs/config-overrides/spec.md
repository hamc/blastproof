# config-overrides Specification

## Purpose

Let a run be configured from the environment, so a pipeline never has to edit — or commit — the project's configuration file to point at a different provider or environment.

## Requirements

### Requirement: Environment overrides for LLM settings
The system SHALL override `llm.provider`, `llm.model`, `llm.base_url` and `llm.api_key_env` from the environment variables `BLASTPROOF_LLM_PROVIDER`, `BLASTPROOF_LLM_MODEL`, `BLASTPROOF_LLM_BASE_URL` and `BLASTPROOF_LLM_API_KEY_ENV` respectively.

#### Scenario: Provider swapped for a run
- **WHEN** the config file sets `llm.provider: anthropic` and `BLASTPROOF_LLM_PROVIDER=openai` is set
- **THEN** the run resolves the OpenAI provider and the config file is not modified

#### Scenario: Only one field overridden
- **WHEN** only `BLASTPROOF_LLM_PROVIDER` is set
- **THEN** the remaining `llm` settings keep their configured or defaulted values

### Requirement: Environment override for the application URL
The system SHALL override `base_url` from `BLASTPROOF_BASE_URL`, which is distinct from `BLASTPROOF_LLM_BASE_URL` and never affects the provider endpoint.

#### Scenario: App URL overridden
- **WHEN** `BLASTPROOF_BASE_URL=https://preview.example.com` is set
- **THEN** navigation resolves against that URL and `llm.base_url` is untouched

#### Scenario: The two URLs stay separate
- **WHEN** both `BLASTPROOF_BASE_URL` and `BLASTPROOF_LLM_BASE_URL` are set
- **THEN** the first applies to the application under test and the second to the provider endpoint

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

### Requirement: Empty values are ignored
An override variable that is set but empty SHALL be treated as absent.

#### Scenario: Empty variable does not blank a setting
- **WHEN** `BLASTPROOF_LLM_MODEL=` is set and the config file names a model
- **THEN** the configured model is used

### Requirement: Overrides are validated
Override values SHALL be validated exactly as file values are, and an invalid override SHALL fail with an actionable error that names the environment variable responsible.

#### Scenario: Invalid provider rejected
- **WHEN** `BLASTPROOF_LLM_PROVIDER=gemini` is set
- **THEN** the CLI exits with a usage error naming `BLASTPROOF_LLM_PROVIDER` and the accepted providers

#### Scenario: Invalid URL rejected
- **WHEN** `BLASTPROOF_BASE_URL=not-a-url` is set
- **THEN** the CLI exits with a usage error naming `BLASTPROOF_BASE_URL`

#### Scenario: Valid file blamed correctly
- **WHEN** the config file is valid and an override is what makes validation fail
- **THEN** the error attributes the failure to the environment variable rather than to the config file alone

### Requirement: The API key is never read from a blastproof variable
`BLASTPROOF_LLM_API_KEY_ENV` SHALL name the variable that holds the API key; the system SHALL NOT read the key itself from any `BLASTPROOF_*` variable.

#### Scenario: Key indirection preserved
- **WHEN** `BLASTPROOF_LLM_API_KEY_ENV=MY_PROVIDER_KEY` is set and `MY_PROVIDER_KEY` holds the key
- **THEN** the provider is created with that key, and a missing `MY_PROVIDER_KEY` fails with an error naming `MY_PROVIDER_KEY`

### Requirement: Environment override for the model call timeout
The system SHALL override `llm.timeout_s` from `BLASTPROOF_LLM_TIMEOUT_S`, validated as a positive number of seconds.

#### Scenario: Timeout raised for one run
- **WHEN** `BLASTPROOF_LLM_TIMEOUT_S=900` is set
- **THEN** every model call of the run is allowed 900 seconds, and the config file is not modified

#### Scenario: Invalid timeout
- **WHEN** `BLASTPROOF_LLM_TIMEOUT_S=0` is set
- **THEN** the CLI exits with code 2 naming the variable

### Requirement: Environment overrides for the first judge
The system SHALL override `first_judge.model` from `BLASTPROOF_FIRST_JUDGE_MODEL` and `first_judge.threshold` from `BLASTPROOF_FIRST_JUDGE_THRESHOLD`, validated as file values are. Setting the model from the environment SHALL turn the first judge on for that run with the section's defaults, even when the config file has no `first_judge` section. The key SHALL NOT be read from a `BLASTPROOF_*` variable: it is read from the variable `first_judge.api_key_env` names.

#### Scenario: Turned on for one run
- **WHEN** the config file has no `first_judge` section and `BLASTPROOF_FIRST_JUDGE_MODEL=liquid/d1-ultra` is set
- **THEN** the run asks `liquid/d1-ultra` first, with a threshold of 0.7 and its key from `OPENROUTER_API_KEY`, and the config file is not modified

#### Scenario: Invalid threshold
- **WHEN** `BLASTPROOF_FIRST_JUDGE_THRESHOLD=0` is set
- **THEN** the CLI exits with a configuration error naming `BLASTPROOF_FIRST_JUDGE_THRESHOLD`

### Requirement: Environment override for the device
The system SHALL override `browser.device` from `BLASTPROOF_BROWSER_DEVICE`, validated as the file value is. A test file's own `device` SHALL still win over it.

#### Scenario: One suite on a phone, for one run
- **WHEN** the config file names no device and `BLASTPROOF_BROWSER_DEVICE="Pixel 7"` is set
- **THEN** every test without its own `device` runs as the Pixel 7, and the config file is not modified

#### Scenario: Unknown device from the environment
- **WHEN** `BLASTPROOF_BROWSER_DEVICE=phone` is set
- **THEN** the CLI exits with a configuration error naming `BLASTPROOF_BROWSER_DEVICE`

### Requirement: Environment override for replay
The system SHALL read `replay` (a boolean, default `false`) from `.blastproof/config.yaml` and SHALL override it from `BLASTPROOF_REPLAY`, validated as the file value is.

#### Scenario: Turned on for one run
- **WHEN** the config file has no `replay` key and `BLASTPROOF_REPLAY=true` is set
- **THEN** the run replays saved steps and saves the passing ones, and the config file is not modified

#### Scenario: Invalid value
- **WHEN** `BLASTPROOF_REPLAY=sometimes` is set
- **THEN** the CLI exits with a configuration error naming `BLASTPROOF_REPLAY`

### Requirement: Environment override for model request headers
The system SHALL replace `llm.headers` with the JSON object in `BLASTPROOF_LLM_HEADERS` when it is set. A value that is not a JSON object of text values SHALL fail with a message naming `BLASTPROOF_LLM_HEADERS`.

#### Scenario: Headers for one run
- **WHEN** `BLASTPROOF_LLM_HEADERS={"x-opencode-session":"run-1"}` is set and the config file sets other headers
- **THEN** model requests carry only `x-opencode-session: run-1`, and the config file is not modified

#### Scenario: Not JSON
- **WHEN** `BLASTPROOF_LLM_HEADERS` is not a JSON object of text values
- **THEN** loading the configuration fails with a message naming `BLASTPROOF_LLM_HEADERS`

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
