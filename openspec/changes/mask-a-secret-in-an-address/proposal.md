## Why

A secret in the address of a page or a link reached the model provider, and could reach a report, unless the address encoded every character exactly as `encodeURIComponent` does (#248). Addresses seldom do. `p@ss"w` in a query is written `p@ss%22w`, and a form sends `a b` as `a+b`.

## What Changes

- The mask takes each character of a value as it is or as an address encodes it.

## Capabilities

### Modified Capabilities

- `agent-containment`: a secret is masked however an address encodes it.
- `agentic-execution`: what the mask's comparison accepts.

## Impact

- `src/runner/env.ts`, `docs/trust-boundaries.md`, `docs/auth.md`, `AGENTS.md`, `CHANGELOG.md`.
- No new dependency. A value of letters and digits alone is matched as before.
