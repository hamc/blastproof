## ADDED Requirements

### Requirement: An invalid test file is located without being quoted
When a test file is not valid YAML, its error SHALL name the file, the line, the column and a reason, and SHALL NOT contain text from the file. The error is reported as the test's failure reason, in the console and in the reports.

#### Scenario: A syntax error on a step holding a password
- **WHEN** a test file has a syntax error on a step that holds a literal password
- **THEN** the test fails with a reason naming the file, the line and the column, and the password is in no console output and no report
