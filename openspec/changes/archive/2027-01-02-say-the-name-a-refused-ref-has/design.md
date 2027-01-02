# Design

## D1: the refusal gives the answer, and the check stays as it is

The message said only to use the ref of the element meant. It now says first: if that is the element you mean, answer with the same ref, role "button" and name "Login". For an element whose line has no name and no text, it says to answer with the role and no name.

Nothing more is accepted than before. A click still needs the model to give the element's real role and name beside its ref, so a ref copied from a neighbour is clicked only if the model then names that neighbour.

## Rejected: accepting the visible text for the name

This was implemented first: the whole text on the element was taken for its name when no other element of the role went by it. Review found pages in Chromium where it clicked a neighbour that is refused today, such as "Delete account" for "Delete". The rule depends on seeing every competitor, and the snapshot does not show them all plainly: a button with an icon has no name on its line, a button with `pointer-events: none` has no ref, and a text can sit in a `strong`, beside a one-word icon or a count. Each one missed is a wrong click with nothing in the report to show it (#60, #132), against one failed attempt that is visible.

## Also rejected

- **Dropping the name check.** It is what refuses a neighbour's ref.
- **Saying it in the system prompt.** It already says to give the name exactly as the line shows it.
- **Not counting this refusal as an attempt.** A model that insists must end on the retry budget.

## What was measured

One decision on that login form, with the previous result set to the old or the new refusal, through the real prompt, schema and `bindTarget`. Answers refused again:

| Model | Old message | New message |
|---|---|---|
| `glm-5.3-flash` | 10 of 29 | 0 of 30 |
| `mimo-v2.6-flash` | 0 of 30 | 1 of 29 (a malformed name) |
| `gpt-6-luna`, `claude-haiku-5-5`, `qwen3.8-flash` | 0 of 8 each | 0 of 8 each |
| `deepseek-v4.1-flash` | 0 of 8 | 0 of 7 |

The step said `"Log in"`, the visible text, on a short form of the page written by hand. A step with the exact accessible name, as in two of the three failures, was not measured. Answers that gave no usable object or timed out are left out.

With the new refusal given for a neighbour instead ("Login with Google"), every usable answer on the six models went back to the login button's ref, or was refused, and none clicked the neighbour. Most of those on the two models in the larger sample were refused once more, for the name "Log in" on the right ref (25 of 30 and 16 of 28), and that refusal then names "Login". `claude-haiku-4.5`, where the failure was seen, was not available to measure.
