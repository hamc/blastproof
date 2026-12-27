## ADDED Requirements

### Requirement: Named roles
The `auth` section SHALL accept an optional `roles` map from a name to a recipe, each held to exactly one strategy, with its own `verify` and `cache`. The recipe at the top of the section is the default session and MAY be absent when at least one role is defined. A test SHALL run with the session its `auth` field names, and SHALL NOT be given another's.

#### Scenario: Roles without a default session
- **WHEN** `auth` defines only `roles` and a selected test names none
- **THEN** that test runs in an empty context, and the run says how many tests run signed out

#### Scenario: A default session missing its strategy
- **WHEN** `auth` defines `roles` and a `verify` or `cache` of its own, with no strategy
- **THEN** the CLI exits with code 2, asking for one auth strategy

#### Scenario: A verify nothing judges
- **WHEN** a recipe with `storage_state`, `headers` or `cookies` has a `verify`
- **THEN** a warning names the recipe and says it is not checked

### Requirement: One sign-in per role
A run SHALL sign in once for each session its selected tests need, before the first test, and SHALL NOT sign in as a role no selected test names. The credentials of every role SHALL be masked, whether or not the role is used, and an unset variable SHALL stop the run only when a needed session references it. The run SHALL show the role each test ran as.

#### Scenario: Two users in one run
- **WHEN** one selected test declares `auth: admin` and another does not mention `auth`
- **THEN** the run signs in twice, and each test starts from its own session

#### Scenario: A role nothing selected needs
- **WHEN** `roles` defines `support` and no selected test names it
- **THEN** `support` is not signed in as, and a variable only `support` references may be unset

#### Scenario: A role that cannot sign in
- **WHEN** a selected test declares `auth: admin` and the admin's login fails
- **THEN** the CLI exits with code 2, the error names `admin`, and no test runs

#### Scenario: Cached sessions are kept apart
- **WHEN** `auth.cache` is enabled for the default session and for `admin`
- **THEN** each is reused only for itself, and both are kept in the one git-ignored state file

## MODIFIED Requirements

### Requirement: Interchangeable strategies
The system SHALL support exactly one of three strategies per recipe, selected by which field is present: `steps` (a plain-English login journey), `storage_state` (a path to a previously captured Playwright storage state), or `headers` and/or `cookies` (static values). Configuring more than one in a recipe SHALL be rejected as a config error naming the conflicting fields.

#### Scenario: Login journey
- **WHEN** `auth.steps` describes filling a form and submitting it
- **THEN** the journey is executed once and the resulting session is captured

#### Scenario: Pre-captured state
- **WHEN** `auth.storage_state` points at a readable state file
- **THEN** that state is used and no login journey is executed

#### Scenario: Token-based auth
- **WHEN** `auth.headers` sets an `Authorization` value
- **THEN** contexts send that header and no browser login is performed

#### Scenario: Conflicting strategies rejected
- **WHEN** both `auth.steps` and `auth.storage_state` are configured
- **THEN** the CLI exits with code 2 and an error naming both fields

#### Scenario: Unreadable state file
- **WHEN** `auth.storage_state` names a file that cannot be read
- **THEN** the CLI exits with code 2 and an error naming the path

### Requirement: Authenticate once per run
Authentication SHALL be performed at most once per run for each session its tests need, the default one or a named role's, before the first test. Each session SHALL seed the contexts of the tests that ask for it, and the default one SHALL seed every planner page load.

It SHALL be performed only when the run can use it: when every test in the **selected** set declares `auth: false`, the system SHALL NOT authenticate, SHALL NOT establish a session, and SHALL NOT read the configured `storage_state`. This applies to every strategy, not only `auth.steps` — a session file that cannot be read SHALL NOT abort a run in which nothing would have read it.

The selected set is the one the run will execute, after filters and after `--impacted` selection. `plan` has no such set and SHALL authenticate whenever `auth` configures a default session, because any route it drafts for may require it.

#### Scenario: One login for many tests
- **WHEN** a run executes five authenticated tests
- **THEN** the login journey is executed once

#### Scenario: A selection that opted out logs in not at all
- **WHEN** every selected test declares `auth: false`
- **THEN** no login is performed and no session is established

#### Scenario: One authenticated test is enough
- **WHEN** a selection contains one test that wants the session and several that declare `auth: false`
- **THEN** the login journey is executed once, as it would be for a fully authenticated selection

#### Scenario: An unread storage state cannot fail the run
- **WHEN** `auth.storage_state` names a file that cannot be read and every selected test declares `auth: false`
- **THEN** the run proceeds and exits on its own result, rather than exiting 2 over a file nothing would have opened

#### Scenario: A needed storage state still fails the run
- **WHEN** `auth.storage_state` names a file that cannot be read and a selected test wants the session
- **THEN** the CLI exits with code 2 and an error naming the path, as before

#### Scenario: Verification follows the login
- **WHEN** `auth.verify` is configured and no login was performed
- **THEN** nothing is verified, because there is no session to verify

#### Scenario: Planner reaches authenticated pages
- **WHEN** a draft is generated for a route that requires a session
- **THEN** the page is loaded with the authenticated session rather than snapshotting the login wall

### Requirement: Verification
When a recipe signs in with `steps` and has a `verify`, the system SHALL check that expectation against the page after the login journey and SHALL treat a negative result as an authentication failure.

#### Scenario: Verification passes
- **WHEN** `auth.verify` expects a signed-in indicator and it is present
- **THEN** the run proceeds to the tests

#### Scenario: Verification fails
- **WHEN** the credentials are wrong and `auth.verify` is not satisfied
- **THEN** the run stops before executing any test, with an error stating that authentication failed and why
