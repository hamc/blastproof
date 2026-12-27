## Decisions

### D1. An environment holds what differs between places, and replaces rather than merges

`base_url`, `allowed_origins` and `auth` are the settings that belong to a place. Merging `auth` would combine a login journey with another environment's headers, which the schema refuses as two strategies; merging `allowed_origins` would let staging reach an origin only the local setup was allowed. So each setting is replaced whole. `base_url` is required: an environment without one would run against the top-level application under another name.

All environments are validated on every load, not only the selected one, so a broken staging entry is found by the person who wrote it and not by the CI job that selects it.

### D2. An environment is part of the file, so every override wins over it

The precedence stays **flag > variable > file**. An environment is a choice of which part of the file applies, so `BLASTPROOF_BASE_URL` and `--url` still win over its `base_url`, even when the environment came from a flag. The case this serves is common: staging's login and origins against a preview whose URL is known only in the job. The alternative, a flag-selected environment beating `BLASTPROOF_BASE_URL`, would make the same variable win or lose depending on how the name was given. The first line of the run prints both the name and the URL, so the result is visible.

An empty variable is unset, as for every override. An empty flag is an unknown name.

An unknown name stops the run (exit 2). Falling back to the top level would run the suite, possibly one that writes data, against the wrong application, and report a green.

### D3. A cached session records its environment

`auth.cache` keeps one file, `.blastproof/.auth-state.json`. Reused across environments it would seed staging's cookies into a local run: signed out at best, and a live credential sent where it does not belong at worst. The file now carries the environment's name and a different name is a miss, which signs in again and overwrites it. A file with no name belongs to a run with no environment, so existing caches keep working.

*Rejected: one file per environment.* `init` writes `.auth-state.json` into a project's `.blastproof/.gitignore`, and existing projects would not ignore a new name. A captured session is a live credential, and an upgrade must not make one committable. The cost is one login when alternating.

### D4. The Action passes a flag, not a variable

The Action and the CLI are pinned separately (`uses:` and `version:`). A CLI that predates environments ignores a variable it does not know, so `environment: staging` would run the top-level application and report a green: the fallback D2 forbids. Given a flag it does not know, it exits 2. `provider`, `model` and `url` go by variable, which every CLI in use reads.

The input reaches the script as `BLASTPROOF_ACTION_ENVIRONMENT`, not `BLASTPROOF_ENVIRONMENT`. A step's variable overrides the job's, so an unused input would blank a `BLASTPROOF_ENVIRONMENT` set on the job. It also keeps the value out of the script's text.

## Not changed

Saved replays are not kept per environment. A saved action names an element by role and name, and one that does not match falls back to the model, as after any change of the page.

## Risks

An environment with no `auth:` signs in with the top-level credentials at the environment's URL. That is what `--url` does today, and it is what a preview wants. The documentation says so. An environment cannot turn the top-level `auth` off; a project with one place that has no login gives `auth` to the others instead.
