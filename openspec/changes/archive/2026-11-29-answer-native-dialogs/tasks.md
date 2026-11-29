# Tasks: answer-native-dialogs

## 1. The watch

- [x] 1.1 `src/runner/dialog.ts`: holds a page's open dialog, renders it as snapshot lines with `d<n>b<n>` refs, and answers it; unit tests per dialog kind (design D2)
- [x] 1.2 Attribution through `Page.javascriptDialogOpening`; a dialog outside the allowed origins, or unattributed, is dismissed and reported once (design D5)
- [x] 1.3 Dismissal at teardown (design D8)

## 2. The executor

- [x] 2.1 The watch attached once per test; the snapshotter returns the dialog's lines while one is open, and a settle wait or snapshot ends when one opens (design D2, D4)
- [x] 2.2 An action raced against the dialog's opening; its remainder awaited after the answer, before the next page snapshot; a test with a fake page whose calls hang while a dialog is open; the answer's note compares with the page before the dialog (design D4)
- [x] 2.3 A `d` ref routed to the watch in `actions.ts`: `click` answers, `fill` stores a prompt's value; the value rule holds (design D3)
- [x] 2.4 Answers are not commits; in a verification step only an `alert` is answered (design D6)
- [x] 2.5 Replay of a saved answer, by role and name (design D7)
- [x] 2.6 One sentence in the system prompt's action line

## 3. Demo app, suite and benchmark

- [x] 3.1 A Remove button on each cart item, guarded by `confirm()`
- [x] 3.2 `.blastproof/tests/cart-remove.yaml`: cancel, verify still there, confirm, verify empty
- [x] 3.3 A subtle mutant that removes the item whatever the answer; `tests/reliability.test.ts` passes

## 4. Live

- [x] 4.1 `cart-remove.yaml` on 0.35.0 and with the change, 5 runs each on Haiku and Luna (0.35.0: 0/5 on both; with the change: 5/5 on both)
- [x] 4.2 The cross-origin iframe fixture, in real Chromium with a scripted model: the iframe's alert is dismissed unseen, `http://127.0.0.1:4391` is reported, and the page's own confirm is shown and accepted. Also an alert on load and a prompt filled with a value
- [x] 4.3 The new mutant on both models (caught 5/5 on both)
- [x] 4.4 The dogfood suite cold and warm with replay: Score 100, replay floor met (44 of 46 replayed)

## 5. Documentation and wrap-up

- [x] 5.1 `docs/writing-tests.md` (dialogs leave the unsupported list; the README never listed them), `docs/trust-boundaries.md` (D5), the CHANGELOG, AGENTS.md (a convention line and `dialog.ts` in the architecture)
- [x] 5.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [x] 5.3 Archive in the same pull request, as its own commit
