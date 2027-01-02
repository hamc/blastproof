# Writing a blastproof test

A blastproof test is plain English. That makes it easy to write and easy to write badly, and the difference is not stylistic — it decides whether the suite detects anything.

The measurement: an outside evaluation took **the same application, the same suite, the same version from Score 64 to Score 100 by rewriting two steps.** Nothing else changed. Two steps were worth 36 points.

## The canonical rules

Every line below is a complete rule, copied character for character from `plannerSystemPrompt()` in `src/llm/prompts.ts` — the text the runner's own planner is given. Quoting rather than paraphrasing is what lets the two copies be compared mechanically: `tests/skill-manifest.test.ts` asserts the two sets are equal, so a rule added to the prompt, dropped from here, or reworded on either side fails the build. **Do not edit them.**

One rule of the prompt's nine is deliberately absent — *prefer the journey the changed files touch* — because it only means something when generating from a diff. The test carries that exclusion by name; nothing else may go missing.

<!-- canonical:rules -->
- Write steps a human tester could follow without looking at the code. One move per step — a single action together with what it should produce, or a single check. Never two unrelated actions in one step.
- Refer to controls by the accessible name shown in the snapshot, spelled exactly. Never invent buttons, fields or links that are not in the snapshot.
- Never write CSS selectors, XPath, IDs or any code — the runner resolves elements live from the accessibility tree.
- **The test starts at the application's base URL, not at this route.** Begin with a step that navigates to the route and says what should be visible once it loads — "navigate to /support and verify the heading "Contact support" is shown". Without it the run opens the home page and every later step looks for controls that are not there.
- **Every step says what it should produce.** Name what must be true once the step has been carried out, not the action alone: "submit the support form and verify the confirmation page shows the ticket number", never "submit the support form". A step that names an action without an outcome asks the runner to judge whether something happened while looking at the page that succeeding produces — a submitted form comes back empty, a redirect moves the URL — and that is the shape behind several real failures.
- **A step that enters a value writes the value.** "fill the subject field with Order not received", never "enter a subject". The runner is forbidden from inventing values, and enforces it: a fill whose value is in neither the step nor the page is refused, so a step that supplies none cannot be relied on to run.
- If a step needs a credential, or any value that identifies an account or a person — an email address, a username, an account or customer number — write it as a placeholder like {{env.TEST_EMAIL}} or {{env.TEST_PASSWORD}}. Never write a real or invented one.
- Keep the whole test to a handful of steps: one journey, not an exhaustive suite.
<!-- /canonical:rules -->

The second of the bolded rules is the one that decides whether a suite works, so it is worth seeing as a diff:

```yaml
# Fragile — a bare action. Nothing says what should be true afterwards.
- submit the support form

# Robust — the step carries its own outcome.
- submit the support form and verify the confirmation page shows the ticket number
```

## What is enforced, and what is not

Being precise about this matters more than it looks. A rule you believe is checked, but is not, is worse than one you know is yours to keep.

| rule | enforced how |
|---|---|
| A step that enters a value writes the value | **Guaranteed by the runner** — a fill or a select whose value is in neither the step nor the page is refused at run time — and warned about at authoring time by a grammar check, which `--fail-on-authoring` turns into exit 1. |
| Every step says what it should produce | **Not enforced.** Nothing fails when a step is a bare action. |
| A verification names an outcome only a correct page satisfies | **Not enforced.** See below. |
| A step that begins with "verify" or "check" only looks | **Guaranteed by the runner, in English.** A step whose first word is `verify`, `check`, `confirm`, `ensure`, `assert`, `expect` or `validate` (or `make sure`, `see that`), optionally after `then` or `and`, may not click or press Enter, and closes only on a passing assertion, never on the agent declaring it done. Otherwise the agent could make the check pass by producing what it checks: given `verify the page says "Mechanical Keyboard added to cart."` on a page where nothing was added, it clicked "Add to cart" and the step passed. A check that needs something revealed first names that action: `open the Account menu and verify it shows the email`, not `verify the Account menu shows the email`. A step in another language is not recognised and runs as it always has. |
| A step that acts and then checks is judged | **Guaranteed by the runner, in English.** In a step like `save the transaction by clicking "Add" and verify the first transaction has payee "Home Depot"`, a check verb after `and`, `then`, a comma or a semicolon makes the agent's "done" a claim the judge decides against the page, as for an assertion. Without it, such a step could close on the agent's own sentence about the page. A check written without one of those verbs (`… and the page shows X`) is not recognised, and closes when the agent says it is done. |
| How a step reaches its outcome is part of what it tests | **Not checked, by design.** A step is judged on the state it asks for, never on whether its action ran: `dismiss the cookie banner by clicking "Accept" and verify it is gone` passes on a page where an earlier step already dismissed it, and `sign in with SSO and verify the dashboard is shown` passes for a user signed in some other way. The page records a state, not the path to it. When the means matters, the step names what the means leaves on the page. |
| A value that identifies an account or a person is a placeholder | **Refused by `plan`** for a password, token or key written literally, quoted or not, in a step that names the credential. **Reported by `plan`** for an email address in a draft that the page it was drafted from does not show — the draft is still written, with a warning naming the step. Silent when the page itself displays the address, as a demo login's credentials hint does. **Not enforced** for usernames and account numbers, which have no shape a check can recognise, and not checked at all in tests you write by hand. |
| A value in `{{env.*}}` stays out of prompts and reports | **Guaranteed by the runner for what it can recognise.** The value is matched case-insensitively and tolerantly of whitespace, so a page that reformats it that way is still redacted, and the run warns when that happens. **Not enforceable** for a value the application re-encodes, hashes or truncates: that is a different string, and nothing claims otherwise. |
| The agent acts on the control the step means | **Guaranteed by the runner for the element the agent chose.** It names the element by the ref the snapshot gave it, so two controls with the same name are two targets, and a role or name that does not match that element is refused. **Not enforced:** which of two same-named controls the step means. `delete the note "Check the invoice"` says which; `click Delete` on a page with three does not. |

