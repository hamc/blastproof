## ADDED Requirements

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
