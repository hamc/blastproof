## ADDED Requirements

### Requirement: A recovered step is labelled
The HTML report SHALL label each recovered step with how many attempts failed and the result of the first one, escaped. A step that is not recovered SHALL carry no such label.

#### Scenario: A recovered step
- **WHEN** a step passed after a failed judgment
- **THEN** the report shows the step with a note saying it passed after 1 failed attempt, and what the judgment said
