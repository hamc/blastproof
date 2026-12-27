# Configuration

Everything blastproof reads from `.blastproof/config.yaml`, and every environment
variable that overrides it.

`blastproof init` scaffolds this file with comments. Nothing here is required
except `base_url` — each section below says what happens when you leave it out.

- [Precedence](#precedence)
- [`base_url`](#base_url)
- [`environments` — one suite, several places to run](#environments--one-suite-several-places-to-run)
- [`llm` — provider, model, key](#llm--provider-model-key)
- [`browser` — waiting, snapshots and devices](#browser--waiting-snapshots-and-devices)
- [`concurrency` — running tests at once](#concurrency--running-tests-at-once)
- [`budget` — bounding what a run spends](#budget--bounding-what-a-run-spends)
- [`first_judge` — a decision model before the judge (experimental)](#first_judge--a-decision-model-before-the-judge-experimental)
- [`max_retries_per_step`](#max_retries_per_step)
- [`routes` and `ignore`](#routes-and-ignore)
- [`allowed_origins`](#allowed_origins)
- [`auth`](#auth)

## Precedence

**CLI flag > environment variable > config file.**

The rule is the same everywhere, so a CI job can override one setting without a
file edit, and a single invocation can override the CI job.

| variable | overrides |
| --- | --- |
| `BLASTPROOF_BASE_URL` | `base_url` — the app under test |
| `BLASTPROOF_ENVIRONMENT` | nothing by itself: it selects a name under [`environments`](#environments--one-suite-several-places-to-run) |
| `BLASTPROOF_LLM_PROVIDER` | `anthropic` \| `openai` \| `ollama` |
| `BLASTPROOF_LLM_MODEL` | the model name |
| `BLASTPROOF_LLM_BASE_URL` | the provider endpoint — *not* the app |
| `BLASTPROOF_LLM_API_KEY_ENV` | the **name** of the variable holding your key |
| `BLASTPROOF_LLM_TIMEOUT_S` | `llm.timeout_s` — seconds one model call may take |
| `BLASTPROOF_LLM_HEADERS` | `llm.headers`, as a JSON object; replaces the file's map, never merges into it |
| `BLASTPROOF_MAX_LLM_CALLS` | `budget.max_llm_calls` |
| `BLASTPROOF_MAX_TOKENS` | `budget.max_tokens` |
| `BLASTPROOF_MAX_DURATION_S` | `budget.max_duration_s` |
| `BLASTPROOF_FIRST_JUDGE_MODEL` | `first_judge.model`, and turns the first judge on |
| `BLASTPROOF_FIRST_JUDGE_THRESHOLD` | `first_judge.threshold` |
| `BLASTPROOF_BROWSER_DEVICE` | `browser.device`; a test's own `device:` still wins |
| `BLASTPROOF_REPLAY` | `replay` — `true` or `false` |

## `base_url`

The root of the application under test. Every relative `navigate` path resolves
against it, every test starts there, and its origin is the security boundary the
agent may not leave.

```yaml
base_url: http://localhost:4173
```

`--url` overrides it for one invocation, which is how you point a run at a pull
request preview deployment without touching the file.

## `environments` — one suite, several places to run

A local server while developing, a preview on the pull request, staging before a
release. Name each one and choose it per run:

```yaml
base_url: http://localhost:4173

environments:
  staging:
    base_url: https://staging.example.com
    allowed_origins:
      - https://login.example.com
    auth:
      steps:
        - navigate to /login
        - fill the email field with {{env.STAGING_EMAIL}}
        - fill the password field with {{env.STAGING_PASSWORD}}
        - submit the login form
```

```bash
blastproof run --environment staging
BLASTPROOF_ENVIRONMENT=staging blastproof run   # the same, for a CI job
```

- An environment sets `base_url`, and may set `allowed_origins` and `auth`. Each
  one it sets **replaces** the top-level setting whole, never merges into it, and
  one it leaves out keeps the top-level value. So an environment with no `auth:`
  signs in with the top-level one: check that those credentials belong there. An
  environment cannot turn the top-level `auth:` off. If one of your places has no
  login, keep `auth:` out of the top level and give it to the others.
- With no name given, nothing under `environments:` is used.
- A name the file does not define stops the run before anything is spent. It
  never falls back to the top-level `base_url`.
- An environment is part of the file, so the [precedence](#precedence) above
  holds: `BLASTPROOF_BASE_URL` and `--url` still win over its `base_url`.
- The first line of the run prints `environment=staging` beside the URL.
- With `auth.cache`, a session is reused only in the environment it was captured
  in. One is kept at a time, so switching environments signs in again.

Data that differs, such as an account or a promo code, goes in `{{env.VAR}}`
placeholders: set each variable in the shell or the CI job that names the
environment.

## `llm` — provider, model, key

Three providers are supported directly. You bring the key; nothing is proxied
through anyone.

```yaml
llm:
  provider: anthropic          # anthropic | openai | ollama
  model: claude-haiku-4-5      # optional — each provider has a default
  api_key_env: ANTHROPIC_API_KEY
```

| provider | key variable | default model | notes |
| --- | --- | --- | --- |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-haiku-4-5` | |
| `openai` | `OPENAI_API_KEY` | `gpt-6-luna` | |
| `ollama` | none | `gpt-oss:20b` | local, set `base_url` to your endpoint; `ollama pull gpt-oss:20b` first |

**`api_key_env` names the variable, it does not hold the key.** This is
deliberate: the key never appears in a file that could be committed, and error
messages can keep naming the variable *you* chose rather than a generic one.

### Choosing a model

Each default above was chosen on the reliability benchmark (`npm run eval:reliability`). It runs the demo app's suite on the app as it is and on copies with one bug seeded. A **false FAIL** is a test failing on the correct app. A **false PASS** is a test passing on an app with the bug it checks. "Right step" counts bugs caught at the step that checks them, not at some earlier step that broke. Five samples per case, through OpenRouter, 2026-10-07 to 2026-10-09:

| model | false FAIL (of 40) | false PASS (of 50) | right step (of 50) | sign-in failed |
| --- | --- | --- | --- | --- |
| `claude-haiku-4.5` | 0 | 0 | 47 | 0 of 55 |
| `gpt-6-luna` | 0 | 0 | 50 | 0 of 55 |
| `gpt-4o-mini` | 35 | 0 | 12 | 35 of 55 |
| `gpt-oss-20b` | 2 | 1 | 32 | 10 of 55 |
| `gpt-oss-120b` | 26 | 0 | 35 | 13 of 55 |
| `qwen3.6-35b-a3b` | 11 | 0 | 43 | 0 of 55 |
| `qwen3.5-9b` | 32 of 33 | 0 of 43 | 4 of 43 | 38 of 48 |
| `gemma-4-26b-a4b-it` | 40 | 0 | 3 | 47 of 55 |
| `qwen-2.5-7b-instruct` | 40 | 0 | 1 | 47 of 55 |

False FAIL decided first. A gate that is red on a correct app is soon turned off, and then it catches nothing. On false PASS, no model can be told apart from another at this sample size: every 95% upper bound is between 11% and 17%.

- **`gpt-oss-20b` is the Ollama default.** Its one false PASS accepted order `#BP-1002` as the `#BP-1001` the step asked for. It was measured on OpenRouter, not on Ollama. The weights are the same, in the MXFP4 format the model was released in, but the runtime is not.
- **`qwen3.6-35b-a3b`** caught the most bugs at the right step and never failed to sign in. It also failed 11 of 40 tests on the correct app and needs more memory. Choose it if you would rather see a red build than miss a bug.
- **`qwen2.5` and `gpt-4o-mini`, the previous defaults,** failed almost every test on the correct app.

The demo app is small and well labelled, so expect a real application to do worse. To measure a model yourself:

```bash
npm run build
EVAL_MODELS=openai/gpt-oss-20b npm run eval:reliability
```

Models that cannot take every role are measured on the role they could take. [Two decision models](./model-evaluations/decision-models.md), which generate no text, were measured as a judge: as a first pass in front of the LLM judge they were as accurate and made every run cheaper and faster, but a pass they give has no reason. You can turn one on with [`first_judge`](#first_judge--a-decision-model-before-the-judge-experimental).

### OpenAI-compatible gateways

`provider: openai` plus a `base_url` reaches anything speaking the OpenAI API —
OpenRouter, Together, a self-hosted gateway, vLLM. No file edit needed:

```bash
export BLASTPROOF_LLM_PROVIDER=openai
export BLASTPROOF_LLM_MODEL=anthropic/claude-haiku-4.5
export BLASTPROOF_LLM_BASE_URL=https://openrouter.ai/api/v1
export BLASTPROOF_LLM_API_KEY_ENV=OPENROUTER_API_KEY
blastproof run --impacted --min-score 80
```

#### Open-weight models through a gateway: route around providers that ignore the schema

A gateway serves an open-weight model (`gpt-oss`, `qwen`, `gemma`…) through many providers and picks one per request. Every call blastproof makes sends a JSON schema, and some providers do not honor it. Measured on OpenRouter, one answered with plain text instead of an object, and another emitted whitespace until the output limit. Each such answer costs a step one attempt, and enough of them fail the test ([#150](https://github.com/hamc/blastproof/issues/150)).

`llm.extra_body` adds fields to every request body, for the gateway's own options. On OpenRouter, routing:

```yaml
llm:
  provider: openai
  model: openai/gpt-oss-20b
  base_url: https://openrouter.ai/api/v1
  api_key_env: OPENROUTER_API_KEY
  extra_body:
    provider:
      require_parameters: true   # only providers that accept every parameter sent
      ignore: [ProviderName]     # those that accept the schema and do not honor it
```

`require_parameters` alone was not enough. The two providers that failed declare support for the schema, so only `ignore` kept them out. Which providers misbehave changes over time, so this page does not list them. When answers fail to parse, the provider is named in OpenRouter's activity log.

`extra_body` cannot override what blastproof sets: the model, the messages, the JSON schema, the output limit and the temperature always win. It applies only to `provider: openai` and `ollama`. The Anthropic API rejects unknown fields, so `extra_body` with `provider: anthropic` is a configuration error.

#### A gateway that requires its own headers

Some gateways refuse a request without a header of their own: a session or tenant id, or a second credential (`Helicone-Auth`, `cf-aig-authorization`, `x-portkey-api-key`). `llm.headers` sends them with every model request, for all three providers:

```yaml
llm:
  provider: openai
  base_url: https://gateway.example.com/v1
  api_key_env: GATEWAY_API_KEY
  headers:
    x-gateway-session: blastproof
    Helicone-Auth: "Bearer {{env.HELICONE_API_KEY}}"
```

A value may hold `{{env.VAR}}`, so the file can be committed and the secret set in CI. Use it for anything secret rather than writing the value in the file. A variable that is not set, or set to nothing, stops the run before the browser launches, naming the header and the variable, and so does a value with a line break or a character outside Latin-1 (a trailing newline from a secrets file is the usual cause). A header value is never printed or written into a report. The headers go to the `llm:` model only; `first_judge:` has its own endpoint and does not send them.

For one run, or from a pipeline, `BLASTPROOF_LLM_HEADERS` replaces the whole map with a JSON object:

```bash
BLASTPROOF_LLM_HEADERS='{"x-gateway-session":"ci"}' blastproof run
```

Some names are refused, in any letter case, because blastproof or the AI SDK sets them: `Authorization` and `x-api-key` (the key is the variable `api_key_env` names; for a gateway that takes its own token as a bearer token, use `provider: openai` with `base_url` and point `api_key_env` at that token, since `ollama` sends no key and `anthropic` sends it as `x-api-key`), `anthropic-version`, `Content-Type`, `Content-Length`, `Host` and `User-Agent` (the SDK replaces it on every call). One name set in two letter cases (`X-A` and `x-a`) is refused too. Headers for the application under test are `auth.headers`, not these.

### Ollama, for a run that never leaves the machine

```yaml
llm:
  provider: ollama
  model: gpt-oss:20b
  base_url: http://localhost:11434/v1
```

No key, no network beyond your own host. Smaller local models are more likely to
return malformed actions, which a step spends from its retry budget — expect more
retries than a hosted model, and prefer tests whose steps state their outcomes
plainly.

### Every model call is bounded: output and time

**Output.** Every call asks for at most 4096 output tokens, reasoning included where the provider counts it. The largest answer measured, on any model, was about 425 tokens, and the longest reasoning of `gpt-oss` was about 1,600 at the 99th percentile. Without a limit, each call reserved the provider's maximum, so an account with credit left was refused ([#126](https://github.com/hamc/blastproof/issues/126)). Some open-weight models open their JSON answer and then emit whitespace without end, up to 131k tokens over minutes. An answer cut at the limit counts as one failed attempt, and the step's reason says it reached the output limit.

**Time.** A call that has not answered within `llm.timeout_s` is aborted, and the run stops as incomplete, as it does when the provider refuses ([#133](https://github.com/hamc/blastproof/issues/133)):

```yaml
llm:
  provider: ollama
  timeout_s: 1200   # default: 300, or 900 for ollama
```

Raise it for a model on slow hardware: a local model on a CPU can take minutes for a long answer, and that is slow, not broken. With a deadline (`budget.max_duration_s`, `--max-duration`), a call still waiting when the deadline passes is aborted too, and the run stops for the deadline.

### Temperature is not configurable, on purpose

There is no `temperature` key. The call that judges a step is pinned to 0 in the source; the calls that choose an action and draft a test are left at the provider's default.

They want opposite things. Judging is a decision, and two decisions about one page must agree — it is the number `--min-score` gates a merge on. Choosing an action is a search, and sampling is how the agent finds a route through a page the test's author never saw.

A key here would be set once, forgotten, and surface months later as a gate that flips, with nobody connecting the two. If a real workload needs it, that is evidence worth reopening on.

**Pinning narrows variance; it does not make a run reproducible.** Provider batching, floating point, and gateway routing between providers or quantizations all remain — and a gateway is exactly where the reported flip was measured.

## `browser` — waiting, snapshots and devices

```yaml
browser:
  headless: true
  timeout_ms: 30000
  max_snapshot_lines: 200
  device: Pixel 7        # optional; the desktop default without it
```

### `timeout_ms`

Bounds **every** wait: resolving a target element from the accessibility tree,
and navigation — not only the click or fill performed afterwards. That is one
knob rather than two on purpose; the earlier behaviour, where it bounded only
the action, meant a slow-hydrating page failed while the configured limit was
never reached.

Raise it for an application that is merely slow to start rendering. The
trade-off is direct: a genuinely missing element then takes correspondingly
longer to fail.

It never changes how many self-healing retries a step gets. **Waiting and
retrying are deliberately separate** — one is about a slow application, the other
about a wrong guess, and a single knob for both would make each unfixable
without breaking the other.

Note that this is not the same as the internal 2-second settle wait taken before
every page snapshot. That one is fixed and short by design: `networkidle` is the
load state most likely never to arrive at all on a page holding a websocket or a
poll, and tying it to a 30-second limit would let one such page cost 30 seconds
on *every* step.

### `max_snapshot_lines`

Caps how much of the accessibility tree is sent to the model per snapshot.
Dense pages are truncated at 200 lines by default.

**Truncation is always marked in the snapshot**, so the model is never misled
into believing it saw the whole page: each run of dropped lines is replaced by
`- ... (N lines omitted: max_snapshot_lines is M)` where it was. A step that
fails on a cut snapshot says so in its reason, naming this setting.

A cut does not simply keep the top of the page. React, Vue and Angular render
dialogs, menus and command palettes at the end of the page, so the open
dialogs (the last one opened first) and the focused element are kept first,
with what they contain, and the rest of the cap is filled from the top.

Raise this if your pages are genuinely large; the cost is tokens on every call
of every step, which is the single largest lever on what a run spends.

### `headless`

`false` opens a visible browser, which is the fastest way to understand why a
step is failing. Not useful in CI.

### `device`

Runs every test as a device from
[Playwright's registry](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/server/deviceDescriptorsSource.json):
`"Pixel 7"`, `"iPhone 15"`, `"iPad Pro 11"`, `"Desktop Chrome"`. One name sets
the viewport, the screen, the user agent, the device scale factor, and whether
the page is mobile and has touch, so a responsive application renders the
interface it shows on that device. Without it, tests run at Playwright's
1280×720 desktop default, as before.

A test file can name its own with `device:`, which wins over this one, so a
suite can hold desktop and phone journeys and run them together:

```yaml
summary: On a phone, the menu reaches the cart
device: Pixel 7
steps:
  - click the "Menu" button
  - click the "Cart" link in the menu
  - verify the page heading is "Your cart"
```

`BLASTPROOF_BROWSER_DEVICE` sets it for one run, so a CI matrix can run the
same suite on a desktop and a phone. Names are case-sensitive, and one the
registry does not list is a configuration error suggesting the closest names.

The login journey and `plan` run as `browser.device`. The session the login
captures is cookies and storage, which do not depend on the screen, so it seeds
a test on any device.

What is emulated is the device's screen and its identity, in Chromium. An
iPhone runs Chromium with an iPhone's viewport and user agent, not Safari's
engine. On a touch device a `click` is still a click, which mobile pages accept;
there is no separate tap.

## `concurrency` — running tests at once

Tests run one at a time by default.

```yaml
concurrency: 4
```

or `blastproof run --concurrency 4` for a single invocation.

On this repository's own suite that takes a run from 156s to 68s — **2.3×
faster, for the same 82 model calls.** Parallelism buys wall-clock time, not
spend.

### Why the default is 1, and why raising it is your decision

Other test runners default to parallel because their tests are isolated by
construction: separate processes, separate fixtures, separate databases. These
are journeys driven against **one running application**, so two tests can see
each other's data.

A suite is safe to parallelise when its tests do not write state that another
test reads.

### The shape that cannot run beside itself

The test in this repository's own suite that fails under concurrency is worth
recognising, because the pattern is common. It adds a note, then asserts *"one
note on file"*.

It **writes shared server state**, and it **asserts on a global count**. Either
alone is a warning. Together they mean the test's verdict depends on nothing
else touching the application at that moment — which is exactly what concurrency
removes.

Rewriting such a test to assert on its own note rather than the total makes it
safe to parallelise, and is a better test regardless.

### A slower machine meets the page sooner

Several browsers on one machine make each page render more slowly. The runner
waits for the network to go idle before it reads a page, but an application
that renders from data already in the browser (local storage, IndexedDB) goes
idle **before** its first paint is complete, so a step can read a half-built
page. When the model then gives up on a step in which nothing was done yet,
the runner watches the page for up to 3 seconds first. If it changed, the model
decides again on the new page, and the record shows the second look; if it did
not, the step fails as before, with no extra model call. That covers a first
paint, once per step. A page that is slow for other reasons can still fail
under concurrency where it passes alone.

### Two practical consequences

Four concurrent journeys are **four times the traffic** against whatever you
pointed at. Usually fine for a development instance; worth knowing before you
aim it at something shared.

With several model calls in flight, a `budget:` limit can **overshoot by up to
the concurrency** rather than by a single call, because calls already sent are
allowed to finish rather than being torn down mid-flight.

## `replay` — repeating what passed last time

Off by default. Turned on, a step that passed is performed the next time from
what it did, without asking the model what to do.

```yaml
replay: true
```

or `blastproof run --replay` for one invocation, and `--no-replay` to ask the
model for everything when the config has it on.

**What is saved.** When a test passes, each of its steps saves the actions that
succeeded in it, in order: the action, the role and name the page showed for the
element, the value as the model typed it, and whether the page changed after it.
And how the step closed: on `done`, or on a judgment and the claim it passed. A
`{{env.*}}` value is saved as its placeholder, never as its value. Nothing like a
selector is saved. The files are in `.blastproof/cache/replay/`, one per test,
safe to delete at any time. A project set up by `init` before 0.35.0 does not
ignore them: add `cache/` to `.blastproof/.gitignore`.

**What is not saved: a verdict.** A step that closed on a judgment is judged
again on every run, on the live page, with the claim it passed last time. A
saved PASS would be a verdict about a page nobody looked at.

**When the model takes over.** The replay of a step ends, and the model is asked
from that point with the step's record as it stands, when:

- a saved element is not on the page, or is there more than once;
- a saved action is refused, or fails;
- a saved action had changed the page and now does not, after the same short
  wait a page still rendering gets;
- the judgment of the saved claim fails.

None of these spends one of the step's attempts. What the replay did stays done,
so the model cannot submit a form the replay already submitted. When the test
passes, the path the model found replaces the saved one: a renamed button is
resolved once and replayed after that. The summary says how each step was
decided:

```
Replay: 39 steps replayed, 1 resolved by the model (1 healed)
```

On this repository's suite:

| | nothing saved | each run after it |
| --- | --- | --- |
| `gpt-6-luna` (10 runs) | 105 calls, 182k tokens, 272 s | 44 calls, 71k tokens, about 135 s |
| `claude-haiku-4.5` (5 runs) | 113 calls, 244k tokens, 213 s | 49 calls, 93k tokens, about 95 s |

All with Score 100, and 39 of 40 steps replayed. The calls left are the
judgments, which run every time, and the sign-in. On the benchmark of seeded bugs,
replay hid none of the 51 on either model ([Reliability](./reliability.md)).

### Limits

- **Two elements of the same name.** A replay never chooses between them by
  position, so a step that clicks one of two "Add to cart" buttons is resolved
  by the model on every run.
- **A step that closes on `done` closes on any change.** With no check, the
  replay closes it when each saved action changed the page as it did before.
  Any change counts: a toast, a clock, a validation message. A step that must
  not pass on such a change names its outcome, and is then judged.
- **A button whose name stayed and whose meaning changed** is clicked. The model
  would most likely have clicked it too.
- **A value copied from a page that changes every run** is yesterday's value. It
  is refused when today's page does not show it, and the model takes over.
- **A replayed stretch makes no model call**, so `--max-duration` is checked
  when the next model call or the next test starts, not while saved actions
  run. A replayed action still counts toward a step's action limit.
- **A step that failed is counted as resolved by the model** in the summary and
  in JUnit, even when it failed before the replay handed it over.
- **A step that needs a different number of presses each run** ("Next until the
  last page") replays the count it saved. Name the outcome, and a wrong count is
  caught by the judgment.

In CI, carry `.blastproof/cache/` between runs with a cache step
([CI](./ci.md#carrying-saved-actions-between-runs)), or every run starts with
nothing saved.

## `budget` — bounding what a run spends

Nothing stops a run by default. `budget:` puts a ceiling on `run`, `plan` and
`test` alike — every model call any of them makes is counted, with no exceptions.

```yaml
budget:
  max_llm_calls: 500
  max_tokens: 2000000
  max_duration_s: 900
```

Each limit is optional; with none set, nothing binds.

### Calls and tokens, not currency

A price table keyed by model and provider goes stale the day a provider
reprices, and is wrong from the start for anyone behind a gateway. A limit that
quietly stops meaning what it says is worse than no limit at all, **because it
is trusted**.

### Exhaustion stops the run; it does not fail a test

Running out of quota says nothing about the code under review.

Unreached tests are reported as `not run` — a third state, excluded from the
score entirely rather than counted as failures. The process exits 1
unconditionally, and `--min-score` cannot rescue it: the tests that finished are
whichever happened to run first, not a representative sample of the suite.

The model provider refusing a call stops a run the same way, with or without a
`budget:`. An exhausted account (HTTP 402), a rejected key (401, 403), rate
limiting or an outage (429, 5xx), or no answer at all: none of them says anything
about the application either. The run reports the status, the provider's own
words and what to do, for example `model provider refused the request (HTTP 402):
… Add credit to the provider account, then run again.` Rate limits and outages
reach this point only after the provider SDK has retried them twice with backoff.
A refusal during the login is not a failed login. The run stops there and every
selected test is `not run`. A response the model filled badly is different: it
costs the step one attempt, as it always has.

### Sizing a limit from evidence

Every run reports what it spent:

```
Spent: 82 model call(s), 115407 token(s)
Score: 100
```

The same figures land in the JUnit report as `llm_calls` and `llm_tokens`,
beside `score`, so a pipeline can trend cost without scraping console output. A
run stopped by its own budget reports its spend too — the case where the number
is least guessable. Where a provider reports no token usage at all, the line
says so rather than showing a misleading zero.

`--dry-run` reports the **ceiling** before you spend anything. Read it as a
maximum and nothing more: for this repository's own suite it says 735 calls
where a real run spends 82. Size a budget from what your runs actually report.

### An order of magnitude

This repository's own suite — 7 tests, 31 steps, an authenticated demo shop,
`anthropic/claude-haiku-4.5` — spends about **82 model calls and 115k tokens**,
taking 156s serially or 68s at `--concurrency 4`.

That is reproducible rather than forecast:

```bash
node examples/demo-app/serve.mjs 4173 &
blastproof run
```

Your figures will differ. Cost scales with the number of steps, how dense your
pages are, and how often the agent has to retry. Run yours once and read the
`Spent:` line.

## `first_judge` — a decision model before the judge (experimental)

Off unless you configure it. Every step ends with a question to the LLM judge:
does the page show what the step describes? With `first_judge:`, a decision
model is asked first. A decision model answers a yes/no question with a
probability and writes no text, for a fraction of an LLM's price.

```yaml
first_judge:
  model: liquid/d1-ultra             # required: a model on OpenRouter's Decisions API
  api_key_env: OPENROUTER_API_KEY    # default
  threshold: 0.7                     # default
```

Or for one run, without touching the file:

```bash
export OPENROUTER_API_KEY=...
BLASTPROOF_FIRST_JUDGE_MODEL=liquid/d1-ultra blastproof run
```

- **At or above the threshold**, the step passes without an LLM call, after the
  same label check every pass gets: a step naming `[redacted A]` cannot pass on
  a page that shows only `[redacted B]`.
- **Everything else goes to the LLM judge**, which decides it and writes the
  reason, exactly as without a first judge. That covers an answer below the
  threshold, a page too large for the model, and an answer that carries no
  probability.

A failure therefore always has a reason. A pass from the first judge does not:
its result says the model and the probability instead. Every decision it makes
is written to `first-judge.jsonl` in the run's report directory, with the step,
the claim, the masked page it read, the probability and what was done with it,
so a pass can be checked after the fact. The run's summary counts them:

```
First judge (experimental, liquid/d1-ultra at 0.7): 81 passed, 19 to the LLM judge
```

**What it was measured on.** `liquid/d1-ultra` and `typesafe/jev-1.13`, at 0.7,
in front of `claude-haiku-5.5`: no planted bug passed in 162 runs, and every run
of a real budgeting app's 21 tests was 15 to 17% cheaper and 11 to 13% faster
([the full measurement](./model-evaluations/decision-models.md)). That is one
real application and one acting model. `liquid/d1-ultra` separated correct pages
from broken ones more widely, and is the one to start with.

**Why it is not the default.** A pass with no reason is harder to diagnose when
it is wrong, and reasons are how wrong passes were found before ([#87](https://github.com/hamc/blastproof/issues/87),
[#120](https://github.com/hamc/blastproof/issues/120), [#147](https://github.com/hamc/blastproof/issues/147)). It is experimental because the Decisions API is an `alpha` endpoint, and
its shape may change.

**What it costs in the budget.** Each question to the first judge is a model
call, counted by `budget.max_llm_calls` and `budget.max_tokens` like any other,
and bounded by `llm.timeout_s` and the run's deadline. A judgment it sends to
the LLM makes two calls, so a budget sized without it can bind sooner, and the
`--dry-run` ceiling counts two calls for every judgment. A refusal from its
endpoint (a rejected key, no credit) stops the run, as one from the LLM's does.

`plan` does not use it: its only judgments are a login's.

## `max_retries_per_step`

How many failed attempts a single step tolerates before failing. Default 3.

A failed attempt is a malformed model response, a browser error, an element that
could not be resolved, a refused repeat action, or an assertion the judge
rejected against a settled page. Raising this makes a flaky step more likely to
recover and a genuinely broken one slower to report.

Separate from the hard ceiling of 15 model actions per step, which exists to stop
a step that is making progress in a loop rather than failing.

## `routes` and `ignore`

The impact map — which changed files can affect which pages. The key is the file
glob, the value is the routes; written the other way round it matches nothing,
and blastproof refuses it rather than reporting an unaffected diff.

```yaml
routes:
  "src/cart/**": ["/cart", "/checkout"]
ignore:
  - "**/*.md"
```

Explained in full in the README under
[Impact mapping](./running.md#impact-mapping), since it is the part most worth
reading before deciding whether the tool fits.

## `allowed_origins`

Extra origins the agent may reach beyond `base_url`'s own — an identity
provider, a hosted payment step. The same list decides which frames the agent
can see into: a payment form embedded in an `iframe` from another origin is
shown to the agent only when that origin is listed here, and a run that met one
that is not prints a warning naming it.

```yaml
allowed_origins:
  - https://login.example.com
```

The boundary and why it is enforced by comparison rather than instruction is
covered in the README under
[Trust boundaries](./trust-boundaries.md).

## `auth`

Signing in once per run, as one user or, with `auth.roles`, as several. See
[Testing behind a login](./auth.md).
