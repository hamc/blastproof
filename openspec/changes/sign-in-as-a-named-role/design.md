## Decisions

### D1. Roles live under `auth`, beside the default session

`auth:` as it is written today keeps its meaning. `auth.roles.<name>` is a recipe with the same fields and the same rule of one strategy. Because the whole block is one section, a named environment's `auth` replaces the roles with it, so staging's admin is never the local one.

With only `roles`, a test that names none runs signed out: there is no default session, which is what a config with no `auth` already means. Guessing one of the roles would be choosing who the user is. It is also what a mistyped `steps:` leaves behind, and "a member never sees the button" passes for somebody signed out, so a `verify` or a `cache` at the top with no strategy is still refused, and the run says how many selected tests run signed out.

### D2. A test names its role, and a wrong name fails at load

`auth: admin` in the test, since who the user is belongs to what the test says. An unknown name makes the test file invalid, which is reported as a failed test without opening a page. Falling back to the default session would be the worst outcome: "a member never sees the button", run as nobody, passes. Like any broken test file, it is reported even when a filter would have left it out.

`auth: "false"`, quoted, or `auth: no`, which YAML 1.2 reads as text, are names no config defines, so they fail and say so.

### D3. One sign-in per role, all before the first test

The roles of the selected tests, each once, in the order the tests name them. Signing in lazily would fail a run halfway for a wrong password, after spending on tests whose score is then discarded; #102's rule, that a login nothing selected needs is not performed, holds per role.

The run's mask registers every role's credentials, selected or not. An admin's page can show a member's email, and the mask is a property of the run. A variable that is not set stops the run only when its role is needed. For the others there is no value to leak, and whoever has no admin password can still run the member's tests.

### D4. The cache stays one file

A role's cached session is kept under `roles` in `.blastproof/.auth-state.json`, beside the default session. One file per role would create names that an existing project's `.gitignore` does not cover, and each would hold a live credential (name-the-environments-a-suite-runs-in, D3). A change of environment drops all of them. Roles sign in one after the other, so writing is read, change, write.

### D5. The ceiling counts `auth.verify`

The dry run's number is a maximum, and it never counted the verification: up to `max_retries_per_step` judgments on the page the login ended on, and as many in a new context. With several logins the gap grows, so it is closed here.

## Risks

- A role whose login succeeds as the wrong user passes tests about what a user must not see. The documentation asks for a `verify` that only that role satisfies. It is judged only after a login journey: the other strategies open no page to judge it on, and never did. A `verify` written beside one now gets a warning, in place of silence. Judging it there would add a login page to strategies that have none, and is left for its own change.
- A saved replay is not kept per role. If a test changes role, its saved actions are looked up on the new page, and those not found go to the model, as after any change of the page. A check is always judged again.

## Verification

The demo app gains an admin account, which sees a refund button on `/orders`, and two tests: the admin is offered it, a shopper is not. The mutant `refund-for-everyone` shows it to everyone. Results, through an OpenAI-compatible gateway:

| | Luna | Haiku 5.5 |
| --- | --- | --- |
| the suite, 16 tests, 3 samples | false FAIL 0/48 | false FAIL 0/48 |
| `refund-for-everyone`, 3 samples | caught 3/3 | caught 3/3 |

No run was incomplete.
