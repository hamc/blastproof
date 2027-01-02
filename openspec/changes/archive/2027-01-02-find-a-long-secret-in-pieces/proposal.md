## Why

The mask builds one regular expression for the whole of each registered value. For a long one it does not compile, and the engine's error prints the pattern, which is the value (#251). Measured, this starts at about 6 KB of punctuation, such as a JSON credential, and at 32 KB of letters and digits.

## What Changes

- A long value is looked for in pieces, one after another, so its length alone no longer matters.
- If a value still cannot be looked for, the error names its variable and never the value.

## Capabilities

### Modified Capabilities

- `agent-containment`: the mask has no length above which it fails, and its errors print no value.

## Impact

- `src/runner/env.ts`, `AGENTS.md`, `CHANGELOG.md`. No new dependency. A value of up to 500 characters is looked for as before.
