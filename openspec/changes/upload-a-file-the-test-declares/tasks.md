# Tasks: upload-a-file-the-test-declares

## 1. Declared files

- [ ] 1.1 `files:` in the test file schema, resolved against the project root and checked at load: absolute, outside the root after `realpath`, missing, a directory, a duplicate; tests for each, including a symlink out of the project (design D2)

## 2. The action

- [ ] 2.1 `upload` in `ACTION_NAMES` and the parsed schema; the `value` description; a schema test (design D1)
- [ ] 2.2 The `upload` case: wait for the chooser before the click, bounded by `browser.timeout_ms`; `setFiles` with the declared file; a failure naming the element when no chooser opens; an obstruction reported as one (design D1)
- [ ] 2.3 The value check: a file not declared, and a test with no files, refused with the list or the remedy; no `{{env.*}}` substitution (design D3)
- [ ] 2.4 The step prompt lists the declared files; a test with none gets a prompt identical to before, pinned by a test (design D3)
- [ ] 2.5 `upload` is a commit: the same file to the same control refused, another file or control allowed, refused in a verification step (design D4)
- [ ] 2.6 The chooser listener for the whole test: a chooser opened by another action is left empty and noted in that action's result, read after the settle wait; a click that opens none is unchanged (design D5)
- [ ] 2.7 Replay: `upload` saved with its file, refused on replay when the file is no longer declared, never replayed on a dialog (design D6)
- [ ] 2.8 The system prompt's action line (design D3)

## 3. Live

- [ ] 3.1 A real-browser test over the three shapes in the design's table: the input receives the file in each, and a plain click on each is reported (design D1, D5)
- [ ] 3.2 A local page with an avatar upload whose result shows the file name: "upload .blastproof/fixtures/avatar.png as the avatar and verify the page shows avatar.png" fails on `main` and passes with the change, 5 runs each on `gpt-6-luna` and `claude-haiku-5-5`, through OpenCode Go
- [ ] 3.3 The demo app's returns page, form script and server route; `returns-photo.yaml` and its fixture; the confirmation names the file and its size as the server received them (design D8)
- [ ] 3.4 The reliability mutant that drops the photo; `tests/reliability.test.ts` passes with its edits applying once (design D8)
- [ ] 3.5 The dogfood suite passes on the demo app, 12/12, on `gpt-6-luna` and `claude-haiku-5-5` through OpenCode Go; the mutant fails the test on both

## 4. Documentation and wrap-up

- [ ] 4.1 README and `docs/writing-tests.md` (file upload leaves the unsupported list; `files:` documented, with the project-root bound), `skills/blastproof/references/authoring.md`, `AGENTS.md` (the `actions.ts` line), the CHANGELOG
- [ ] 4.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [ ] 4.3 Opus review; fix findings
- [ ] 4.4 Archive in the same pull request, as its own commit
