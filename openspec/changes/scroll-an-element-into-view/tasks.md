# Tasks: scroll-an-element-into-view

## 1. The action

- [x] 1.1 `scroll` in `ACTION_NAMES`; a schema test (design D1)
- [x] 1.2 `scrollIntoViewIfNeeded` on `LocatorLike`; the `scroll` case in `performResolvedAction`; tests for the result, the ref binding and a scroll with no target refused (design D1, D2)
- [x] 1.3 Not a commit: a repeated scroll and a scroll in a verification step are performed; a scroll counts as done work (design D3)
- [x] 1.4 `scroll` in `PERFORMED_ACTIONS`; a replay test (design D5)
- [x] 1.5 The system prompt's action line (design D4)
- [x] 1.6 The watch after a scroll that changed nothing yet, sharing the replay watch's loop; executor tests for a batch that arrives late and for one that never does (design D7)

## 2. Demo app and live

- [x] 2.1 `reviews.html`, its script, config routes, `.blastproof/tests/reviews.yaml` (design D6)
- [x] 2.2 Mutant `reviews-stop-after-first`; `tests/reliability.test.ts` passes (design D6)
- [x] 2.3 The reviews test on `main` and with the change, 5 runs each on Luna and Haiku 5.5 (`main`: 0/5 on both; with the scroll alone: 0/5 on both, failing at the navigation, which led to D8; with D8: 5/5 on both)
- [x] 2.4 The full dogfood suite on both; the mutant 3 runs each
- [x] 2.5 A borrowed check closes on `done` when its judgment fails; executor tests; `npm run eval:reliability` on both models (design D8)

## 3. Documentation and wrap-up

- [x] 3.1 `docs/writing-tests.md` (scroll-to leaves the unsupported list), the authoring reference if it lists actions, the CHANGELOG, AGENTS.md's `actions.ts` line
- [x] 3.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [ ] 3.3 Archive in the same pull request, as its own commit
