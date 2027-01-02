# agentic-execution Specification

## Purpose

TBD - created by syncing change m1-yaml-runner. Update purpose after archive.

## Requirements

### Requirement: Per-step agentic loop
The executor SHALL execute each plain-English step via a loop: capture the page accessibility snapshot, ask the LLM for a structured next action, perform the action on the page, and repeat until the step is complete or failed. A step SHALL be complete when the LLM returns `done` **or** when an `assert` judgment passes; the executor SHALL NOT request a further action once either has occurred. Where a run budget is configured, exhausting it SHALL end the run rather than fail the step, so an exhausted budget is never mistaken for a defect in the application under test.

The executor SHALL allow a page navigation in flight to settle before capturing the snapshot it will act or judge on, bounded by the configured browser timeout, so that a verdict describes the page the previous action produced rather than the page it replaced.

The model SHALL be instructed that an action reported as obstructed means an element is on top of its target rather than that the target was chosen wrongly, that what is covering the target appears in the snapshot and is to be dismissed before acting again, and that overlays can be stacked so clearing one may reveal another. This instruction SHALL be stated alongside — not in place of — the existing instruction to choose an alternative element after an error, because the two failures call for opposite moves.

#### Scenario: Step completes
- **WHEN** the LLM returns action `done` for a step
- **THEN** the executor records the step as passed and advances to the next step

#### Scenario: Step completes on a passing assertion
- **WHEN** an `assert` action's judgment passes
- **THEN** the executor records the step as passed and advances to the next step, without requesting a further action

#### Scenario: Step fails
- **WHEN** the LLM returns action `fail` or the retry budget is exhausted
- **THEN** the executor records the step as failed with the LLM-provided reason, captures a screenshot, and the test is marked failed

#### Scenario: A satisfied step cannot subsequently be failed
- **WHEN** a step's assertion has passed
- **THEN** the step is already complete, so no later `fail` can apply to it

#### Scenario: Budget exhausted mid-step
- **WHEN** the run budget is exhausted while a step is in progress
- **THEN** the run stops and is reported as incomplete, and the step is recorded as not run rather than as failed

#### Scenario: A judgment follows a server-side redirect
- **WHEN** an action submits a form that the server answers with a redirect, and the next snapshot would otherwise be captured before that navigation completes
- **THEN** the executor waits for the page to settle first, so the expectation is judged against the destination page rather than the page that was left

#### Scenario: Settling never exceeds the configured timeout
- **WHEN** a page never reaches a settled state
- **THEN** waiting stops at the configured browser timeout and the loop proceeds, so a page that never settles cannot hang the run

#### Scenario: A blocked action does not read as a wrong target
- **WHEN** the previous result reports that another element intercepted the pointer event
- **THEN** the model is instructed to locate and dismiss what is covering the target rather than to re-resolve the target under another name

### Requirement: Live element resolution
The executor SHALL resolve a target element by the ref the current accessibility snapshot gave it, on every action attempt, and SHALL NOT persist refs or selectors between actions, steps or runs. A ref SHALL resolve to the element it was read from or to nothing: there SHALL be no search by role, name or text, no substring match and no first hit. The configured browser timeout SHALL bound navigation and how long a resolved element is waited on to become actionable, so that a slow application is waited for rather than retried at.

The role and accessible name the model gives SHALL be compared with those the snapshot shows for that ref, the name normalised for case and runs of whitespace, or with the element's inline text where it has no name. A disagreement, or a target with no role, SHALL be refused as one failed attempt, naming what the model said and what the ref is, and giving the role and name to answer with if the ref is the element meant.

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

#### Scenario: A refusal gives the name to answer with
- **WHEN** the snapshot shows `button "Login" [ref=e1]: exit_to_app Log in`, and the model gives ref `e1` with the name `Log in`
- **THEN** nothing is clicked, and the refusal says to answer with the same ref, role "button" and name "Login" if that is the element meant

#### Scenario: A refusal over an element with no name
- **WHEN** the model gives a name for a ref whose line has neither a name nor inline text
- **THEN** the refusal says to answer with its role and no name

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

### Requirement: Setup steps and browser lifecycle
The executor SHALL run optional `setup` steps before the test steps, start from the configured `base_url`, and run each test in a fresh browser context.

#### Scenario: Fresh context per test
- **WHEN** two tests run in sequence
- **THEN** the second test starts with no cookies, storage, or navigation history from the first

### Requirement: The accessibility snapshot cap is configurable
The number of accessibility-tree lines sent to the model SHALL be configurable, defaulting to the current value. Truncation SHALL remain visible in the snapshot so the model is not misled into believing it has seen the whole page: each run of omitted lines SHALL be replaced in place by a line stating how many were omitted and naming `max_snapshot_lines`.

A snapshot over the cap SHALL keep the open dialogs (`dialog`, `alertdialog`), the last one first, and the focused element, each with its subtree and the lines it sits under, before filling the rest of the cap from the top of the page. The kept lines SHALL NOT exceed the cap. A step that fails on a snapshot that was cut SHALL say in its reason that the snapshot was cut at `max_snapshot_lines`.

#### Scenario: Default preserved
- **WHEN** no cap is configured
- **THEN** the snapshot is capped at the established default, exactly as before

#### Scenario: A dense page raises the cap
- **WHEN** an application's pages exceed the default and the cap is raised
- **THEN** more of the accessibility tree reaches the model, bounded by the configured value

#### Scenario: Truncation stays visible
- **WHEN** a snapshot is truncated at whatever cap applies
- **THEN** the snapshot states, where lines were omitted, how many and that `max_snapshot_lines` caused it

#### Scenario: A dialog rendered at the end of a long page survives the cap
- **WHEN** a 670-line snapshot has an open dialog at line 606 and the cap is 200
- **THEN** the dialog and its contents are in the snapshot, and the kept lines do not exceed 200

#### Scenario: A failure on a cut snapshot names the cap
- **WHEN** a step fails and the last snapshot it read was cut
- **THEN** the step's reason says the snapshot was cut at `max_snapshot_lines`

### Requirement: A failed judgment re-observes before the model re-decides
When an `assert` judgment fails, the executor SHALL capture a fresh snapshot and evaluate the same expectation again, at least once, before returning control to the model for a new action. Only after the same expectation has failed against a freshly settled page SHALL the model be asked what to do next.

#### Scenario: A timing artefact resolves on the second look
- **WHEN** an expectation fails against a snapshot taken too early, and the same expectation holds once the page has settled
- **THEN** the second evaluation passes and the step completes, without the model being asked for another action

#### Scenario: A genuine failure still reaches the model
- **WHEN** the same expectation fails against a freshly settled page
- **THEN** the failure stands and the model is asked for the next action, as before

#### Scenario: Re-observation is bounded
- **WHEN** an expectation keeps failing
- **THEN** re-observation is bounded by the retry budget and the step ultimately fails, so re-looking cannot loop indefinitely

### Requirement: A redacted value is described to the model, not left ambiguous
Where the run-wide mask has replaced a value crossing into a prompt, the model SHALL be told what a redaction is: that `[redacted NAME]` stands for the value of `{{env.NAME}}`, deliberately withheld; that the same label means the same value and different labels mean different values; that seeing one is expected; and that a field showing a redaction after being filled from an `{{env.*}}` placeholder is consistent with the fill having succeeded. A judgment SHALL NOT fail an expectation on the grounds that a value was redacted, and SHALL treat two different labels as two different values.

The model SHALL also be told never to type a label as a value.

