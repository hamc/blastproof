# Tasks: judge-a-dialog-for-what-it-shows

## 1. Measure first

- [x] 1.1 `evals/judge/cases/issue-218.json`: the two steps from #218 (Luna's wrong claim as the FAIL case's expectation), a compound step (FAIL), an alert's message (PASS), a prompt's field (PASS), and a dialog step worded about the page ("verify the app warns before deleting", PASS); provenance `reconstructed`, citing the archived `answer-native-dialogs` design
- [x] 1.2 Replay them on both reference models before any change, and record which are wrong

## 2. The judge

- [x] 2.1 `isDialogSnapshot` in `src/runner/dialog.ts`, matching the first line `lines()` writes; unit tests, including a page element named like it (design D2)
- [x] 2.2 The dialog judgment schema in `src/llm/schemas.ts`: `seen` after `outcome`, before `reason` and `pass` (design D1)
- [x] 2.3 `judge()`: that schema and one prompt paragraph on a dialog; `seen: "page"` fails with the fixed reason; the label check still applies after; the first judge skipped (design D1, D3)
- [x] 2.4 Tests: the rule turns a PASS to a FAIL and never the reverse; an ordinary page's prompt and schema are byte-identical to before; the first judge is not called on a dialog; the executor's assert and re-observation reach it

## 3. Verify

- [x] 3.1 `npm run eval:judge` on both models: every #218 case right in every sample, and no regression in the rest of the corpus
- [x] 3.2 Live: `cart-remove.yaml` 5 runs per model; the dogfood suite once
- [x] 3.3 AGENTS.md: the judge-corpus bullet lists #218; the native-dialog bullet says a page claim on a dialog fails
- [x] 3.4 `CHANGELOG.md`; `npm run build`, `npm run typecheck`, `npm test` pass
- [ ] 3.5 Archive in the same pull request, as its own commit
