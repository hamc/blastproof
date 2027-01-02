## ADDED Requirements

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
