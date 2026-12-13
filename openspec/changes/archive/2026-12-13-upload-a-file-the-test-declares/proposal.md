## Why

The agent cannot upload a file. An avatar, a CSV import, an attachment: a step describing one has no action that can express it, so it fails every time, and the README tells users that a journey needing it should stay in their existing suite (#22). Scroll and typing into the focused element sometimes have a workaround. Upload has none.

It is also invisible in the snapshot. Measured in Chromium (Playwright's `ariaSnapshot({ mode: 'ai' })`):

```html
<label>Avatar <input type="file"></label>
<label class="btn">Import CSV<input type="file" style="display:none" multiple></label>
<button onclick="hiddenInput.click()">Attach file</button>
```

```
- button "Avatar" [ref=e3]
- generic [ref=e4]: Import CSV
- button "Attach file" [ref=e5]
```

A native file input reads as a plain button, a styled label as text, and a scripted button as a button. A click on any of the three opens the browser's file chooser, which today is dropped without a word: the click reports `ok`, nothing changes, and the model has no way to know why.

All three shapes open a chooser on a click, so one action covers them: click the element and answer the chooser it opens.

## What Changes

- **A new action, `upload`**, with a target and a value. The executor clicks the target by its ref and waits for the file chooser that click opens, then gives it the file the value names. A target that opens no chooser fails the action with a message that says so. The result is `ok: uploaded <file> to <role> "<name>"`.
- **A test declares the files it may upload**, in a new optional field `files:`, as paths relative to the project root. They are checked when the test file loads: each must be an existing regular file inside the project, so an absolute path, a `..` that leaves the project, or a symlink pointing outside it is refused, naming the file and the entry. The model chooses only among these. Its value must be one of them as written, or the action is refused with the list. A test with no `files:` cannot upload.
- **The model is told which files it has.** The step prompt lists the test's files, and the system prompt names `upload` in its action line and says a file control often reads as a button.
- **An upload is a commit.** The same file to the same control is not uploaded twice in a step, and a verification step cannot upload, by the rules a `click` already follows.
- **A chooser opened by any other action is reported.** The executor holds every file chooser. One that a `click` or `press` opens is closed with no file, and that action's result says a file chooser opened and nothing was chosen, so the model can use `upload` instead. This also keeps a headed browser from showing the operating system's dialog.
- **Replay** saves an upload with its file, and replays it only while the test still declares that file.
- **The dogfood suite gains an upload journey.** The demo app gets a returns page whose form posts a photo to its server, which confirms the file name and size it received. A new test, `returns-photo.yaml`, uploads a fixture and checks that confirmation, so the weekly run covers upload and proves the bytes arrived, not only that the input changed. A reliability mutant drops the photo before the post, and the test must fail on it.
- README and `docs/writing-tests.md` stop listing file upload as unsupported. `docs/writing-tests.md` and the skill's `authoring.md` document `files:`.

## Non-goals

- **Several files in one chooser.** One action gives one file, even to an input that accepts several. A step that needs two uploads them one at a time, which works where each selection is added, and not where a new selection replaces the last.
- **A drop zone that only takes a drag.** A zone that opens a chooser on click is covered. One that only accepts a dropped file needs drag and drop, which stays in #22.
- **Files generated at run time**, or a file chosen by a pattern. A fixture is a file in the repository.
- **`plan` drafting uploads.** The planner cannot create a fixture, so a drafted test has no `files:`, and an upload step in it fails with a message saying the test declares no files. Changing the planner's rules is a separate decision.
- **The rest of #22**: scroll, tabs and popups, and drag and drop.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agentic-execution`: the `upload` action, and a file chooser opened by any other action is reported.
- `yaml-test-format`: the `files:` field.

## Impact

- `src/llm/schemas.ts`: `upload` in `ACTION_NAMES`; the `value` description names it.
- `src/runner/testfile.ts`: `files:` in the schema, resolved and checked at load.
- `src/runner/actions.ts`: the `upload` case, and `PageLike` gains the chooser event.
- `src/runner/executor.ts`: the step prompt's file list, the declared files passed to the action, and the chooser opened by another action noted in its result.
- `src/runner/recovery.ts`: `upload` is a commit.
- `src/runner/replay.ts`: `upload` is a saved action.
- `src/llm/prompts.ts`: the action line.
- `tests/`: the schema, the file checks, the action on a fake page, the refusals and replay, and one test in a real browser for the three shapes above.
- `examples/demo-app/`: `returns.html`, `returns-sent.html`, the form's script in `app.js`, and the server route in `serve.mjs`, which reads the multipart body with Node's built-in `Request.formData()`.
- `.blastproof/tests/returns-photo.yaml` and `.blastproof/fixtures/photo.png`; one mutant in the reliability benchmark.
- `README.md`, `docs/writing-tests.md`, `skills/blastproof/references/authoring.md`, `CHANGELOG.md`, `AGENTS.md` (the `actions.ts` line). The site's "Not supported yet" list changes with the release, after preview.
- No new dependency.
