## Why

`auth` describes one session, so a run has one user (#12). Many of the bugs worth catching before a merge only show between users: an admin action a member can see, a trial account that still checks out, a deactivated user who reaches the dashboard. Today that takes two configurations and two runs, and nothing ties the two results together.

## What Changes

- `auth.roles`: a map from a name to a recipe, each with one of the existing strategies and its own `verify` and `cache`. The recipe at the top of `auth` stays the default session, and may be absent when there are roles.
- A test's `auth:` accepts a role's name, beside `true` (the default session) and `false` (signed out).
- A run signs in once for each role its selected tests name, before the first test. A failed sign-in stops the run as today, naming the role.
- A test naming an undefined role fails when it loads.
- The run and the HTML report show the role a test ran as.
- The dry run's ceiling counts each needed login, and the calls `auth.verify` can make, which it did not count before.
- With no `roles`, a run signs in exactly as before.

## Non-goals

- **Two users in one test** (an invite sent by one and accepted by the other). That is two contexts in one executor, and a separate decision.
- **A role for `plan`.** It drafts with the default session, as today.
- **Inheriting fields between recipes.** Two similar logins are written out twice.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `authentication`: named roles; what one sign-in per run means with several; the cache.
- `yaml-test-format`: `auth` accepts a role's name.
- `run-budget`: the ceiling counts every login the selection needs, with its verification.

## Impact

`src/config.ts`, `src/auth.ts`, `src/runner/testfile.ts`, `src/commands/run.ts`, `src/commands/plan.ts`, `src/report/html.ts`, `src/commands/init.ts`, the demo app (an admin account and a refund button), two dogfood tests and a mutant, the docs, the skill and the CHANGELOG. No prompt and no judge change.
