## MODIFIED Requirements

### Requirement: Failure detail
Each failed test SHALL show its failing step and the failure reason, and SHALL list what the browser reported, escaped, when it reported anything. Passing tests SHALL be present but collapsed.

When a screenshot exists and the run held no secret, the failed test SHALL show the image. When the run held a secret, it SHALL instead state that the screenshot was withheld because the run handled secrets, and give the screenshot's path relative to the report's location, as a link.

#### Scenario: Failure is explained
- **WHEN** a test fails on a step with a reason and a screenshot, in a run that held no secret
- **THEN** the report shows that step, that reason and the image

#### Scenario: Withheld screenshot is located, not lost
- **WHEN** a test fails with a screenshot, in a run that held a secret
- **THEN** the report shows that step and that reason, says the screenshot was withheld because the run handled secrets, and links to the file by a path relative to the report

#### Scenario: Link resolves from a report written elsewhere
- **WHEN** the report is written with an explicit `--html` path outside the session directory
- **THEN** the link is relative to that path and resolves to the screenshot on the machine that ran it

#### Scenario: Missing screenshot degrades gracefully
- **WHEN** a failed test's screenshot file cannot be read, in a run that held no secret
- **THEN** the report is still produced, noting the screenshot is unavailable

#### Scenario: The browser reported something
- **WHEN** a request of the failing step answered 500
- **THEN** the report lists that request after the reason
