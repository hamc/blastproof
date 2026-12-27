## MODIFIED Requirements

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
