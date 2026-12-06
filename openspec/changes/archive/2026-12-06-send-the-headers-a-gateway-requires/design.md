## Context

`createModel` (`src/llm/provider.ts`) is where every model instance is built: the executor's brain, the judge (the same brain), the planner and the login journey all get theirs from it. It calls `createOpenAI` for `openai` and `ollama` and `createAnthropic` for `anthropic`. `llm.extra_body` is applied there, through a `fetch` that merges fields into the body.

In the installed SDK (`@ai-sdk/openai` and `@ai-sdk/anthropic` 4.0.20), both providers take a `headers` option. It is spread **after** the key's header: `{ Authorization: Bearer <key>, ...options.headers }` for OpenAI, and `{ "anthropic-version", "x-api-key": <key>, ...options.headers }` for Anthropic. Then `withUserAgentSuffix` appends `ai-sdk/<provider>/<version>` to any `User-Agent` given. But `generateText` and `generateObject` pass call headers with their own `User-Agent` (`ai/<version> ...`), and those win, so a `User-Agent` given to the provider never reaches the request. This was found by a test during implementation; the proposal had assumed it was appended to.

`auth.headers` already substitutes `{{env.VAR}}` in header values, for the application under test (`src/auth.ts`, `fromStatic`).

## Decisions

### D1: The SDK's `headers` option, for all three providers

Headers go in `createOpenAI({ headers })` and `createAnthropic({ headers })`, not through the `fetch` wrapper `extra_body` uses. The option exists in both SDKs, and the SDK keeps it on every request, retries included.

Unlike `extra_body`, there is no reason to refuse Anthropic. The Anthropic API rejects unknown body fields, but a gateway in front of it (a corporate proxy set with `llm.base_url`) may require headers, and an unknown header does not break the API.

### D2: Reserved names are refused when the configuration loads

Because the SDK spreads `headers` after the key, `llm.headers: { Authorization: ... }` would replace the key `api_key_env` names, and nothing would show it. The run would authenticate with a credential the config never calls a key.

Refused, case-insensitively, with a message naming the header:
- `Authorization` and `x-api-key`: the credential is `api_key_env`'s.
- `anthropic-version`: the SDK's request format depends on it.
- `Content-Type`, `Content-Length` and `Host`: they belong to the request.

- `User-Agent`: the SDK replaces it on every call, so a configured value would be silently dropped. Refusing it says so when the file loads.

Two spellings of one name (`X-A` and `x-a`) are refused too: the SDK lowercases names and the last would win unseen.

The remedy in the refusal depends on the provider. `ollama` sends no key at all, so a gateway in front of it that needs a token is reached with `provider: openai` and `llm.base_url`. `anthropic` sends the key as `x-api-key`.

This is the same rule as `extra_body`'s, where the fields blastproof sets always win (`route-a-gateway-from-the-config` D2). It is enforced here by refusing at load instead of by merge order, because the SDK's merge order runs the other way.

**Rejected: let `Authorization` through for gateways that want their own bearer token.** That gateway's token can be the API key. With `provider: openai`, the key is sent as `Authorization: Bearer <key>`, so `api_key_env` pointing at the gateway's token already sends it.

### D3: Placeholders are substituted in `createModel`, and the values stay out of everything printed

A value may contain `{{env.VAR}}`, substituted with `substituteEnv` when the model is created, as `auth.headers` does. The file can then be committed with the placeholder and the secret set in CI.

A variable that is not set, or set to nothing, throws `MissingHeaderEnvError`, which names the header and the variable. An empty variable counts as missing, as an empty override counts as unset: a credential sent as `Bearer ` would fail far from its cause. A value that holds a line break, a NUL or a character above U+00FF once substituted throws `InvalidHeaderValueError`, naming the header and its variables. Sent as it is, the HTTP client's `TypeError` quotes the whole value, and that error is not a provider refusal, so it became the step's reason and reached the console and the reports, which nothing masks. A trailing newline in a secrets file is enough to cause it (found in review). Both errors share `LlmHeaderError`, which `run` and `plan` catch beside `MissingApiKeyError`, before the browser launches.

The values are not registered in the run's secrets mask. That mask protects text a page shows, and a non-empty mask withholds every screenshot from the HTML report (#110). A header sent to the model provider never reaches the page or a prompt, so registering it would cost every run its screenshots for nothing. Instead, nothing prints a header value: the run's header line names the provider, model and endpoint only, and a test pins that no value appears in the console or the reports.

**Known limit:** a provider that echoes a request header in its error message would have it quoted, since a refusal is quoted as given (#125). No measured provider does this.

### D4: `BLASTPROOF_LLM_HEADERS` is a JSON object that replaces the map

Every other `llm.*` field can be set from the environment, which is how a pipeline configures a provider without committing it. `extra_body` cannot, but a header is more often per-environment (a CI gateway, a local one).

The value is a JSON object (`{"x-opencode-session":"run-1"}`), parsed before validation. Invalid JSON, or a value that is not an object of strings, fails with the variable's name, like any invalid override. It **replaces** `llm.headers` rather than merging into it: a merge would make it impossible to drop a header from the file for one run, and replacing is what every other override does.

## Rejected alternatives

- **A typed field per gateway** (`llm.opencode_session`, `llm.portkey_provider`). It would bind blastproof to each gateway's API, and every new gateway would need a release. This is the same reason `extra_body` is opaque.
- **A proxy, documented.** It works, as the measurement showed, but it is a second process to run and to secure for every user of such a gateway.
- **Generate a session id per run.** Not needed by any measured gateway (Non-goals).

## Risks

- **A gateway that needs a header to change within a run** (per request or per test) is not served by a fixed map. None is known.
- **The reserved list may be incomplete for some provider.** A name it misses can override what the SDK sets. It covers every header both SDKs set today.