This requirement adds context only. The mask itself remains the boundary: every referenced secret is still redacted from every prompt input.

#### Scenario: A filled credential field is not treated as unverifiable
- **WHEN** a step fills a field from an `{{env.*}}` placeholder and the resulting snapshot shows a redaction where the value would be
- **THEN** the model treats the fill as having succeeded rather than retrying it, and the step advances

#### Scenario: A redaction is not grounds for failing
- **WHEN** an expectation would otherwise be satisfied except that a value in the snapshot is redacted
- **THEN** the judgment does not fail on that basis

#### Scenario: The boundary is unchanged
- **WHEN** any value the run has registered as secret crosses into a prompt
- **THEN** it is still redacted, exactly as before

### Requirement: A step's outcome cannot be satisfied by substituting an easier claim
Because the judgment is anchored to the step rather than to whatever the model most recently proposed, a model SHALL NOT be able to close a step whose outcome has not been reached by offering a different claim that happens to hold. Retrying after a failed judgment SHALL continue to be judged against the same step.

The judgment's own response format SHALL ask the same question: whether the snapshot shows the **step's** outcome, the expectation being only a claim offered in support. It SHALL fail when any part of the outcome the step asks for is not shown, or cannot be assessed from the snapshot. Its outcome and its reason SHALL be produced before its verdict.

#### Scenario: Substitution after a failed judgment
- **WHEN** an expectation fails because the step's outcome has not been reached, and the model then offers an unrelated claim that is true of the page
- **THEN** the judgment still fails, because the step's outcome is what is being decided

#### Scenario: A weakened expectation does not lower the bar
- **WHEN** a step asks to open the Account menu and verify the email it shows, and the model offers "the page redirected away from login, or the Account menu is accessible", and only the redirect is shown
- **THEN** the judgment fails, because the step's outcome is not shown

#### Scenario: A legitimate second attempt still works
- **WHEN** an expectation fails because the page had not yet reached the state the step describes, and the state is reached on a later attempt
- **THEN** the judgment passes, because the step's outcome now holds

#### Scenario: The expectation remains visible
- **WHEN** any judgment is recorded
- **THEN** the model's expectation and the judge's reason are still reported, so a reader can see what was claimed as well as what was decided

### Requirement: A step does not repeat a commit it already performed
Within a step, the executor SHALL NOT perform an action that commits — a `click`, or a `press` of a key that activates a control — whose action, target and unresolved value match one it has already performed successfully in that same step. The attempt SHALL be refused rather than performed, the refusal SHALL be returned to the model as that action's result together with the reason, and it SHALL count as one failed attempt against the existing per-step retry budget.

Two actions match when their action, unresolved value and target are the same, where a target is identified by the role and accessible name the snapshot shows for the ref acted on (its inline text when it has no name), the name compared case-insensitively with runs of whitespace collapsed. The ref itself SHALL NOT identify a target, because an element the application re-renders gets a new ref.

A press that activates a control SHALL be identified as the click it stands for, and SHALL match that click in both directions. A press that names no key, or an empty one, is a press of Enter.

- Enter or Space on a button is the click of that button. This includes a press with no target while a button the snapshot shows has the focus.
- Enter in an input that belongs to a form is the click of that form's default submit button, the first submit button the form owns, when that button is enabled and the snapshot shows it. Which button that is SHALL be asked of the page at the moment of the press, for the field the press names or, for a press with no target, the focused element. It SHALL NOT be inferred from roles, names or position in the snapshot.

A press SHALL be refused as a repeat when the click it stands for already succeeded in the step. A press that was performed SHALL be recorded as that click only when it clicked the button or submitted the button's form, which the executor SHALL ask the page after the press: Enter in a field whose own handler takes the key submits nothing, and SHALL NOT make a later click on the button a repeat.

Where the page gives no such button (the field has no form, the form has no submit button or a disabled one, the button is not in the snapshot, or the page could not be asked within a bounded time), the press SHALL be identified by its own action, target and key, as before, and SHALL be performed or refused on that identity alone. Failing to find the button SHALL NOT fail the step.

A press of Enter SHALL NOT be refused as a repeat of a click when the field it is pressed in was not on the page that click was last decided on, and no named field of that page is on the current one: that is the next page of a form, as in a sign-in that asks for the email and then the password. The field is the press's target, or for a press with no target the field the step's last successful action filled. Where the field has no name, or that earlier page shows a field with no name, the press SHALL be refused.

The record of successful actions SHALL be scoped to the step and reset at every step boundary. It SHALL hold the unresolved value, so that a `{{env.*}}` placeholder is compared as written and no substituted secret is retained.

This requirement is deliberately about repetition, not about mutation: the executor cannot tell from a role and an accessible name whether an action writes to the application, and does not attempt to. It applies to the whole step and not only to recovery after a failed judgment, because the duplicate commit does not require a judgment to have failed — the trigger is a page that has lost the evidence of what was done to it.

One repeat SHALL be performed: a commit that follows its own previous success in the step, with no other action succeeding in between, when the snapshot the model decided it on differs, refs aside, from the one that previous success was decided on. A step that pages through a tour or a wizard needs that, and the measured duplicates each performed another action in between to restore the form.

That repeat SHALL NOT be performed when the page came back reset: a field that held a value in the snapshot the previous success was decided on is in the latest snapshot, under the same role and name, with no value. A form that returns emptied is the page a submit leaves behind, not a next page. A field with no name SHALL NOT decide this.

#### Scenario: A commit is not repeated
- **WHEN** the model proposes a `click` identical to one that already succeeded in the same step
- **THEN** the click is not performed, the model is told it was refused and why, and one failed attempt is spent

#### Scenario: A text hint does not disguise a repeat
- **WHEN** a step has clicked button "Add note", and the model proposes the same ref again with different words for it
- **THEN** the second click is refused, because the target is identified by what the snapshot shows, not by what the model wrote

#### Scenario: Text still identifies a target that has nothing else
- **WHEN** a step has clicked an element whose snapshot line has no accessible name and the inline text "Save", and the model proposes an element whose line shows "Save as draft"
- **THEN** the second click is performed, because for such an element its inline text stands in for the name

#### Scenario: A re-rendered control is the same target
- **WHEN** a step has clicked button "Add note", the application re-renders it under a new ref, and the model proposes clicking it again
- **THEN** the second click is refused, because the snapshot shows the same role and name

#### Scenario: A name differing only in case or spacing is the same target
- **WHEN** a step has clicked button "Add note", and the snapshot later shows button "add  note"
- **THEN** a click on it is refused

#### Scenario: A repeat with no failed judgment is still refused
- **WHEN** a step commits, re-fills a field, and proposes the identical commit again, with no assertion between them
- **THEN** the second commit is still refused, because nothing about a failed judgment is required for the duplicate to occur

#### Scenario: Restoring preconditions is still allowed
- **WHEN** the model navigates back to a form, or fills a field again, before proposing the repeated commit
- **THEN** those actions are performed as before, and only the repeated commit is refused

#### Scenario: A key that navigates is not a commit
- **WHEN** a step presses a key that moves focus or dismisses, such as `Tab` or `Escape`, more than once
- **THEN** every press is performed, because only keys that activate a control commit

#### Scenario: A repeat in a later step is unaffected
- **WHEN** a step ends and a subsequent step performs an action identical to one performed earlier in the test
- **THEN** it is performed, because the record is scoped to a single step

#### Scenario: Refusal cannot loop
- **WHEN** the model keeps proposing refused actions
- **THEN** the failed attempts accumulate and the step fails on the existing retry budget

