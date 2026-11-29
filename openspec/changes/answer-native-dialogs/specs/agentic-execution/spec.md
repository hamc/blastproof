## ADDED Requirements

### Requirement: A native dialog is shown to the model and answered by it
The executor SHALL NOT let a native browser dialog (`alert`, `confirm`, `prompt`, `beforeunload`) be answered without an action of the model. While one is open, the snapshot SHALL be the dialog: its kind, its message, and its controls, each with a ref that cannot be taken for a page element's. The model SHALL answer it with `click` on one of its buttons, after a `fill` of a prompt's textbox where it needs a value, and the record SHALL name the answer given.

An action that opens a dialog SHALL be reported as succeeded when the dialog opens, naming the dialog. The remainder of that action SHALL complete after the dialog is answered and before the page is snapshotted again.

Answering a dialog SHALL NOT be a commit. In a verification step, only an `alert` SHALL be answered; a click answering any other kind of dialog there SHALL be refused as any click in a verification step is.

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

#### Scenario: A dialog left open
- **WHEN** a test ends with a dialog open
- **THEN** the dialog is dismissed and the page closes
