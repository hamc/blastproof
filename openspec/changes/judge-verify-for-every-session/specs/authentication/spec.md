## MODIFIED Requirements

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
- **WHEN** `auth.verify` is configured and no selected test wants the session
- **THEN** nothing is verified, because no session was established

#### Scenario: Planner reaches authenticated pages
- **WHEN** a draft is generated for a route that requires a session
- **THEN** the page is loaded with the authenticated session rather than snapshotting the login wall

### Requirement: Verification
When a recipe has a `verify`, the system SHALL check that expectation before any test runs, whichever strategy the recipe uses, and SHALL treat a negative result as an authentication failure, save for a cached session, which is replaced. After a login journey it SHALL be judged on the page the journey ended on.

#### Scenario: Verification passes
- **WHEN** `auth.verify` expects a signed-in indicator and it is present
- **THEN** the run proceeds to the tests

#### Scenario: Verification fails
- **WHEN** the credentials are wrong and `auth.verify` is not satisfied
- **THEN** the run stops before executing any test, with an error stating that authentication failed and why

#### Scenario: A captured session that has expired
- **WHEN** a recipe with `storage_state` has a `verify` and the page opened with that session does not satisfy it
- **THEN** the CLI exits 2 before any test runs, and the error names the strategy, the page judged and the reason

### Requirement: The sign-in is verified where it is used
When `auth.verify` is configured, the system SHALL judge it in a new context seeded only with the session the tests will use. The page SHALL be the one the login ended on, for a login journey and for a session it cached, and otherwise `auth.verify_at`, or `base_url` without one. A negative answer SHALL be asked once more on a freshly settled page before it counts. A page outside the allowed origins SHALL NOT be read, and SHALL count as not signed in.

#### Scenario: A session that does not survive capture
- **WHEN** the login passes `auth.verify` and a context seeded with the captured session is not signed in
- **THEN** the CLI exits 2 before any test runs, with a message saying the captured session does not keep the sign-in

#### Scenario: A session that survives
- **WHEN** a context seeded with the captured session satisfies `auth.verify`
- **THEN** the run proceeds to the tests

#### Scenario: No verify, no second check
- **WHEN** `auth.verify` is not configured
- **THEN** no second judgment is made

#### Scenario: A page the recipe names
- **WHEN** a recipe with `headers` has a `verify` and `verify_at: /account`
- **THEN** `verify` is judged on `/account` of `base_url`'s origin, opened with those headers

#### Scenario: A page still rendering
- **WHEN** the first judgment is negative and the page then shows the user signed in
- **THEN** the second judgment passes and the run proceeds

#### Scenario: A redirect to an undeclared origin
- **WHEN** the page opened with the session redirects to an origin that is not allowed
- **THEN** its content reaches no model, and the reason names the origin and nothing else of the address

#### Scenario: A secret the verification names
- **WHEN** `verify` names `{{env.ADMIN_EMAIL}}` beside any strategy, and the page shows its value
- **THEN** the model reads the label in both, and never the value

#### Scenario: A page with nothing to judge
- **WHEN** a recipe has `verify_at` with no `verify`, or beside `steps`
- **THEN** the CLI exits with code 2 and an error saying where `verify_at` applies

### Requirement: Session caching is opt-in
The system SHALL re-authenticate on every run unless `auth.cache` is enabled on a recipe with `steps`, in which case a previously captured state SHALL be reused when present, its session storage included. With a `verify`, it SHALL be reused only when it satisfies it; otherwise the system SHALL say why it was not used, sign in again and replace it.

#### Scenario: Default re-authenticates
- **WHEN** `auth.cache` is not set and a state file from an earlier run exists
- **THEN** authentication is performed again and the state is replaced

#### Scenario: Caching reuses the session
- **WHEN** `auth.cache` is enabled and a previously captured state exists
- **THEN** no login journey is executed and the stored session is used, session storage included

#### Scenario: A cached session that has expired
- **WHEN** `auth.cache` is enabled and the cached session does not satisfy `auth.verify`
- **THEN** the login journey runs, its session replaces the cached one, and the run proceeds to the tests

#### Scenario: The application moved to another address
- **WHEN** a session was cached with one `base_url` and the next run uses another
- **THEN** `verify` is judged on the new one, or, when the login ended on another origin, the system signs in again

#### Scenario: A stop while a cached session is checked
- **WHEN** the run's budget ends during that judgment
- **THEN** the run ends as incomplete, and no login is attempted

### Requirement: Named roles
The `auth` section SHALL accept an optional `roles` map from a name to a recipe, each held to exactly one strategy, with its own `verify`, `verify_at` and `cache`. The recipe at the top of the section is the default session and MAY be absent when at least one role is defined. A test SHALL run with the session its `auth` field names, and SHALL NOT be given another's.

#### Scenario: Roles without a default session
- **WHEN** `auth` defines only `roles` and a selected test names none
- **THEN** that test runs in an empty context, and the run says how many tests run signed out

#### Scenario: A default session missing its strategy
- **WHEN** `auth` defines `roles` and a `verify` or `cache` of its own, with no strategy
- **THEN** the CLI exits with code 2, asking for one auth strategy

#### Scenario: A verify nothing judges
- **WHEN** `auth` has a `verify`, `roles`, and no strategy of its own
- **THEN** the CLI exits with code 2, since there is no session for it to judge

#### Scenario: A role whose session is another user's
- **WHEN** a role with `storage_state` has a `verify` naming what only it sees, and the file holds another user's session
- **THEN** the CLI exits with code 2, the error names the role, and no test runs
