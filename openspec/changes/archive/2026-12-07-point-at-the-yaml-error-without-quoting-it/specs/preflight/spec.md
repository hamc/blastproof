## ADDED Requirements

### Requirement: An invalid configuration file is located without being quoted
When `.blastproof/config.yaml` is not valid YAML, loading it SHALL fail with a message naming the file, the line, the column and a reason. The message SHALL NOT contain text from the file. A YAML warning about the file SHALL be printed the same way, located and without text from the file.

#### Scenario: A syntax error on a line holding a value
- **WHEN** the configuration has a syntax error on a line holding a header value
- **THEN** loading fails with a message that names the file, that line and its column, and the value appears nowhere in it

#### Scenario: A value read as a tag
- **WHEN** a value in the configuration starts with `!`, so the parser reads it as an unknown tag
- **THEN** a warning names the file, the line and the column, and the value appears in no console output
