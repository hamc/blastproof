## ADDED Requirements

### Requirement: Config text cut short by a comment is located
When a YAML comment cuts short an unquoted `steps` or `verify` text in the configuration, by the same signs as in a test file, loading it SHALL warn with the file, the line, the column and the field, and SHALL NOT quote text from the file.

#### Scenario: A login step with a password
- **WHEN** `auth.steps` holds `fill the password with hunter2 #1x`, unquoted
- **THEN** the warning names the line, the column and `steps`, and holds no part of the step
