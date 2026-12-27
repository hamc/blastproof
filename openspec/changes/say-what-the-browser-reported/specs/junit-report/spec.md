## MODIFIED Requirements

### Requirement: Failures carry the reason and failing step
A failed test SHALL be emitted with a `failure` child whose `message` attribute is the failure reason and whose body names the failing step and lists what the browser reported, when it reported anything.

#### Scenario: Failure detail present
- **WHEN** a test fails on the step "apply promo code SAVE20" because the element was not found
- **THEN** its `failure` element carries the reason in `message` and names that step in its body

#### Scenario: The browser reported something
- **WHEN** a request of the failing step answered 500
- **THEN** the body of its `failure` lists that request, and `message` is the reason alone
