# authentication Specification

## Purpose

Reach the part of a product that lives behind a login: sign in once per run through a strategy that fits the app, and reuse that session for every test and for the planner.

## Requirements

### Requirement: Optional authentication recipe
The system SHALL accept an optional `auth` section in `.blastproof/config.yaml`. When it is absent, every test and every planner page load SHALL run in an empty browser context, exactly as when the section did not exist.

#### Scenario: No recipe configured
- **WHEN** the config has no `auth` section
- **THEN** no authentication is attempted and contexts start empty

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

### Requirement: Test isolation is preserved
Each test SHALL still run in its own browser context; the shared session seeds that context and SHALL NOT allow state written by one test to reach another.

#### Scenario: No leakage between tests
- **WHEN** one test writes to local storage and a later test runs
- **THEN** the later test starts from the authenticated session without the first test's additions

### Requirement: Per-test opt-out
A test SHALL be able to run unauthenticated by declaring `auth: false`, receiving an empty context.

#### Scenario: A login test starts logged out
- **WHEN** an `auth` recipe is configured and a test declares `auth: false`
- **THEN** that test runs in an empty context and can exercise the login flow itself

### Requirement: Verification
When a recipe signs in with `steps` and has a `verify`, the system SHALL check that expectation against the page after the login journey and SHALL treat a negative result as an authentication failure.

#### Scenario: Verification passes
- **WHEN** `auth.verify` expects a signed-in indicator and it is present
- **THEN** the run proceeds to the tests

#### Scenario: Verification fails
- **WHEN** the credentials are wrong and `auth.verify` is not satisfied
- **THEN** the run stops before executing any test, with an error stating that authentication failed and why

### Requirement: Authentication failure aborts the run
A failed authentication SHALL abort with exit code 2 before any test executes, SHALL NOT be reported as failing tests, and SHALL NOT contribute to the score.

#### Scenario: Login journey cannot complete
- **WHEN** the login journey fails
- **THEN** the CLI exits 2 with an actionable message, no test runs, and no score is reported as if tests had failed

### Requirement: The captured session is a credential
A captured storage state SHALL be written under `.blastproof/`, SHALL be git-ignored by `init`, and SHALL never be printed, logged or embedded in a report. Values substituted from `{{env.*}}` inside `auth.steps` SHALL be masked in all output.

#### Scenario: State file is ignored by git
- **WHEN** `blastproof init` scaffolds a project
- **THEN** the captured state path is covered by `.gitignore`

#### Scenario: Credentials masked on failure
- **WHEN** a login journey using `{{env.TEST_PASSWORD}}` fails part-way
- **THEN** the substituted password appears nowhere in the output

### Requirement: Session caching is opt-in
The system SHALL re-authenticate on every run unless `auth.cache` is enabled, in which case a previously captured state SHALL be reused when present, its session storage included.

#### Scenario: Default re-authenticates
- **WHEN** `auth.cache` is not set and a state file from an earlier run exists
- **THEN** authentication is performed again and the state is replaced

#### Scenario: Caching reuses the session
- **WHEN** `auth.cache` is enabled and a previously captured state exists
- **THEN** no login journey is executed and the stored session is used, session storage included

### Requirement: The captured session is the whole session
A session captured by `auth.steps` SHALL hold the cookies, local storage and IndexedDB of the browser it signed in with, and the session storage of the origin the login ended on. Every context seeded with it SHALL start with all of them. A key or value the browser automation library fails to capture SHALL be recovered from the page the login ended on, so the state restores as it was.

#### Scenario: A session kept in IndexedDB
- **WHEN** an application keeps its session only in IndexedDB and a login journey signs in
- **THEN** a test seeded with the captured session starts signed in

#### Scenario: A falsy key survives capture
- **WHEN** an IndexedDB store holds a record under the key `0`
- **THEN** the captured state holds that record with its key, and a context seeded with it restores without error

#### Scenario: The application writes while the session is captured
- **WHEN** the page's IndexedDB changes between the capture and the read that recovers falsy entries
- **THEN** the session is captured again, and after three captures that disagree the login fails with a message saying the application kept writing to its IndexedDB

#### Scenario: Session storage reaches a test
- **WHEN** the application keeps a value in session storage at the end of the login
- **THEN** a page of that origin in a seeded context finds the value in session storage

#### Scenario: Session storage is seeded once per tab
- **WHEN** a test's page removes a seeded session-storage key and navigates within the same origin
- **THEN** the key is not written back

### Requirement: The sign-in is verified where it is used
When `auth.verify` is configured, the system SHALL, after the login passes it, judge it again on the page the login ended on, in a new context seeded only with the captured session. A negative result SHALL be an authentication failure whose message says the session did not survive capture.

#### Scenario: A session that does not survive capture
- **WHEN** the login passes `auth.verify` and a context seeded with the captured session is not signed in
- **THEN** the CLI exits 2 before any test runs, with a message saying the captured session does not keep the sign-in

#### Scenario: A session that survives
- **WHEN** a context seeded with the captured session satisfies `auth.verify`
- **THEN** the run proceeds to the tests

#### Scenario: No verify, no second check
- **WHEN** `auth.verify` is not configured
- **THEN** no second judgment is made

### Requirement: A cached session belongs to its environment
A session cached by `auth.cache` SHALL record the named environment it was captured in, or that there was none, and SHALL be reused only by a run in the same one. Any other run SHALL sign in again and replace it.

#### Scenario: Switching environments
- **WHEN** a session was cached in `staging` and the next run names no environment
- **THEN** the login is performed, and staging's session is not used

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
