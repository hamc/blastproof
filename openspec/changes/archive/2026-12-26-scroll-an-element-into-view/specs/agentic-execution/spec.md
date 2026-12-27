## MODIFIED Requirements

### Requirement: Supported actions
The executor SHALL support the actions `navigate`, `click`, `fill`, `press`, `select`, `hover`, `scroll`, `upload`, `assert`, `done`, and `fail`, mapping them to Playwright operations on the element the ref of its snapshot line names. Action payloads SHALL have `{{env.*}}` placeholders substituted at the moment the action is performed, and `navigate` SHALL be bounded by the allowed origins.

A `hover` SHALL point at its target without clicking it. It SHALL NOT be a commit: it SHALL NOT be refused as a repeat, and it SHALL be allowed in a verification step.

A `scroll` SHALL bring its target into view, scrolling every scrolling ancestor of it, the page's or a box's inside the page. It SHALL require a target. It SHALL NOT be a commit: it SHALL NOT be refused as a repeat, and it SHALL be allowed in a verification step. After a successful `scroll` whose next snapshot shows no change from the page it was performed on, the executor SHALL watch the page for up to the render watch, once per scroll, and SHALL take the snapshot the model is shown after that watch, settled and checked against the allowed origins. The watch SHALL NOT read a page outside the allowed origins or a blank page.

An `upload` SHALL click its target and give the file chooser that click opens the file its value names, which SHALL be one of the test's declared files (see "An upload sends only a file the test declares").

A `navigate` SHALL report where it landed when the browser ends up at a URL other than the one requested, so that a redirect is visible in the result rather than reported as arrival at the requested URL.

An `assert` judgment SHALL be made against the **step** being executed, with the model's expectation supplied as the claim offered in support of it. The judgment SHALL pass only when the step's own outcome holds. A claim that is true but does not establish the step's outcome SHALL NOT pass.

The value carried by an action SHALL come from the step, from the page, or from an `{{env.*}}` placeholder; a step that needs a value it never gives is a failing step, not a gap for the model to fill. This is enforced by the executor and not merely asked of the model — see "A typed value must come from the test or the application" below for the guarantee and its limits.

#### Scenario: Assert judgment
- **WHEN** the LLM action is `assert` with an expectation
- **THEN** the LLM judges the current snapshot against the step, using the expectation as the claim offered, and returns pass/fail with a reason, which the executor records

#### Scenario: A true but irrelevant claim does not pass
- **WHEN** the step asks that a created record appear in a list, and the model offers a claim about some other element that happens to be present
- **THEN** the judgment fails, because the claim does not establish the step's outcome

#### Scenario: An uncommitted value is not the outcome
- **WHEN** the step asks that something appear in a list, and the value is present only in an unsubmitted form control
- **THEN** the judgment fails, because a value entered is not a value committed

#### Scenario: Assert judgment passes
- **WHEN** an `assert` judgment returns pass
- **THEN** the executor records the result and treats the step as complete

#### Scenario: Assert judgment fails
- **WHEN** an `assert` judgment returns fail
- **THEN** the executor records the result and retries within the per-step retry budget, failing the step when the budget is exhausted

#### Scenario: Placeholder resolved at action time
- **WHEN** a fill action carries `{{env.TEST_PASSWORD}}` as its value
- **THEN** the environment value is substituted immediately before typing

#### Scenario: Navigation outside the allowed origins
- **WHEN** a navigate action resolves to an origin that is neither the application's nor declared
- **THEN** the action fails and the step records the rejection

#### Scenario: A value the step never supplied
- **WHEN** a step requires a field to be filled and names no value for it
- **THEN** a value the model supplies of its own devising is refused rather than typed, so the step fails rather than passing over an input nobody wrote

#### Scenario: A navigation the server redirected
- **WHEN** a navigation ends at a URL other than the one requested
- **THEN** the result names both the requested URL and where the browser landed

#### Scenario: A navigation that goes where it was asked
- **WHEN** a navigation ends at the URL requested
- **THEN** the result is unchanged from before

#### Scenario: A menu that opens on hover
- **WHEN** a link is shown only while the pointer is over a menu, and the model hovers over the menu
- **THEN** the pointer moves onto the menu without clicking it, the result says which element was hovered, and the next snapshot shows the link

#### Scenario: A hover in a verification step
- **WHEN** a verification step needs a tooltip that appears on hover, and the model hovers over its element
- **THEN** the hover is performed, not refused

#### Scenario: A hover repeated
- **WHEN** the model hovers over the same element a second time in a step
- **THEN** the hover is performed, not refused as a repeated commit

#### Scenario: A list that loads more on scroll
- **WHEN** a list inside a scrolling box loads its next items when its end comes into view, and the model scrolls to the last item the snapshot shows
- **THEN** the box scrolls to that item, the result says which element was scrolled to, and the next snapshot shows the items that loaded

