# Tasks: follow-a-new-tab

## 1. Tabs

- [x] 1.1 `tabs.ts`: the test's tabs from the first page, `popup` watched on every tab, the current tab, the opener of each, the close handling of D2, and the boundary check of D4 per tab at each snapshot, `about:blank` as its opener's origin; tests on fake pages (design D1, D2, D4)
- [x] 1.2 `tabs.ts` reads `on`/`off` for `popup` and `close`, `title()` and `context()` where a page has them, so `PageLike` and its fakes are unchanged; a DevTools session per tab counts the tabs it opens, and the sync waits for them (design D1)
- [x] 1.3 The executor reads the current tab: the switch only after the settle wait and before the origin check and snapshot, the new tab settled first; a test that a tab opened during an action is not followed until the next snapshot (design D1)
- [x] 1.4 The notes: a new tab followed, a tab outside the allowed origins with its origin and the remedy, a tab closed; on the action that caused it, or the step's last action; every tab closed fails the step (design D2, D4)

## 2. The tab list

- [x] 2.1 The list's lines at the head of the snapshot, refs `t<n>` for the whole test, the title or the path, `[selected]`, `[dialog open]`, an outside tab with neither title nor ref; none with one tab, pinned by a test that a single-tab prompt is unchanged (design D3, D4)
- [x] 2.2 A click on a tab ref switches tabs, routed before the page is touched, bound by `bindTarget`; a click on the current tab says so; not a commit, allowed in a verification step (design D3)
- [x] 2.3 The judge reads the list without refs; the system prompt is unchanged, since both models passed the journey without a sentence on the list (design D3)

## 3. Watches, replay, report

- [x] 3.1 A `DialogWatch` and a `FileChooserWatch` per tab, the loop's always the current tab's; a dialog in another tab held and marked; every tab's dialog dismissed at the end (design D5)
- [x] 3.2 Measured: a listener in the `popup` handler sees a dialog from the new page's load script, but the watch attributes a dialog only once its DevTools session exists, so such a dialog is left to Playwright and dismissed, as today; documented (design D6)
- [x] 3.3 Replay saves a tab switch by role and name and replays it only on exactly one matching tab (design D7)
- [x] 3.4 The failure screenshot of the current tab (design D8)

## 4. Live

- [x] 4.1 `evals/tabs/shapes.ts`, in a real Chromium: a `target="_blank"` link, `window.open()`, `about:blank` then navigated, a delayed `window.open()`, a window closing itself, a confirm in the new tab, an outside tab not read
- [x] 4.2 The demo app's connect and consent pages and routes; `connect-calendar.yaml`; it fails on `main` and passes with the change, 5 runs each on `gpt-6-luna` and `claude-haiku-5-5`, through OpenCode Go (`main`: 0/5 on both, the consent window never seen; with the change: 5/5 on both, again 5/5 on both after the first review's fixes, and 2/2 on both on the final build) (design D9)
- [x] 4.3 The `consent-not-sent` mutant; `tests/reliability.test.ts` passes with its edits applying once (design D9)
- [x] 4.4 The dogfood suite passes on the demo app, 13/13, on `gpt-6-luna` (141 calls, 259k tokens) and `claude-haiku-5-5` (144 calls, 422k tokens) through OpenCode Go; `consent-not-sent` is caught 3/3 on both

## 5. Documentation and wrap-up

- [x] 5.1 README and `docs/writing-tests.md` (several tabs leave the unsupported list; how a step names a tab; the outside tab and `allowed_origins`), `skills/blastproof/references/authoring.md`, `AGENTS.md`, the CHANGELOG (including the risk that a test which passed because a popup was ignored may need a switch back)
- [x] 5.2 `npm run build`, `npm run typecheck`, `npm test` pass (1356); `npx tsx evals/tabs/shapes.ts` passes all ten cases; `eval:reliability` runs before the release
- [x] 5.3 Opus review; fix findings (three rounds: a blank window an outside frame writes into was followed and read; a blank window sent to a provider failed the step; `done` and `assert` closed a step with a confirm held in another tab; the tab list counted as a change of the page, in the notes, the replay and the repeat rule; replay could take an application's `tab` for a browser tab; a closed tab's note could name an outside path; the open-tab count by target id; title reads on one tab; a blank current page, reached from an outside frame or an outside window writing into its opener, was read; two snapshot paths without the origin check)