#### Scenario: A control that moves the page may be pressed again
- **WHEN** a step clicks button "Next", the page's tour counter moves from "1 of 8" to "2 of 8", and the model proposes clicking "Next" again with nothing in between
- **THEN** the click is performed

#### Scenario: Something done in between closes the exception
- **WHEN** a step clicks button "Add note", fills the note field again, and proposes clicking "Add note" again, on a page that changed
- **THEN** the click is refused

#### Scenario: A press that did not move the page is still refused
- **WHEN** a step clicks a button and the next snapshot, refs aside, is identical to the one before it
- **THEN** clicking the same button again is refused

#### Scenario: Enter in the form after its button was clicked
- **WHEN** a step has clicked button "Add note", the form comes back empty, the model fills the note field again and proposes pressing Enter in it
- **THEN** the press is refused as a repeat of the click on button "Add note", and the refusal names that button

#### Scenario: Enter with no target, in the focused field
- **WHEN** a step has clicked button "Add note", the note field has the focus, and the model proposes a press of Enter with no target
- **THEN** the press is refused, because the focused field's form has "Add note" as its default submit button

#### Scenario: The button after Enter submitted the form
- **WHEN** a step has pressed Enter in the note field, fills it again, and proposes clicking button "Add note"
- **THEN** the click is refused, because the press was recorded as that button's click

#### Scenario: Enter on the button itself
- **WHEN** a step has clicked button "Add note" and the model proposes pressing Enter or Space on button "Add note"
- **THEN** the press is refused

#### Scenario: Enter in a field of another form
- **WHEN** a step has clicked button "Add note", and the model proposes pressing Enter in a search field whose form's submit button is "Search"
- **THEN** the press is performed

#### Scenario: A field with no form
- **WHEN** a step has clicked a button, and the model proposes pressing Enter in a field that belongs to no form
- **THEN** the press is identified by its own target and performed, as before

#### Scenario: The same button again on a form that came back empty
- **WHEN** a step clicks button "Add note" on a page whose note field holds "Check the invoice", the page comes back with the note field empty, and the model proposes clicking "Add note" again with nothing in between
- **THEN** the click is refused

#### Scenario: A field that keeps its value does not close the exception
- **WHEN** a step clicks button "Load more" on a page whose search field holds "invoice", the list grows, the search field still holds "invoice", and the model proposes clicking "Load more" again with nothing in between
- **THEN** the click is performed

#### Scenario: A press with no key
- **WHEN** a step has clicked button "Add note", refills the field, and the model proposes a press that names no key
- **THEN** it is refused as Enter would be

#### Scenario: Enter that the field took for itself
- **WHEN** a step presses Enter in an autocomplete field inside a form, the field's own handler takes the key and the form's "Save" button is not clicked, and the model then clicks "Save"
- **THEN** the click is performed, because the press did not click the button

#### Scenario: A disabled default button
- **WHEN** the model proposes Enter in a field whose form's first submit button is disabled
- **THEN** the press is identified by its own target, because Enter there submits nothing

#### Scenario: Enter with the focus on a button
- **WHEN** a step has clicked button "Save", the button keeps the focus, and the model proposes a press of Enter or Space with no target
- **THEN** the press is refused as a repeat of the click on "Save"

#### Scenario: Enter on the next page of a form
- **WHEN** a step fills "Email" and presses Enter, which clicks "Next", then on the page that follows fills "Password" and proposes Enter in it, which would click "Next" again
- **THEN** the press is performed, because "Password" was not on the page "Next" was last pressed on

#### Scenario: A field the same form gained
- **WHEN** a step has clicked button "Add note" on a page with a "Note" field, the page comes back with "Note" and a new "Tags" field, and the model proposes Enter in "Tags"
- **THEN** the press is refused, because "Note" is still on the page

#### Scenario: A key handler that submits the form itself
- **WHEN** a step presses Enter in a field whose handler takes the key and asks the form to submit, and the model then refills the field and clicks the form's button
- **THEN** the click is refused, because the press submitted the button's form

#### Scenario: Two buttons behind one key
- **WHEN** a step has clicked "Add note", presses Enter in a search field, which clicks "Search", and then proposes Enter where the page names "Add note"
- **THEN** the press is refused, because the two presses activate different buttons

#### Scenario: A wizard paged with Enter ends on another button
- **WHEN** a step presses Enter, which clicks "Continue", the page moves, and the model proposes Enter again where the page names "Finish", not yet activated in the step
- **THEN** the press is performed

#### Scenario: The button is found one time and not the next
- **WHEN** a step presses Enter twice in a row on a page that moved, and the page names a button for only one of the two presses
- **THEN** the second press is performed, as it was before

### Requirement: The model recovers with the step's own history in view
The model SHALL receive, on every iteration of a step, the actions already performed successfully in that step together with their results, and every check of that step that failed after its re-observation together with the judge's reason, in the order they happened, presented as a record of what it has done and not as instructions. After a successful action, the record SHALL say what changed on the page between the snapshot the action was chosen on and the next one, compared as masked text without refs: that nothing changed, or the changed lines when there are four or fewer. The record SHALL be scoped to the current step, and every value in it SHALL pass through the run-wide mask exactly as the snapshot and the last result already do. The judge's record SHALL NOT include the failed checks or the notes.

#### Scenario: An action whose evidence the page no longer shows
- **WHEN** an action succeeds and the page that follows it no longer shows that it happened — a submit followed by a redirect back to the same page with the form reset
- **THEN** the model still sees that the action was performed and succeeded, rather than inferring from the page alone that nothing has happened

#### Scenario: A failed check is in the record
- **WHEN** a check of the step fails on a settled page and the model is asked for the next action
- **THEN** the record lists that check and the judge's reason after the actions that preceded it

#### Scenario: An action that changed nothing
- **WHEN** an action succeeds and the next snapshot has no line the previous one did not have, and lacks none it had
- **THEN** the record's entry for that action says the page did not change at all

#### Scenario: An action that changed a few lines
- **WHEN** an action succeeds and between one and four lines of the snapshot changed
- **THEN** the record's entry for that action lists those lines, and a ref renumbered between the two snapshots is not counted as a change

#### Scenario: An action that changed the page
- **WHEN** an action succeeds and more than four lines of the snapshot changed
- **THEN** the record's entry carries no note

#### Scenario: The judge's record is unchanged
- **WHEN** a check of the step has failed and another is judged
- **THEN** the judge receives only the actions performed successfully and their results, without the failed check and without any note

#### Scenario: The record is masked
- **WHEN** an action carried a value the run has registered as secret, or a line a note lists showed one
- **THEN** the record shows it redacted, on the same boundary as every other prompt input

#### Scenario: The record does not cross steps
- **WHEN** a new step begins
- **THEN** the record is empty

### Requirement: A judgment is made with the step's record in view
The judge SHALL receive, alongside the step and the model's expectation, the actions already performed successfully in that step together with their results — the same record the model receives, scoped to the step and masked on the same boundary.

The record SHALL be presented as what was done, and SHALL NOT be treated as evidence that the step's outcome holds. An action reported as successful establishes that it was attempted and what it produced; the snapshot remains the only evidence of what is now true.

#### Scenario: An outcome the page can no longer show
- **WHEN** an action succeeds and the page that follows it cannot show that it happened — a navigation the server redirected, a submit answered by a redirect back to a reset form
- **THEN** the judgment is made knowing the action was performed and where it led, rather than inferring from the page alone that it did not happen

