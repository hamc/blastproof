# Running, selecting and gating

How a diff becomes a merge decision: the commands and their flags, how `--impacted` chooses tests, how the score gates, and the half of blastproof that needs no browser or key. Wiring it into a pipeline is in [Running in CI](./ci.md). Back to the [README](../README.md).

## How it works

<img src="https://raw.githubusercontent.com/hamc/blastproof/main/.github/coverage-flow.svg" width="100%"
     alt="How a diff becomes a merge decision. In CI, unattended: changed files are matched against the routes: and ignore: globs; matched files contribute affected routes, files matching neither are reported as unclassified and fail the run only under --fail-on-unmapped. Tests declaring an affected route are executed and produce a weighted score, which --min-score gates on. An affected route no test declares is reported as a coverage gap and never fails the run. Separately and manually, outside CI: blastproof plan loads such a route in Chromium, makes one model call, and produces a YAML draft you review, edit and run before committing it.">

**The boundary in the middle is the point.** Everything above it runs unattended on every pull request and ends in an exit code. Everything below it is something you choose to run, on your machine, and review before it lands.

A route no test covers is *reported*, never failed — blocking on it would punish you for an incomplete map instead of teaching you to complete it. Turning that report into a test is the manual half, and the draft it produces is not trusted until a person has read it.

## Commands and flags

Common flags — `blastproof <command> --help` has the full list:

