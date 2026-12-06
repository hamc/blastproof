## ADDED Requirements

### Requirement: Request headers for a model gateway
`llm.headers`, a map of header name to text, SHALL be sent with every model request, for the providers `anthropic`, `openai` and `ollama`. A value MAY contain `{{env.VAR}}` placeholders, which SHALL be replaced with the variable's value when the model is created. A placeholder whose variable is not set SHALL stop the run before the browser launches, with a message naming the header and the variable.

The names `Authorization`, `x-api-key`, `anthropic-version`, `Content-Type`, `Content-Length`, `Host` and `User-Agent`, in any letter case, SHALL be rejected when the configuration loads, with a message naming the header. So SHALL one name set in two letter cases.

A value that contains a line break, a NUL or a character outside Latin-1 once substituted SHALL stop the run before the browser launches, with a message naming the header and not the value. A placeholder whose variable is set to nothing SHALL be treated as not set.

A header value SHALL NOT be printed to the console or written into a report.

#### Scenario: A gateway's routing header
- **WHEN** `llm.headers` is `{ x-opencode-session: run-1 }` with provider `openai`
- **THEN** every model request carries `x-opencode-session: run-1`

#### Scenario: A credential from the environment
- **WHEN** `llm.headers` is `{ Helicone-Auth: "Bearer {{env.HELICONE_KEY}}" }` and `HELICONE_KEY` is set
- **THEN** every model request carries the header with the variable's value, and the value appears in no console output and no report

#### Scenario: A variable that is not set
- **WHEN** `llm.headers` names `{{env.GATEWAY_TOKEN}}` and `GATEWAY_TOKEN` is not set
- **THEN** the run stops before the browser launches, naming the header and `GATEWAY_TOKEN`

#### Scenario: A value with a line break
- **WHEN** a header's value, once substituted, ends in a newline
- **THEN** the run stops before the browser launches, naming the header, and the value appears in no console output

#### Scenario: The API key cannot be replaced
- **WHEN** `llm.headers` sets `authorization`
- **THEN** loading the configuration fails with a message naming the header

#### Scenario: Behind a gateway, for Anthropic
- **WHEN** `llm.headers` is set with provider `anthropic`
- **THEN** every model request carries those headers

#### Scenario: Unset
- **WHEN** `llm.headers` is not set
- **THEN** requests are sent as before
