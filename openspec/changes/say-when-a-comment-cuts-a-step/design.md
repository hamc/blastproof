# Design

## D1: what tells a cut from a comment

Both are valid YAML, and our own guide writes `- fill the note field   # runs`. Only unquoted values of the fields that hold sentences are looked at (`summary`, `setup`, `steps`, `verify`), and a comment after one, on the same line, is a cut when either holds:

- the `#` is glued to the next character, as an order or issue number is (`#BP-1001`, `#7`), or
- the text before it has an odd number of double quotes, so a quotation was left open.

Known and accepted: `order # 1001` outside quotes is not noticed, and a comment written `#like this` is reported. The second costs a space; the first is rare.

The position comes from the parsed document, never from a search of the text, so a `#` in a quoted or block value, or in a URL (`/#/login`), is not looked at.

## D2: a warning, and the authoring gate

It is a warning, as a step that names no value is, since the sign in D1 is a guess about what somebody meant. It has the `authoring` kind, so the reports carry it. `--fail-on-authoring` is the flag for "this suite's text must be sound", so it covers this too: a suite that passes the gate can now fail it, which is why this is a minor version.

The warning shows the text as read. What the author cannot see in the file is that the rest is gone.

## D3: the config is located, not quoted

Nothing printed about the config quotes it (#224), because it can hold a literal password. Its warning names the line, the column and the field.

## Rejected

- **Failing the file.** A comment without a space is legitimate YAML.
- **Putting the lost text back.** blastproof would then read a file differently from every other YAML tool.