The authoring check reads **English only**. Silence from it means "nothing found in English", never "this suite is clean".

## A verification has to name something only a correct page can satisfy

This is guidance, not a rule the tool enforces, and it is the most common way a suite ends up worthless while reporting Score 100.

```yaml
# Worthless — satisfied by whatever the page happens to show.
- verify the totals are right
- verify the page looks correct
- verify it worked

# Worth having — a wrong page cannot satisfy these.
- verify the order total shows $96.00
- verify the heading "Order placed" is shown
- verify the notes list contains "Order update: customer called"
```

`verify the totals are right` has an object, so it looks like a real assertion. What it lacks is any statement of what *right* means, so the model judging it will find some reading of the page that qualifies. Measured against a demo shop, that step passed on an empty cart because `$0.00` is a defensible total.

The test to apply to each verification: **could a broken version of this feature also satisfy this sentence?** If yes, the step is decoration.

## The file

```yaml
summary: Applying a promo code updates the cart total
priority: P0                    # P0 | P1 | P2 — default P1. Weighs 3 / 2 / 1 in the score.
tags: [cart, checkout]          # optional, filterable with --tag
routes: ["/cart", "/checkout"]  # URLs this test covers; --impacted selects on these
auth: false                     # optional; a login test needs this. A name (auth: admin) runs as that role of the config's auth.roles
device: Pixel 7                 # optional; a Playwright device name, for a phone-only interface
files: [".blastproof/fixtures/photo.png"]  # optional; the only files a step may upload
setup:                          # optional; runs before steps, fails the same way
  - navigate to /cart and verify the heading "Your cart" is shown
steps:
  - add the "Mechanical Keyboard" to the cart and verify it appears in the cart list
  - fill the promo code field with SAVE20
  - apply the promo code and verify the discount row shows -$24.00
```

Only `summary` and `steps` are required.

`auth: false` does more than give the test a signed-out browser: when *every*
test in a selection declares it, the run performs no login at all. Worth knowing
when writing a signed-out test, because it is what keeps a `--tag` or
`--impacted` run of those tests from spending most of its budget on a session
none of them will read.

`device:` names a device from Playwright's registry (`Pixel 7`, `iPhone 15`,
case-sensitive), and the test runs at its screen size, as a mobile browser with
touch. Use it for an interface only that device shows, such as a menu button
that replaces the desktop links, and write the steps against that interface. A
`browser.device` in the config sets it for every test; `device: Desktop Chrome`
brings one back to the desktop.

`files:` lists the files the test may upload, relative to the project root,
and a step names one: `upload .blastproof/fixtures/photo.png as the photo of the
item`. A path that is absolute or leads outside the project, a symbolic link
included, or one inside `.git` or ignored by git, fails the test file when it
loads. Check what the application shows
after it received the file, not the name beside the picker.

A new tab or popup the application opens is followed, and a window that closes
itself returns the agent to the page that opened it, so write the journey as a
person sees it: `click "Connect calendar" and allow access in the window that
opens`. A window outside `base_url` and `allowed_origins` is never read; a
sign-in through another provider needs its origin in `allowed_origins`.

Content a page adds only once it is scrolled to, the rest of a list, is reached
by the agent scrolling to the last element shown, a check included, so a step
says what it expects to find there and does not need to say "scroll".

Quote a whole step that has ` #` in it, as in `- 'verify the order "#BP-1001" is
shown'`. Unquoted, YAML reads a comment from there and the rest of the step is
lost: `verify the button "Refund order #BP-1001"` runs as `verify the button
"Refund order`. `run` warns when it finds one.

`routes:` compares by exact string equality — `/cart` and `/cart/` are different routes. A test declaring a route that no `routes:` mapping in `config.yaml` declares gets a warning, because it contributes nothing to `--impacted` selection.

Tests live in `.blastproof/tests/*.yaml`. Only `.yaml` and `.yml` are discovered, which is why templates ship as `.yaml.example`.

## Write tests in English

The runner executes a suite in any language equally well. The authoring check reads English only and stays silent on everything else — and prints no warning saying so. English keeps the check useful.
