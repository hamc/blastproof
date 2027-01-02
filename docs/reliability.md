# How often a verdict is wrong

Back to the [README](../README.md).

## blastproof tests itself

The **Dogfood** badge is blastproof running against the demo app in this repo — real Chromium, real model, scored and gated, with public logs. It catches real regressions rather than diffing strings: change the demo discount from 20% to 5% while the page still claims *"20% off"* and it fails the step — that is the run in the GIF at the top of this page, verbatim.

No selector was updated to catch that. The agent read the value, did the arithmetic, and disagreed with the page.

The job runs the suite twice with [`replay`](./configuration.md#replay--repeating-what-passed-last-time) on, and both runs must reach the minimum score. The first starts with nothing saved, so the model decides every step, as it does with replay off. The second replays what the first saved, and it fails if fewer than half of its steps were replayed: when a replay stops working, the model resolves those steps instead and the score does not change. Nothing saved is kept from one week to the next, so every week's first run asks the model again.

Try it yourself:

```bash
git clone https://github.com/hamc/blastproof && cd blastproof
npm install && npm run build
node examples/demo-app/serve.mjs 4173 &
export ANTHROPIC_API_KEY=...
node dist/cli.js run
```

## Measuring wrong verdicts

A merge gate is judged by two numbers. A **false PASS** is a test that passes on an app with the bug it exists to catch. A **false FAIL** is a test that fails on a correct app. `npm run eval:reliability` measures both. It runs the suite above on the demo app as it is, and each test on **mutants**: copies of the app with one bug seeded. A *literal* mutant changes the value a step quotes. A *subtle* one reproduces the shape of a wrong verdict this project has already had, such as the right value in the wrong place, or a success message with no success behind it.

| | `gpt-6-luna` | `claude-haiku-5.5` |
| --- | --- | --- |
| false FAIL, correct app (80 test runs) | 1 (1.3%, ≤ 6.7%) | 1 (1.3%, ≤ 6.7%) |
| false PASS, literal bugs (70) | 0 (≤ 5.2%) | 0 (≤ 5.2%) |
| false PASS, subtle bugs (40) | 0 (≤ 8.8%) | 0 (≤ 8.8%) |

The bounds are 95% upper bounds: zero errors in 70 runs means "below about 5%", not "never". No run ended incomplete. Measured 2027-01-02 for 0.44.2, 5 samples, 16 tests and 22 mutants, through an OpenAI-compatible gateway.

The two false FAILs. `claude-haiku-5.5` gave up on a review that loads when the list is scrolled, without scrolling; it scrolled in the other four runs. `gpt-6-luna` failed a step that our own test file had cut short: in YAML, ` #` in an unquoted step starts a comment, so `"Refund order #BP-1001"` was read as `"Refund order` ([#261](https://github.com/hamc/blastproof/issues/261)). On 0.40.0, with 14 tests and 21 mutants, both models had 0 wrong in 175.

`claude-haiku-4.5`, the Anthropic default, was last measured on 0.27.0, on 8 tests and 10 mutants: 0 false FAIL in 40, 0 false PASS in 30 literal runs and in 19 subtle ones (one ended incomplete). `gpt-6-luna` had 0 wrong in 90 on the same run.

The first run of this benchmark found a false PASS on Haiku, 2 subtle runs in 20. The confirmation showed order `#BP-1002`, another paragraph mentioned `#BP-1001` as a previous order, and a step checking for `#BP-1001` *in the confirmation* passed. That was fixed in the judge ([#147](https://github.com/hamc/blastproof/issues/147)). On 0.26.0, Haiku had one false FAIL in 40, in the notes test: the note was listed and counted, but the model had typed it into the empty field again, and the judge read the filled field as a form not yet submitted.

The demo app is small and well labelled, so these numbers flatter. Expect a real application to do worse. The point of this table is that it can be reproduced, and that every change claiming better verdicts has to move it.

The same benchmark over seven more models, and why it chose the OpenAI and Ollama defaults, is in [Choosing a model](./configuration.md#choosing-a-model).

To reproduce:

```bash
npm run build
EVAL_MODELS=openai/gpt-6-luna,anthropic/claude-haiku-5.5 npm run eval:reliability
```

### With replay

[`replay`](./configuration.md#replay--repeating-what-passed-last-time) performs a step from what it did the last time it passed, so the question here is whether a saved path can carry a test past a bug. `EVAL_REPLAY=1` answers it: per model, one run of the suite on the correct app saves its actions, and every sample after it, on the correct app and on each mutant, starts from those.

| with replay | `claude-haiku-4.5` | `gpt-6-luna` |
| --- | --- | --- |
| false FAIL, correct app (30 test runs) | 0 (≤ 11.4%) | 0 (≤ 11.4%) |
| false PASS, literal bugs (30) | 0 (≤ 11.4%) | 0 (≤ 11.4%) |
| false PASS, subtle bugs (21) | 0 (≤ 15.5%) | 0 (≤ 15.5%) |
| steps replayed / healed | 229 / 14 | 231 / 12 |

Every bug was caught at the step that checks it. The replay was engaged: the last row counts steps across all samples, so a "0" above is not a replay that never ran. A healed step is one whose replay ended and that then passed; a caught bug's step, whose replay ended on a failed judgment, is counted in neither column.

What this does not measure: every mutant seeds its bug at a step that checks, and such a step is judged on every run, with replay or without. The one new way replay gives a step to pass, a step with no check closing when its saved actions changed the page as before (any change), meets no seeded bug here, so its rate is unmeasured. Write a check where a bug would show. Measured 2026-11-15, 3 samples, through OpenRouter:

```bash
npm run build
EVAL_REPLAY=1 EVAL_CONCURRENCY=4 EVAL_SAMPLES=3 EVAL_MODELS=anthropic/claude-haiku-4.5,openai/gpt-6-luna npm run eval:reliability
```
