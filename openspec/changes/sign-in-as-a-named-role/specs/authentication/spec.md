## ADDED Requirements

### Requirement: Named roles
The `auth` section SHALL accept an optional `roles` map from a name to a recipe, each held to exactly one strategy, with its own `verify` and `cache`. The recipe at the top of the section is the default session and MAY be absent when at least one role is defined. A test SHALL run with the session its `auth` field names, and SHALL NOT be given another's.

#### Scenario: Roles without a default session
- **WHEN** `auth` defines only `roles` and a selected test names none
- **THEN** that test runs in an empty context

### Requirement: One sign-in per role
A run SHALL sign in once for each session its selected tests need, before the first test, and SHALL NOT sign in as a role no selected test names. The credentials of every role SHALL be masked, whether or not the role is used. The run SHALL show the role each test ran as.

#### Scenario: Two users in one run
- **WHEN** one selected test declares `auth: admin` and another does not mention `auth`
- **THEN** the run signs in twice, and each test starts from its own session

#### Scenario: A role nothing selected needs
- **WHEN** `roles` defines `support` and no selected test names it
- **THEN** `support` is not signed in as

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
