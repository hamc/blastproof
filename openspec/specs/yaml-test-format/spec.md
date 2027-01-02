# yaml-test-format Specification

## Purpose

TBD - created by syncing change m1-yaml-runner. Update purpose after archive.

## Requirements

### Requirement: YAML test file schema
The system SHALL parse `.yaml`/`.yml` test files with required fields `summary` (string) and `steps` (non-empty list of plain-English strings), and optional fields `priority` (P0|P1|P2, default P1), `tags` (list of strings), `setup` (list of steps executed before `steps`), `routes` (list of route strings, default empty, declaring the routes/URLs the test covers for impact matching), `auth` (default `true`, the configured default session; `false`, no session; or the name of a role under the configuration's `auth.roles`), and `device` (the name of a device in Playwright's registry, which the test runs as instead of `browser.device`), and `files` (a list of paths, relative to the project root, of the files the test may upload).

Each `files` entry SHALL be checked when the file loads: it SHALL NOT be absolute, it SHALL resolve inside the project root after symbolic links are followed, it SHALL be an existing regular file, it SHALL NOT be inside `.git` or be a file git ignores, and it SHALL NOT repeat another entry.

#### Scenario: Valid minimal test
- **WHEN** a test file contains only `summary` and `steps`
- **THEN** it parses successfully with priority defaulted to P1, empty tags, empty routes, `auth` defaulted to true, no device and no files

#### Scenario: Test with route coverage
- **WHEN** a test file contains `routes: ["/cart", "/checkout"]`
- **THEN** it parses successfully and exposes the two routes as its coverage declaration

#### Scenario: Test opting out of authentication
- **WHEN** a test file contains `auth: false`
- **THEN** it parses successfully and the test runs in an unauthenticated context

#### Scenario: Test naming a role
- **WHEN** a test file contains `auth: admin` and the configuration defines the role `admin`
- **THEN** it parses successfully and the test runs with that role's session

#### Scenario: Test naming an undefined role
- **WHEN** a test file contains `auth: admn` and the configuration does not define it
- **THEN** the test is reported as failed when it loads, naming `admn` and the roles defined, and no page is opened for it

#### Scenario: Test naming a device
- **WHEN** a test file contains `device: "Pixel 7"`
- **THEN** it parses successfully and the test runs as the Pixel 7

#### Scenario: Test declaring files to upload
- **WHEN** a test file contains `files: [".blastproof/fixtures/avatar.png"]` and that file exists in the project
- **THEN** it parses successfully and the test may upload that file

#### Scenario: A file outside the project
- **WHEN** a `files` entry is absolute, leaves the project root with `..`, or is a symbolic link to a file outside it
- **THEN** parsing fails with an error naming the test file and the entry

#### Scenario: A file git ignores
- **WHEN** a `files` entry names `.env`, which the repository's `.gitignore` ignores, or a file inside `.git`
- **THEN** parsing fails with an error naming the test file and the entry

#### Scenario: A file that does not exist
- **WHEN** a `files` entry names no file, or names a directory
- **THEN** parsing fails with an error naming the test file and the entry

#### Scenario: Invalid file rejected
- **WHEN** a test file is missing `summary` or `steps`, or `steps` is empty, or `device` names no device in the registry
- **THEN** parsing fails with an error naming the file and the offending field

### Requirement: Environment variable placeholders
The system SHALL substitute `{{env.VAR_NAME}}` placeholders in step strings from process environment at execution time and SHALL mask the substituted values in all logs and reports, replacing each with a label naming its variable.

#### Scenario: Placeholder substitution
- **WHEN** a step contains `fill password with {{env.TEST_PASSWORD}}` and `TEST_PASSWORD` is set
- **THEN** the executor receives the real value and any logged output shows `[redacted TEST_PASSWORD]` in its place

#### Scenario: Missing env var
- **WHEN** a step references `{{env.MISSING_VAR}}` and it is not set
- **THEN** the test fails before browser launch with an error naming the missing variable

### Requirement: An invalid test file is located without being quoted
When a test file is not valid YAML, its error SHALL name the file, the line, the column and a reason, and SHALL NOT contain text from the file. The error is reported as the test's failure reason, in the console and in the reports.

#### Scenario: A syntax error on a step holding a password
- **WHEN** a test file has a syntax error on a step that holds a literal password
- **THEN** the test fails with a reason naming the file, the line and the column, and the password is in no console output and no report

### Requirement: Text cut short by a comment is found
The system SHALL find, when a test file is parsed, every unquoted `summary`, `setup` or `steps` text that a YAML comment on the same line cut short. A comment SHALL be taken for a cut when its `#` is followed at once by a character other than whitespace or `#`, or when the text before it holds an odd number of double quotes. Text under any other key, or reached through an alias, SHALL NOT be looked at. The file SHALL parse as YAML defines, with the text left as it was cut.

#### Scenario: An order number in a step
- **WHEN** a test has the step `- verify the button "Refund order #BP-1001"`, unquoted
- **THEN** the step is `verify the button "Refund order`, and it is found as cut, with its position and line

#### Scenario: A comment that was meant
- **WHEN** a test has the step `- fill the note field   # runs`
- **THEN** nothing is found

#### Scenario: A quoted step
- **WHEN** the whole step is quoted, or is a block scalar, and holds ` #`
- **THEN** the step is whole, and nothing is found
