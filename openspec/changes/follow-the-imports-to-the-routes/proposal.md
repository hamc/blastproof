# Follow the imports to the routes

## Why

`routes:` maps a file glob to pages, and somebody has to write every line of it. A shared module is where that fails. `src/lib/money.ts` is imported by the cart, the checkout and the orders page. A map that says nothing about it selects no test, and a map that names one page selects one and hides the other two (#1). The repository already holds the answer: the files that import it.

## What Changes

- A changed file no glob matches also selects the tests of the pages that import it, directly or through other files. The impact report shows the path.
- `--fail-on-unmapped` is exactly as strict as before. Such a file is still unclassified, and the message now names the routes it is imported from, which is most of the line to write.
- A changed file whose own mapping leaves out a route it is imported from is named in the impact report. The mapping still decides what is selected.
- `run`, `plan` and the report of uncommitted work use the same imports.
- A changed file with a non-ASCII name matches its glob. Git quoted it, so none ever did, and the gate blocked on it whatever the config said.
- No new configuration, no new dependency, no model call.

## Impact

- Specs: `impact-mapping`, `diff-analysis`, `cli-run-command`.
- Code: `src/imports.ts` (new), `src/impact.ts`, `src/diff.ts`, `src/commands/run.ts`, `src/commands/plan.ts`, `src/report/uncommitted.ts`, `src/report/junit.ts`.
- **Behaviour change**: `--impacted` can select more tests than before, never fewer.
