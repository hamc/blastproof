# Say when a comment cuts a step

## Why

In YAML a space and `#` start a comment, in an unquoted value too. `- verify the page shows the button "Refund order #BP-1001"` is read as `verify the page shows the button "Refund order`, and nothing says so (#261). The cut step can fail a correct page, as it did once in five on `gpt-6-luna` in the 0.44.2 reliability run. Worse, it can pass a wrong one: the number is never checked. This project had it in its own suite and in `docs/auth.md`.

## What Changes

- `run` warns, before anything is spent, about a test's `summary`, `setup` or `steps` text that a comment cut short, showing the text that is left.
- `--fail-on-authoring` fails on it too.
- The config gets the same warning for `auth` `steps` and `verify`, by line and column and without quoting the file.
- Our own test and documentation are fixed, and the writing guide and the skill say to quote such a step.

## Impact

- Specs: `yaml-test-format`, `cli-run-command`, `preflight`
- Code: `src/yaml.ts`, `src/runner/testfile.ts`, `src/config.ts`, `src/commands/run.ts`