#### Scenario: A scroll in a verification step
- **WHEN** a verification step checks an item that appears only after the list is scrolled, and the model scrolls to the list's last item
- **THEN** the scroll is performed, not refused

#### Scenario: Items that arrive after the scroll
- **WHEN** the model scrolls to the last item of a list, and the list's next items appear only after the snapshot that follows the scroll was taken
- **THEN** the executor watches the page for up to the render watch, and the model is shown the page with the new items, not a page that did not change

#### Scenario: A scroll that loads nothing
- **WHEN** the model scrolls to an element and nothing on the page changes within the render watch
- **THEN** the result says the page did not change, as for any action

#### Scenario: A scroll with no target
- **WHEN** the model sends `scroll` with no target
- **THEN** the action fails for want of a target, and nothing is scrolled

#### Scenario: A file uploaded through a control that reads as a button
- **WHEN** a test declares `fixtures/avatar.png`, the page has a file input labelled "Avatar" that the snapshot shows as `button "Avatar"`, and the model uploads `fixtures/avatar.png` to it
- **THEN** the input receives the file, and the result says which file was uploaded to which element

### Requirement: An action step followed by a check is judged on that check

When a step is not a verification step, carries no verification clause, and the next step in the same list (`setup` or `steps`) is a verification step, the executor SHALL judge the step on the sentence `<step> and <next step>`: every judgment made in the step SHALL read that sentence, and a `done` on the step SHALL be judged as for a step carrying a verification clause, except that a failing judgment of that `done` SHALL close the step on the `done` rather than fail it, and the next step decides on its own whether it holds. That next step SHALL then be decided on the page the step left: it SHALL NOT navigate, fill, press a key, select or upload. An `assert` the acting model makes in the step SHALL still be judged on the joined sentence and count a failed attempt when it fails.

The acting model SHALL read the step as written and SHALL NOT be shown the next step.

When such a step is about to fail after at least one of its actions succeeded, on a page within the allowed origins, the executor SHALL judge the joined sentence once on the current page, with the next step as the claim. A passing judgment SHALL close the step as passed.

The step SHALL keep its written text everywhere a person reads it: run events, the console log and the reports. The values the model may type SHALL come from the written step, not from the joined sentence. The next step SHALL still run as written, as its own step.

#### Scenario: A submit followed by a check is judged on the check
- **WHEN** a test has `submit the add-note form` followed by `verify the note "Check the invoice" appears in the notes list`, and the model clicks "Add note" and answers `done`
- **THEN** the `done` is judged on the joined sentence, and the step closes on that judgment if the note is in the list, and on its `done` otherwise, the result saying the check does not hold yet

#### Scenario: The acting model never reads the check
- **WHEN** such a step runs
- **THEN** every request to the acting model names the step as `submit the add-note form`

#### Scenario: A step about to fail is judged on the check first
- **WHEN** the model clicks "Add note", then answers `fail` because the form is empty, and the note is in the list
- **THEN** the step is judged on the joined sentence and passes

#### Scenario: A step that did nothing is not rescued
- **WHEN** the model answers `fail` before any action succeeded
- **THEN** the step fails without a judgment

#### Scenario: A check that does not hold still fails
- **WHEN** a test has `open the shop page` followed by `verify the page says "Mechanical Keyboard added to cart."`, and nothing was added
- **THEN** the step or the check fails

#### Scenario: A check that needs a look of its own
- **WHEN** a test has `navigate to /reviews` followed by `verify the review by Priya Raman says "It survived a coffee spill."`, the review loads only once the list is scrolled, and the model answers `done` after the navigation
- **THEN** the `done`'s judgment fails, the step closes on the `done`, and the check runs as its own step, where the model may scroll to the review

#### Scenario: A check after such a close cannot produce its own outcome
- **WHEN** a test has `click the "Cart" link in the menu` followed by `verify the page heading is "Your cart"`, the link goes home, the click step closes on its `done`, and the model in the check navigates to `/cart`
- **THEN** the navigation is refused, and the check fails on the page the click left

#### Scenario: The report shows the step as written
- **WHEN** such a step runs
- **THEN** the console log and the reports name it `submit the add-note form`, and the check runs and is reported as its own step

#### Scenario: A value only the check names cannot be typed
- **WHEN** the model tries to fill a field with `Check the invoice`, a value named only by the next step and shown nowhere on the pages it read
- **THEN** the fill is refused as an invented value

#### Scenario: A step followed by another action is not joined
- **WHEN** a step `choose HSBC as the account` is followed by `choose Home Depot as the payee`
- **THEN** it runs as written and closes on `done` as before

#### Scenario: Setup does not join into steps
- **WHEN** the last setup step is an action and the first test step is a check
- **THEN** the setup step runs as written
