## ADDED Requirements

### Requirement: What the browser reported is kept for a failed test
While a test runs, the executor SHALL keep, for each step and in every tab of the test, the requests that failed or were answered with a 4xx or 5xx status, the uncaught exceptions, and the `console.error` lines. A test that failed SHALL carry those of its failing step, and the failed requests and exceptions of the steps before it, each naming its step. Those of the earlier steps SHALL be listed once each. A test that did not fail SHALL carry none.

They SHALL NOT change a verdict, the score or the exit code, and SHALL NOT be sent to the model. An event that cannot be read SHALL NOT end the test.

What is kept SHALL be bounded per step and per kind, with the rest counted. A GET answered 4xx SHALL NOT take the place of a request that failed, was answered 5xx or was not a GET. Each report SHALL be masked before anything is removed from it, and SHALL be one line without control or text-direction characters. An address SHALL be shown without its query, fragment and user name, also inside a message. A report the browser attributes to an origin outside `base_url` and `allowed_origins` SHALL be counted by origin, with the method and status of a request, and its path and text SHALL NOT be shown.

#### Scenario: The request behind the previous step
- **WHEN** the step "place the order" passes, its `POST /api/orders?token=x` answers 500, and the next step's check fails
- **THEN** the failed test carries `POST <origin>/api/orders answered 500`, naming the step "place the order"

#### Scenario: A page that logs errors and works
- **WHEN** a page throws an exception and does what every step asks
- **THEN** the test passes and carries no report

#### Scenario: A flood
- **WHEN** the failing step's page logs 1,000 different errors and one request answers 500
- **THEN** the request is shown, a few of the errors are shown, and the rest are counted

#### Scenario: Missing images before the cause
- **WHEN** a step's page has many images that answer 404 and then its `POST` answers 500
- **THEN** the `POST` is shown first, and the images not shown are counted

#### Scenario: Another origin
- **WHEN** a script from an origin that is not allowed logs an error
- **THEN** its origin is named with a count, and its text is not shown

#### Scenario: A secret in an address
- **WHEN** the value of a `{{env.*}}` variable is in the path of a failed request, percent-encoded in whole, in part or not at all
- **THEN** the report shows its label in place of the value