#### Scenario: The record does not pass a step on its own
- **WHEN** the record shows a successful action but the snapshot does not show the step's outcome
- **THEN** the judgment still fails, because the record says what was attempted and not what is true

#### Scenario: The record is masked
- **WHEN** an action carried a value the run has registered as secret
- **THEN** the judge sees it redacted, on the same boundary as the snapshot

#### Scenario: The record does not cross steps
- **WHEN** a new step begins
- **THEN** the record the judge receives is empty

#### Scenario: Re-observation sees it too
- **WHEN** a failed judgment is re-evaluated against a freshly settled page
- **THEN** that judgment receives the same record

### Requirement: A typed value must come from the test or the application
The executor SHALL NOT perform a `fill` or `select` whose value is traceable to none of: an `{{env.*}}` placeholder the step being executed references, the text of that step, any accessibility snapshot shown to the model during that step, or a value the model already typed successfully in that step. The attempt SHALL be refused rather than performed, the refusal SHALL be returned to the model as that action's result together with the sources it may draw from, and it SHALL count as one failed attempt against the existing per-step retry budget.

A value SHALL be refused when it references any `{{env.*}}` variable the step does not reference, whatever else the value contains. Variable names SHALL be compared exactly, without case folding, since two names differing only by case are two different variables. What counts as a referenced variable SHALL be decided by the same rule that governs substitution and masking, so that a value cannot be substituted under one definition of a placeholder and admitted under another.

A value referencing only variables the step names SHALL be admitted without any text comparison, since substitution happens after this point and a masked value could match neither the step nor the page.

Comparison of all other values SHALL be made against the **masked** snapshot text — what the model was actually shown — and SHALL be case-insensitive with runs of whitespace collapsed. No further normalization SHALL be applied.

The record of snapshots and typed values SHALL be scoped to the step and reset at every step boundary. The set of referenced variables SHALL be taken from the step being executed alone, not from other steps of the test or of the run.

This requirement SHALL apply regardless of the language a step is written in, because it compares text rather than parsing grammar. It does not replace the authoring warning, which predicts the same defect before a run at the cost of being English-only.

`press` and `navigate` SHALL NOT be refused by this rule: a `press` value is a key name rather than free text, and a `navigate` value is already constrained by the trust boundary.

#### Scenario: An invented value is refused
- **WHEN** the step is `fill the note field` and the model proposes a `fill` with a value appearing in neither the step nor any snapshot shown
- **THEN** the fill is not performed, the model is told it was refused and which sources it may use, and one failed attempt is spent

#### Scenario: A placeholder the step never named is refused
- **WHEN** the step is `fill the Password field`, naming no variable, and the model proposes `{{env.ACTUAL_PASSWORD}}`
- **THEN** the fill is refused, because a variable the step does not reference is one the test never pointed at that field

#### Scenario: A placeholder the step named is performed
- **WHEN** the step is `fill the Password field with {{env.TEST_PASSWORD}}` and the model proposes that placeholder
- **THEN** the fill is performed and substitution proceeds, without any text comparison

#### Scenario: A substituted value is always a masked value
- **WHEN** a value is admitted because the step references its variables
- **THEN** those variables were registered for masking from that same step text, so no substituted value can reach a prompt or a report unredacted

#### Scenario: Variable names are compared exactly
- **WHEN** the step references `{{env.TOKEN}}` and the model proposes `{{env.token}}`
- **THEN** the fill is refused, because they name different variables

#### Scenario: A value embedding a placeholder is judged by the same rule
- **WHEN** a value contains a placeholder alongside other text, such as `Bearer {{env.TOKEN}}`
- **THEN** its variables are subject to the same requirement as a value that is only a placeholder

#### Scenario: A value read from a page earlier in the step is performed
- **WHEN** the model is shown an order number on one page, navigates to another, and types that order number
- **THEN** the fill is performed, because the value appeared in a snapshot shown during this step

#### Scenario: Case and spacing differences are not inventions
- **WHEN** the step names `Order not received` and the model types `order not  received`
- **THEN** the fill is performed

#### Scenario: A value the model already typed may be typed again
- **WHEN** a submit is answered by a redirect that empties the form, and the model re-types the value it used earlier in the step
- **THEN** the fill is performed, because that value passed this check when it was first typed

#### Scenario: The record does not cross steps
- **WHEN** a later step types a value that appeared only in an earlier step's snapshot
- **THEN** it is refused, because the record is scoped to a single step

#### Scenario: Refusal cannot loop
- **WHEN** the model keeps proposing values it cannot source
- **THEN** the failed attempts accumulate and the step fails on the existing retry budget

### Requirement: A judgment is a decision, not a sample
The model call that judges a step SHALL be made with `temperature: 0`. The calls that choose the next action and that draft a test SHALL NOT be pinned, because their latitude is what re-resolves an element the test's author did not anticipate.

#### Scenario: Judging is pinned
- **WHEN** a step's expectation is judged against a snapshot
- **THEN** the call carries `temperature: 0`

#### Scenario: Acting is not pinned
- **WHEN** the model is asked for the next action, or for a test draft
- **THEN** the call carries no temperature, and the provider's default applies

#### Scenario: The same page reaches the same verdict
- **WHEN** the same expectation is judged twice against the same snapshot and history
- **THEN** the two calls are identical in everything the model receives, including the temperature

### Requirement: The limit of the guarantee is documented
The documentation SHALL state that pinning narrows verdict variance and does not make a run reproducible, naming provider batching and gateway routing as what remains.

#### Scenario: A reader looks for a repeatability guarantee
- **WHEN** the reader reaches what the documentation says about verdicts
- **THEN** it says the judgment is pinned, and that identical output across runs is not guaranteed

### Requirement: An obstructed action is reported as an obstruction, not as a bad target
When an action fails because another element received the pointer event aimed at its target, the executor SHALL report that failure as an obstruction rather than as a resolution failure. The result returned to the model SHALL state that the target was found and is actionable, SHALL name the element that took the event, and SHALL give the ways to clear it: the overlay's own control as it appears in the accessibility snapshot, or a targetless `Escape`. The result SHALL state that retrying the same target under a different name cannot help.

This SHALL apply to every action performed against a resolved element — `click`, `hover`, `fill`, `select`, and a `press` carrying a target — since all of them wait for the same actionability. An error arising from any other cause SHALL reach the model unchanged.

The obstruction SHALL be reported, never cleared by the executor. Dismissing an overlay SHALL remain an action the model chooses and the step records, because an overlay may be the subject of the test rather than an obstacle to it.

The failure SHALL cost one failed attempt against the existing per-step retry budget, exactly as any other action failure does.

#### Scenario: A backdrop over the target is named
- **WHEN** a `click` resolves its target, the element is visible and stable, and a modal backdrop receives the pointer event
- **THEN** the result tells the model the target is fine, names the intercepting element, and offers the overlay's own control or `Escape`

#### Scenario: Re-targeting is named as the move that cannot help
- **WHEN** an action is reported as obstructed
- **THEN** the result says so explicitly, so that choosing a different accessible name for the same target is not the model's reading of the failure

#### Scenario: A fill blocked by an overlay reads the same as a blocked click
- **WHEN** a `fill`, a `select` or a `hover` fails for the same reason
- **THEN** it is translated identically, because the guarantee is over the action path rather than over one action

#### Scenario: An unrelated failure is untouched
- **WHEN** an action fails because the element was never found, or for any reason carrying no interception
- **THEN** the error reaches the model exactly as before

