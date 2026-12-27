## MODIFIED Requirements

### Requirement: Console reporting
The `run` command SHALL print per-step progress and a final summary table with per-test status, duration, and failure reasons; failure screenshots SHALL be written under `.blastproof/reports/<session>/`. A failed test SHALL list what the browser reported, when it reported anything.

#### Scenario: Summary output
- **WHEN** a run finishes
- **THEN** the console shows passed/failed counts and each failed test lists its failing step and reason

#### Scenario: The browser reported something
- **WHEN** a request of the failing step answered 500
- **THEN** the failed test lists that request under its reason
