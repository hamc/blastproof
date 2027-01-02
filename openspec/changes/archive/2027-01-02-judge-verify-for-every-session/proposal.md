## Why

`auth.verify` is judged only after a login journey (#238). A session from `storage_state`, `headers` or `cookies` is never checked, and one reused from `auth.cache` skips the check its recipe asks for. So a session that has expired, or belongs to another user, is noticed only by the tests that happen to look. "A member never sees the refund button" passes for somebody signed out.

## What Changes

- `verify` is judged for every strategy, in a new browser context holding only the session, before any test runs.
- A cached session that does not satisfy `verify` is dropped and the login journey runs again, in place of stopping.
- New `auth.verify_at`: the page, as a path, on which a session with no login journey is judged. Without it, `base_url`.
- A judgment on a page just opened with the session is made once more before it fails.
- The dry run's worst case counts these judgments.
- The warning that a `verify` beside another strategy is not checked goes away: it is checked now. **A run that only printed that warning can now exit 2.**
- `auth.cache` is read only for a recipe with `steps`, the only one that writes it.

## Capabilities

### Modified Capabilities

- `authentication`: what `verify` checks, where, and what a stale cached session does.
- `run-budget`: the ceiling counts the new judgments.

## Impact

- `src/auth.ts`, `src/config.ts`, `src/commands/{run,plan,init}.ts`, `docs/auth.md`, `AGENTS.md`, `CHANGELOG.md`.
- One more model call per run for each such session with a `verify`. No new dependency.