#### Scenario: The obstruction is not cleared for the model
- **WHEN** an action is blocked by a dialog
- **THEN** the executor performs no dismissal of its own, and the page is unchanged except by actions the model chose

### Requirement: A step closes on what was done, not on being declared done
The executor SHALL NOT close a step on a `done` action when no action succeeded during that step. The attempt SHALL be refused rather than performed, the refusal SHALL be returned to the model as that action's result together with the reason, and it SHALL count as one failed attempt against the existing per-step retry budget.

An action counts only when it succeeded: an action that raised is not evidence that anything happened. A passing assertion closes the step before `done` is reachable, so this requirement needs no separate rule for verification steps — a step that verified nothing and a step that did nothing are the same case.

The refusal SHALL state what closes a step instead: a step whose outcome already holds is closed by **asserting that it holds**, which the judge decides against the page, rather than by declaring the step complete. The executor cannot distinguish "there was nothing to do" from "this could not be done", and SHALL NOT try — it requires the outcome to be shown rather than stated.

This requirement applies to setup steps on the same terms as ordinary ones, because everything after a setup step proceeds on a precondition it was supposed to establish.

#### Scenario: A step whose target does not exist does not pass
- **WHEN** a step names a control the page does not have, and the model answers `done` saying the step cannot be completed
- **THEN** the step fails rather than passing, so its priority weight does not reach the score

#### Scenario: An action that succeeded closes the step
- **WHEN** a step fills a field successfully and the model then answers `done`
- **THEN** the step closes as before

#### Scenario: A failed action is not evidence
- **WHEN** an action raises, and the model answers `done` on the next turn
- **THEN** the `done` is refused, because nothing succeeded during the step

#### Scenario: An outcome that already holds is asserted, not declared
- **WHEN** a step asks for something the page already satisfies and the model asserts that it holds
- **THEN** the assertion is judged against the page and closes the step normally

#### Scenario: A model that insists terminates on the retry budget
- **WHEN** the model answers `done` repeatedly with nothing succeeding
- **THEN** the failed attempts accumulate and the step fails on the existing retry budget, with the refusal as its reason

#### Scenario: A setup step is held to the same rule
- **WHEN** a setup step accomplishes nothing and the model answers `done`
- **THEN** it is refused on the same terms, because the steps after it depend on the precondition it did not establish

### Requirement: The mask compares by normalization, not by byte equality
The run-wide mask SHALL redact any occurrence of a registered value that matches it **case-insensitively, with runs of whitespace matched as runs of whitespace** — the same normalization this specification already applies when deciding whether a typed value came from the application. The literal and percent-encoded forms SHALL keep being redacted, so nothing masked today stops being masked. Any character of the value MAY be percent-encoded as UTF-8 where others are not, a space MAY be `+`, and a backslash MAY be `/`, since an address is written in all of these ways; none of them SHALL count as a near-miss. The forms the accessibility snapshot itself prints a value in, with `"` and `\` escaped and `'` doubled, SHALL be redacted too, and SHALL NOT count as a near-miss.

No further normalization SHALL be applied, and no catalogue of application-side transforms SHALL be maintained. A value the application re-encodes, hashes or truncates produces a string this comparison cannot recognise, and that limit is stated rather than papered over.

The comparison SHALL be a property of the mask itself, so every channel it already covers — the snapshot, the action record, the last result, the step text, the failure reason, the reports — gains it at once, rather than being widened at one call site.

#### Scenario: A value the page uppercased is still redacted
- **WHEN** a test fills a field from `{{env.PROBE_SECRET}}` whose value is `hunter2`, and the application echoes `Unknown promo code "HUNTER2".`
- **THEN** the snapshot crossing into the prompt reads `Unknown promo code "[redacted PROBE_SECRET]".`

#### Scenario: Spacing differences do not defeat it
- **WHEN** a registered value contains a space and the page renders it with different whitespace between the same words
- **THEN** the occurrence is redacted

#### Scenario: Every previously masked form stays masked
- **WHEN** a value appears byte-identically, or percent-encoded in a resolved URL
- **THEN** it is redacted exactly as before

#### Scenario: An unrecognisable transform is not claimed
- **WHEN** the application renders a registered value base64-encoded or hashed
- **THEN** the mask does not redact it, and the documentation says this is the boundary

#### Scenario: The snapshot's own escaping
- **WHEN** a button is named by a registered value `pa"ss`, which the snapshot prints as `button "pa\"ss"`
- **THEN** it reads `button "[redacted NAME]"`, and the run does not warn that the application reformatted the value

#### Scenario: An address is no near-miss
- **WHEN** a form sends a registered value `a b` and the address reads `/f?q=a+b`
- **THEN** it reads `/f?q=[redacted NAME]`, and the run does not warn that the application reformatted the value

#### Scenario: A page made to slow the mask
- **WHEN** a page repeats the characters of a registered value, or their encodings, thousands of times without holding the value
- **THEN** the time to mask it does not multiply with each repetition

#### Scenario: Two values that both match
- **WHEN** one variable holds `corp/ana`, another holds `corp\ana`, and the page shows `corp/ana`
- **THEN** it is redacted under the name of the first, whichever was registered first

#### Scenario: Two values that overlap
- **WHEN** one registered value is found inside, or across the edge of, another found in the same text
- **THEN** the label names the longer find, and everything either find covers is redacted

### Requirement: A near-miss is reported once, by variable name
When the mask redacts an occurrence that its literal comparison alone would have missed, the run SHALL report it: the application returned that secret in a form differing from the value supplied, it was redacted, and a form this tool cannot recognise would not have been.

The report SHALL name the `{{env.*}}` variable and SHALL NOT contain the value in any form — neither the value supplied nor the form found on the page. It SHALL appear at most once per variable per run, however many occurrences were redacted. A run in which the widened comparison changed nothing SHALL say nothing, so the signal means what it says.

A near-miss SHALL NOT change the outcome of any step or the exit code: the application's formatting is not a test failure.

#### Scenario: The author is told which variable to look at
- **WHEN** a run redacts an occurrence found only by the widened comparison, for `{{env.PROBE_SECRET}}`
- **THEN** the run reports that `PROBE_SECRET` was returned in a different form, without printing either form of the value

#### Scenario: Silence is the common case
- **WHEN** every redaction in a run was a literal match, or no registered secret appeared on any page
- **THEN** nothing is reported about near-misses

#### Scenario: One line per variable, not one per occurrence
- **WHEN** the same variable's value is redacted by the widened comparison in twenty snapshots across three tests
- **THEN** it is reported once

#### Scenario: A near-miss is not a failure
- **WHEN** a run reports a near-miss and every test passes
- **THEN** the score and the exit code are what they would have been without it

### Requirement: A redaction names the variable it came from
The run-wide mask SHALL replace each registered value with a label naming the `{{env.*}}` variable it came from, `[redacted NAME]`, rather than one token shared by every secret. Occurrences of the same registered value SHALL receive the same label, and occurrences of different values SHALL receive different labels, so that whether two masked texts refer to the same value is preserved while the value is not.

A value registered without a variable name SHALL be replaced with `[redacted]`. The label SHALL contain the variable's name and nothing derived from the value: no length, no prefix, no hash.

#### Scenario: A true assertion on a secret passes on its merits
- **WHEN** `PROBE_SECRET=HUNTER2` is typed into the promo field, the page shows `Unknown promo code "HUNTER2".`, and a step verifies that the status reads `Unknown promo code "HUNTER2".`
- **THEN** the judge is shown `[redacted PROBE_SECRET]` in both the step and the page, and can match them

