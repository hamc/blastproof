## ADDED Requirements

### Requirement: Recovered steps in the report
The JUnit report SHALL carry a suite property `recovered_steps` with the number of recovered steps in the run, 0 included. A passing test case with a recovered step SHALL carry a `<system-out>` naming the step, how many attempts failed, and the result of the first one, escaped and masked.

#### Scenario: A run with one recovered step
- **WHEN** one step of a passing test is recovered
- **THEN** the suite has `recovered_steps` 1, and that test case's `<system-out>` names the step and its first failure

#### Scenario: A run with none
- **WHEN** no step is recovered
- **THEN** the suite has `recovered_steps` 0, and no test case gains a `<system-out>`
