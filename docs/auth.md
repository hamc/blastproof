# Testing behind a login

Most journeys worth testing are behind a sign-in. Declare a recipe once in
`.blastproof/config.yaml`; blastproof signs in **one time per run** and reuses
that session for every test and for `plan`. A suite that compares users
[names each one](#testing-as-different-users), and signs in once for each.

It signs in only when the run can use the session. If every test in the
selection declares `auth: false`, no login is performed, no session is
established, and a configured `storage_state` is never read — so a recipe that
is broken or a session file that is missing cannot fail a run that would not
have touched it. One selected test that wants the session is enough to bring the
login back. This matters most under `--impacted`, where the selection is small
and the login would otherwise be most of the run. `plan` always signs in: it is
generating the tests, so it has no selection to consult, and any route it drafts
for may sit behind the session.

Pick exactly one of the three strategies below. They are alternatives, not
layers — declaring two is a configuration error rather than a fallback chain,
because a silent fallback would hide which one actually authenticated you.

## 1. A plain-English journey

For a form login, or anything a person can click through.

```yaml
auth:
  steps:
    - navigate to /login
    - fill the email field with {{env.TEST_EMAIL}}
    - fill the password field with {{env.TEST_PASSWORD}}
    - submit the login form
  verify: a signed-in indicator is visible
```

The steps are ordinary blastproof steps, driven by the same agent against the
same accessibility tree — so the same authoring rule applies: **say what each
step should produce**. A login form that redirects on success is exactly the
shape that erases its own evidence.

### `verify` is worth the extra model call

It is optional and strongly recommended, with any of the three strategies. It is
judged before the first test, so a session that has expired, or is another
user's, stops the run instead of passing a test like "a member never sees the
refund button" for somebody signed out.

Without it, a wrong password surfaces as *every test failing on a login wall* —
N failures, none of which names the cause. You spend a full run and a full
budget to learn that a secret was mistyped.

With it, authentication failure **exits 2 and reports no failing tests at all**,
because a login you could not complete says nothing about the code under review.
That distinction is the same one behind `not run`: never report a verdict about
an application you did not actually exercise.

`verify` is judged twice: once on the page the login ended on, and again on the
same page in a new browser context holding only the captured session, which is
what every test starts from. A session that works for the login and does not
survive capture (one an app keeps in memory or a service worker) stops the run
there, with exit 2 and a message saying the captured session does not keep the
sign-in, instead of every test failing on the login page. That costs a second
model call.

Name something only that user sees. A `verify` that also holds for a visitor,
such as "the page has a menu", checks nothing.

### Reusing a login between runs

With `cache: true`, a login journey runs once and later runs reuse its session,
kept in `.blastproof/.auth-state.json`, which git ignores.

```yaml
auth:
  steps:
    - navigate to /login
    - fill the email field with {{env.TEST_EMAIL}}
    - fill the password field with {{env.TEST_PASSWORD}}
    - submit the login form
  verify: the page shows the account menu
  cache: true
```

With a `verify`, each run first judges it on the page the login ended on, opened
with the cached session: one model call. When it does not hold, the run says why,
signs in again and replaces the session. Without a `verify` an expired session is
reused as it is, and every test starts signed out.

### What the session holds

After the journey, blastproof keeps cookies, local storage and IndexedDB, and the
session storage of the page the login ended on. Each test's browser context
starts with all of it. An app that keeps its sign-in in IndexedDB or session
storage is signed in for its tests the way a cookie-based one is.

Session storage is written into each tab once, when a page of the login's origin
first loads, so a key your app removes later (on sign-out, say) stays removed.
To know it has done so, blastproof leaves one extra key in that tab's session
storage, `blastproof:session-seeded`.

## 2. A session captured by hand

For SSO, MFA, magic links — anything that cannot be scripted as a journey.

```yaml
auth:
  storage_state: .blastproof/auth.json
```

The file is a Playwright storage state: cookies plus local storage, captured
from a browser where you signed in yourself. It holds no session storage, so an
app that keeps its sign-in there needs a journey (strategy 1).

To produce one:

```bash
npx playwright open --save-storage=.blastproof/auth.json http://localhost:4173
```

Sign in in the window that opens, complete whatever second factor applies, then
close it. The file is written on close.

**A captured session is a credential.** The file holds live cookies, and anyone
holding it is signed in as you. `blastproof init` adds it to `.gitignore`;
never commit one, and treat it in CI exactly as you would a password — a secret
written to disk at job start, not a file in the repository.

Sessions expire, and a `verify` is how the run notices:

```yaml
auth:
  storage_state: .blastproof/auth.json
  verify: the page shows the account menu
  verify_at: /account
```

blastproof opens the page with the session, judges `verify` there, and exits 2
before any test if it does not hold. Then capture the session again. `verify_at`
is a path of the application. Without it the page is `base_url`, which may show
nothing about who is signed in. A login journey needs no `verify_at` and refuses
one: it is judged on the page it ends on.

If the page redirects to an origin you have not declared, as an expired session
behind an identity provider does, its content is not read and the session counts
as not signed in.

## 3. Static values

For token-based applications with no interactive login at all.

```yaml
auth:
  headers:
    Authorization: "Bearer {{env.API_TOKEN}}"
```

Headers are sent with every request the browser makes for the duration of the
run. `verify` and `verify_at` work here as they do for a captured session.

## Secrets

Everywhere above, `{{env.VAR}}` is the only way to reference a credential.

**The placeholder is what the model sees.** It survives intact through every
prompt and is substituted at the moment of typing — the real value exists
between the substitution and the keystroke, and never enters a page snapshot, a
step record, a log line or a report.

**A step may only use a variable it names.** The agent cannot type
`{{env.API_TOKEN}}` into a field unless the step it is executing references
`{{env.API_TOKEN}}`. This is enforced, not asked: a placeholder naming any other
variable is refused and never substituted. Without it, an agent facing a step
that supplies no value could name a variable of its own — and a secret nobody
pointed at that field is also a secret the redaction above was never told to
protect, since it registers the values your steps and your recipe reference.

Every value your tests or auth recipe reference is redacted from everything else
crossing into a prompt, in literal form, as an address encodes it and as the
page snapshot escapes it. Redaction
matches known values, so treat it as a strong default rather than a guarantee
against a deliberately hostile application.

In output, a redacted value appears as a label naming its variable,
`[redacted TEST_PASSWORD]`. The judge is told explicitly that a field holding a
label is filled rather than empty, so a redacted password does not cause a step
to fail for being unverifiable, and that two different labels are two different
values, so a step expecting one secret is not satisfied by a page showing another.

## Running a test signed out

A login test must not run inside an already-authenticated session — it would
pass without proving anything.

```yaml
summary: Signing in with valid credentials reaches the dashboard
priority: P0
auth: false
routes: ["/login"]
steps:
  - navigate to /login
  - fill the email field with {{env.TEST_EMAIL}}
  - fill the password field with {{env.TEST_PASSWORD}}
  - submit the login form and verify the dashboard heading is shown
```

`auth: false` on a test opts it out of every session.

## Testing as different users

Some bugs only show when you compare users: an admin action a member can see, a
deactivated account that still reaches the dashboard. Name each kind of user
under `auth.roles`, and say in each test which one it runs as.

```yaml
auth:
  steps:                       # the default session, for tests that name no role
    - navigate to /login
    - fill the email field with {{env.MEMBER_EMAIL}}
    - fill the password field with {{env.MEMBER_PASSWORD}}
    - submit the login form
  roles:
    admin:
      steps:
        - navigate to /login
        - fill the email field with {{env.ADMIN_EMAIL}}
        - fill the password field with {{env.ADMIN_PASSWORD}}
        - submit the login form
      verify: the page shows the admin menu
    api-client:
      headers:
        Authorization: "Bearer {{env.CLIENT_TOKEN}}"
```

```yaml
summary: A member is never offered a refund
steps:
  - navigate to /orders
  - verify no "Refund order" button is shown
```

```yaml
summary: An admin can refund an order
auth: admin
steps:
  - navigate to /orders
  - 'verify the page shows the button "Refund order #BP-1001"'
```

- Each role is a recipe of its own, with one of the three strategies and its own
  `verify`, `verify_at` and `cache`. Nothing is inherited from the default one.
- A run signs in once for each role its selected tests name, before the first
  test. A role nobody selected is never signed in as, and its variables need not
  be set. One that cannot sign in
  stops the run with exit 2, naming the role.
- A test naming a role the config does not define fails when it loads. It is
  never run as somebody else.
- `roles:` may stand alone. A test that names no role then runs signed out, and
  the run says how many do.
- A [named environment](./configuration.md) with an `auth` of its own replaces the
  whole block, roles included, so it must define every role the suite names.
- `plan` drafts with the default session.
- A test runs as one user from start to finish. A journey that needs two at once
  cannot be written.

A `verify` that names something only that role sees is worth more here than
anywhere: without it, an admin session that is really a member's, or nobody's, is
found only by the tests that happen to look.

If a role uses `storage_state`, keep its file out of git too. `init` ignores
`.blastproof/auth.json` and `.blastproof/auth-*.json`; a project scaffolded before
0.41.0 ignores only the first.

## What is not supported

Authentication that requires reading a code from an email inbox, an SMS, or an
authenticator app cannot be automated here — use strategy 2 and capture the
session by hand.

An identity provider on a different host needs that host declared in
`allowed_origins:`, or the agent will refuse to follow the redirect. See
[Trust boundaries](./trust-boundaries.md).
