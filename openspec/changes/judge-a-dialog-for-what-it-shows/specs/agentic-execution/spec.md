## ADDED Requirements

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