#### Scenario: A false assertion on another secret cannot pass by masking
- **WHEN** `OTHER_SECRET=SAVE99` is also registered, and a step verifies that the status reads `Unknown promo code "SAVE99".` while the page shows `Unknown promo code "HUNTER2".`
- **THEN** the judge is shown `[redacted OTHER_SECRET]` in the step and `[redacted PROBE_SECRET]` on the page, and the two do not match

#### Scenario: The value never appears
- **WHEN** any text containing a registered value is masked
- **THEN** the result contains the variable's name and no form of the value

### Requirement: A redaction label is not a typeable value
A `fill` or `select` action whose value contains a redaction label SHALL be refused, whatever else the value contains. The label is present on the page the model read, so the executor's source check alone would admit it; it is a mask artifact and never a value the application should receive.

The refusal SHALL tell the model that a label stands for a withheld value, and that a value from `{{env.*}}` is entered by the placeholder the step names.

#### Scenario: A copied label is not typed
- **WHEN** the model proposes to fill a field with `[redacted PROBE_SECRET]` copied from the snapshot
- **THEN** the action is refused before reaching the page, and the refusal explains why

#### Scenario: The placeholder still works
- **WHEN** the step names `{{env.PROBE_SECRET}}` and the model fills the field with `{{env.PROBE_SECRET}}`
- **THEN** the action is admitted and the real value is typed, as before

### Requirement: The judge reads a placeholder as its label
Before a judgment, every `{{env.NAME}}` placeholder in the step, the model's expectation and the step's record SHALL be rewritten as the label the mask gives that variable's value, `[redacted NAME]`, so that the step and the page are compared in one vocabulary. The rewrite SHALL happen inside the judgment itself, so every caller of it gets the same view.

The rewrite SHALL apply only to what the judge reads. What the executor's model reads, and the value it types, SHALL be unchanged.

#### Scenario: A step naming one secret is not satisfied by a page showing another
- **WHEN** a step verifies the account menu shows `{{env.TEST_OTHER}}`, and the menu shows the value of `TEST_EMAIL`
- **THEN** the judge reads `[redacted TEST_OTHER]` in the step and `[redacted TEST_EMAIL]` on the page, and the step fails

#### Scenario: A step naming the secret the page shows still passes
- **WHEN** a step verifies the account menu shows `{{env.TEST_EMAIL}}`, and the menu shows that value
- **THEN** the judge reads `[redacted TEST_EMAIL]` on both sides, and the step passes

#### Scenario: The executor still types the placeholder
- **WHEN** a step fills a field with `{{env.TEST_PASSWORD}}`
- **THEN** the executor's model is shown the placeholder and the real value is typed, as before

### Requirement: A step naming one secret cannot pass on a page showing only another
A judgment SHALL NOT pass a step that names a redacted value `[redacted X]` when that label appears neither in the snapshot, nor in the step's own record, nor among the variables used in the actions of the test's earlier steps, and the snapshot shows a different label. The variables used earlier SHALL be handed to the judgment by name only, from the masked record, and SHALL NOT enter the model's prompt. In that state the only thing on the page that could stand for X is another secret, which is the mistake this rules out; the step SHALL fail with a reason saying so, naming both labels.

The check SHALL be made on the step as the judge reads it, after placeholders are rewritten as labels, and SHALL apply to every judgment. It SHALL NOT apply when the snapshot shows no other label, so a step asserting that a secret is absent from a page showing none is judged as before.

#### Scenario: Another secret on the page does not satisfy the step
- **WHEN** a step verifies the account menu shows `{{env.TEST_OTHER}}`, the menu shows `[redacted TEST_EMAIL]`, and the judge's verdict is PASS
- **THEN** the step fails, with a reason naming `[redacted TEST_OTHER]` and `[redacted TEST_EMAIL]`

#### Scenario: A secret the step itself typed is found in its record
- **WHEN** a step types `{{env.TEST_EMAIL}}` into a login form, submits it, and verifies the dashboard is shown, and the dashboard shows `[redacted TEST_PASSWORD]` somewhere but not the email
- **THEN** the check does not fail the step, because `[redacted TEST_EMAIL]` is in the step's own record

#### Scenario: A page with no other secret is judged as before
- **WHEN** a step verifies `{{env.TEST_PASSWORD}}` is not shown, and the snapshot carries no redaction label at all
- **THEN** the judge's verdict stands

#### Scenario: A secret typed in an earlier step is accounted for
- **WHEN** an earlier step filled the password field with `{{env.DEMO_PASSWORD}}`, and a later step says "log in with {{env.DEMO_EMAIL}} and {{env.DEMO_PASSWORD}} and verify the page shows a welcome heading" on a page already showing it and `[redacted DEMO_EMAIL]`
- **THEN** the check does not fail the step, and the judge's verdict stands

#### Scenario: A secret used nowhere in the test is still caught
- **WHEN** earlier steps typed `{{env.TEST_EMAIL}}` and `{{env.TEST_PASSWORD}}`, and a step verifies the account menu shows `{{env.TEST_OTHER}}` on a page showing `[redacted TEST_EMAIL]`
- **THEN** the step fails, as before

### Requirement: A step is judged on the state it asks for, not on its action
A judgment SHALL decide whether the state a step asks for holds on the page, and SHALL NOT require evidence that the step's action was performed. An outcome that already held before the step acted, whether an earlier step or the application produced it, SHALL pass. An outcome that is an absence (something gone, closed, dismissed or removed) SHALL be satisfied by that thing being absent from the snapshot, and an element the step does not name SHALL NOT count for or against it.

The judgment SHALL state that outcome first, as a sentence about the page with the step's action removed, before its reason and its verdict.

The means by which a step reaches its outcome SHALL NOT be checked. A snapshot records a state, not the path to it. The authoring reference SHALL say so, and that a step whose means matters names what the means leaves on the page.

#### Scenario: A dialog already gone passes a step that dismisses it
- **WHEN** a step asks to dismiss the cookie consent dialog by clicking "Me want it!" and verify it is gone, and the snapshot shows no consent dialog because an earlier step dismissed it
- **THEN** the step passes, although this step clicked nothing

#### Scenario: A dialog still shown fails the same step
- **WHEN** the same step is judged on a snapshot that still shows the consent dialog, whatever the model's claim says
- **THEN** the step fails

#### Scenario: Closing a different dialog does not satisfy the step
- **WHEN** the step's record shows the Welcome banner was closed, and the snapshot still shows the consent dialog
- **THEN** the step fails, because the dialog the step names is present

#### Scenario: The outcome is stated before the verdict
- **WHEN** any judgment is made
- **THEN** its response gives the step's outcome as a sentence about the page before it gives its reason and its verdict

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

### Requirement: A value counts only in the place the step names
When a step names where its outcome must appear (in the confirmation, in a list, in the cart, for one order), that place SHALL be part of the outcome the judgment decides. A value shown only somewhere else on the page SHALL NOT satisfy the step, whatever the model's claim calls that other place. A step that names no place SHALL be judged as before.

#### Scenario: The value is mentioned elsewhere
- **WHEN** a step verifies order number `#BP-1001` in the confirmation message, and the confirmation shows `#BP-1002` while another paragraph mentions `#BP-1001` as a previous order
- **THEN** the step fails

#### Scenario: The claim renames the other place
- **WHEN** the same page is judged with a claim that calls the previous-order paragraph "the confirmation message"
- **THEN** the step still fails, because the claim does not decide which element the step names