| flag | |
| --- | --- |
| `--dry-run` | Print the selection (or, for `plan`, the routes it would draft) and exit. No browser, no API key |
| `--tag` · `--priority` · `--query` | Select a subset of tests |
| `--environment <name>` | Run in a named environment of the config — see [`environments`](./configuration.md#environments--one-suite-several-places-to-run) |
| `--url <url>` | Override `base_url` for this run (e.g. a PR preview) |
| `--repeat <n>` | Run each test n times on the same code, and say [how steady it is](#how-steady-a-test-is) |
| `--min-score <n>` | Gate on a weighted score instead of all-must-pass |
| `--fail-on-unmapped` | Fail when a changed file matches no `routes:` or `ignore:` glob |
| `--fail-on-authoring` | Fail when a step enters a value but names none, or [a YAML comment cuts it short](./writing-tests.md#quote-a-step-with-a-hash-in-it) (warns by default) |
| `--junit [path]` · `--html [path]` | Write reports |
| `--json [path]` | Write the run [as JSON](#a-run-a-program-can-read), for a coding agent or a script |
| `--concurrency <n>` | Run tests at once — [when that is safe](./configuration.md#concurrency--running-tests-at-once) |
| `--replay` · `--no-replay` | Replay the actions of steps that passed last time instead of asking the model, or ask it for everything — [what that changes](./configuration.md#replay--repeating-what-passed-last-time) |
| `--write` | `plan` only — persist drafts instead of previewing |
| `--max-llm-calls` · `--max-tokens` · `--max-duration` | [Bound what a run may spend](./configuration.md#budget--bounding-what-a-run-spends) |

Exit codes: **0** pass, **1** the gate failed or the run stopped (its budget, or the model provider refusing a call: `Run incomplete:`), **2** usage or config error.

**Generated drafts are never executed and never affect the score.** An unreviewed model-written test in the merge path fails in two directions: a hallucinated expectation blocks a correct PR, and a credulous one waves a broken change through while looking like coverage. `plan` makes the gap visible with a draft to review; it does not make an uncovered route safe.

## Impact mapping

`--impacted` runs only the tests whose `routes:` intersect the routes your diff can affect, mapped from changed files by globs you maintain in `.blastproof/config.yaml`:

```yaml
routes:
  "src/cart/**": ["/cart", "/checkout"]
ignore:
  - "**/*.md"
```

The key is the file glob and the value is the routes it can affect — the opposite way round from a test file's own `routes:`, which is a plain list of the routes that test covers. Inverted, the map matches nothing at all and every run reports a diff that affected no page, so `blastproof` refuses a map written that way rather than running green against it.

**A changed file no glob matches also selects the tests of the pages that import it**, directly or through other files, and the report shows how it got there:

```
  1 unclassified, matched by no routes: or ignore: glob:
      src/lib/money.ts
        imported by src/cart/total.ts: /cart
        imported by src/lib/tax.ts, imported by src/orders/list.ts: /orders
```

Each path stops at the first file a glob matches, so your router, which imports every page, does not make every change select every test. Imports are read from the source of JavaScript and TypeScript files, Vue, Svelte and Astro components and stylesheets, following `tsconfig.json` paths, packages of the same repository and `package.json` `imports`. No model is called. Some imports cannot be seen: most aliases declared only in a bundler's configuration, a path computed at run time, files a framework joins by convention.

Every changed file lands in one of three buckets: it matches `routes:` and contributes them, matches `ignore:` and is knowingly irrelevant, or **matches neither — nobody has said what it affects**. `--fail-on-unmapped` blocks on that third case, naming the files, the routes they are imported from and both ways to resolve them. It blocks on a file its imports explain too: an import that was missed would otherwise turn a red into a green, so the imports add tests and never vouch for a file.

**The diff is `git diff <base>...HEAD`, so it compares commits.** Work you have not committed — edited, staged or untracked — is not in it. That is the right comparison in CI, where everything is committed by the time the workflow runs, and the wrong one on the machine you are writing the change on: a run against a dirty working tree selects from your last commit, not from your editor.

It says so rather than leaving you to notice. Any working-tree change the diff excluded is named on stderr, with the routes it maps to, on `run --impacted` and `plan --base` alike. It changes nothing about what is selected, and on its own no exit code. Files your `ignore:` globs already cover stay silent, and so do files already in the diff, whose routes are selected either way.

`--fail-on-unmapped` counts those that match no glob, alongside the diff's own, and names them as uncommitted. A file `routes:` maps does not block, since it has been classified. An uncommitted file that is not part of your change can be stashed or added to `.gitignore`. If the working tree cannot be read, the flag blocks rather than pass on a list it never saw. A clean checkout in CI adds nothing here, but a step before blastproof that writes a file git does not ignore (an install that rewrites a lockfile, a build, codegen) now counts.

**Nothing is ignored by default**, on purpose: a default that guesses on your behalf would hide the first files worth thinking about. The flag is additive — a run can meet `--min-score` and still be blocked here, because "the tests I ran passed" and "something changed that nobody classified" are different claims.

It blocks on files that are *unclassified*, not *misclassified*. A shared module mapped to `/cart` and also imported from `/orders` is named in the impact report, with the importer. Your mapping still decides what runs: a file can be imported by a page it cannot affect, and only you know that. An importer mapped to all of the file's routes and more, as a router is, is not named.

## Score and merge gating

Each run scores the percentage of executed test **weight** that passed, weighing 3 at P0, 2 at P1, 1 at P2 — so a failing checkout costs three times a failing tooltip.

```bash
blastproof run                   # any failure exits 1 (strict, the default)
blastproof run --min-score 80    # one failing P2 is tolerated
```

`--min-score` **replaces** the all-must-pass rule rather than adding to it. Only executed tests count: filtered and unrouted tests are neither numerator nor denominator, and a run that executed nothing scores 100, so a docs-only PR is never blocked. A score is 100 only when nothing failed, so `--min-score 100` is as strict as no flag. JUnit carries the score as a `<property name="score">`, and unrouted tests appear as `<skipped/>` so the coverage gap shows up in CI rather than vanishing. The warnings the run prints (uncommitted work, route drift, a step that names no value) are in both reports too: JUnit counts them in `<property name="warnings">` with their text in `<system-err>`, and the HTML report shows them right after the score.

**The verdict behind that number is pinned, and that is not the same as reproducible.** The model call that decides whether a step passed runs at temperature 0, so the same page and the same expectation are not re-sampled into a different answer — a gate that flips on identical input teaches people to re-run until green, which is worse than no gate. What pinning does not survive: provider-side batching, floating point, and a gateway routing two calls to different providers or quantizations. Expect far less variance, not a guarantee of the same output twice.

**A failed test says what the browser reported.** Under the step's reason, the summary and both reports list the requests that failed or answered 4xx or 5xx, the uncaught exceptions and the `console.error` lines of that step, and the failed requests and exceptions of the steps before it:

```
X Guest checks out (.blastproof/tests/checkout.yaml)
  failing step: verify the page confirms the order
  reason: assertion failed: The page still shows the checkout form …
  the browser reported:
    earlier, in "place the order": POST http://localhost:3000/api/orders answered 500
```

It is a lead for whoever opens the report, never a verdict: a page that logs errors and does what the step asks passes, and neither the agent nor the judge is told. Only `base_url`'s origin and `allowed_origins:` are shown in full. If your API is on another host or port, you see its origin, the method and the status; declare it to see the path. A script on another host that wraps `console.error`, as some error trackers do, makes the browser attribute your own lines to that host. What is left out of an address, and why, is in [Trust boundaries](./trust-boundaries.md).

**A step that passed is not always a step that worked as written.** When one of a step's actions failed or was refused, or a check of it failed on the settled page, and the step then passed, the summary lists it after the failures, with what went wrong first:

```
~ User reaches the login form (.blastproof/tests/login.yaml)
  step passed after 1 failed attempt: Verify the login page shows a heading containing "Login" …
  first: assertion failed: The page displays a product listings view with 'All Products' heading …
```

That one is a finding: the link to `/login` landed on the home page, and the agent reached the form through the menu. A recovered step still passes and counts in the score as before; the list is there so that a green run does not hide it. JUnit counts them in `<property name="recovered_steps">`, with the same lines in the test case's `<system-out>`, and the HTML report labels the step. A step the agent gave up on and that the check after it then passed is listed too, since the agent had failed it. A malformed answer from the model does not make a step recovered, and neither does a check that passed once the page finished loading.

The calls that *choose* an action, and the one that drafts a test, are deliberately left free — that latitude is what re-resolves a control after a redesign instead of failing on it.

Wiring this into a pipeline, with the gating patterns worth knowing: [Running in CI](./ci.md). The Action is listed on the GitHub Marketplace as [blastproof e2e AI testing](https://github.com/marketplace/actions/blastproof-e2e-ai-testing).

## How steady a test is

A model chooses the actions and judges the page, so the same test on the same code can pass once and fail the next time. Before you trust a test with a merge, or when one failed and you suspect the test, run it several times:

```bash
blastproof run --query "Guest checks out" --repeat 5
```

```
MIXED  4 of 5 passed  P0  Guest checks out  12.4s on average
```

`MIXED` passed in some runs and failed in others, and each failed run is listed with its step, its reason and its screenshot. `FAIL` failed every time, which points at the application or at the test as written. Five green runs are not proof: a test that fails once in ten passes five in a row more often than not.

- **It is not a retry.** One failed run fails the command. With `--min-score`, a test counts as passed only when every run of it passed.
- **The application has to be the same each time.** A test that writes data meets what its earlier runs left, and can fail for that alone. Reset the application between runs or repeat tests that only read. The tests run in rounds, the whole selection and then the whole selection again, and a test never runs beside itself.
- **It costs n times the calls.** n is at most 1000. `--dry-run --repeat 5` shows the ceiling, and a `budget:` covers all the runs together. Runs it stops are counted as not run.
- **Replay is off**, even when the config turns it on, because a replayed step repeats the saved path instead of asking the model. `--replay` turns it back on.
- **The login happens once**, so a login journey in `auth:` is not repeated. A test with `auth: false` that signs in is. A test that signs the user out on the server can leave every later run signed out.

## A run a program can read

`run --json` and `test --json` write the run to `.blastproof/reports/run.json`, or to the path you give:

```json
{
  "version": 1,
  "outcome": "failed",
  "exitCode": 1,
  "score": 60,
  "impact": {
    "base": "main",
    "changedFiles": ["src/lib/money.ts"],
    "unclassifiedFiles": [
      {
        "file": "src/lib/money.ts",
        "reaches": [{ "importedBy": ["src/lib/total.ts", "src/cart/page.tsx"], "routes": ["/cart"] }]
      }
    ],
    "routes": [{ "route": "/cart", "covered": true }]
  },
  "tests": [
    {
      "file": ".blastproof/tests/checkout.yaml",
      "summary": "Guest checks out",
      "status": "failed",
      "failedStep": "verify the page confirms the order",
      "reason": "assertion failed: The page still shows the checkout form",
      "browserReported": ["earlier, in \"place the order\": POST http://localhost:3000/api/orders answered 500"],
      "screenshot": ".blastproof/reports/2026-12-27T12-00-00/guest-checks-out-checkout-yaml.png"
    }
  ]
}
```

The example is shortened: a test also has its steps, and the failed step has the agent's actions with their results.

- `outcome` is the exit code in a word: `passed`, `failed`, `incomplete` (a budget or the model provider stopped the run) or `error` (exit 2, with the reason in `errors`). With `--min-score` a run can pass with a failed test in it, and a run that selected no test passes with `tests` empty.
- The file is written as `unfinished` when the run starts and again when it ends, so it does not hold an earlier run's results. A flag the CLI rejects ends the command before that, and leaves the file as it was.
- With `--dry-run` it has `selected` and `maxModelCalls`, and needs no key and no browser.
- With `--repeat` it has `repeat` and, in `repeated`, how many runs of each test `passed`, `failed` and were `notRun`. `tests` then has one entry for each run, with its number in `run`.
- `test --json` has the outcome of the whole command, a draft that failed included, and the tests it ran. The drafts themselves are not in it.
- A field that does not apply is absent. New fields can appear; `version` goes up when an existing one changes meaning or goes away.
- Secrets are masked as in the other reports. Screenshots cannot be: `screenshotMayShowSecrets` is there when the run held an `{{env.*}}` value.

## Without a browser or a key

Half of blastproof is deterministic and free. These need no model, no browser and no network:

```bash
blastproof run --dry-run                              # what would run
blastproof run --impacted --dry-run                   # + which routes the diff touches
blastproof run --impacted --fail-on-unmapped --dry-run # + gate on unclassified files
blastproof plan --base main --dry-run                 # affected routes no test covers, no key needed
```

They report affected routes, files nobody has classified, and affected routes no test covers — a coverage-gap report with an exit code, useful even on a repo whose suite is Playwright or Cypress.
