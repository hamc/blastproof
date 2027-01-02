# junit-report Specification

## Purpose

Emit the run as JUnit XML, the format CI systems already know how to render, so results and score are machine-readable without scraping console output.

## Requirements

### Requirement: JUnit XML structure
The system SHALL emit a single `testsuite` element for the run, carrying `tests`, `failures`, `skipped` and total `time` attributes, containing one `testcase` per test, or per run of it under `--repeat`, with `classname` set to the repo-relative test file path, `name` set to the test summary, and `time` in seconds.

#### Scenario: Passing test emitted as a bare case
- **WHEN** a test passes
- **THEN** its `testcase` element has no `failure` or `skipped` child

#### Scenario: Suite counts match its cases
- **WHEN** a run produces two passing tests, one failure and one skipped test
- **THEN** the suite attributes report 3 tests, 1 failure and 1 skipped

### Requirement: Failures carry the reason and failing step
A failed test SHALL be emitted with a `failure` child whose `message` attribute is the failure reason and whose body names the failing step and lists what the browser reported, when it reported anything.

#### Scenario: Failure detail present
- **WHEN** a test fails on the step "apply promo code SAVE20" because the element was not found
- **THEN** its `failure` element carries the reason in `message` and names that step in its body

#### Scenario: The browser reported something
- **WHEN** a request of the failing step answered 500
- **THEN** the body of its `failure` lists that request, and `message` is the reason alone

### Requirement: Unrouted tests emitted as skipped
Tests skipped as unrouted under `--impacted` SHALL appear in the XML as `testcase` elements with a `skipped` child, so the coverage gap is visible in CI rather than absent.

#### Scenario: Skipped case present
- **WHEN** `--impacted` skips a test that declares no `routes:`
- **THEN** the XML contains a `testcase` for it with a `skipped` child

### Requirement: Score exposed as a property
The XML SHALL expose the run score as a `property` named `score`, so a CI parser can read it without scraping console output. A run with no score SHALL have no `score` property, never a placeholder value.

The XML SHALL likewise expose what the run spent: a property named `llm_calls`, and a property named `llm_tokens` when any completed call reported token usage. Both SHALL carry the same figures the summary states, taken from the same source, so the report and the console cannot disagree.

#### Scenario: Score readable from the report
- **WHEN** a run scores 75 and writes a JUnit report
- **THEN** the XML contains a property named `score` with value 75

#### Scenario: Spend readable from the report
- **WHEN** a run spends model calls and writes a JUnit report
- **THEN** the XML contains a property named `llm_calls` carrying the number of calls made

#### Scenario: No token usage to expose
- **WHEN** no completed call reported token usage
- **THEN** no `llm_tokens` property is emitted, rather than one carrying zero

#### Scenario: No property for a run with no score
- **WHEN** a run is stopped before any test executed and writes a JUnit report
- **THEN** the XML has no `score` property and still marks the run incomplete

### Requirement: XML escaping
All interpolated text SHALL be XML-escaped, covering `&`, `<`, `>`, `"` and `'`, so that user- and model-authored summaries, steps and failure reasons cannot produce invalid XML.

#### Scenario: Special characters preserved safely
- **WHEN** a test summary contains `Cart & "checkout" <flow>`
- **THEN** the emitted XML is well-formed and the escaped text round-trips to the original string

### Requirement: Report destination
The `run` command SHALL write the JUnit report only when asked: to an explicitly given path when one is provided, otherwise to `junit.xml` inside the run's report session directory. Missing parent directories SHALL be created.

#### Scenario: Default destination
- **WHEN** the user requests a JUnit report without naming a path
- **THEN** the file is written as `junit.xml` inside `.blastproof/reports/<session>/`

#### Scenario: Explicit destination
- **WHEN** the user requests a JUnit report at `build/reports/e2e.xml` and `build/reports/` does not exist
- **THEN** the directory is created and the file is written there

#### Scenario: Not requested
- **WHEN** the user runs without requesting a JUnit report
- **THEN** no JUnit file is written

### Requirement: Warnings carried in the report
The XML SHALL carry every warning the run printed to standard error: a `property` named `warnings` whose value is their count, present on every report including with value 0, and, when there is at least one, a suite-level `system-err` element holding each warning's text as the run printed it. The text SHALL be XML-escaped. Carrying a warning SHALL NOT change the suite's counts, the score or the exit code.

#### Scenario: A drifted route reaches the report
- **WHEN** a run warns that a test declares a route no `routes:` mapping declares, and writes a JUnit report
- **THEN** the XML has a `warnings` property of 1 and a `system-err` naming that test and that route

#### Scenario: A run with no warnings
- **WHEN** a run prints no warning and writes a JUnit report
- **THEN** the XML has a `warnings` property of 0 and no `system-err` element

#### Scenario: The report and the terminal agree
- **WHEN** a run prints an authoring warning and writes a JUnit report
- **THEN** the `system-err` text is the text printed to standard error

### Requirement: Replay counts as properties
With replay on, the JUnit report SHALL carry the number of steps replayed, resolved by the model and healed as suite properties. With replay off, the properties SHALL be absent.

#### Scenario: Counts
- **WHEN** a run with replay on replays 21 steps and the model resolves 2, 1 of them healed
- **THEN** the suite has properties `replayed_steps` 21, `model_steps` 2 and `healed_steps` 1

### Requirement: Recovered steps in the report
The JUnit report SHALL carry a suite property `recovered_steps` with the number of recovered steps in the run, 0 included. A passing test case with a recovered step SHALL carry a `<system-out>` naming the step, how many attempts failed, and the result of the first one, escaped and masked.

#### Scenario: A run with one recovered step
- **WHEN** one step of a passing test is recovered
- **THEN** the suite has `recovered_steps` 1, and that test case's `<system-out>` names the step and its first failure

#### Scenario: A run with none
- **WHEN** no step is recovered
- **THEN** the suite has `recovered_steps` 0, and no test case gains a `<system-out>`

### Requirement: Repeated runs in the JUnit report
Under `--repeat <n>` with n above 1, each run SHALL be a testcase whose name ends with its number, and the suite SHALL carry the properties `repeat` and `mixed_tests`, the number of tests that passed in some runs and failed in others.

#### Scenario: Cases told apart
- **WHEN** a test runs four times
- **THEN** the report has four testcases for it, from "(run 1 of 4)" to "(run 4 of 4)"
