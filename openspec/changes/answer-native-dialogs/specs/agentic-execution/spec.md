## ADDED Requirements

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
