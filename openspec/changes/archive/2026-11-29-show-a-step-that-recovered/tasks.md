# Tasks: show-a-step-that-recovered

## 1. The executor

- [x] 1.1 `StepResult.recovered = { attempts, first }` for a passed step, from the qualifying failures only: an action raised or refused, a `done` refused, a judgment failed; not a malformed answer or a judgment with no answer (design D1, D2)
- [x] 1.2 `first` masked where it is kept; a failed step never carries it; tests per site in design Context

## 2. The readers

- [x] 2.1 Console: a block per test with a recovered step after the failures; the counts line unchanged (design D3)
- [x] 2.2 JUnit: `recovered_steps` always present; `<system-out>` on a passing test case with a recovered step (design D3)
- [x] 2.3 HTML: a note on a recovered step, escaped (design D3)

## 3. Documentation and wrap-up

- [x] 3.1 `docs/running.md`, `docs/ci.md` (the property), the CHANGELOG
- [x] 3.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [x] 3.3 Archive in the same pull request, as its own commit
