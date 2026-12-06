# Tasks: send-the-headers-a-gateway-requires

## 1. Configuration

- [x] 1.1 `llm.headers` in `src/config.ts`: a map of text; the reserved names refused case-insensitively, naming the header (design D2)
- [x] 1.2 `BLASTPROOF_LLM_HEADERS`: parsed as a JSON object before validation, replacing the map; invalid JSON or a non-object fails naming the variable (design D4)

## 2. The model

- [x] 2.1 `createModel` substitutes `{{env.VAR}}` and passes `headers` to `createOpenAI` and `createAnthropic` (design D1, D3)
- [x] 2.2 A missing variable stops `run` and `plan` before the browser, naming the header and the variable (design D3)
- [x] 2.3 Tests: a stub `fetch` sees the headers on all three providers; the key's header is not replaced; a header value appears in no console output and no report — plus the reserved `User-Agent`: the SDK's call headers replace it (design D2)

## 3. Verify and document

- [x] 3.1 Live: the dogfood suite through OpenCode Go with `BLASTPROOF_LLM_HEADERS`, no proxy — 11/11 on `gpt-6-luna` (121 calls, 218k tokens), the SDK's own `User-Agent`; the same run without the header was refused, no test run
- [x] 3.2 `docs/configuration.md` beside `extra_body`; the skill's references if they list `llm.*`; `CHANGELOG.md`  (the skill lists no `llm.*` field)
- [x] 3.3 `npm run build`, `npm run typecheck`, `npm test` pass
- [x] 3.4 Review: a value with a line break or NUL refused before the browser (the client's error quoted it); an empty variable is missing; two spellings of a name refused; the credential remedy per provider; `plan` tested on a missing variable
- [ ] 3.5 Archive in the same pull request, as its own commit
