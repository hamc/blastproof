## MODIFIED Requirements

### Requirement: Live element resolution
The executor SHALL resolve a target element by the ref the current accessibility snapshot gave it, on every action attempt, and SHALL NOT persist refs or selectors between actions, steps or runs. A ref SHALL resolve to the element it was read from or to nothing: there SHALL be no search by role, name or text, no substring match and no first hit. The configured browser timeout SHALL bound navigation and how long a resolved element is waited on to become actionable, so that a slow application is waited for rather than retried at.

The role and accessible name the model gives SHALL be compared with those the snapshot shows for that ref, the name normalised for case and runs of whitespace, or with the element's inline text where it has no name. A disagreement, or a target with no role, SHALL be refused as one failed attempt, naming what the model said and what the ref is, and saying to answer with the same ref and that role and name if it is the element meant.

The text shown on an element that has a name SHALL be accepted in place of that name, compared the same way, when it is the element's whole text with icon-font words left out, the element is not a field and holds no element other than text and images, and no other element of the same role has that name or that text. The action SHALL be recorded under the accessible name.

A ref that resolves to nothing, because the page changed since the snapshot, SHALL fail the attempt at once with that reason, and the next iteration SHALL read a fresh snapshot.

#### Scenario: Self-healing after UI change
- **WHEN** an action fails because its ref no longer resolves
- **THEN** the executor retries with a fresh snapshot, allowing the LLM to pick an alternative element, up to the configured per-step retry budget (default 3)

#### Scenario: Navigation honours the configured timeout
- **WHEN** a `navigate` action runs against an application configured with a browser timeout
- **THEN** that timeout bounds the navigation, rather than a value fixed in the code

#### Scenario: A slow element is waited for
- **WHEN** the configured browser timeout is 10 seconds and the element a ref resolves to becomes actionable after 4 seconds
- **THEN** the action succeeds without consuming a retry, because waiting is bounded by the configured timeout rather than by a fixed shorter one

#### Scenario: The timeout is a wait, not a retry
- **WHEN** a resolved element never becomes actionable within the configured timeout
- **THEN** the attempt fails and the existing retry budget applies unchanged, so raising the timeout never increases the number of attempts

#### Scenario: An exact name is not lost to a longer one
- **WHEN** a page shows a button named `Add New` before a button named `Add`, and the model targets the ref of `Add`
- **THEN** the button named `Add` is acted on, because no name is searched for

#### Scenario: A name that matches nothing exactly still resolves
- **WHEN** the model's name for a ref differs from the snapshot's only in case or runs of whitespace
- **THEN** the action is performed on that ref, because the name is a check compared under normalisation, and nothing is matched by substring

#### Scenario: Strategy order outranks match precision
- **WHEN** an element could once have been found by role, by label or by text
- **THEN** none of those strategies is consulted, and the ref alone decides the element

#### Scenario: An ambiguous name still resolves in document order
- **WHEN** two visible controls share an accessible name
- **THEN** the one whose ref the model gave is acted on, never the first in document order; resolving in document order was the defect #60 reported

#### Scenario: A target with a role and no name is not the first of its role
- **WHEN** a page shows buttons "Apply promo code" then "Checkout", and the model targets the ref of "Checkout"
- **THEN** "Checkout" is clicked, and a target giving the role `button` with no name is refused

#### Scenario: A shared name resolves to the element the model read
- **WHEN** two visible controls share the accessible name the model targeted, and the model gives the ref of the second
- **THEN** the second is acted on

#### Scenario: A neighbour's ref is refused
- **WHEN** the model gives the ref of "Apply promo code" with the name "Checkout"
- **THEN** nothing is clicked, and the attempt fails naming both

#### Scenario: A stale ref fails fast
- **WHEN** the element a ref was read from has been replaced or navigated away from
- **THEN** the attempt fails within milliseconds saying the page changed since the snapshot, rather than waiting out the browser timeout

#### Scenario: An element named by the text on it
- **WHEN** the snapshot shows `button "Login" [ref=e1]: exit_to_app Log in`, and the model gives ref `e1` with the name `Log in`
- **THEN** the button is clicked, and the record names it "Login"

#### Scenario: A neighbour whose text contains the name is refused
- **WHEN** the model gives the ref of a button showing "Log in with Google" with the name `Log in`
- **THEN** nothing is clicked

#### Scenario: The text on an element is another element's name
- **WHEN** a button "Enter" shows the text "Log in", another button is named "Log in", and the model gives the ref of the first with the name `Log in`
- **THEN** nothing is clicked

#### Scenario: A refusal says how to correct the name
- **WHEN** the model gives a ref with a name that is neither the element's name nor its text
- **THEN** the refusal says to answer with the same ref and the element's own role and name if that is the element meant
