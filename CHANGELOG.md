# Changelog

All notable changes are recorded here. This project follows [semantic versioning](https://semver.org/);
while it is pre-1.0, a minor bump may change existing behaviour and a patch never does.

## [Unreleased]

## [0.46.0] — 2027-01-02

### Added

- **`run --repeat <n>` says how steady a test is**
  ([#263](https://github.com/hamc/blastproof/issues/263)). It runs each selected test n times on the same
  code and reports how many of its runs passed, with the step and reason of each that failed. A test that
  went both ways shows as `MIXED`. It is not a retry: one failed run fails the command, and under `--min-score` a
  test counts as passed only when all its runs passed. All the reports carry it.

### Fixed

- **A score is 100 only when nothing failed.** It was rounded, so in a large suite one failed P2 test could
  score 99.7, show as 100 and pass `--min-score 100`.

## [0.45.0] — 2027-01-02

Minor. A step such as `verify order #1001` could lose its number without a word. Read "Changed" if you
use `--fail-on-authoring`.

### Added

- **A step cut short by a YAML comment is reported**
  ([#261](https://github.com/hamc/blastproof/issues/261)). In YAML ` #` starts a comment in an unquoted
  value too, so `verify the button "Refund order #BP-1001"` ran as `verify the button "Refund order`, and
  the order number was never checked. `run` now warns with the text that is left. The fix is to quote the
  whole step. The same is reported, by line and column, for `auth` steps and `verify` in the config.

### Changed

- **`--fail-on-authoring` also fails on a step cut short this way.** A suite that passes this gate today
  can fail it after the update, if it has such a step.

## [0.44.2] — 2027-01-02

Patch. A test could fail because the model called the right button by the text on it. Nothing else
changes.

### Fixed

- **A refused target says which name to use**
  ([#258](https://github.com/hamc/blastproof/issues/258)). On a button whose accessible name is "Login"
  and whose text is "Log in", a model could pick the right button, call it "Log in", and be refused
  until the step failed. The refusal only told it to look for another element. It now also gives the
  role and name to answer with if the element is the right one.

## [0.44.1] — 2027-01-02

Patch. A secret of some 6 KB or more could be printed by an error. Update if you use one. Nothing
else changes.

### Security

- **A long secret is masked, and never printed by an error**
  ([#251](https://github.com/hamc/blastproof/issues/251)). A value of some 6 KB or more, such as a
  large JSON credential, stopped the run with an error that held the value. If you have seen an
  `Invalid regular expression` error in a log, consider changing that secret.

## [0.44.0] — 2027-01-02

Minor. A session that has expired, or is another user's, stops the run before the first test, however
it was made. If you have a `verify` beside `storage_state`, `headers` or `cookies`, read "Changed".

### Added

- **`auth.verify` is checked for every session**
  ([#238](https://github.com/hamc/blastproof/issues/238)). It was judged only after a login journey.
  A session from `storage_state`, `headers` or `cookies` was never checked, so one that had expired let
  a test like "a member never sees the refund button" pass for somebody signed out. Now blastproof
  opens a page with the session before the first test and exits 2 if `verify` does not hold. New
  `auth.verify_at` names the page; without it, `base_url`.
- **A cached session that has expired signs in again.** With `auth.cache` and a `verify`, each run
  checks the cached session first, which costs one model call, and replaces it when it no longer holds.

### Changed

- A `verify` beside `storage_state`, `headers` or `cookies` printed a warning and was ignored. It can
  now stop the run. If it names something `base_url` does not show, set `verify_at`.
- A `verify` that fails on a page opened with the session is asked once more before the run stops, and
  a page outside the allowed origins is not read.

### Fixed

- `auth.cache` beside `storage_state`, `headers` or `cookies` used a session an earlier login journey
  had cached, in place of the one configured.

### Security

- A variable named only in `verify` is masked. Its value, when the page showed it, reached the model
  provider.
- After a login journey, a page that redirected to an undeclared origin while `verify` was judged could
  be read by the model. The origin is now checked again before anything is sent.
- When the page a login ended on did not open again, the error could print its whole address, with any
  token in its query. The query is now cut.

## [0.43.2] — 2027-01-01

Patch. A secret with a space or a special character, in the address of a page or a link, could reach
the model provider and the reports. Update if one of yours can appear there. Nothing else changes.

### Security

- **A secret is masked in an address however the browser encodes it**
  ([#248](https://github.com/hamc/blastproof/issues/248)). The mask knew one encoding of the whole
  value, and an address encodes some characters and not others: `p@ss"w` became `p@ss%22w`, and a
  form sent `a b` as `a+b`. Such a value from `{{env.*}}`, in the address of a page or a link,
  reached the model provider and could reach a report. If yours has a space or a special character
  and appears in an address, consider changing it.
- **Two similar secrets are told apart.** When one was found inside the encoding of another, or across
  its edge, a piece could be left in the text. All of both is now masked, and the label names the
  longer one.

## [0.43.1] — 2027-01-01

Patch. A secret holding a quote, a backslash or an apostrophe could reach the model provider and the
reports. Update if one of yours does. Nothing else changes.

### Security

- **A secret with a quote, a backslash or an apostrophe is masked in a snapshot**
  ([#245](https://github.com/hamc/blastproof/issues/245)). The snapshot escapes these characters
  when it prints an element's name, and sometimes its text, and the mask looked only for the value
  as it is. A page that showed such a value from `{{env.*}}` sent it to the model provider, and
  could put it in a report. If a page your tests visit shows one, consider changing that secret.

## [0.43.0] — 2026-12-27

Minor. A failure is easier to fix: the reports say what the browser saw go wrong, and `--json` gives
the whole run to a coding agent or a script. What is selected, executed and judged does not change,
and nor do the exit codes.

### Added

- **A failed test says what the browser reported**
  ([#235](https://github.com/hamc/blastproof/issues/235)). The summary, JUnit and the HTML report
  list the failed requests, uncaught exceptions and `console.error` lines of the step that failed,
  and the failed requests and exceptions of the steps before it, since a form often breaks one step
  before the check that notices. It never changes a verdict and is not shown to the model. An
  address is printed without its query. For an origin outside `base_url` and `allowed_origins`,
  only the origin, method and status are.
- **`--json` writes the run for a program to read**
  ([#236](https://github.com/hamc/blastproof/issues/236)). `run` and `test` write the outcome, what
  the diff reaches, each test and, for a failed step, what the agent did, to
  `.blastproof/reports/run.json` or a path of your choice. It works with `--dry-run`, and the agent
  skill now reads it instead of the terminal text.

## [0.42.0] — 2026-12-27

Minor. A change to a shared module now selects the tests of the pages that import it. Before, a file
nobody had mapped selected nothing. `--impacted` can therefore run more tests than it did, and
never fewer, and `--fail-on-unmapped` still blocks on the same files. How a step is executed and
judged does not change.

### Added

- **Impact follows the imports** ([#1](https://github.com/hamc/blastproof/issues/1)). A changed
  file no `routes:` glob matches now also selects the tests of the pages that import it, directly or
  through other files, and the impact report shows the path: `src/lib/money.ts`, imported by
  `src/cart/total.ts`: `/cart`. A shared module nobody mapped used to select nothing. It reads
  JavaScript, TypeScript, Vue, Svelte, Astro and stylesheets, through `tsconfig.json` paths,
  workspace packages and `package.json` `imports`, with no model call and no new dependency.
  `--impacted` can select more tests than before, never fewer, so a score can move, and
  `--fail-on-unmapped` is as strict as it was: it still blocks on such a file, and now names the
  routes to map it to.
- **A mapping that leaves a page out is named.** When a changed file is mapped to `/cart` and also
  imported from a page mapped to `/orders`, the impact report says so. The mapping still decides
  what runs.
- **Windows is supported** ([#8](https://github.com/hamc/blastproof/issues/8)). The unit tests now
  run on Windows in CI. The CLI, a run against the demo app and the tab and popup cases were also
  run there once in a real browser, with no change needed.

### Fixed

- **A changed file with an accent in its name matches its glob.** Git quoted the name, so
  `src/café.ts` matched nothing and was always unclassified. `--fail-on-unmapped` no longer blocks
  on one that a glob does match.
- **A control character in a warning no longer makes the JUnit file invalid.**

## [0.41.0] — 2026-12-27

Minor. A suite can name the environments it runs in and the users it runs as, so one suite covers a
local server, a preview and staging, and one run can compare what an admin and a member see. A
config with neither runs its tests as before; two things around it change. A `verify` beside a
strategy that never judged it now prints a warning, and the dry run's worst case is higher when a
login has a `verify`, because it left those calls out.

### Added

- **Named environments** ([#11](https://github.com/hamc/blastproof/issues/11)). A suite that runs
  locally, on a preview and in staging can name each place under `environments:`, with its own
  `base_url`, `allowed_origins` and `auth`, and choose one with `--environment staging`,
  `BLASTPROOF_ENVIRONMENT` or the Action's `environment` input. What an environment sets replaces
  the top-level setting, and an unknown name stops the run instead of testing the wrong
  application. A session kept by `auth.cache` is reused only in the environment it came from.
- **Tests can sign in as different users** ([#12](https://github.com/hamc/blastproof/issues/12)).
  Recipes named under `auth.roles` stand beside the default session, and a test picks one with
  `auth: admin`, so "a member must never see the refund button" can be tested in the same run as
  "an admin does". A run signs in once for each role its selected tests name. A test naming a role
  the config does not define fails when it loads, and never runs as somebody else. The dogfood
  suite gains an admin and a shopper test.

### Fixed

- **A `verify` that nothing checks says so.** Only a login journey is verified. A `verify` beside
  `storage_state`, `headers` or `cookies` was ignored in silence, and now prints a warning.
- **A login no selected test needs no longer needs its variables set.** An unset variable in the
  `auth` recipe stopped a run whose tests all declare `auth: false`.
- **The dry run's worst case counts `auth.verify`.** The number is a maximum, and a login with a
  `verify` could spend calls it did not include.

## [0.40.0] — 2026-12-26

Minor. The agent follows new tabs and popups, and can scroll, so a link that opens a tab, a
consent window and a list that loads as it is scrolled are now reachable. One behaviour changes for
a test that already ran: when the check after an action step does not hold, the failure is now
reported at the check rather than at the action step before it. A test that never opens a second
tab and never needed to scroll otherwise runs as before. The reliability benchmark, now 14 tests
and 21 mutants, was run on `gpt-6-luna` and `claude-haiku-5-5` before tagging: no wrong verdict in
175 runs on either.

### Added

- **The agent follows new tabs and popups** ([#22](https://github.com/hamc/blastproof/issues/22)).
  A link that opens in a new tab, a consent window or a sign-in popup used to be invisible: the
  click read as having done nothing. The agent now moves to a new tab, as a browser brings it to
  the front, and back to the page that opened it when that tab closes itself. While more than one
  tab is open, the snapshot starts with a list of them, and a click on one switches to it, in a
  check too. A tab outside `base_url` and `allowed_origins` is not followed and nothing in it is
  read; the action that opened it names its origin. Native dialogs and file pickers work in every
  tab. A test that never opens a second tab sees exactly what it saw before. One that passed
  because a popup was ignored, and acts on the page behind it, may now need a step that switches
  back to that tab. The dogfood suite gains a consent-window journey.
- **The agent can scroll** ([#22](https://github.com/hamc/blastproof/issues/22)). A list that
  loads more as it is scrolled, or a section that renders only once reached, used to be out of
  reach: nothing past what the page first rendered existed for the agent. It now scrolls to an
  element, in the page or in a box that scrolls on its own, and waits up to 3 seconds for what the
  scroll loads. A check may scroll, since a scroll is not a commit. The dogfood
  suite gains a reviews page that loads as it is scrolled.

### Changed

- **A check no longer fails the `done` of the action step before it.** Since 0.33.0 an action step
  followed by a check has its `done` judged on that check, so the step can pass on a page the agent
  misread. A failing judgment there also failed the action step, before the check could run, and
  the agent, which is not told the check, could not do what the check alone needed, such as
  scroll. The action step now closes on its `done`, and the check decides on its own, on the page
  the step left: it may scroll or hover, and may not navigate, type or press a key. A test that fails because of
  such a check now usually reports the failure at the check rather than one step earlier.

### Fixed

- **A blank page is no longer read once the application has opened.** A window from outside
  `base_url` and `allowed_origins` that the application opened without `noopener` could send the
  page that opened it to `about:blank` and write into it, and the agent read and acted on what it
  wrote. A page that turns blank during a test now fails the step, as a page outside the allowed
  origins does. So does a page the application itself sends to `about:blank` and writes into, a
  print view for instance, which used to be read.

## [0.39.0] — 2026-12-13

Minor. The agent can upload a file, which nothing could do before: a step that uploads failed
every time. A test that does not declare `files:` runs as before, except that a click opening a
file picker now says so in its result, and the agent's instructions name the new action.
The reliability benchmark, now 12 tests and 19 mutants, was run on `gpt-6-luna` and
`claude-haiku-5-5` before tagging: no wrong verdict in 155 runs on either.

### Added

- **The agent uploads files** ([#22](https://github.com/hamc/blastproof/issues/22)). A new action,
  `upload`, clicks the control that opens the file picker and chooses a file, so an avatar, an
  import or an attachment can be tested. It reaches a file input, a label styled as a button around
  a hidden input, and a button that opens one. A test declares the files it may upload under
  `files:`, relative to the project root, and a path outside the project (a symbolic link included),
  inside `.git` or ignored by git fails the test file when it loads. The model chooses only among them. An upload counts as a
  commit: the same file is not sent to the same control twice in a step, and a verification step
  cannot upload. A click that opens a file picker without an upload now says so, where it used to
  read as a click that did nothing, except on a button whose handler opens the picker a moment
  later. The dogfood suite gains an upload journey, whose server
  confirms the file it received.

## [0.38.0] — 2026-12-07

Minor. Nothing that runs today changes: `llm.headers` is new and off unless set. A gateway in front
of the model that refuses a request without a header of its own now works without a proxy. An
invalid YAML file is now reported by line, column and a reason, without quoting the file, so a
value written into the config or a test can no longer reach a log or a report that way.

### Added

- **`llm.headers`: headers sent with every model request**
  ([#222](https://github.com/hamc/blastproof/issues/222)), for a gateway that refuses a request
  without one of its own: a session or tenant id, or a second credential. It works for all three
  providers. A value may hold `{{env.VAR}}`, and a variable that is not set, or set to nothing, stops the run
  before the browser launches, as does a value with a line break. Values are never printed or written into a report. `BLASTPROOF_LLM_HEADERS`, a
  JSON object, replaces the map for one run. `Authorization`, `x-api-key`, `anthropic-version`,
  `Content-Type`, `Content-Length`, `Host` and `User-Agent` are refused, because blastproof or the AI
  SDK sets them, and a custom `Authorization` would otherwise replace the API key.

### Fixed

- **An invalid YAML error no longer quotes the line it failed on**
  ([#224](https://github.com/hamc/blastproof/issues/224)). The message for a configuration or test
  file that is not valid YAML ended with the failing line, which can hold a value written into the
  file, such as a header or a password, and a broken test file's message is also written into the
  JUnit and HTML reports. Some of the parser's own reasons quoted part of a value too (a tag, an
  alias, an escape), and so did its warnings. Errors and warnings now name the file, the line, the
  column and a reason of their own only:
  `Invalid YAML in .blastproof/config.yaml at line 5, column 20: a value holds a ": " that starts a
  nested mapping; quote the value`.

## [0.37.0] — 2026-12-05

Minor. One change reaches a run that changes nothing: with `--fail-on-unmapped`, an uncommitted
file that no `routes:` or `ignore:` glob classifies now blocks, where it used to be only named. A
clean checkout is unaffected, but a CI step before blastproof that writes a file git does not
ignore now counts. The judge also no longer passes a check about the page while only a native
dialog is visible.

### Changed

- **`--fail-on-unmapped` counts an unclassified file that is not committed yet**
  ([#104](https://github.com/hamc/blastproof/issues/104)). It read only the diff between commits, so
  a changed file no `routes:` or `ignore:` glob classifies, still uncommitted, was named in a
  warning and the gate exited 0. It now blocks on that file, named as uncommitted. A local run with
  the flag on a dirty tree can exit 1 where it exited 0. A file `routes:` maps does not block, and
  neither does a clean checkout. In CI, a step before blastproof that writes a file git does not
  ignore (an install that rewrites a lockfile, a build, codegen) now counts. With the flag, a working tree that cannot be read
  blocks too. Selection does not change.

### Fixed

- **A check about the page no longer passes on a native dialog alone**
  ([#218](https://github.com/hamc/blastproof/issues/218)). While a `confirm()`, `alert()` or
  `prompt()` is open, the page behind it cannot be seen, and the snapshot is the dialog. Judged then,
  "verify the Mechanical Keyboard is still in the cart" passed 1 time in 5 on `gpt-6-luna`, on the
  claim that the dialog named the keyboard. The judge now says whether a step's outcome would be
  seen on the dialog or on the page, and a judgment about the page fails until the dialog is
  answered. A step about the dialog itself ("verify the app asks before removing …") still passes.
  The first judge is not asked about a dialog. A judgment of an ordinary page is unchanged.

## [0.36.0] — 2026-11-29

Minor. One change reaches a run that changes nothing: a native `confirm()`, `alert()` or `prompt()`
is no longer answered "Cancel" unseen, so a step that passed only because a dialog was dismissed
for it now meets the dialog and must answer it. The reports gain a line for a step that passed only
after a failed attempt; the verdict and the score do not change.

### Added

- **A step that passed only after a failed attempt is reported**
  ([#78](https://github.com/hamc/blastproof/issues/78)). A step whose action failed or was refused,
  whose check failed on the settled page, or that the agent declared done before it was, and that
  then passed read exactly like one that worked as written. In #78, a link to `/login` landed on the home page, the agent reached the form through
  the menu, and the report said Score 100. The summary now lists such steps after the failures,
  with what went wrong first; JUnit counts them in `recovered_steps` and puts the lines in the test
  case's `<system-out>`; the HTML report labels the step. The verdict and the score do not change.

- **Native `alert`, `confirm` and `prompt` dialogs are shown to the agent and answered by it**
  ([#22](https://github.com/hamc/blastproof/issues/22)). Before, Playwright dismissed every one
  unseen, so a button guarded by `confirm()` never did what it guarded and the step failed with a
  reason about the page. While a dialog is open the snapshot is the dialog, with its message and
  buttons, and the agent clicks the one the step calls for (`OK`, `Cancel`, or for a page asking to
  leave, `Leave` or `Stay`); a `prompt` takes a `fill` first. No new action: the ref, value and
  replay rules hold for these clicks as for any other. A check answers only an `alert`. A dialog
  opened by a frame outside the allowed origins is dismissed unseen, with one warning per origin.

## [0.35.0] — 2026-11-20

Minor, with nothing changed for a run that does not opt in: replaying the steps that passed is off
by default. The one change without opting in is that `init` now ignores `.blastproof/cache/` in a
new project.

### Added

- **A step that passed is replayed, and the model is asked only when the replay stops working**
  ([#144](https://github.com/hamc/blastproof/issues/144)). Off by default: `replay: true`, or
  `--replay`. When a test passes, the actions that succeeded in each step are saved under
  `.blastproof/cache/replay/` as the role and name the page showed and the value as written, never a
  secret or a selector, and the next run performs them without a model call. A check is still judged
  on the live page on every run. A saved element missing or there twice, a refused or failed action,
  a page that no longer changes where it did and a failed judgment each hand the step to the model,
  without spending an attempt, and the path it finds replaces the saved one when the test passes. On
  this repository's suite, a run went from 105 model calls to 44 on `gpt-6-luna` and from 113 to 49
  on Haiku 4.5, in about half the time, and on the benchmark of seeded bugs no bug was hidden on Haiku 4.5 or `gpt-6-luna`.
  The summary, the HTML report and JUnit (`replayed_steps`, `model_steps`, `healed_steps`) say how
  each step was decided. `init` now ignores `.blastproof/cache/`; a project set up before this
  release adds `cache/` to `.blastproof/.gitignore` itself, since `init` never rewrites an existing
  one.

## [0.34.0] — 2026-11-14

Minor, with a behaviour change: within a step, a form already submitted is not submitted again by
Enter, or by its button on the form that came back empty. Two step shapes that ran before are now
refused, and `docs/writing-tests.md` names them.

### Fixed

- **A form is not submitted twice in one step by Enter, or by its button again on the emptied form**
  ([#205](https://github.com/hamc/blastproof/issues/205)). The runner refuses to repeat a commit
  within a step, and two routes got past it on the demo app's notes page, 2 runs in 10 on
  `gpt-6-luna`. After its repeated click was refused, the agent pressed Enter in the field and wrote
  a second note: a key press is now the click it stands for, so Enter or Space on a button is that
  button's click and Enter in a field of a form is the click of the form's submit button, which the
  runner asks the browser for. And the same button pressed twice in a row, allowed when the page
  changed so that a tour's "Next" works, went through on a form that had come back empty, sent an
  empty form and failed a correct application: that repeat is now refused when a field that held a
  value before the press is on the page again with no value. A press that names no key now counts
  as the Enter it sends. A form built without a `<form>` element is still not covered, and
  `docs/writing-tests.md` names the two steps this refuses that are not duplicates.

## [0.33.0] — 2026-11-10

Minor, with a behaviour change: an action step followed directly by a check is judged on that check.
A test written as `submit the form` and then `verify …` stops failing a correct application on a
page that resets after the submit, and such a step no longer passes on the agent's word alone when
the check does not hold.

### Changed

- **An action step followed by a check is judged on that check** ([#44](https://github.com/hamc/blastproof/issues/44)).
  A step that names an action and no outcome, like `submit the add-note form`, closed on the agent's
  word, and on a page that comes back reset after a submit the agent could not tell success from
  nothing: on the demo app's notes page it failed a correct application 10 runs in 10 on Haiku. When
  such a step is followed directly by a check, the judge now reads the two as one sentence
  (`submit the add-note form and verify the note … appears`). The step's `done` is judged on the
  check, which can fail a step that used to pass on the agent's word, and a step about to fail after
  one of its actions succeeded passes if the check already holds. The agent itself is never shown the
  check, so it is not steered to produce it. Reports still show both steps as written, the check still
  runs as its own step, and a value only the check names cannot be typed. English check verbs only.

## [0.32.0] — 2026-11-07

Minor, with a behaviour change: the agent sees inside a frame only when the frame's origin is the
application's or declared in `allowed_origins:`. A test that drives a form embedded from another
origin, such as a hosted payment frame, needs that origin declared.

### Changed

- **A frame's content is shown to the agent only from a declared origin** ([#21](https://github.com/hamc/blastproof/issues/21)).
  Since 0.25.0 the agent could already see and act inside an `iframe`, including one from another
  origin, with nothing in `allowed_origins:` — while a navigation to that same origin was refused. A
  frame on the application's origin, or on one `allowed_origins:` declares, is shown as before. Any
  other frame is replaced by one line saying its content is not shown and why, and the run prints one
  warning per origin, naming the `allowed_origins:` entry to add. **A test that drives an embedded
  form from another origin, such as a hosted payment frame, fails after upgrading until that origin
  is declared.** Embedded content is no longer listed as unsupported.

## [0.31.0] — 2026-11-07

Minor: a new agent action, `hover`. The agent's record of a step now also lists the checks that
failed and what each action changed on the page; the judge is unchanged.

### Added

- **The agent can hover** ([#22](https://github.com/hamc/blastproof/issues/22)). A new action, `hover`,
  points at an element without clicking it, so a menu, tooltip or control that appears only on hover
  can be reached. It is not a commit: it may be repeated, and it is allowed in a step that only
  verifies. The rest of #22 (scroll, upload, tabs, native dialogs, drag and drop) is still unsupported.

### Fixed

- **The agent reads what its action did and which checks failed** ([#83](https://github.com/hamc/blastproof/issues/83)).
  A step could fail because the agent took an action that did not produce the outcome, a search
  typed but never submitted, and then checked the unchanged page until the step ran out of attempts.
  The record of the step at the top of the agent's prompt now lists the checks that failed, and after
  each action it says what changed on the page: nothing at all, or the few lines that changed. On
  OWASP Juice Shop's search, Haiku passed 7 and 9 of 20 runs in two measurements instead of 3; the
  reference model stayed at 10 of 10, and the reliability benchmark found no new wrong verdict. The
  judge's record is unchanged.

## [0.30.0] — 2026-10-31

Minor: a login journey's session now carries IndexedDB and session storage, and `auth.verify` is
judged a second time where tests use the session. The impact report is reorganised; its exit code
and selection are unchanged.

### Fixed

- **A login journey's session reaches the tests whole** ([#59](https://github.com/hamc/blastproof/issues/59)).
  Only cookies and local storage were carried from the login to the tests, so an app that keeps its
  sign-in in IndexedDB or session storage was signed in for the login and signed out for every test.
  The session now includes IndexedDB and the session storage of the page the login ended on.
  Playwright's IndexedDB capture drops any key or value that is `0`, `''`, `false` or `null`, which
  made a real app's state fail to restore at all; blastproof reads those back from the page and puts
  them in. With `auth.verify`, the sign-in is judged a second time in a new browser context holding
  only the captured session, and a session that does not survive capture stops the run with exit 2
  instead of failing every test on the login page. `auth.cache` keeps the session storage too.

### Changed

- **The impact report says what is not covered, once** ([#39](https://github.com/hamc/blastproof/issues/39)).
  `--impacted` listed seven near-synonyms as peers: affected, unclassified, ignored, unrouted,
  uncovered, skipped, not run. It now opens with one line, `Not covered: …`, counting unclassified
  files, routes no selected test covers and tests with no `routes:`, then reports changed files, the
  routes they reach and the tests, in that order, each gap marked where it is listed. The header
  names the base ref, and ignored files are named (the first three) rather than only counted.
  Output only: the exit code, the selection and every gate are unchanged.

## [0.29.1] — 2026-10-27

Minor: the reports gain a property and a section. The terminal, the exit code and the selection are unchanged.

The first release of this version. The `v0.29.0` tag was pushed on the commit before the version
bump, so the release workflow refused it and nothing was published as 0.29.0.

### Added

- **The reports carry the warnings** ([#103](https://github.com/hamc/blastproof/issues/103)).
  Uncommitted work `--impacted` did not see, route drift, a step that names no value and a
  secret the page returned reformatted were printed to stderr only, so a reviewer reading the
  CI artifacts saw the score without the caveat on it. JUnit now counts them in a `warnings`
  property, with their text in the suite's `<system-err>`, and the HTML report shows them right
  after the score. The terminal, the exit code and the selection are unchanged.

## [0.28.0] — 2026-10-25

Minor: two new options, both off by default. A config without them runs exactly as before.

### Added

- **An opt-in decision model in front of the judge** (experimental, [#184](https://github.com/hamc/blastproof/issues/184)).
  `first_judge: { model: liquid/d1-ultra }`, or `BLASTPROOF_FIRST_JUDGE_MODEL`, asks a model on
  OpenRouter's Decisions API first. At a probability of 0.7 or more the step passes without an LLM
  call, after the same label check every pass gets; everything else goes to the LLM judge, which
  writes the reason as before. Its calls count against the budget and are bounded like every model
  call. The summary counts what it passed and what it sent on, and `first-judge.jsonl` keeps the
  page and the probability behind every decision, since a pass from it has no reason. Off by
  default.
- **Tests on a phone** ([#163](https://github.com/hamc/blastproof/issues/163)). `browser.device`
  names a device from Playwright's registry (`Pixel 7`, `iPhone 15`) and every test runs at its
  screen size, user agent and touch; a test file's own `device:` wins over it, so desktop and
  mobile journeys share one suite and one run. `BLASTPROOF_BROWSER_DEVICE` sets it for one run. An
  unknown name is a configuration error suggesting the closest ones. The run log and the HTML
  report name a test's device. Emulated in Chromium: an iPhone's screen, not Safari's engine.

### Tests

- Six mutants on numbers and dates join the reliability benchmark: a total with transposed digits
  or a moved decimal point, a cart total 60 cents high, an order dated a day late, and two orders
  showing each other's dates or totals. The dogfood suite gains `orders-detail.yaml`, which checks
  each order's date and total.
- The demo app shows a menu button instead of its links at phone width, and the dogfood suite gains
  `mobile-menu.yaml`, which runs as a Pixel 7 and fails on the desktop.

### Documentation

- Two decision models measured as a first judge: `typesafe/jev-1.13` and `liquid/d1-ultra`, in front of the LLM judge at a threshold of 0.7 with the label check on, let no planted bug through in 162 runs, and made every run on a real app cheaper and faster: 15 to 17% and 11 to 13% on average. Judged on the same pages, `d1-ultra` agreed with `claude-haiku-5.5` on 494 of 501 judgments, and the LLM was wrong on the other 7. The record moves to `docs/model-evaluations/decision-models.md`; the option it led to is `first_judge`, above.
- Jev measured as the judge in whole runs, and not adopted: alone, it failed a correct test in every run on a real app; as a first pass in front of the LLM judge, it was as accurate, 13% cheaper and 7% faster, but a pass it gives has no reason, and its documented weaknesses (numbers, dates) are untested here ([#174](https://github.com/hamc/blastproof/issues/174)).

## [0.27.0] — 2026-10-13

Minor rather than patch: a step that closed on the agent's word now has its check judged, so a
step that passed before can now fail.

### Fixed

- **A step that acts and then checks has its check judged.** In a step like *"save the
  transaction by clicking "Add" and verify the first transaction has payee "Home Depot""*, the
  agent could answer `done` after the click, and the step closed on its own sentence about the
  page: on a budgeting app's suite, 4 of 61 such steps closed this way, and on the demo app 5 of 35
  on `gpt-6-luna` (#172). A check verb after `and`, `then`, a comma or a semicolon now makes that
  `done` a claim the judge decides, as for an assertion. After the change, every such step on both
  was judged. The suite still passed 21 of 21, the reliability benchmark found no false FAIL or
  false PASS on either reference model, and the run cost about the same number of calls.

### Documentation

- **An editable data grid needs one cell per step.** The README's note on row editors now shows a
  grid written one cell per step in keyboard order, with what was measured: the same test failed 3
  runs of 3 written as one step, and passed 3 of 3 written this way (#67).
- **Jev measured as a judge.** `docs/model-evaluations/jev.md` records TypeSafe AI's decision model
  replayed on the judge corpus (#174). `evals/judge/jev.ts` measures a later version for about a
  cent. *Corrected after release:* this entry first said 34 of 41 cases right and 6 false PASSes,
  so not usable as a judge. That run gave Jev the step without the `[redacted NAME]` rewrite and
  without the label check every LLM verdict gets; measured with both, Jev got 40 of 41 and no
  false PASS. It writes no reason for a failed step, which the agent's retry reads, so it is not a
  drop-in judge.

## [0.26.0] — 2026-10-12

### Fixed

- **A step looks at the page again before giving up on one still rendering.** An app that
  renders from data already in the browser goes network-idle before its first paint is done, so
  a step could read a half-built page, and the model answered `fail` with nothing done: "no "Try
  the demo" button, only a "Set up sync" link", in 5.6 s, on a budgeting app under
  `concurrency: 4` (#14). Such a `fail` now waits up to 3 s for the page to change, once per
  step. A changed page goes back to the model, and the record shows it. A still page fails as
  before with no extra model call. On a page rendering its button 2 s after idle, the step failed 3
  runs of 3 and now passes 3 of 3.

- **A step can press the same control again when each press moves the page.** Within a step, a
  click or Enter that already succeeded was always refused, so *"click Next until the tour shows
  its last step"* failed on its second click (#164). The repeat now goes through when it follows
  itself directly, with nothing else done in between, and the page changed after the last press.
  Every other repeat is still refused, including the duplicate-record shape, where the form is
  refilled before the second submit: on the dogfood notes test it was attempted and refused in 5
  runs of 5. The tour passed 3 runs of 3 with all 7 clicks.

- **A dialog opened at the end of a long page survives the snapshot cap.** Frameworks render
  dialogs, menus and command palettes at the end of the page, and a snapshot over
  `max_snapshot_lines` kept only the top, so the element the last action opened was the first
  thing dropped. On a budgeting app's 670-line page, the command palette sat at line 606, and both
  of its tests failed 2 runs in 2 at the default cap. A cut now keeps the open dialogs and the
  focused element first and fills the rest from the top, and both tests passed 2 in 2. Omitted
  lines are marked where they were, and a step that fails on a cut snapshot names
  `max_snapshot_lines` in its reason (#162).

- **A run stopped before any test executed has no score, where it reported 100.** When the
  provider refused the first call or the budget ran out during sign-in, the JUnit report, the HTML
  report and the action's `score` output all said 100, though the run exited 1. The JUnit report
  now omits the `score` property, the HTML report shows no number, and the console says
  `Score: none` (#134). **Upgrade note:** a step reading `outputs.score` gets an empty string for
  that run, as it already did when no report was produced. A finished run whose selection was
  empty still scores 100.

- **A call the run's deadline aborts stops as the deadline, even when its timer fires early.** A
  Node timer can fire about a millisecond before the clock reaches its due time, and the stop was
  then reported as a model-call timeout instead of the deadline (#159). Which limit armed the
  timer is now decided when it is armed.

## [0.25.0] — 2026-10-10

### Changed

- **The OpenAI and Ollama default models changed, chosen by measurement.** A config that omits
  `llm.model` now gets `gpt-6-luna` on `openai` (was `gpt-4o-mini`) and `gpt-oss:20b` on `ollama`
  (was `qwen2.5`). On the reliability benchmark, `gpt-4o-mini` failed 35 of 40 tests on the
  correct demo app and `qwen2.5` all 40. `gpt-6-luna` failed none, and `gpt-oss-20b` failed 2.
  `docs/configuration.md` publishes the table for nine models under "Choosing a model" (#154).
  **Upgrade note:** on Ollama, run `ollama pull gpt-oss:20b` (about 14 GB) before a run whose
  config sets no `model`, or set `model: qwen2.5` to keep the old one. A config that sets
  `llm.model` is unaffected.
- **The action is named `blastproof e2e AI testing`**, so that it can be listed on the GitHub
  Marketplace, which refuses `blastproof` (#155). `uses: hamc/blastproof@…`, its inputs and its
  output do not change; the new name shows in the job log.

### Fixed

- **An action lands on the element the model read.** The model used to describe an element and
  the runner searched the page for the description, taking the first match: a target with a
  role and no name clicked the first button of the page, "Apply promo code" for "Checkout"
  (#132), and two controls sharing a name resolved to the first (#60). Every snapshot now gives
  each element a ref, and an action names it. The ref resolves to that element or to nothing.
  The role and name the model gives are checked against it, so the ref of a neighbouring line is
  refused instead of clicked. The log names the element actually clicked. Measured on the
  reference pair, 5 samples: verdicts unchanged, about 10% more tokens.
- **Every model call is bounded, in output and in time.** Calls ask for at most 4096 output
  tokens; open-weight models ran whitespace up to 131k tokens without a limit, and an account
  with credit left was refused for the reservation (#126). An answer cut at the limit costs one
  attempt. A call has a timeout, `llm.timeout_s` (300 s, 900 s for `ollama`), and the run's
  deadline now aborts a call in flight (#133). The tokens of an unusable answer are counted
  (#136).

### Added

- **`llm.extra_body`** adds fields to every request to an OpenAI-compatible endpoint, for a
  gateway's own options. On OpenRouter it routes open-weight models around providers that ignore
  the JSON schema; `docs/configuration.md` has the recipe (#150).

### Known issues

- An incomplete run with no test executed reports a score of 100 in JUnit, HTML and the action
  output, though it says it is not a verdict and exits 1 (#134).
- The judge sometimes takes a different dialog for the one a step says is gone, on Haiku only
  (#129).

## [0.24.0] — 2026-10-07

### Fixed

- **A value shown elsewhere on the page no longer passes a step that names where it must be.**
  The confirmation showed order `#BP-1002`, another paragraph mentioned `#BP-1001` as a previous
  order, and *"Verify the order number "#BP-1001" is displayed in the confirmation message"*
  passed on `claude-haiku-4.5`, the Anthropic default, in 3 of 13 runs. The executor's claim had
  called the previous-order paragraph "the confirmation message", and the judge took it. A place
  the step names is now part of its outcome, and a claim cannot rename it: 0 wrong passes in 10
  runs after the fix (#147).
- **A verification step only looks.** On a page that did not show the message a step checked
  for, both reference models clicked "Add to cart" to produce it, and the step passed. A step
  whose first word is `verify`, `check`, `confirm`, `ensure`, `assert`, `expect` or `validate`
  (or `make sure`, `see that`) may no longer click or press Enter, and closes only on a passing
  judgment, never on `done` (#139). **Behaviour change:** a "verify" step that relied on an
  action to reach its state now fails on the refusal. Put the action in a step of its own, or
  start the step with the action ("click Save and verify the note is listed").
- **A secret typed in an earlier step of the test counts for the label check.** Since 0.23.0 a
  step such as *"log in with {{env.PASSWORD}} and verify the welcome heading"*, run when the
  login had already happened, passes without typing. The check that fails a step naming a
  secret the page does not show then failed it, because this step never typed the password.
  A variable used in an earlier step's action now counts as accounted for (#141).

### Added

- **`npm run eval:reliability`: how often a verdict is wrong, measured.** The dogfood suite runs
  on the demo app as it is, and each test on mutants: copies of the app with one bug seeded.
  Some mutants change the value a step quotes; others reproduce a past wrong verdict. The README
  gives the first numbers, for `claude-haiku-4.5` and `gpt-6-luna`, 5 samples each: no false
  FAIL in 40 runs on the correct app, and no false PASS in 50 runs on mutants, after #147's fix
  (#143). The demo app is small, so these numbers flatter. The command is there to reproduce
  them.
- **The judge corpus is replayed on two models.** `EVAL_MODELS=anthropic/claude-haiku-4.5,openai/gpt-6-luna npm run eval:judge`
  fails on a regression on either model, and an unusable answer is scored instead of crashing
  the replay (contributor tooling, no change to the CLI).

### Known issues

- Every model call reserves the provider's maximum output (#126). Open-weight models with
  reasoning sometimes emit whitespace until that ceiling, 65k–131k tokens in one call.
- A model call has no timeout of its own (#133). The runaways above end only at the HTTP
  client's 5-minute timeout and stop the run as "no response".
- Through a gateway, open-weight models can reach providers that ignore the JSON schema. There
  is no setting to route around them (#150).
- The judge sometimes takes a different dialog for the one a step says is gone, on Haiku only
  (#129). One of its three cases is now judged right.

## [0.23.0] — 2026-10-05

### Fixed

- **A step whose outcome already holds passes, instead of failing for want of its action.**
  *"Dismiss the cookie dialog by clicking "Me want it!" and verify it is gone"*, on a page where
  an earlier step had already dismissed it, failed: the judge read the verb as a requirement and
  wrote *"the dialog's absence cannot be verified as the result of dismissal"*. The judgment now
  states the step's outcome first, as a sentence with the action taken out, and decides that.
  Live against OWASP Juice Shop, the first judgment of that step failed in 4 of 5 runs before and
  passes in 5 of 5 now (#121). **Behaviour change:** the means is not checked. *"Sign in with
  SSO"* passes for a user signed in some other way, because a snapshot records a state, not the
  path to it; a step whose means matters names what the means leaves on the page. One path of
  #121 remains, the judge taking a different dialog for the one named, and is #129.
- **A model provider refusing a call stops the run as incomplete, instead of failing tests.** An
  exhausted account, a rejected key, rate limiting, an outage or no answer at all used to spend
  each step's retries and fail it. Every test then failed as though the application had
  regressed, and a refusal during the login read `Authentication failed`, exit 2. A call that
  gets an HTTP status of 400 or above, or no response, after the provider SDK's own retries,
  now ends the run the way an exhausted budget does: the tests not run are reported `not run`,
  the run exits 1 whatever `--min-score` is, and the reason gives the status, the provider's
  words and what to do (#125).
- **A malformed answer from the judge costs one attempt, not the step.** The spec has always
  required it, and the action call met it, but both judgments in a step sat outside the code that
  counts attempts. One unparseable answer failed the test, and during the login it failed the
  run with exit 2. It is now recorded as the assertion's result, and the step continues. At
  login, the `verify` judgment is asked again, up to `max_retries_per_step`.
- **A repeated click is recognised by what resolves it, so a text hint no longer disguises it.**
  `contained-recovery` refuses to repeat a click or submit within a step. Its identity included
  the button's visible text, so a model that added the text on a retry got a "new" action and
  clicked again, writing a duplicate row. A commit is now identified by role, name (compared
  case- and whitespace-insensitively) and value, with the text counted only when there is no
  role or name. Duplicate writes in the demo suite went from 2 runs in 5 to none (#124).

### Known issues

Found by an adversarial QA pass before this release, and not fixed in it:

- A target with a role but no name clicks the first element of that role, whatever its text
  (#132). Rare in practice, 2 of 532 clicks in recent runs, but silent.
- A model call has no timeout: a provider that stops answering holds the run for minutes per
  attempt, past `--max-duration` (#133).
- An incomplete run in which nothing executed reports a score of 100 in JUnit, HTML and the
  Action's `score` output (#134). The exit code is correct.
- A call that fails inside the AI SDK's own parsing is not counted against the run's budget
  (#136).

## [0.22.0] — 2026-10-03

### Fixed

- **A step naming one secret no longer passes on a page showing another.** 0.21.0 labelled
  redactions by variable, and that fixed a step that wrote the secret's value literally. It
  did not fix the usual way of writing one: a step saying `{{env.TEST_OTHER}}` reached the
  judge as written, while the page read `[redacted TEST_EMAIL]`, and the judge accepted the
  executor's claim that the two were the same. Against a live OWASP Juice Shop, a test built to
  fail passed in 3 of 5 runs. The judge now reads every placeholder in the step, the claim and
  the record as its label, and its schema asks whether the snapshot shows the **step's**
  outcome, with the reason before the verdict; it used to ask whether the page satisfied the
  executor's claim, which let a weakened claim ("redirected away from login, *or* the menu is
  accessible") pass on its easy half. Those two halved the rate without closing it, because the
  model still called two different labels a match. So after the model's verdict, a PASS on a
  step naming `[redacted X]` is failed when X is on neither the page nor in the step's own
  actions while another label is on the page. That is a comparison of tokens the mask writes,
  not a reading of prose, and it only ever turns a PASS into a FAIL. Six live runs on the final
  code: the test built to fail never passed. A step asserting that a secret is *absent* is still
  judged normally on a page showing no other secret; on a page showing a different one it now
  fails, with a reason naming both labels.

### Added

- **A regression corpus for the judge,** `evals/judge/`, replayed with `npm run eval:judge`. It
  holds 33 judge inputs with known verdicts from every incident that produced a wrong one (#31,
  #35, #87, #112, #120, #121), captured from real runs where possible and marked as
  reconstructed where not. Every earlier verdict fix was verified only against its own
  reproduction, so nothing would have shown a later one reopening it. It needs a model key, so
  it is not part of CI; contributors changing the judge run it before opening a pull request.
  Cases the current judge still gets wrong (#121's) are marked as known failures, and the run
  says when one starts passing.

## [0.21.0] — 2026-09-27

### Fixed

- **A step verifying one secret no longer passes against a page showing another.** Every
  registered `{{env.*}}` value was redacted to the same `***`, and the judge sees the step
  through the mask as well as the page. So a step that verified text equal to a secret was
  judged as `"***"` against `"***"`, whatever the page showed. Measured against the demo app,
  with two secrets registered, a step expecting `SAVE99` on a page showing `HUNTER2` passed
  three times out of three. A redaction now names its variable, `[redacted NAME]`, and
  nothing derived from the value — no length, prefix or hash. The same secret always gets the
  same label, whichever form of it matched, and two secrets get two. Rerun unchanged, the
  true assertion still passes and the false one fails every time, the judge citing two
  different redacted values. This also resolves the opposite complaint: a value put in
  `{{env.*}}` for portability rather than secrecy is now asserted on by identity instead of
  being unverifiable. A `fill` or `select` whose value contains a label is refused, because
  the label is on the masked page the model read and would otherwise be typed into a real
  field. **Output change:** logs, JUnit and the HTML report show `[redacted NAME]` where they
  showed `***`; anything matching `***` in those files needs to match `[redacted ` instead.
- **`plan` writes an account identifier as a placeholder, and reports an invented email.** The
  planner was told never to write a real or invented "password, token or key". An email
  address is none of the three, so a login draft used `{{env.TEST_PASSWORD}}` for the password
  and a literal address for the account, and looked right to whoever reviewed it. The rule now
  names the property — any value that identifies an account or a person — with the email,
  username and account number as examples rather than as the list. Measured against the demo
  app's login page, the old prompt used a placeholder in 0 of 5 drafts, copying the page's own
  "Demo credentials" hint every time, and the new one in 4 of 5. `plan` also warns when a draft
  writes an email address the page it was drafted from does not show; the draft is still
  written, since a literal address is a wrong test rather than a leak. An address the page
  displays is not reported, which means a page printing its own credentials hides a copied
  one; the skill's authoring reference says so.
- **A literal password in a draft is refused whether or not it is quoted.** The planner's
  secret check fired only on a quoted value, and a model does not quote: the six drafts above
  that wrote `Fill the Password textbox with demo123` were all accepted. A step naming a
  credential now counts as carrying a value when it is quoted or when it enters a named value,
  by the same definition `run`'s authoring check already uses. A credential word used as the
  name of a field that is not a secret ("set the token expiry to 30 days") is now refused too;
  the error names the step.

## [0.20.0] — 2026-09-20

### Fixed

- **A failure screenshot no longer carries the secret the text mask removed.** `{{env.*}}`
  values were redacted from every text channel, and the HTML report then embedded a full-page
  PNG of the failure as a base64 `data:` URI. Nothing masks pixels, so a report whose text read
  `***` showed the value in legible pixels — in the input it was typed into and anywhere the
  application echoed it — in the one file the tool builds to be attached to a pull request and
  uploaded as a CI artifact. A screenshot is captured only on failure, which is exactly when a
  report gets shared. When anything in a run references `{{env.*}}`, the report now links to
  each failure screenshot instead of embedding it; the PNG stays where it always was, under the
  git-ignored `.blastproof/reports/`, and the file is never read on that path. A run that
  referenced no `{{env.*}}` value is unchanged and still self-contained. The condition is the
  run's mask rather than the failed test's own placeholders, because a login credential is
  echoed by the pages of every test that follows it. `docs/ci.md` recommended uploading
  `.blastproof/reports/` as an artifact, which is where the unmasked PNGs live; the example now
  uploads `report.html` alone and says what that directory contains.
- **A secret the application reformats before rendering is masked, and a near-miss is
  reported.** The mask replaced by escaped literal, case-sensitively, so the guarantee held only
  while the string on the page was byte-identical to the one in the environment. An application
  that uppercases what it echoes — the demo app does — sent the value to the model provider
  intact, and nothing said so: the leaking run and the masked one printed the same score, the
  same exit code and the same output. The comparison is now the value case-insensitively, with
  runs of whitespace matched as runs of whitespace, which is the normalization this codebase
  already applies in the other direction when deciding whether a typed value came from the page.
  It is deliberately the whole rule — no catalogue of application-side transforms, since an
  enumeration never closes and one that implies completeness stops people being careful — so a
  re-encoded or hashed value is still not recognised, and the documentation says so. Where a
  redaction is found only by the widened comparison, the run prints one warning per variable,
  naming the variable and neither form of the value. It changes no verdict: a page's formatting
  is not a test failure. Note that wider masking means a little more of a page is redacted, and
  redacted text cannot be asserted on (#87).
- **The demo app hides its discount row again.** `.totals div { display: flex }` beat the
  `hidden` attribute, so `examples/demo-app` always rendered "Discount (SAVE20) -$0.00" — before
  any code was applied and after a rejected one. It is not shipped code, but it is what this
  project tests itself against, and a fixture that puts false evidence of success on the page
  produced exactly that: a wrong PASS, now filed as #112.

## [0.19.0] — 2026-09-13

### Fixed

- **A run no longer logs in when nothing it selected wants the session.** Authentication was
  performed whenever `auth:` was configured, while every test decided for itself with its own
  `auth:` field — so a run whose every selected test declared `auth: false` performed the whole
  login journey anyway. Measured against this repository's own demo app, such a run spent 18
  model calls before and 7 after. It was never only cost. Exhausting the budget during that
  login marked the run **incomplete**, which exits 1 regardless of `--min-score`, and an
  `auth.storage_state` naming a file that could not be read aborted with exit 2 — over a file
  nothing in the selection would have opened. The rule therefore covers every strategy, not
  only `auth.steps`. One selected test that wants the session is enough to bring the login
  back, `auth:` still defaults to `true` so a suite that never mentions it is unaffected, and
  `plan` is deliberately unchanged: it has no selection to consult, and any route it drafts
  for may sit behind a session.
- **`--impacted` says what the diff did not see.** `--impacted` selects from
  `git diff <base>...HEAD`, which compares two commits, so uncommitted work was invisible to
  it: a run against a dirty working tree reported no affected routes, selected nothing and
  exited 0 without ever saying what it had not looked at. `--fail-on-unmapped` could not catch
  it either, because that guard inspects the changed files the hole had already excluded it
  from. Wherever the diff is computed the working tree is now read too, and every change the
  diff excluded is named on stderr with the routes it maps to. Two classes stay silent so the
  warning stays worth reading: a file `ignore:` already declares irrelevant, and a file already
  in the diff, whose routes are selected either way. Selection, exit codes and gates are
  unchanged.

### Changed

- **The dry-run ceiling stops charging for a login the run will not perform.** `--dry-run`
  counted the login journey unconditionally, so it reported a worst case for work the run had
  already been taught to skip. It now reads the same selection the run does: on this
  repository's suite, `run --tag consent --dry-run` fell from 126 model calls to 42, and a
  selection of nothing from 84 to 0, with the *"including the login journey"* note gone from
  both. A ceiling that keeps charging for work that will not happen is conservative and
  nothing exceeds it — but an overestimate that persists teaches people to discount the
  number, which is how a ceiling stops being read at all.

## [0.18.0] — 2026-09-06

### Fixed

- **A step the agent could not carry out no longer passes.** The runner closed a step
  whenever the agent said it was finished, without asking whether anything had been
  done — so a step naming a control the page does not have was marked passed, while
  the agent's own explanation said it could not be completed. Its priority weight
  then counted toward the score `--min-score` gates merges with: not a suite anyone
  notices failing, but an inflated number on the one the gate trusts. A step now
  closes on what was done in it.
- **A step that verified nothing is caught by the same rule.** Previously a
  verification step could finish having made no assertion at all and still weigh on
  the score.

### Changed

- **A step whose outcome already holds must show it, not declare it.** Where there was
  genuinely nothing to do — dismissing a banner that is not there — the agent now
  asserts that the outcome holds and the assertion is judged against the page, rather
  than declaring the step complete. "There was nothing to do" and "I could not do
  this" are the same sentence from the agent's side, and the runner does not guess
  between them. A defensive step of this shape costs one extra model call.

## [0.17.0] — 2026-09-03

### Fixed

- **An element named `Add` is no longer lost to an `Add New` above it.** The executor
  is told to target elements by their exact accessible name; the resolver matched
  that name by substring and, on a tie, took the first one in the page. It clicked,
  it succeeded, and nothing in the report could say it had acted on a control nobody
  targeted. Each strategy now asks for the exact name first and falls back to the
  substring match only when nothing matches exactly, so a name that differs by
  whitespace or truncation still works.
- **One draft that cannot be written no longer discards the rest.** `plan --write`
  contained a generation failure and let a write failure end the run — losing every
  route after it, and the summary that would have said which ones succeeded. Each of
  those drafts is a model call against a live page.

### Known limitation

- **When several visible controls share one accessible name, the first on the page
  still wins, silently.** Refusing instead was designed and then measured out: on
  real accessible sites a control's screen-reader twin shares its role and name and
  counts as visible, so the refusal would have refused ordinary navigation. Give each
  control a name no other visible control shares — a page that cannot is one this
  tool cannot drive unambiguously.

## [0.16.0] — 2026-08-31

### Added

- **An agent skill.** `npx skills add hamc/blastproof`, then tell your coding agent
  "set up e2e tests". It checks whether your markup is reachable at all, scaffolds,
  generates drafts from your running app, and writes down the accessibility
  constraints that keep the suite alive. It deliberately does not configure
  authentication or CI.

### Fixed

- **`provider: openai` works.** It never had: the schema was refused before the
  model was asked anything, so the documented default made zero model calls and
  reported only `Provider returned error`. Anthropic does not enforce the rule that
  refused it, which is why this went unseen.
- **A provider's error reaches you.** Refusals used to arrive as a short phrase with
  the provider's own explanation discarded. It is now quoted.
- **The verdict no longer varies between identical runs.** The call that judges a
  step is pinned; the calls that choose an action and draft a test are deliberately
  left free, because that latitude is the self-healing.
- **A blocked click says what is blocking it.** An overlay over a correct target
  used to arrive as a timeout, which reads as "wrong element" — so the agent kept
  re-resolving the right one. It now names what took the click and says that
  re-targeting cannot help.
- **`plan --write` creates the directory it writes into**, and a draft that cannot be
  written no longer ends the whole run. Thanks to @abhijeetnardele24-hash for the
  first outside contribution.

### Changed

- **An absent field is now sent as `null` rather than omitted.** This is what makes
  strict providers accept the request. A provider that omits a key instead will have
  its answer rejected and retried — visible, not silent. Four providers were checked
  and none does.

## [0.15.0] — 2026-08-18

### Fixed
- **An `{{env.*}}` placeholder is a source only when the step names it.** 0.14.0 stopped the agent
  typing a value it could not trace to the step, the pages it was shown, or a value it had already
  typed — and exempted any well-formed `{{env.*}}` placeholder from that check.

  The exemption is necessary: substitution happens after the check, so a placeholder is all there is
  to see, and the masked page shows `***` where the secret is. Comparing it as text would refuse
  every authenticated test. But it asked *is this a placeholder?* when what makes one legitimate is
  *did the test point this secret here?* Nothing checked the second. Given `fill the Password field`
  with no value, an adversarial run's model supplied `{{env.ACTUAL_PASSWORD}}` itself, nothing
  refused it, and the real password was typed into a field nobody aimed a secret at.

  **It also defeated the secrets mask.** The mask registers the variables your config and your tests
  reference, and only those. A variable set in the environment but named by no step was substituted
  *and never registered* — so it reached the model's next prompt and the run's reports unredacted.

  A value may now reference only the `{{env.*}}` variables its own step references. Anything else is
  refused, never substituted, at the same choke point and on the same retry budget:

  ```
  refused: the value "{{env.PASSWORD}}" was NOT typed, because this step does not reference that
  {{env.*}} variable. This step references no environment variable. A placeholder is a source only
  when the step names it …
  ```

  Names compare **exactly**: `TOKEN` and `token` are two different secrets, so unlike ordinary values
  they are not case-folded. Scope is the step being executed — not the test, not the run, since
  run-wide scope is what disguised this in the first place.

  Verified by the adversarial pass that found it, on the unreleased build: the guessed placeholder is
  refused and the model gives up honestly, and a full nine-test authenticated suite saw **zero**
  refusals with every legitimate placeholder accepted. Reported by an external adversarial QA pass
  against Actual Budget v26.8.1.

### Internal
- `runner/recovery.ts` no longer carries its own idea of what a placeholder is. It shares
  `referencedEnvVars` with substitution and masking, closing a drift where `{{ env.X }}` and
  `Bearer {{env.X}}` were substituted by one rule and unrecognised by the other.

## [0.14.0] — 2026-08-17

### Fixed
- **A value the agent made up is now refused instead of typed.** `prompts.ts` has told the executor
  *"Never invent a value"* since 0.7.0 — one it types must come from the step, from the page, or from
  an `{{env.*}}` placeholder — and nothing enforced it. Measured against `examples/demo-app` with a
  real model, a test whose only step is `fill the note field`:

  ```
  1 → fill textbox "Note" [This is a test note.]  → PASS  Score: 100
  2 → fill textbox "Note" [This is a test note.]  → PASS  Score: 100
  3 → fill textbox "Note" [This is a new note]    → PASS  Score: 100
  ```

  Three runs, three inventions, three passes, and the value differs between runs. A green test over an
  input nobody wrote is worse than a failure: the suite reports coverage of a journey it never
  specified, and nothing in the report says so, because nothing knew. 0.12.1 had to correct the
  shipped warning to admit this and named [#57](https://github.com/hamc/blastproof/issues/57) as the
  fix — which this is.

  A `fill` or `select` whose value is traceable to none of **the step, any page shown during that
  step, an `{{env.*}}` placeholder, or a value already typed in that step** is refused at the same
  choke point that already refuses a repeated commit, and spends the same retry budget. The same run
  now scores 0, with the agent's own reason naming the cause:

  ```
  -> fill textbox "Note" [This is a new note] :: refused: the value "This is a new note" was NOT
     typed, because it appears neither in this step nor anywhere on the pages you have been shown…
  -> fail :: The step requests to fill the note field but provides no value to enter…
  ```

  *"From the page"* means any snapshot shown during the step, not the one in hand — reading an order
  number on one page and typing it on another is legitimate, and comparing against only the current
  snapshot would refuse it. The comparison runs against the **masked** text the agent was actually
  shown, so a secret the mask hid can never count as a source.

  Unlike the authoring warning that predicts the same defect before a run, nothing here parses
  English: the guarantee holds for a suite written in any language.

  **Two limits, stated rather than discovered.** A value reformatted between the step and the field —
  `1234` in the step, `1,234.00` in the box — is refused; write it the way it is typed. And a very
  short value (`3`) appears somewhere in almost any page, so it passes: this closes fabricated
  content, not every fabricated character.

  **Why this is a minor and not a patch.** A suite that passed by fabricating a value now fails. Every
  `fill` step in the suite this project ships names its value — which is the rule the README already
  teaches, so enforcement is the documented contract finally being checked — but a suite relying on
  fabrication changes behaviour, and that is not a patch.

## [0.13.0] — 2026-08-12

### Fixed
- **A `routes:` map written the other way round is now refused instead of silently matching nothing.**
  `routes:` is `{ glob: [route, ...] }` — the file glob is the key. Inverted, it still type-checks,
  because both halves are a string keying a list of strings:

  ```yaml
  routes:
    "/cart": ["src/cart/**"]      # loaded fine, matched nothing, ever
  ```

  Every changed file was then compared against `/cart` as though it were a glob, fell through to
  unclassified, and `--impacted` selected zero tests. **The run exited 0 having exercised nothing**,
  and the report was indistinguishable from a diff that genuinely affected no page. `--fail-on-unmapped`
  would have caught it, but it is opt-in and fires only once the run has started.

  Writing it inverted is a reasonable first guess rather than carelessness: the key is named `routes`,
  and a test file's own `routes:` genuinely *is* a list of routes — the same word means the opposite
  thing one file away. The error now names one offending entry and shows the correction built from
  your own key and value, so the fix is visible without opening the documentation:

  ```
  error: Invalid .blastproof/config.yaml:
    - routes: is the wrong way round — the key is the file glob, the value is the routes it affects.
        found:    "/cart": ["src/cart/**"]
        expected: "src/cart/**": ["/cart"]
  ```

  It refuses rather than warns because a warning preserves the exit code, and the exit code is the
  defect. Detection requires **both** halves of an entry to look wrong, so a route holding a wildcard
  (`"src/products/**": ["/products/*"]`) and an absolute-looking glob (`"/src/cart/**": ["/cart"]`)
  both still load. Closes [#6](https://github.com/hamc/blastproof/issues/6).

  **This is why the release is a minor rather than a patch.** A configuration that loaded yesterday
  can now exit 2. No configuration that ever selected a test changes behaviour — an inverted map never
  matched a file — but a pipeline that was green *because it ran nothing* will turn red, and that is a
  behaviour change however welcome it is.

## [0.12.1] — 2026-08-12

### Fixed
- **The authoring warning promised a consequence that does not happen.** The check shipped in 0.12.0
  closed with "The runner is forbidden from inventing values, so a step that supplies none cannot be
  carried out." Measured against `examples/demo-app` with a real model, that is false: the model
  supplies a value anyway and the step **passes** — `fill the note field` was filled with "This is a
  test note." twice and "This is a new note" once, passing all three times. The prohibition lives in
  a prompt, and a prompt instructs rather than enforces.

  The harm is therefore worse than the old wording described, not milder: a green test over a value
  nobody wrote, and a different one on each run, rather than an honest failure the reader might
  misjudge. The warning, the planner prompt, the README and the `cli-run-command` requirement now say
  what was measured. Enforcing the rule in the executor is
  [#57](https://github.com/hamc/blastproof/issues/57).

  Detection, exit codes and `--fail-on-authoring` are unchanged; only what they claim about the
  outcome has been corrected.

## [0.12.0] — 2026-08-10

Two silent false negatives become visible before a run spends anything. Both warn rather than fail,
both print from a single unconditional call site so no code path can skip them, and both have an
opt-in gate for teams enforcing in CI.

### Added
- **A step that enters a value but names none is now caught before the run.** The executor has been
  forbidden from inventing values since 0.7.0 — one it types must come from the step, from the page,
  or from an `{{env.*}}` placeholder — but that rule lives in a prompt, which instructs rather than
  enforces. A step like `fill the note field` does not fail: the model makes a value up and the step
  **passes**, over an input nobody wrote and a different one on each run. Caught now before the run:

  ```
  Authoring (a step enters a value but names none):
    Add a note (.blastproof/tests/notes.yaml) step 2:
        fill the note field
      → fill the note field with <value>
  ```

  Non-fatal; `--fail-on-authoring` promotes it to exit 1, above preflight and the key check, so the
  gate costs nothing when it fires. The detector asks whether a step carries a connector rather than
  whether it names a value — enumerating the ways to name a value cannot be closed, and trying it
  flagged `set the priority to High`. Taking a value from the page is legal and is not flagged.

  **English only.** A suite written in another language runs exactly as well and is not inspected;
  the warning says so rather than letting silence read as coverage.

- **A test route no `routes:` mapping declares is now reported.** `--impacted` intersects routes by
  exact equality, so a test declaring `/cart/` against a config that maps `/cart` was never selected
  and never mentioned — the suite looked covered while a regression walked through. The same silent
  false negative `--fail-on-unmapped` prevents on the file side, now closed on the test side.
  Contributed by [@01luyicheng](https://github.com/01luyicheng).

### Fixed
- **A report that could not be written failed with a raw errno.** `EACCES: permission denied, open
  '…'` reached the user unchanged where every other error in the tool is plain prose naming what to
  do. Filesystem failures in the JUnit, HTML and `init` writers now read like the rest of the tool.

### Internal
- `fsReason` and `ReportError` are shared from `src/report/errors.ts` instead of the HTML writer
  importing them from the JUnit writer.
- The operational reference moved out of the README into `docs/`, and `CONTRIBUTING.md`'s release
  checklist now points at where the versioned Action example actually lives.

## [0.11.0] — 2026-07-31

### Fixed
- **`plan` drafted the shape this project documents as wrong.** The README leads its writing guidance
  with the rule — every step names what it should produce — and the measurement behind it: same
  application, same suite, Score 64 to 100 on two rewritten steps. The planner's prompt still taught
  the older, weaker version, "end with at least one step that verifies an observable outcome".
  Generating against this repository's own demo app produced three bare actions in a row, two of them
  naming no value at all:

  ```yaml
  - Navigate to the Support page
  - Enter a subject in the Subject textbox
  - Enter a message in the Message textbox
  ```

  The executor has refused to invent values since 0.7.0, so `plan` was drafting a test `run` is
  designed not to complete. Generated steps now name their outcome and write any value they supply.

- **The planner did not know where a run starts.** A run opens the application's base URL, not the
  route a draft was generated for. The planner had never been told, and emitted a navigation step only
  because it was listing actions naively — so tightening the rule above made it drop the navigation
  entirely, and the first draft generated under the new prompt failed on the home page. Drafts now open
  by navigating to the route and saying what should be visible there. Found by running a generated
  draft rather than reading it, which is the only reason it was found at all.

### Changed
- The planner's "one action **or** check per step" becomes "one move per step — a single action
  together with what it should produce, or a single check". The old phrasing contradicted the rule
  above, since the documented example is one action *and* its check.

### Internal
- `DEFECTS.md` said DEF-005's structural lever was "deliberately NOT taken" for a full day after 0.10.0
  took it. An outside review read the file and reported the lever as still pending, twice and in its
  conclusion — right about the file, wrong about the code. Second instance in two days of
  documentation asserting something the code had since contradicted. A defect record is a claim about
  the present, not only a diary of the past.

## [0.10.0] — 2026-07-31

### Fixed
- **A step naming a path was failed when the server redirected.** The judge compared the URL it could
  see against the path the step named, and had no way to know a redirect had happened, so it reported
  *"the navigation did not occur"* about a navigation that occurred, was reported `ok`, and was then
  retried and failed twice more.

  Measured, the trigger is narrower than it looks: same step, identical destination content, same
  model — a **same-origin** redirect passed 3 of 3, a **cross-origin** one failed 3 of 3. The
  same-origin case passing was the judge tolerating a smaller discrepancy, not the judge being right.

  This was the third defect of one family. A successful navigation to a redirecting path cannot leave
  the browser at that path, exactly as a successful submit cannot leave the form filled (0.7.0) and a
  successful action removes the control the step names (0.6.0). Each time the judge was asked whether
  something happened while looking at the state that succeeding produces, and each time the answer was
  one more description of one more shape. So this one is answered structurally instead: **a `navigate`
  now reports where it landed** when that differs from where it was asked to go, and **the judge
  receives the record of what was already done in the step** — the same record the agent gets, masked
  the same way, scoped to the step — at both judgments including the re-observation.

  The record says what was *attempted*; the snapshot remains the only evidence of what is now *true*.
  That distinction is the risk this change carries, and it was checked against the reproduction from
  0.7.0 where a successful click sits in the record while the step's outcome is absent: it still
  fails, and still leaves nothing behind.

### Changed
- A `navigate` that the server redirects now reports both URLs — `ok: navigated to <requested>, which
  redirected to <landing>` — instead of reporting arrival at the requested one. Runs that never
  redirect are unchanged.

### Internal
- **The tests are typechecked.** `tsconfig.json` excluded `tests/`, so `npm run typecheck` skipped all
  418 of them, and vitest does not fill that gap: it transpiles with esbuild, which strips type
  annotations without checking them. A test asserting on a field that does not exist read `undefined`
  and passed, and the negative forms (`toBeUndefined`, `not.toBe`) passed silently rather than failing.
  Turning it on surfaced 16 errors across 9 files; **none was a vacuous test**, but three fixtures were
  building a shape the parser can never produce, and three assertions now check that a call really
  threw before reading a message off it.
- Documentation corrections from an outside review: the architecture tree in `AGENTS.md` was missing
  three files, and the derivation above `estimateMaxModelCalls` still argued the previous formula while
  the code below it computed the current one. The rule that decides whether a suite works — every step
  names its own outcome — moved to where tests are actually written, with the measured before-and-after.

## [0.9.0] — 2026-07-31

### Added
- **Tests can run several at once.** `concurrency: 4` in the config, or `--concurrency 4` for a single
  invocation. Measured on this repository's own suite: **156s to 68s, 2.3× faster, for the same 81
  model calls and the same tokens.** Parallelism buys wall-clock, not spend.

  **The default stays 1, and raising it is a decision only you can make.** Other test runners default
  to parallel because their tests are isolated by construction — separate processes, separate
  fixtures. These are plain-English journeys driven against one running application, so two tests can
  see each other's data. The example in this repository's own suite: a test that adds a note and then
  asserts "one note on file" both writes shared server state and asserts on a global count, and cannot
  run beside itself. A tool that gates merges must not start producing failures from its own scheduler
  on upgrade.

  Above concurrency 1 each test's output is buffered and printed as one block when it finishes, since a
  step transcript is only legible read consecutively. At 1, output streams exactly as before. Results
  are reported in selection order regardless of finishing order, so a report never changes shape
  because of timing.

- **A run reports what it spent.** Every model call and every token was already counted — that is how
  `budget:` enforces its limits — and then discarded. The only cost figure the tool volunteered was
  `--dry-run`'s worst case, which is deliberately a maximum: it says 735 model calls for this
  repository's suite where a real run spends 82. Anyone sizing `max_llm_calls` from the one number
  available would set it about nine times too high.

  A finished run now prints `Spent: 82 model call(s), 115407 token(s)`, against the configured limits
  when there are any. So does a run its own budget stopped, which is where the number is least
  guessable. The figures land in the JUnit report as `llm_calls` and `llm_tokens` beside `score`, and
  in the HTML summary. Where a provider reports no token usage the line says so rather than showing
  zero, and the JUnit property is omitted rather than written as `0` — "no tokens were reported" and
  "no tokens were spent" are different claims. Not currency, for the same reason the budget itself is
  not: a price table is wrong the day a provider reprices, and wrong behind a gateway.

### Changed
- With concurrency above 1, a `budget:` limit can overshoot by up to the configured concurrency rather
  than by a single call, because calls already in flight are allowed to finish. Unchanged for a run at
  the default.

## [0.8.0] — 2026-07-31

### Fixed
- **The agent could leave the application under test, and the run reported a pass.** The origin
  boundary checked the URL a `navigate` action asked for, before the request, and nothing after it.
  Two ways out, both reproduced with a real model against two local origins: a path on the
  application's own origin answering `302` to a foreign host, and a click on a link pointing at one.
  The click case is the wider of the two — the check was called in the `navigate` branch and nowhere
  else, so a link across origins was never checked at all. Both runs reported `Score: 100`, and in
  the redirect run the judge named the foreign URL in its own reason while the run passed anyway.

  This matters beyond tidiness: once outside, that page's content went into the next prompt while
  the browser context still held the application's session, which is the exact scenario
  `agent-containment` exists to prevent. The boundary is now compared against where the page
  actually is, before every snapshot — so it covers a redirect, a click, a form submission, a script
  setting the location, and any action added later, and a page outside the boundary is never read
  into a prompt. The pre-navigation check remains, because refusing to make the request is better
  than making it and objecting afterwards.

  **This is a behavioural change.** An application that redirects across hosts without declaring
  them in `allowed_origins:` now fails the step, naming the origin to add, instead of continuing in
  silence. A suite that was quietly walking onto a foreign page was never testing what it claimed
  to. Applications that stay within their own origin see no difference.

## [0.7.0] — 2026-07-30

### Fixed
- **A failing step could write to the application under test more than once, and could write data
  nobody wrote a test for.** The shape behind it: a form is submitted, the server answers with a
  redirect back to the same page, and the form comes back reset. The state that proves the submit
  succeeded is exactly the state the submit destroys, so the snapshot after a successful submit is
  indistinguishable from one where nothing happened. The agent, which sees only the page and its own
  last result, submits again — and, observed twice, invents a value to type first. Reproduced on
  three applications with two models: Gitea (three issues where the test intended one), an external
  task manager, and a page added to this repository's demo app for the purpose, where a *negative*
  test whose intended outcome was that nothing happens left a record behind called
  `This is a test note`, a string in no test file, no page and no config.

  Within a step, an action that commits — a click, or pressing a key that activates a control — is
  no longer performed twice. The runner refuses the repeat and returns the refusal to the agent as
  that action's result. The agent is also shown the actions it has already performed in the current
  step, which is the underlying cause: it was being asked to act on a state whose history it could
  not see. Verified against the demo app's own state rather than the tool's report: the negative
  test now leaves zero records (was one), the positive test one (was two), and a well-written
  version of the same test passes with a single record.

  **This is not a guarantee of zero duplicate writes.** An agent that reaches the same effect
  through a genuinely different control is still not caught, and a legitimate retry — a commit that
  landed but had no effect — is refused as well, because from the accessibility tree that case is
  indistinguishable from a commit whose evidence a redirect erased. A refused retry costs a visible
  failed step; an allowed duplicate costs a silent row in someone's database. Keep pointing runs at
  disposable data.

## [0.6.0] — 2026-07-30

### Fixed
- **A wrong PASS.** An outside evaluation ran blastproof against a real Vikunja instance with a test
  that created a project and verified it appeared in the projects list, and got `Score: 100` twice —
  while Vikunja's own database, checked directly, showed the project was never created either time.
  The judge deciding an `assert` never saw the step it belonged to, only the model's own expectation
  for that turn, so a claim that was true and irrelevant could close a step whose real assertion had
  already failed. Two distinct malfunctions were observed against the same test: once, a step failed
  correctly and the model's next turn offered an unrelated true claim ("the 'Show Archived' checkbox
  is visible") that the judge passed, ending the step; separately, a project title sitting in an
  unsubmitted "New project" dialog's own textbox satisfied a paraphrase of "visible in the projects
  list". The judge is now given the step as the question it must answer, with the model's expectation
  offered alongside it as the claim in support — a claim that is true of the page but does not
  establish the step's own outcome no longer passes it, and a value present only in an uncommitted
  control (typed, not yet submitted) is not accepted as the committed outcome a step describes.
  `auth.verify`'s judgment now anchors on the login journey the same way.

  **This is a behavioural change, not only a bugfix.** A test whose steps do not state their own
  outcome had less for the old, unanchored judge to get wrong, and gets less benefit of the doubt now:
  a vague step ("check it worked") may start failing where it previously passed. That is the intended
  direction — a step that names the outcome it expects was already the recommended shape, and is now
  load-bearing rather than merely advisable.

## [0.5.0] — 2026-07-30

### Fixed
- **A step could be failed for a page the action had already replaced.** An outside evaluation ran
  blastproof against Gitea, filed an issue through the UI, and got a FAIL — while Gitea's own API
  confirmed the issue existed and blastproof's own failure screenshot showed it on screen. The
  executor snapshotted immediately after each action, so a click answered by a server round-trip and
  a redirect left the next snapshot showing the page being replaced; the judge then evaluated stale
  evidence and correctly concluded, about the wrong page, that nothing had happened. Compounding it,
  a failed judgment returned straight to the model rather than looking again, and in both observed
  runs the model invented a navigation instead — once fabricating an `{{env.*}}` variable that
  appeared nowhere in the test or config. Snapshots now wait for the page to settle first, and a
  failed judgment re-observes the same expectation against a freshly settled page before control
  returns to the model.

  Only network idle narrows that window: `domcontentloaded` and `load` were measured returning in
  about a millisecond on the page still being replaced. Because network idle is also the state most
  likely never to arrive, settling has a short budget of its own (2s) rather than using
  `browser.timeout_ms` — exceeding it is normal and silent, so this fails toward previous behaviour
  rather than toward a hang. An application holding a websocket or a poll therefore gets no
  protection from this fix; that limit is known and recorded.
- **A redaction read as a verification failure.** Every referenced secret becomes `***` in anything
  crossing into a prompt, and nothing told the model what that meant — so it filled a credential
  field, saw `***`, concluded the field was unverifiable and refilled it, two to three times on every
  authenticated test. In one run bounded at 8 model calls, this consumed nearly the whole budget on
  the first field. Both prompts now describe what a redaction is. **The mask itself is unchanged**
  and remains the boundary: every referenced secret is still redacted from every prompt input.
- The `--dry-run` ceiling now accounts for the re-judgment, as `N + R + min(N, R)` per step rather
  than `N + R`. A failing assertion costs three model calls where it used to cost two, and an
  estimate that undershoots is worse than none, because a budget gets sized from it.

### Added
- The demo app gains a support-ticket flow that answers a form POST with real server latency before
  redirecting, and a test covering it. Our previous flows redirected via `window.location.href` after
  a synchronous check — settling in microseconds — which is why twenty clean dogfood runs measuring
  the earlier flake fix were honest and unrepresentative at the same time. This class of defect is
  now reproducible in our own dogfooding instead of requiring someone else's application.

## [0.4.0] — 2026-07-30

### Fixed
- **`browser.timeout_ms` now governs resolving an element, and navigation — not only the
  action performed afterwards. This is a behavioural change for anyone who already set
  `timeout_ms`, not a quiet bugfix.** `resolveTarget`'s wait for a candidate element to
  become visible was hardcoded at two seconds, and `navigate` at thirty, regardless of
  configuration: Playwright lets an explicit per-call timeout win over
  `page.setDefaultTimeout(config.browser.timeout_ms)`, so the configured value reached only
  `click`/`fill`/`press`/`select`, never the resolution or the navigation before them. An
  application that hydrates a button in three seconds burned the self-healing retry budget
  on a slow paint instead of a defect, and raising `timeout_ms` — the obvious remedy —
  changed nothing. If your config already sets `timeout_ms`, resolution and navigation now
  wait up to that value where they previously waited two seconds and thirty seconds
  respectively; a genuinely missing element takes longer to fail as a result, which is the
  right trade (a false failure is worse than a slow one). Raising the timeout does not
  change the number of self-healing retries a step gets — waiting and retrying stay
  separate budgets. This covers the login journey (`auth.steps`) and `plan`'s initial route
  load too, not only `run`'s tests: a slow-hydrating login page used to fail authentication
  outright, which aborts the whole run, not one test.

### Added
- **The accessibility snapshot cap is configurable.** `browser.max_snapshot_lines` raises
  (or lowers) how many lines of the page's accessibility tree reach the model per
  snapshot, previously a fixed 200. Unset, behaviour is unchanged; truncation always stays
  visibly marked in the snapshot at whatever cap applies.
- **Preflight: every unmet prerequisite is reported together, before anything is spent on.**
  `run`, `plan` and `test` now verify — in one pass, not one crash per invocation — that the
  browser can launch, that the configured model provider is reachable, and that `base_url`
  responds. Each check is shallow (a connection attempt, never a credential check or a model
  call), so a false failure never costs more than the raw dump it replaces. Checks are selected
  by what the command is about to spend: `--dry-run` needs none of them and stays fully keyless
  and browserless. When the browser check succeeds, the launched instance is reused for the run
  itself rather than launched twice. Silent when every prerequisite is met.
- **A failed browser launch now explains itself.** `chromium.launch()` failures at the two launch
  sites (`run`, `plan`) used to surface Playwright's raw exception — about forty lines, including
  the full Chrome command line printed twice, with the one line that mattered (a missing shared
  library) buried behind roughly three hundred characters of `--disable-*` flags. Two causes are
  now recognised and given a plain remedy: a missing system library (names the library and the
  `install-deps` command, and notes that installing it needs elevated privileges) and a browser
  that was never installed (names the `playwright install` command). An unrecognised cause still
  surfaces the underlying error — never swallowed — but with the browser's command line stripped
  either way.
- **`plan --dry-run`.** Reports the routes a draft would be generated for, and those already
  covered, without launching a browser or calling the LLM — the same keyless, browserless answer
  `run --impacted --dry-run` already gives, for the one command documented for coverage gaps that
  previously could not answer without a provider key.
- **An unknown configuration key now warns instead of vanishing.** `.blastproof/config.yaml` was
  validated by a plain `z.object`, which discards a key it does not recognise with no error, no
  warning and no effect — including a whole unrecognised section such as a `budget:` block pasted
  into a version that predated the feature. Loading the config now names every such key (nested
  sections included) and warns that it has no effect; the run still proceeds, since a config
  written for a newer blastproof must still work on an older one.

## [0.3.0] — 2026-07-29

### Added
- **A run can now be bounded by a budget and a deadline.** Optional config section `budget:`
  (`max_llm_calls`, `max_tokens`, `max_duration_s`) plus matching flags `--max-llm-calls`,
  `--max-tokens`, `--max-duration`, and `BLASTPROOF_MAX_*` environment overrides (precedence
  flag > env > file, same as every other setting) — on `run`, `plan`, and `test` alike, since the
  spec counts "agent action, assert judgment, or test planning" against one budget and `plan` makes
  model calls too. Enforced at the single choke point every model call already passes through
  (`createBrain`/`createPlanner`), so it is total by construction — agent actions, assert judgments
  and the planner are all counted. `test` composes `run` then `plan`; the two phases share one budget
  instance rather than each resolving its own, so the pipeline stays bounded by the configured
  maximum instead of up to double it. Exhausting it stops the run and reports it as **incomplete**:
  unexecuted tests are a new `not-run` state, excluded from the score entirely rather than counted as
  failures, and the process exits 1 unconditionally, even when the executed tests would satisfy
  `--min-score`. `run --dry-run` now also prints the worst-case model-call ceiling for the selection,
  labelled as a maximum, not a forecast: per step this is the iteration cap **plus** the configured
  `max_retries_per_step` (read from config, not assumed — it has no upper bound), because a malformed
  model response is retried without spending an iteration, so the two pools are independent and must
  be added rather than one doubled while the other is ignored; and it includes the login journey's
  steps when `auth.steps` is configured, since authentication spends model calls through the same loop
  before any test runs. Absent config and flags, nothing binds and behaviour is unchanged — motivated
  by measuring #15's flake rate exhausting a provider's credit mid-sequence with no partial accounting
  and no warning.

### Fixed
- A step whose `assert` judgment passed did not end the step: the executor recorded the pass and
  looped for another action, and `fail` was still legal on that extra turn — so the model could, and
  measurably did, fail a step it had just proved succeeded. A passing assertion now terminates the
  step immediately, exactly as `done` does; the failing-assertion path (retry within budget, then
  fail) is unchanged. Measured over twenty dogfood runs against an unchanged tree and app: **15%
  before the fix (3/20, one hole across five tests), 0% after (0/20)**. Under the old rate, twenty
  consecutive clean runs would occur about 3.9% of the time. The fix also removes the redundant turn
  each step spent after its assertion, so runs make fewer model calls than before.

## [0.2.2] — 2026-07-28

### Security
- **The mask now covers the whole run, and every command.** It was built per test from that test's
  own steps, so the credential typed at login was invisible to every test that followed — an
  authenticated page echoing it fed it straight to the model. `plan` had no masking at all, on a path
  that authenticates and then browses the session. And matching was literal, while `navigate` reports
  a percent-encoded URL, so a secret containing a space passed through untouched.
- **Secrets could still reach the model.** `select` and `navigate` embed their resolved value in
  the result string, which was fed back into the next prompt as `lastResult` unmasked — so the
  0.2.0 guarantee held only for `fill`, the one action the regression test happened to cover.
  Everything crossing into a prompt is now masked at a single choke point, including the page
  snapshot, which can itself render a credential.

### Fixed
- `--fail-on-unmapped` silently did nothing without `--impacted`, since nothing is classified
  without a diff. It is now a usage error.
- `run --dry-run` reported a clean plan while ignoring test files that failed to parse, blessing a
  suite that was about to fail. It now reports them and exits 1.
- The action passed `--write` to `run`, which has no such flag, turning a plausible input
  combination into a hard failure.
- `run --dry-run --fail-on-unmapped` printed the unclassified files and exited 0 — a false green in
  the keyless, browserless pre-flight most likely to be trusted in CI.

### Documentation
- Removed a stale "known limitation" claiming `plan` cannot reach pages behind a login. It has used
  the `auth` recipe since 0.2.0.

## [0.2.1] — 2026-07-28

### Fixed
- `init` no longer scaffolds a runnable login test written for another application. It ships as
  `login.yaml.example`, inert until renamed, and uses `{{env.*}}` placeholders instead of literal
  credentials — a scaffolded test that assumed someone else's login failed on a newcomer's very
  first run.
- The repository's own config pointed at a GitHub organisation that does not exist. The generator
  was fixed in 0.1.2; the checked-in copy was not.

### Documentation
- The quick start now says to start your app and point `base_url` at it, which it previously assumed.
- The demo-app walkthrough now begins with a clone: `examples/` is not part of the npm package.

## [0.2.0] — 2026-07-27

Minor rather than patch: two changes alter existing behaviour.

### Security
- **The agent can no longer navigate outside the application under test.** An absolute URL previously
  ignored `base_url` entirely, so a page able to influence its own accessible text could send an agent
  holding a live session anywhere. Declare `allowed_origins:` for apps that legitimately span hosts.
  Enforced by comparison, not by prompt wording.
- **Secrets no longer reach the model.** `{{env.*}}` placeholders survive into the action and are
  substituted at the moment of typing, so a credential never enters a prompt — which matters because
  `llm.base_url` may point at a gateway you do not run.
- The system prompt now frames page content as data under test rather than instruction. This raises
  the cost of a casual injection and is explicitly **not** a security boundary.

### Fixed
- **BREAKING:** `llm.base_url` is now honoured for `provider: anthropic`. Traffic that silently reached
  the public API now goes to the configured endpoint.
- Two failing tests sharing a summary no longer overwrite each other's screenshot.

## [0.1.2] — 2026-07-27

### Added
- A consumable GitHub Action at the repository root, with a `score` output and a guard that rejects a
  shallow checkout before installing anything.

### Fixed
- The agent reported an already-satisfied step as a failure, reading "already done" as "impossible".

## [0.1.1] — 2026-07-27

### Fixed
- The CLI reported `0.0.1` regardless of the published version. It is now injected from the manifest
  at build time, and the release workflow verifies what the built binary reports.

## [0.1.0] — 2026-07-27

First public release: `init`, `run` (with `--impacted`), `plan` and `test`; authentication, JUnit and
HTML reports, a priority-weighted score with `--min-score`, and `--fail-on-unmapped`.
