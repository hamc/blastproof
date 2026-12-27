## Why

`config.yaml` holds one `base_url`, so a checkout describes one place to run (#11). Real suites run in several: a local server, a preview on the pull request, staging before a release. They differ in URL, in the identity provider they may reach, and in how a test signs in. Today that means editing the file between runs, or stacking `BLASTPROOF_*` variables that say nothing about which combination is a real environment. `auth` has no override at all, so staging's login cannot be expressed without editing the file.

## What Changes

- A new optional `environments:` map in the config, from a name to `base_url` (required), `allowed_origins` and `auth`. What an environment sets replaces the top-level setting whole; what it leaves out keeps the top-level value.
- `--environment <name>` on `run`, `plan` and `test`, `BLASTPROOF_ENVIRONMENT`, and an `environment` input on the Action. The flag wins over the variable.
- A name the file does not define is a usage error that lists the names it does.
- The first line of `run` and `plan`, and their dry runs, print the environment beside the URL.
- A session cached by `auth.cache` is reused only in the environment it was captured in.
- With no environment named, nothing changes.

## Non-goals

- **Values per environment** (a promo code, a card number). `{{env.VAR}}` already carries them, and masks them; a second channel would need its own masking rules.
- **Any other setting per environment.** `routes`, `ignore` and `replay` describe the code and the runner, not the place. A key that does not belong there is warned about, as elsewhere.
- **One run over several environments.** Two runs do that, each with its own score.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `config-overrides`: named environments, and where they sit in the precedence.
- `authentication`: a cached session belongs to its environment.
- `cli-run-command`, `cli-plan-command`, `cli-test-command`: the flag.
- `github-action`: the input.

## Impact

`src/config.ts`, `src/auth.ts`, `src/cli.ts`, the three commands, `src/commands/init.ts` (a commented example), `action.yml`, `docs/configuration.md`, `docs/running.md`, the skill's CLI reference and the CHANGELOG. No model call, no prompt and no verdict changes, so the reliability benchmark is not affected.