#### Scenario: Another value elsewhere does not hurt
- **WHEN** the confirmation shows `#BP-1001` and another paragraph mentions `#BP-0998` as a previous order
- **THEN** the step passes

### Requirement: The record names the element acted on
A result line, the step's record and the reports SHALL describe a targeted action by the role and accessible name the snapshot showed for the ref acted on, not by the words the model used. The names SHALL be taken from the masked snapshot, so no secret enters the record.

#### Scenario: The log names what was clicked
- **WHEN** a click resolves its ref to button "Checkout"
- **THEN** the result line says it clicked button "Checkout"

### Requirement: Only the executor sees refs
The snapshot given to the judge and to the planner SHALL carry no refs. They choose no element, and the judge corpus's stored snapshots have none.

#### Scenario: The judge reads no ids
- **WHEN** a step is judged
- **THEN** the snapshot in the judge's prompt contains no `[ref=` marker

### Requirement: A fail with nothing done is checked against a page still rendering
When the model answers `fail` in a step in which no action has yet succeeded, the executor SHALL, at most once per step, watch the page for a bounded time before accepting it. If the page, refs aside, differs from the snapshot the `fail` was decided on, the `fail` SHALL NOT be accepted: the model SHALL be asked again on the current page and told why, and the record SHALL show the second look. If the page does not change within the bound, the `fail` SHALL be accepted without another model call.

#### Scenario: A page still rendering is looked at again
- **WHEN** the model answers `fail` on the first snapshot of a step because a button is not there yet, and the button appears a second later with no network activity
- **THEN** the model is asked again on the page with the button, and the record shows the `fail` was not accepted because the page changed

#### Scenario: A still page fails as before
- **WHEN** the model answers `fail` with nothing done, and the page does not change
- **THEN** the step fails with the model's reason, and no further model call is made for it

#### Scenario: A fail after an action is accepted at once
- **WHEN** the model answers `fail` after an action in the step succeeded
- **THEN** the step fails without watching the page

#### Scenario: Only once per step
- **WHEN** the model answers `fail` again after its first `fail` was not accepted
- **THEN** the second `fail` is accepted without watching the page

### Requirement: A done on a step that asks for a check is judged

When the model answers `done` on a step whose text contains a verification clause after its first clause (a check verb introduced by `and`, `then`, a comma or a semicolon), the executor SHALL NOT close the step on the `done`. It SHALL judge the step with the `done`'s reasoning as the claim, by the same procedure as an `assert`, re-observation on a failed judgment included. A passing judgment SHALL close the step. A failing one SHALL count as one failed attempt, with the judge's reason returned to the model.

A step whose text contains no such clause SHALL close on `done` as before, and a step that starts with a check verb SHALL keep refusing `done`.

#### Scenario: An act-and-verify step closed on done is judged
- **WHEN** a step says "save the transaction by clicking "Add" and verify the first transaction has payee "Home Depot"", the click succeeds, and the model answers `done` saying the first row shows Home Depot
- **THEN** the step is judged against the page with that sentence as the claim, and closes only if the judgment passes

#### Scenario: A failing judgment of a done is a failed attempt
- **WHEN** the judgment of such a `done` fails on the re-observed page as well
- **THEN** the step does not close, one failed attempt is counted, and the judge's reason is the model's next result

#### Scenario: A step that names only an action closes as before
- **WHEN** a step says "fill the note field with Check the invoice", the fill succeeds, and the model answers `done`
- **THEN** the step closes without a judgment

#### Scenario: A step that only verifies still refuses done
- **WHEN** a step begins with "verify" and the model answers `done`
- **THEN** the `done` is refused as before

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

### Requirement: A native dialog is shown to the model and answered by it
The executor SHALL NOT let a native browser dialog (`alert`, `confirm`, `prompt`, `beforeunload`) be answered without an action of the model. While one is open, the snapshot SHALL be the dialog: its kind, its message, and its controls, each with a ref that cannot be taken for a page element's. The model SHALL answer it with `click` on one of its buttons, after a `fill` of a prompt's textbox where it needs a value, and the record SHALL name the answer given.

An action that opens a dialog SHALL be reported as succeeded when the dialog opens, naming the dialog. The remainder of that action SHALL complete after the dialog is answered and before the page is snapshotted again.

Answering a dialog SHALL NOT be a commit. In a verification step, only an `alert` SHALL be answered; a click answering any other kind of dialog there SHALL be refused as any click in a verification step is. A step SHALL NOT close on `done` while a `confirm`, `prompt` or `beforeunload` is open.

With replay on, an answer SHALL be saved with the dialog's name, and SHALL be replayed only while a dialog of that name is open. A saved action on the page SHALL NOT be replayed while a dialog is open.

A dialog still open when the test ends SHALL be dismissed before the page closes.

#### Scenario: A confirm the step accepts
- **WHEN** a step says to remove an item, the click on its Remove button opens `confirm('Remove Mechanical Keyboard from the cart?')`, and the model clicks `OK`
- **THEN** the click's result names the dialog it opened, the snapshot the model reads next is that dialog, `confirm()` returns true, and the record shows the dialog accepted

#### Scenario: A confirm the step cancels
- **WHEN** a step says to cancel the removal, and the model clicks `Cancel` in the same dialog
- **THEN** `confirm()` returns false and the record shows the dialog dismissed

#### Scenario: A prompt answered with a value
- **WHEN** a `prompt()` opens and the model fills its textbox with a value the step gives, then clicks `OK`
- **THEN** `prompt()` returns that value, and a value the step, the page and the environment never supplied is refused as in any other fill

#### Scenario: A dialog that opens on its own
- **WHEN** a dialog opens while the executor waits for the page to settle or takes a snapshot
- **THEN** the wait ends and the snapshot is the dialog

#### Scenario: A press that opens a dialog
- **WHEN** Enter in a form field submits a form that asks to confirm
- **THEN** the press returns when the dialog opens, and the checks it makes on the page afterwards run once the dialog is answered

#### Scenario: Two dialogs in one step
- **WHEN** a step removes two items and each removal opens a confirm with an `OK` button
- **THEN** the second `OK` is performed, not refused as a repeated commit

#### Scenario: A confirm in a verification step
- **WHEN** a confirm opens on its own during a verification step and the model clicks `OK`
- **THEN** the click is refused as a click in a verification step

#### Scenario: An alert in a verification step
- **WHEN** an alert opens on its own during a verification step and the model clicks `OK`
- **THEN** the alert is answered

#### Scenario: The judge reads a dialog
- **WHEN** a verification step asks that the app ask before removing the item, and the snapshot is the confirm dialog
- **THEN** the judge reads the dialog's message and buttons, without refs

#### Scenario: Done with a confirm still open
- **WHEN** the model returns `done` while a confirm the step opened is still open
- **THEN** the step is not closed, and the model is told to answer the dialog

#### Scenario: A saved answer meets another dialog
- **WHEN** a saved answer to "Remove Mechanical Keyboard from the cart?" is replayed and the dialog open says "Delete your account?"
- **THEN** the saved answer is not performed, and the model decides

#### Scenario: A saved page action meets a dialog
- **WHEN** a saved click on a page button named "OK" is replayed while a native confirm with an "OK" button is open
- **THEN** it is not performed, and the model decides

#### Scenario: A saved answer with no dialog open
- **WHEN** a saved answer is replayed and its dialog did not open
- **THEN** no page button of the same name is clicked, and the model decides

