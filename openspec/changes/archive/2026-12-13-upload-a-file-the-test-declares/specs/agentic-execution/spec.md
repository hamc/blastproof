## MODIFIED Requirements

### Requirement: Supported actions
The executor SHALL support the actions `navigate`, `click`, `fill`, `press`, `select`, `hover`, `upload`, `assert`, `done`, and `fail`, mapping them to Playwright operations on the element the ref of its snapshot line names. Action payloads SHALL have `{{env.*}}` placeholders substituted at the moment the action is performed, and `navigate` SHALL be bounded by the allowed origins.

A `hover` SHALL point at its target without clicking it. It SHALL NOT be a commit: it SHALL NOT be refused as a repeat, and it SHALL be allowed in a verification step.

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

#### Scenario: A file uploaded through a control that reads as a button
- **WHEN** a test declares `fixtures/avatar.png`, the page has a file input labelled "Avatar" that the snapshot shows as `button "Avatar"`, and the model uploads `fixtures/avatar.png` to it
- **THEN** the input receives the file, and the result says which file was uploaded to which element


### Requirement: A verification step only looks
A step whose first word, after an optional `then` or `and`, is `verify`, `check`, `confirm`, `ensure`, `assert`, `expect` or `validate`, or whose first words are `make sure` or `see that`, SHALL be a verification step. The comparison SHALL ignore case. Only the first word SHALL count: a step that begins with an action and then verifies its outcome is not a verification step.

In a verification step, the executor SHALL refuse a `click`, an `upload`, and a `press` of a key that activates a control, as it refuses any action: it is not performed, the refusal is returned to the model with the reason, and it counts as one failed attempt. `navigate`, `assert` and `fail` SHALL remain allowed. A verification step SHALL close only on a passing judgment: `done` SHALL be refused in it whatever succeeded before.

A step in which no such word is found SHALL be executed as before. The recognition is English only.

#### Scenario: A verification cannot produce what it checks
- **WHEN** a step says "verify the page says "Mechanical Keyboard added to cart."" on a page where nothing was added, and the model clicks "Add to cart"
- **THEN** the click is refused and not performed, and the step fails unless the page shows the message without it

#### Scenario: A verification cannot close on the model's word
- **WHEN** a verification step's model answers `done`
- **THEN** the step is not closed, and the model is told to assert what the page shows

#### Scenario: A verification may navigate to look
- **WHEN** a step says "verify the cart lists "Mechanical Keyboard"" and the model navigates to `/cart`
- **THEN** the navigation is performed and the step is judged on that page

#### Scenario: An action step that verifies its outcome is unchanged
- **WHEN** a step says "click Add to cart and verify the status says "Mechanical Keyboard added to cart.""
- **THEN** the click is performed and the step is judged as before

#### Scenario: A verification cannot upload
- **WHEN** a step says "verify the avatar shows avatar.png" and the model uploads `fixtures/avatar.png`
- **THEN** the upload is refused and not performed

#### Scenario: A verification that holds still passes
- **WHEN** a step says "verify the total is $96.00" and the page shows it
- **THEN** the assertion passes and the step closes


## ADDED Requirements

### Requirement: An upload sends only a file the test declares
An `upload`'s value SHALL equal, as written, one of the paths in its test's `files:`. Any other value SHALL be refused and not performed, and the refusal SHALL list the test's files. In a test that declares no files, every upload SHALL be refused, with a refusal saying that the test declares none. The value SHALL NOT have `{{env.*}}` placeholders substituted.

The executor SHALL start waiting for a file chooser before it clicks the target, bounded from when the click returns by 5 seconds, or by `browser.timeout_ms` when that is shorter. A target that opens no chooser in that time SHALL fail the action, with a result saying the element was clicked and nothing was uploaded, and the click SHALL be recorded as a `click` of that element, so that clicking or uploading to it again in the step is refused, without counting as an action that succeeded.

An `upload` SHALL be a commit, identified by its target and its file: the same file to the same control SHALL NOT be uploaded twice in a step, whether or not the page changed in between, and another file, or another control, SHALL be allowed.

When the step's test declares files, the prompt for each of its steps SHALL list them. The prompt for a test that declares none SHALL be unchanged.

The file's content SHALL NOT enter any prompt, log or report. Its path is the action's value and SHALL be recorded as one.

#### Scenario: A file the test does not declare
- **WHEN** a test declares `fixtures/avatar.png` and the model uploads `fixtures/other.png`
- **THEN** the upload is refused and not performed, and the refusal lists `fixtures/avatar.png`

#### Scenario: A test with no files
- **WHEN** a test declares no `files:` and the model uploads anything
- **THEN** the upload is refused, and the refusal says the test declares no files

#### Scenario: A control that opens no chooser
- **WHEN** the model uploads a declared file to a button that opens no file chooser
- **THEN** the action fails, and its result says the element was clicked, opened no file chooser and nothing was uploaded

#### Scenario: A submit button given an upload
- **WHEN** the model uploads a declared file to the form's submit button, which submits the form and opens no chooser, and then clicks that button
- **THEN** the upload fails saying the button was clicked, the click is refused as a repeated commit, and so is another upload to the button

#### Scenario: Done after an upload that opened no chooser
- **WHEN** the model's only action in a step was an upload whose click opened no chooser, and it answers `done`
- **THEN** the step is not closed

#### Scenario: A chooser opened after the click returns
- **WHEN** a button's handler opens a hidden file input in a later task, and the model uploads a declared file to the button
- **THEN** the chooser is waited for and receives the file

#### Scenario: The same upload repeated
- **WHEN** the model uploads `fixtures/avatar.png` to "Avatar", the upload succeeds and the page shows the chosen file's name, and the model uploads it to "Avatar" again in the same step
- **THEN** the second upload is refused as a repeated commit

#### Scenario: A second file to the same control
- **WHEN** the model uploads `fixtures/a.csv` to "Import CSV", then `fixtures/b.csv` to it, in the same step
- **THEN** both uploads are performed

#### Scenario: A replayed upload of a file no longer declared
- **WHEN** replay holds an upload of `fixtures/old.png` and the test no longer declares it
- **THEN** the replayed upload is refused, and the model decides the action

### Requirement: A file chooser the agent did not ask for is reported
The executor SHALL hold every file chooser the page opens during a test. A chooser that no `upload` is waiting for SHALL be left with no file. When it opens during an action, or before the snapshot that follows the action has been taken, that action's result SHALL say that a file chooser opened, that nothing was chosen, and that `upload` chooses a file.

#### Scenario: A click on a file control
- **WHEN** a step says "upload the avatar" and the model clicks `button "Avatar"`, which opens a file chooser
- **THEN** no file is chosen, and the click's result tells the model a file chooser opened and `upload` chooses a file

#### Scenario: A click that opens no chooser
- **WHEN** the model clicks a button that opens no file chooser
- **THEN** the click's result is unchanged from before
