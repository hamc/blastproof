## Why

`llm.base_url` reaches any gateway in front of a model, but blastproof sends only the AI SDK's own headers. A gateway that requires one of its own refuses every call, and the run stops before the first test (#222). Measured against OpenCode Go:

```
11 test(s) not run (run stopped: model provider refused the request (HTTP 400): Request is missing x-opencode-session and cannot be routed efficiently.
```

The case is general. Corporate API gateways ask for an `X-API-Key` or a tenant header. Portkey asks for `x-portkey-api-key` and `x-portkey-provider`, Helicone for `Helicone-Auth`, Cloudflare's AI Gateway for `cf-aig-authorization`, and a LiteLLM proxy for whatever its operator configured. OpenRouter takes optional attribution headers. In several of these the header is a credential.

Through a local proxy that added the two headers OpenCode Go asks for, the dogfood suite passed 11/11 on `gpt-6-luna` and on `claude-haiku-5-5`. So the header was the only thing missing. A proxy is not something to ask users for.

`llm.extra_body` (`route-a-gateway-from-the-config`) already covers the body side of the same need. It cannot reach headers.

## What Changes

- **`llm.headers`**, a map of header name to value, sent with every model request, for all three providers.
- **A value may hold `{{env.VAR}}` placeholders**, substituted when the model is created, as `auth.headers` does. A variable that is not set stops the run before the browser launches, naming the header and the variable. A header value is never printed, logged or written into a report.
- **Some names cannot be set:** `Authorization`, `x-api-key`, `anthropic-version`, `Content-Type`, `Content-Length`, `Host` and `User-Agent`, in any case. They are refused when the configuration loads. The AI SDK lets a custom header replace the API key's header, so without this a config could quietly send a different credential than `api_key_env` names. `User-Agent` is refused because the SDK sets its own on every call, so a configured one would never be sent.
- **`BLASTPROOF_LLM_HEADERS`**, a JSON object, replaces `llm.headers` for a run, like the other `BLASTPROOF_LLM_*` overrides.

## Non-goals

- **A value blastproof generates per run**, such as `{{run.id}}` for a session or trace header. A fixed value satisfies every gateway measured, OpenCode Go included, since it asks only for a value that is stable within a conversation. This is a possible follow-up.
- **A `User-Agent` naming blastproof.** The AI SDK sets this header on every call, replacing any given to the provider. Sending one would mean passing headers per call. No measured gateway requires it.
- **The first judge.** `first_judge:` has its own fixed endpoint and inherits nothing from `llm:`, by design (`a-decision-model-judges-first`).
- **Headers to the application under test.** Those are `auth.headers`, a different boundary.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `llm-providers`: request headers from the configuration.
- `config-overrides`: `BLASTPROOF_LLM_HEADERS`.

## Impact

- `src/config.ts`: `llm.headers` in the schema, the reserved names refused, and the override parsed from JSON.
- `src/llm/provider.ts`: `createModel` substitutes placeholders and passes `headers` to `createOpenAI` and `createAnthropic`. Every model call goes through it: the executor, the judge, the planner and the login journey.
- `src/commands/run.ts`, `src/commands/plan.ts`: a missing variable is reported like a missing API key.
- `tests/`: the schema, the override, the substitution, the reserved names, and a request seen by a stub `fetch`.
- `docs/configuration.md`, `skills/blastproof/references/` if it lists `llm.*` fields, `CHANGELOG.md`.
- No new dependency.
