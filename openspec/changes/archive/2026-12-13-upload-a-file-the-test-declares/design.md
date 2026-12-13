## Context

The action vocabulary is `navigate`, `click`, `fill`, `press`, `select`, `hover`, `assert`, `done` and `fail` (`src/llm/schemas.ts`). Each targeted action resolves its element by the ref of the snapshot line the model read (`resolveTarget`, `aria-ref=<ref>`) and nothing else.

Playwright offers two ways to upload. `locator.setInputFiles()` acts on an `<input type="file">`. The `filechooser` event fires when the page opens the browser's chooser, and `FileChooser.setFiles()` answers it. Without a listener, Chromium drops the chooser.

Measured before writing this, in Chromium through Playwright's AI-mode snapshot, on three common shapes:

| shape | snapshot line | a click opens a chooser |
|---|---|---|
| a visible `<input type="file">` with a label | `button "Avatar"` | yes |
| a hidden input inside a styled `<label>` | `generic: Import CSV` | yes |
| a button whose handler calls `input.click()` | `button "Attach file"` | yes, after the click returns |

A plain click on the third, with no listener, returned in 39 ms and did nothing. With a listener registered by `page.on`, the event had not fired when `click()` returned. It fired within 50 ms, because the handler opens the chooser in a later task.

## Decisions

### D1: `upload` clicks the target and answers the chooser it opens

The action takes a target and a value. The executor starts waiting for a `filechooser` event, clicks the resolved target, and gives the chooser the declared file with `setFiles`. The wait is registered before the click, because the chooser can open after `click()` returns (the table). Its bound starts when the click returns, so the click's own wait for its element does not spend it, and is 5 s, or `browser.timeout_ms` when that is shorter. A page may open a chooser only within the user activation the click grants, which Chromium ends after 5 s, so a longer wait only delays the failure. Bounded by `browser.timeout_ms` alone, as first written, an upload Luna aimed at the text beside the picker waited the whole 30 s.

If no chooser opens, the action fails: `<role> "<name>" was clicked and opened no file chooser, so nothing was uploaded`. The click did happen, and may have done something, such as submit a form. So the executor records it as a click of that control: clicking it again in the step, on any page, is refused with a refusal that names the upload, and so is another upload to it (found in review: told that nothing happened, a model would click the submit button it had just pressed). It is not recorded as a success, since nothing was uploaded: on its own it does not let the step close on `done` (second review).

An upload whose click opens a native dialog follows every action's dialog path (`answer-native-dialogs`, D4): it is recorded when the dialog opens, and the chooser bound starts only after the click returns, which is after the answer. If no chooser opens then, the failure reaches the model as the note on the answer, and the control is recorded as clicked without a chooser all the same. Whether a page can still open a chooser after a dialog the model took seconds to answer depends on the user activation the click granted, which is not measured here.

**Rejected: `setInputFiles` on the target.** It works only when the ref names the input itself. A hidden input has no line in the snapshot, so it has no ref, and two of the three shapes would be out of reach. Clicking is what a user does, and it reaches all three.

**Rejected: search the page for a file input near the target.** It is a search by position, which the ref model removed (#60, #132).

The click goes through the same path as a `click` (`performAction`), so an obstruction is reported as one, and the `DialogWatch.race` around every action covers it.

### D2: The test declares its files, and they are checked when it loads

`files:` is an optional list of paths relative to the project root, the directory that holds `.blastproof/`, which is what a test's `path` is relative to. When the test file loads, each entry is resolved with `realpath`. Then it must:

- not be absolute,
- resolve inside the project root, after symlinks,
- be an existing regular file,
- not be inside `.git`, and not be a file git ignores.

If not, the test file is refused, naming the file and the entry, as any invalid field is (`TestFileError`). Duplicate entries are refused too, since they would be the same choice twice.

The check is at load, not at the action, so a wrong path fails before the browser launches, and the same files are read later.

The project root bound is because of what an upload does: it sends the file's content to the application, and through it to wherever the application posts. A test file can come from a pull request, or from `plan`. Bounding it to the project means a test cannot send `~/.ssh/id_rsa` anywhere. The project root alone is not enough, found in review: `.env`, `.blastproof/.auth-state.json` (a captured live session) and `.git/config` (where a CI checkout can keep its token) are inside it. So `.git` is refused, and so is any file git ignores, asked with `git check-ignore`, which is where a project keeps what must not be committed. A tracked file is never ignored, whatever the patterns say. Outside a repository, or without git, this last check passes, and the others still hold.

**Rejected: only files git tracks.** A fixture added in the same change is not tracked until it is committed, and a local run before the commit would fail.

**Rejected: paths relative to the test file.** Fixtures shared by several tests would need `../`. The project root is the one base the rest of the test file already uses.

**Rejected: let the model name any path.** It would choose what leaves the machine, as `allowed_origins` exists to prevent for navigation.

### D3: The model picks among the declared files, by the path as written

The action's value must equal one of the test's `files:` entries exactly as written. If it does not, the action is refused, as a refused action is, with the list: `refused: <value> is not one of this test's files: a.png, b.csv`. A test with no `files:` refuses every upload: `refused: this test declares no files to upload; add them under files: in the test file`. That message also reaches a test `plan` drafted (Non-goals).

The step prompt lists the files after the step, one per line, only when the test declares any. A prompt for a test without files is unchanged byte for byte, so nothing measured before moves.

The value is not under the typed-value source rule (`SOURCED_VALUE_ACTIONS`). That rule asks whether a typed value came from the step or the page. A file name comes from a closed list, which is the stricter rule, as `navigate`'s origin check is for a URL. No `{{env.*}}` substitution is done on the value: a file name is not a secret, and a path built from the environment could escape D2's check.

### D4: An upload is a commit

Many applications upload as soon as a file is chosen. Uploading again can add a second attachment, the #205 shape. So `upload` joins `COMMIT_ACTIONS`. Its identity includes the value, as `fill`'s does, so:

- the same file to the same control in the same step is refused as a repeat, even when the page changed in between. A click's repeat is allowed on a page that moved (a tour's "Next"), but an upload changes the page it is on, with the chosen file's name or a thumbnail, so for it a moved page says nothing (found in review),
- a second file to the same control is allowed, and so is the same file to another control,
- a verification step cannot upload, since an upload could produce what the check looks for.

