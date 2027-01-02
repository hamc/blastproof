# Say the name a refused ref has

## Why

An element's accessible name can differ from the text on it. OWASP Juice Shop's login button prints as `button "Login" [ref=e448]: exit_to_app Log in`. In an external evaluation of 0.44.1 on `claude-haiku-4.5`, the model picked that ref and named it `Log in`, the text a user reads. It was refused and told to use the ref of the element it meant, which it had already done, and it repeated itself until the step failed (#258). Three tests in four runs failed this way, two of them with the exact accessible name in the step, so rewording a test does not avoid it.

## What Changes

- A refusal over the role or the name also gives the role and name to answer with if the ref is the element meant.
- What is accepted does not change.

## Impact

- Specs: `agentic-execution` (Live element resolution)
- Code: `src/runner/actions.ts` (`bindTarget`'s message)
- No prompt, judge, config or report change.
