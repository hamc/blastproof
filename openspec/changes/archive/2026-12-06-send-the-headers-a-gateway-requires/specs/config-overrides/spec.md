## ADDED Requirements

### Requirement: Environment override for model request headers
The system SHALL replace `llm.headers` with the JSON object in `BLASTPROOF_LLM_HEADERS` when it is set. A value that is not a JSON object of text values SHALL fail with a message naming `BLASTPROOF_LLM_HEADERS`.

#### Scenario: Headers for one run
- **WHEN** `BLASTPROOF_LLM_HEADERS={"x-opencode-session":"run-1"}` is set and the config file sets other headers
- **THEN** model requests carry only `x-opencode-session: run-1`, and the config file is not modified

#### Scenario: Not JSON
- **WHEN** `BLASTPROOF_LLM_HEADERS` is not a JSON object of text values
- **THEN** loading the configuration fails with a message naming `BLASTPROOF_LLM_HEADERS`