Unlike a `press`, an upload stands for no other control, so the press-as-click mapping (`commitIdentity`) does not apply to it.

### D5: The executor holds every chooser, and reports one it did not ask for

From the start of each test, the executor listens for `filechooser`. A chooser an `upload` waits for is that upload's. Any other chooser is left with no file, and the result of the action that opened it gains one sentence: `a file chooser opened and nothing was chosen; to choose a file, use upload on this element`.

The snapshot gives the model no sign that a button is a file control. A step saying "upload the avatar" may begin with a click, and today that click reports `ok` and changes nothing. That leads to the model clicking again, then failing.

A chooser can open after `click()` returns (Context), so the note is read after the settle wait and the snapshot that follow the action, where the page-change note is added. A chooser that opens later still is not reported. It is held and left empty all the same, so it never blocks the page. Measured in Chromium on the three shapes: the note reached the model after a click on the first two, and not on the third, whose chooser opened after the snapshot. Waiting for a chooser after every click would catch it, at a fixed cost on every click of every run, so it is not done. A click there reads as it does today, and the system prompt's line on `upload` still names the case.

The listener also changes a headed run. Without one, a headed Chromium shows the operating system's dialog, and the run stops until someone closes it. With one, Playwright intercepts it.

### D6: Replay saves the file and replays it only while it is declared

`upload` joins the saved actions (`PERFORMED_ACTIONS`). The saved action carries its value, the declared path. On replay it enters the loop where a model's decision does (`replay-the-actions-of-a-passing-step`), so D3's check runs on it: a file no longer in `files:` is refused, and the model takes over. A saved upload is never replayed on a native dialog, as no saved page action is.

### D7: The file's content is never read by blastproof

The executor passes the path to Playwright. Nothing reads the file's bytes into a prompt, a log or a report. The path appears in the action record, the console and the reports, like any action's value, because the user wrote it in the test. A page that shows the uploaded file afterwards (a thumbnail, a parsed CSV) is page content like any other: masked when it holds a registered secret, and in a screenshot when the run has one.

### D8: The dogfood suite uploads to a page of its own, and the server confirms what it received

The demo app gets a returns page: an order number and a photo, posted as `multipart/form-data` to the demo server. The server reads the body with Node's built-in `Request.formData()` and redirects to a confirmation that names the file and its size in bytes. A test, `returns-photo.yaml`, uploads `.blastproof/fixtures/photo.png` and verifies that confirmation. The page is new rather than an attachment on the support form, because the support form exists to reproduce #25's delayed redirect, and its test and that reproduction stay as they are.

The photo control is a styled `<label>` around a hidden input, the shape most applications use, and the one the snapshot shows as text, not as a button (Context). It is the harder of the three for the model.

The confirmation is the server's, not the page's own script. An input that changed but sent nothing, which a page-only check would pass, fails here.

A reliability mutant (`literal`) drops the photo from the form data before the post, so the confirmation says no photo was received. The test's check of the file name must fail on it.

The cost is one more test in the weekly run, about a tenth more tokens. The reliability numbers measured after this are over 12 tests instead of 11, so they compare with the published ones per test, not as a suite.

## Risks

- **An application that uploads on selection and replaces the file on a second selection** looks the same as one that adds a second file. D4 refuses only the identical repeat, so a different file still goes through, which is what the step asked for.
- **A chooser opened late** (after the settle) by a `click` is not reported (D5). The model then sees a click that did nothing, as today.
- **A non-Chromium browser** is out of scope: Chromium is the only browser supported, and the chooser behaviour was measured there only.