#### Scenario: A dialog left open
- **WHEN** a test ends with a dialog open
- **THEN** the dialog is dismissed and the page closes

### Requirement: A judgment on a native dialog decides only what the dialog shows
When the snapshot a judgment reads is a native dialog, as the executor shows one while it is open, the judge SHALL also state whether everything the step's outcome asks for is shown by the dialog itself (its message, its buttons, its field, that it is open) or whether any part of it concerns the page behind the dialog.

When it states the page, the judgment SHALL fail, with a reason saying that the page behind the native dialog cannot be seen until the dialog is answered. When it states the dialog, the judgment SHALL be decided as any other. This SHALL hold at every judgment that reads a native dialog: an `assert`, a judged `done`, the re-observation, and the check judged before a step fails. The login check reads the page without the dialog watch, so it never reads one.

The dialog SHALL be recognised from the snapshot's first line as the executor writes it. A judgment on any other snapshot SHALL use the same prompt and schema as before this requirement.

#### Scenario: A claim about the page, on a dialog
- **WHEN** "verify the Mechanical Keyboard is still in the cart" is judged on a snapshot showing only the native confirm "Remove Mechanical Keyboard from the cart?"
- **THEN** the judgment fails, saying the page behind the dialog cannot be seen until it is answered, whatever the claim

#### Scenario: A step about the dialog
- **WHEN** "verify the app asks before removing the Mechanical Keyboard" is judged on that same snapshot
- **THEN** the judgment is decided on the dialog, and passes

#### Scenario: A step about both
- **WHEN** a step asks that the app asks before removing the keyboard and that the keyboard is still listed, judged on that same snapshot
- **THEN** the judgment fails, because part of its outcome concerns the page

#### Scenario: An ordinary page
- **WHEN** a judgment reads a snapshot of the page, with no native dialog open
- **THEN** its prompt and schema are those used before this requirement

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

### Requirement: The agent follows a new tab and returns from a closed one
The executor SHALL hold every tab the pages of a test open. A new tab inside the allowed origins SHALL become the tab the agent reads and acts on. The executor SHALL change the current tab only after the settle wait and before a snapshot, never between a snapshot and the action decided on it. The result of the action that opened the tab SHALL say that a new tab opened and that the agent is now on it.

When the current tab closes, the current tab SHALL become the one that opened it, or the most recently current tab still open, and the result of the last action SHALL say so. When every tab of the test has closed, the step SHALL fail.

#### Scenario: A link that opens a new tab
- **WHEN** the model clicks a link with `target="_blank"` to the receipt
- **THEN** the next snapshot is of the receipt's tab, and the click's result says a new tab opened and the agent is on it

#### Scenario: A consent window that closes itself
- **WHEN** a click opens a consent window, the model clicks its "Allow", and the window calls `window.close()`
- **THEN** the next snapshot is of the page that opened it, and the click's result says the tab closed and which tab the agent is on

#### Scenario: A tab opened during an action is not followed mid-decision
- **WHEN** a tab opens after a snapshot was taken and before the action decided on it runs
- **THEN** that action runs on the tab the snapshot was taken on, and the switch happens before the next snapshot

### Requirement: The snapshot lists the tabs when more than one is open
While two or more tabs are open, the snapshot SHALL begin with a tab list: one line per tab, named by its page's title, or its URL's path when the title is empty, with the current tab marked, and each tab inside the allowed origins carrying a ref that cannot be taken for a page element's or a dialog's. With one tab open, the snapshot SHALL be unchanged.

A `click` on a tab's ref SHALL switch to that tab. A tab switch SHALL NOT be a commit, and SHALL be allowed in a verification step. Whether an action changed the page SHALL be decided on the page without the tab list.

#### Scenario: Switching back to the opener
- **WHEN** two tabs are open and the model clicks the opener's tab
- **THEN** the next snapshot is of the opener, and the click's result says the agent switched to it

#### Scenario: A verification step switches tabs
- **WHEN** a verification step names a page in another open tab and the model clicks that tab
- **THEN** the switch is performed, not refused

#### Scenario: One tab
- **WHEN** a test never opens a second tab
- **THEN** every snapshot and prompt is the same as before this change

#### Scenario: A background tab's title changes
- **WHEN** an action changes nothing on the current tab while another tab's title changes
- **THEN** the action's result says the page did not change

### Requirement: A tab outside the allowed origins is not followed or read
A new tab whose URL is outside the allowed origins SHALL NOT become the current tab, and nothing from it SHALL reach a prompt: the tab list SHALL show it without its title and without a ref. The result of the action that opened it SHALL name its origin, say it was not followed, and name `allowed_origins` as the remedy. A tab at `about:blank` SHALL be neither followed nor read until it loads a page of its own, and SHALL be listed without a title or a ref. Each tab SHALL be checked again at each snapshot, so one that returns inside the allowed origins is listed and may be followed from then on. The current tab SHALL remain bound as before: if it leaves the allowed origins, the step fails, and once the test has opened the application, a blank current page SHALL fail the step as well.

#### Scenario: A sign-in window on an undeclared provider
- **WHEN** a click opens a window at `https://accounts.example.com`, which `allowed_origins` does not list
- **THEN** the agent stays on the opener, the tab list shows the window without its title, and the click's result names the origin and `allowed_origins`

#### Scenario: A blank window an outside frame writes into
- **WHEN** a frame from an origin outside the allowed origins opens a blank window and writes into it
- **THEN** the window is not followed, and nothing written into it reaches a prompt

#### Scenario: A blank window sent to an undeclared provider
- **WHEN** a click opens a blank window that is sent a moment later to an origin outside the allowed origins
- **THEN** the agent stays on the opener and the step does not fail for it

#### Scenario: An outside window writes into its opener
- **WHEN** a window outside the allowed origins sends the tab that opened it to a blank page and writes into it
- **THEN** the step fails, and nothing written there reaches a prompt

#### Scenario: A window that returns to the application
- **WHEN** a window outside the allowed origins navigates to the application's own callback
- **THEN** the tab list shows it with its title and ref from the next snapshot on

### Requirement: Native dialogs and file choosers work in every tab
Each tab SHALL have its own dialog and file chooser watch from when the executor first sees it until it closes or the test ends. The dialog and file chooser rules SHALL apply to the current tab as they apply to a single page. A dialog in a tab the agent is not on SHALL be held, not answered, and that tab's line in the tab list SHALL say a dialog is open. A step SHALL NOT close on `done` while a `confirm`, `prompt` or `beforeunload` is open in any tab, nor on an `assert` while one is open in another tab inside the allowed origins. A dialog still open in any tab when the test ends SHALL be dismissed before the context closes.

#### Scenario: A confirm in the new tab
- **WHEN** the agent is on a tab it followed, and a click there opens `confirm()`
- **THEN** the snapshot is the dialog and the model answers it, as on the first page

#### Scenario: A dialog in another tab
- **WHEN** a dialog opens in a tab the agent is not on
- **THEN** it stays open, the tab list marks that tab, and switching to it shows the dialog

### Requirement: A replayed tab switch names its tab
With replay on, a tab switch SHALL be saved with the tab's role and name and marked as a switch, and SHALL be replayed only while exactly one tab in the list has that name. A saved page action SHALL NOT be replayed onto a tab of the list, nor a saved switch onto an element of the page.

#### Scenario: The tab is no longer there
- **WHEN** a saved switch names a tab "Receipt" and no open tab has that name
- **THEN** the replay ends and the model decides the step, as for any saved action that cannot be found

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
