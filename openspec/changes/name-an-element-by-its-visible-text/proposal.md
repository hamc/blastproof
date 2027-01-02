# Name an element by its visible text

## Why

An element's accessible name can differ from the text on it. OWASP Juice Shop's login button prints as `button "Login" [ref=e448]: exit_to_app Log in`. In an external evaluation of 0.44.1 on `claude-haiku-4.5`, the model picked that ref for a step saying `Click the "Login" button` and named it `Log in`, the text a user reads. It was refused, told to use another ref, and repeated itself until the step failed (#258). Three tests in four runs failed this way, two of them with the exact accessible name in the step, so rewording a test does not avoid it.

The ref was right each time. The check exists to refuse a ref copied from a neighbour (#60, #132), and it was refusing the element itself.

## What Changes

- The text shown on a named element is accepted for its name, when it is the whole text (icon-font words aside) and no other element of that role goes by it. The record keeps the accessible name.
- A refusal over the role or the name says what to answer if the ref is the right one, as well as where to look if it is not.

## Impact

- Specs: `agentic-execution` (Live element resolution)
- Code: `src/runner/snapshot.ts` (`indexRefs`), `src/runner/actions.ts` (`bindTarget`)
- No prompt, judge, config or report change.
