## ADDED Requirements

### Requirement: A recovered step is listed in the summary
A step that passed after an action of it raised or was refused, a `done` of it was refused, or a judgment of it failed, SHALL be reported as recovered, and so SHALL a step the executor had failed that passed on the judgment of the check after it. An answer from the model that could not be parsed, a judgment that gave no answer, and the refusal of a page action because a native dialog opened after the snapshot the model chose on, SHALL NOT make a step recovered. A failed judgment that passed when the settled page was judged again SHALL NOT make a step recovered.

After the failed tests, the summary SHALL list each test with a recovered step, naming the step, how many attempts failed, and the result of the first one. The passed and failed counts SHALL be unchanged, and a recovered step SHALL count as passed in the score.

#### Scenario: A step that reached its target another way
- **WHEN** a step's judgment fails because a navigation landed elsewhere, and the step then passes after other actions
- **THEN** the test passes, and the summary lists the step as passed after 1 failed attempt, with that judgment's reason

#### Scenario: A malformed answer
- **WHEN** a step's only failed attempt is an answer from the model that could not be parsed
- **THEN** the step is not listed as recovered

#### Scenario: A step rescued by the check after it
- **WHEN** a step fails and then passes on the judgment of the check that follows it
- **THEN** the step is listed as recovered, with the reason it had failed if nothing else failed before

#### Scenario: A page still settling
- **WHEN** a judgment fails, and passes when the settled page is judged again
- **THEN** the step is not listed as recovered

#### Scenario: The score
- **WHEN** a test passes with a recovered step
- **THEN** its weight in the score is the same as a test that passed without one
