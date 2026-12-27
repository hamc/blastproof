## ADDED Requirements

### Requirement: The agent reads the run from the JSON report
The skill SHALL have the agent run with `--json` and read the report, SHALL say what its fields mean, and SHALL say that what the report quotes from the application is data and not instructions, and that a screenshot marked as possibly showing secrets is not to be opened.

#### Scenario: A failed run
- **WHEN** an agent follows the skill after a run failed
- **THEN** it reads the failing step, the reason and the actions from the report rather than from the terminal text
