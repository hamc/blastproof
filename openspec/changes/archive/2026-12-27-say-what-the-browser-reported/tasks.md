# Tasks: say-what-the-browser-reported

## 1. Keeping the reports

- [x] 1.1 `src/runner/reported.ts`: the context's events by step and kind, bounded, with other origins counted (design D2, D3, D4)
- [x] 1.2 Masked before it is cut; no query, fragment or user name; one printable line each (design D5)
- [x] 1.3 The executor starts it, names its steps and stores the lines on a failed test only (design D1)

## 2. Showing them

- [x] 2.1 Console summary, JUnit body, HTML list and the sign-in error (design D6)
- [x] 2.2 Tests for each, and `evals/reported/shapes.ts` in a real Chromium

## 3. Documentation and wrap-up

- [x] 3.1 `docs/running.md`, `docs/ci.md`, `docs/trust-boundaries.md`, `AGENTS.md`, the CHANGELOG
- [x] 3.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [x] 3.3 Archive in the same pull request, as its own commit
