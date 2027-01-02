# Design

## D1: what counts as the visible text

`indexRefs` records `visible` for an element that has a quoted name: its inline text, then the text of the lines under it, with runs of whitespace joined. Three limits:

- **Only text inside.** An element holding anything but `generic`, `text` and `img` has no visible text here. A row's "Delete" is its button's, and accepting it for the row would click the middle of the row.
- **Not a field.** The text on a `textbox`, `searchbox`, `combobox` or `spinbutton` line is the value in it.
- **Icon words are dropped.** An icon font prints its glyph's name (`exit_to_app`) as text. A lowercase word with an underscore in it is taken for one. A one-word icon (`key`, `home`) cannot be told from a label and stays, so `key Log in with Passkey` is not accepted as `Log in with Passkey`. D3 covers it.

## D2: equal, never contained, and only when nothing else goes by it

The model's name must equal the visible text, compared as names are (case and whitespace). Containment was rejected: on the same form, `Log in` is contained in "Log in with Google", so Google's ref copied by mistake would be clicked.

It is refused when another element of the same role has that name or that visible text. That one may be what the model meant, with this ref copied from the line beside it, which is the mistake the check is for.

The action still carries the accessible name, so the record, the log, the commit-repeat identity and the saved actions of a replay are unchanged.

## D3: the refusal says how to correct the name

It said only "use the ref of the element you mean". To a model that had the right ref, that is no help, and the evaluation shows it answering the same thing three times. It now says first: if this is the element you mean, answer with the same ref and exactly that role and name.

This cannot make a wrong click likelier without the model restating, by its real name, the element about to be clicked.

## Rejected

- **Dropping the name check.** It is what refuses a neighbour's ref.
- **Telling the model in the system prompt.** It already says to give the name exactly as the line shows it.
- **Not counting this refusal as an attempt.** A model that insists must end on the retry budget.

## What was measured

The failure is in the evaluation's logs, on `claude-haiku-4.5`. `gpt-6-luna` and `claude-haiku-5-5` did not reproduce it on a page with the same form (8 tests, released build), so the effect of D3's wording on a model that makes the mistake is not measured. D1 and D2 need no model: given the answer in the logs, the element is now accepted.
