# Design

## D1: what tells a cut from a comment

Both are valid YAML, and our own guide writes `- fill the note field   # runs`. Only unquoted values of the fields that hold sentences are looked at: a test's own `summary`, `setup` and `steps`, and the `steps` and `verify` of a configured `auth` recipe, a role's or an environment's included. A key of the same name elsewhere is dropped by the schema, so nothing under it runs. A comment after one, on the same line, is a cut when either of these holds:

- the `#` is glued to the next character, as an order or issue number is (`#BP-1001`, `#7`), or
- the text before it has an odd number of double quotes, so a quotation was left open.

Known and accepted:

- `order # 1001` outside double quotes, `##7`, and a text reached through a YAML alias are not noticed.
- A comment written `#like this`, and any comment after a text with a lone double quote (`a 5" pipe # note`), are reported. Quoting the text settles both, and the comment stays after the closing quote.

The position comes from the parsed document, never from a search of the text, so a `#` in a quoted or block value, or in a URL (`/#/login`), is not looked at.

## D2: a warning, and the authoring gate

It is a warning, as a step that names no value is, since the sign in D1 is a guess about what somebody meant. It has the `authoring` kind, so the reports carry it. `--fail-on-authoring` is the flag for "this suite's text must be sound", so it covers this too: a suite that passes the gate can now fail it, which is why this is a minor version.

The warning shows the text as read. What the author cannot see in the file is that the rest is gone. It is masked, as the run masks a step it prints: unlike a step that names no value, a cut one can write out a value that a variable also holds. The variables that are set are enough, so a dry run still needs none.

## D3: the config is located, not quoted

Nothing printed about the config quotes it (#224), because it can hold a literal password. Its warning names the line, the column and the field.

## Rejected

- **Failing the file.** A comment without a space is legitimate YAML.
- **Putting the lost text back.** blastproof would then read a file differently from every other YAML tool.
