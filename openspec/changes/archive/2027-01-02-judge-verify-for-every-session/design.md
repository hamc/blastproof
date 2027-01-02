## Context

`fromSteps` judges `verify` on the page the login ended on, and `checkWhereUsed` judges it again in a new context seeded with the captured session. `fromStorageState`, `fromStatic` and `readCached` return a session nobody looked at.

## Decisions

### D1. One check, where the tests use the session

`checkWhereUsed` becomes `whyNotSignedIn`: it opens a page in a new context seeded with a session, judges `verify` there, and answers why the session is not signed in, or nothing. All three callers use it and differ only in what they do with the answer. A second copy for the other strategies would drift from the first.

### D2. Which page

- **A login journey**: the page it ended on, as today.
- **A cached session**: the same page, recorded in the cache file when the session was captured. `verify` was written for that page, and `base_url` may not show what it names. The page is stored as a path when it is on `base_url`'s origin, and resolved against the current `base_url`. Stored whole, a session cached on one port and reused on another would be judged on the old server and pass, while every test ran signed out on the new one. A page on another allowed origin is stored whole, with the origin of `base_url` beside it: when that has changed, the page says nothing about the application now under test, and the session is not reused.
- **Any other session**: `verify_at`, a path, or `base_url`. It is a path and not an address so it cannot name another origin. It is refused beside `steps`, whose page is known, and without `verify`, where nothing would read it: a key with no effect reads as one that works.

A cached session with no recorded page, from an earlier version, is not reused when there is a `verify`. The run signs in once more and records it.

### D3. A cached session that fails signs in again

It is the one session the run can replace. Any failure of the check counts: a negative judgment, a page that does not open, a state that does not restore, a judge with no readable answer. The login then succeeds, or fails with its own message. The run prints that the cached session was dropped and why. A stop of the run (budget, deadline, a provider that refuses) is not an answer about the session and propagates.

The other strategies have nothing to fall back to, so a failure is an `AuthError`: exit 2, no test run. The message names the page, since a wrong page is as likely as an expired session, and `verify_at`.

### D4. A failed judgment looks once more

The executor re-observes a failed judgment on a freshly settled page (trustworthy-verdicts), since an application may still be rendering. Here the page was opened a moment ago and the application is usually asking its server who the user is, which is that case exactly. A wrong failure costs the whole run. So a negative answer waits for the page to settle and is asked once more. Malformed answers keep their budget of `max_retries_per_step`, shared by both, so the check makes at most one call more than that.

### D5. A page outside the allowed origins is not read

An expired session often redirects to an identity provider. Its content must not reach a model unless its origin is declared, so the address is compared before every snapshot and again after it, before anything is sent: an application redirects when its server answers, which can be while the snapshot is taken. The executor compares only before. And a page outside is the answer "not signed in". The message gives its origin only, since such an address carries tokens. For the same reason a browser's error is printed without its call log, and with no query in its addresses. This now holds for the check after a login journey too, which did not compare.

### D6. The ceiling

For each needed recipe with a `verify`, with R for `max_retries_per_step`:

| | judgments |
| --- | --- |
| the login page | R |
| after the journey, in a new context | R + 1 |
| a cached session | R + 1, beside the login it may fall back to |
| another strategy | R + 1 |

The dry run does not look at the cache file: a ceiling that depends on a file the next run may have replaced is not one.

### D7. The cache is read only where it is written

`auth.cache` with `storage_state` read `.auth-state.json` first, which only a login journey writes. Switching a recipe from `steps` to `storage_state` with `cache: true` left the old session in use and the new file unread.

### D8. A variable in `verify` is registered with the mask

The mask registered the variables of `steps`, `headers` and `cookies`. A `verify` naming `{{env.ADMIN_EMAIL}}` beside `storage_state` is now read, and nothing had registered it: the page would reach the model with the value, and the judge would compare a label with it. One that is not set stops the run, as in the other fields.

## Risks / Trade-offs

- [A `verify` beside `storage_state` that only warned now stops the run] → It is what was asked for, and the message names `verify_at`. Released as a minor version.
- [A login that ends on a one-time address] → Its cached session fails the check on every run and signs in every time. Correct, and the message shows it.
- [A `verify` that holds for a signed-out page] → Nothing here can tell. The documentation says to name what only that user sees.

## Verification

The demo app in Chromium, judged by `gpt-6-luna`, with the test "a member is never offered a refund":

| session | before | after |
| --- | --- | --- |
| `storage_state`, expired | passes, score 100, on the login page | exit 2, no test run |
| `storage_state`, the admin's | not run | exit 2, naming the other user's email |
| `storage_state`, good, `verify_at: /account` | not run | passes, one more call |
| `storage_state`, good, no `verify_at` | not run | exit 2: the shop page shows no user, and the message names `verify_at` |
| `auth.cache`, good | not run | reused, one call, no login |
| `auth.cache`, the app on another port | not run | signs in again, and passes |
