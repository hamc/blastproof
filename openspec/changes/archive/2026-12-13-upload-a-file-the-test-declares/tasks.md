# Tasks: upload-a-file-the-test-declares

## 1. Declared files

- [x] 1.1 `files:` in the test file schema, resolved against the project root and checked at load: absolute, outside the root after `realpath`, missing, a directory, a duplicate, inside `.git`, ignored by git; tests for each, including a symlink out of the project (design D2)

## 2. The action

- [x] 2.1 `upload` in `ACTION_NAMES` and the parsed schema; the `value` description; a schema test (design D1)
- [x] 2.2 The `upload` case: the chooser waited for from before the click, bounded from when it returns by 5 s or `browser.timeout_ms`; `setFiles` with the declared file; a failure saying the element was clicked when no chooser opens, recorded as that click; an obstruction reported as one (design D1)
- [x] 2.3 The value check: a file not declared, and a test with no files, refused with the list or the remedy; no `{{env.*}}` substitution (design D3)
- [x] 2.4 The step prompt lists the declared files; a test with none gets a prompt identical to before, pinned by a test (design D3)
- [x] 2.5 `upload` is a commit: the same file to the same control refused, another file or control allowed, refused in a verification step (design D4)
- [x] 2.6 The chooser listener for the whole test: a chooser opened by another action is left empty and noted in that action's result, read after the settle wait; a click that opens none is unchanged (design D5)
- [x] 2.7 Replay: `upload` saved with its file, refused on replay when the file is no longer declared, never replayed on a dialog (design D6)
- [x] 2.8 The system prompt's action line (design D3)

## 3. Live

- [x] 3.1 `evals/upload/shapes.ts`, run in a real Chromium (CI has no browser): the input receives the file in each of the three shapes, and a click first is noted on the first two and not on the third, as D5 records (design D1, D5)
- [x] 3.2 The returns journey (3.3) in place of a separate page: it fails on `main` and passes with the change, 5 runs each on `gpt-6-luna` and `claude-haiku-5-5`, through OpenCode Go (`main`: 0/5 on both, no action could upload; with the change: 5/5 on both)
- [x] 3.3 The demo app's returns page, form script and server route; `returns-photo.yaml` and its fixture; the confirmation names the file and its size as the server received them (design D8)
- [x] 3.4 The reliability mutant that drops the photo; `tests/reliability.test.ts` passes with its edits applying once (design D8)
- [x] 3.5 The dogfood suite passes on the demo app, 12/12, on `gpt-6-luna` (132 calls, 243k tokens) and `claude-haiku-5-5` (135 calls, 397k tokens) through OpenCode Go; the mutant is caught 3/3 on both

## 4. Documentation and wrap-up

- [x] 4.1 README and `docs/writing-tests.md` (file upload leaves the unsupported list; `files:` documented, with the project-root bound), `skills/blastproof/references/authoring.md`, `AGENTS.md` (the `actions.ts` line), the CHANGELOG
- [x] 4.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [x] 4.3 Opus review; fix findings (three rounds: a repeated upload on a changed page, a chooser-less click left unrecorded then counted as done, the chooser bound spent by the click, git-ignored files and `.git`, fixtures missing from the replay eval, the refusal wording)
- [ ] 4.4 Archive in the same pull request, as its own commit
