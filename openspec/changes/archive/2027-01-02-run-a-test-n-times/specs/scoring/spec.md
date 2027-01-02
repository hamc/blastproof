## MODIFIED Requirements

### Requirement: Priority-weighted score
The system SHALL compute a run score as the percentage of executed test weight that passed, where a test weighs 3 at priority P0, 2 at P1 and 1 at P2, rounded to the nearest integer in the range 0–100. The score SHALL be 100 only when no executed test failed: one that rounds to 100 with a failure in it SHALL be 99. A test run several times under `--repeat` SHALL count as one test, which passed when every executed run of it passed.

#### Scenario: All tests pass
- **WHEN** three executed tests at P0, P1 and P2 all pass
- **THEN** the score is 100

#### Scenario: A critical test fails
- **WHEN** an executed P0 test fails and an executed P2 test passes
- **THEN** the score is 25, reflecting 1 of 4 weight units passing

#### Scenario: Priority changes the cost of a failure
- **WHEN** the same suite is run twice and the only difference is that a failing test is P0 in one run and P2 in the other
- **THEN** the run with the failing P0 scores lower

#### Scenario: A failure that rounds away
- **WHEN** 300 P0 tests pass and one P2 test fails
- **THEN** the score is 99, and a threshold of 100 fails the run

#### Scenario: A repeated test
- **WHEN** a P1 test passes all of its five runs, and another test file cannot be parsed
- **THEN** the score is 50

#### Scenario: Repeating does not raise the score
- **WHEN** a P0 test fails one run of five, alone in the selection, with a threshold of 80
- **THEN** the score is 0 and the run fails, as it would have with that one run
