## Why

Secrets never reach a prompt, and one with a quote, a backslash or an apostrophe in it did (#245). The accessibility snapshot prints a page's text escaped, and the mask looked for the value as it is. The value went to the model provider, and from a model's answer to the reports.

Replay met this and masked what it saves (`replay-the-actions-of-a-passing-step`). The mask itself was not changed, so every other reader of a snapshot kept it.

## What Changes

- The mask also finds a value in the forms the snapshot prints it in.

## Capabilities

### Modified Capabilities

- `agent-containment`: a secret is masked however the snapshot escaped it.
- `agentic-execution`: which forms the mask knows.

## Impact

- `src/runner/env.ts`, `docs/trust-boundaries.md`, `AGENTS.md`, `CHANGELOG.md`.
- No new dependency and no change for a value without those characters.
