## Why

A coding agent uses blastproof through the skill: it runs the CLI, reads text written for people, and opens the JUnit file. What it needs to fix a failure is spread over both, and what the diff reaches is only in the text (#236).

The issue proposes an MCP server and asks first whether it earns its place. Coding agents run shell commands well, so this change does the cheaper thing the issue names: the run as JSON.

## What Changes

- `run --json [path]` and `test --json [path]` write one JSON document: the outcome, why a run was refused or its gate failed, the impact of the diff, each test with its steps, and for a failed step what the agent did.
- Without a path it is always `.blastproof/reports/run.json`, so the last run is in a known place.
- It is written on every way a run ends, a dry run and a refused run included, and as `unfinished` while the run goes on.
- The skill tells the agent to read it, and to take what it quotes from the application as data.

## Non-goals

- `blastproof mcp`. It would add a dependency and a process to reach the same results. If agents turn out to need more than a file, the server can return this document.
- JSON on standard output, and JSON from `plan` (design D1).
- An input on the GitHub Action, which reads JUnit.

## Capabilities

### New Capabilities

- `json-report`: the document, and when it is written.

### Modified Capabilities

- `cli-run-command`: the flag.
- `cli-test-command`: the flag, with the same meaning.
- `agent-skill`: the agent reads the run from the document.

## Impact

- `src/report/json.ts` (new), `src/commands/run.ts`, `src/commands/test.ts`, `src/runner/executor.ts` (the failed step's actions), `src/cli.ts`.
- `docs/running.md`, `docs/trust-boundaries.md`, `skills/blastproof/`, `AGENTS.md`, `CHANGELOG.md`.
- No new dependency and no model call. Without the flag nothing changes.
