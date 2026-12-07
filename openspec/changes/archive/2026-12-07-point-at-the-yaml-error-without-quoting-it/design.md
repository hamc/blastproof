## Context

Both parse sites call `parse(raw)` from `yaml` 2.x and put `error.message` into their own error (`ConfigError`, `TestFileError`). With the library's default `prettyErrors: true`, the message ends with the source line and a caret. With `prettyErrors: false`, it is the reason alone (`Nested mappings are not allowed in compact mappings`), and the error keeps `pos`, the character offsets of the problem in the source, but not `linePos`.

A `TestFileError` becomes a failed test whose `reason` is the message (`run.ts`, discovery), and that reason is written into JUnit and HTML. A `ConfigError` is printed to stderr.

## Decisions

### D1: The reason is chosen by error code, never taken from the library's message

Each `YAMLError` carries a `code` from a closed set (`ErrorCode`, 23 values in 2.9) and `pos`, the offsets of the problem. `parseYamlOrExplain` maps the code to a sentence of ours and reports `Invalid YAML in <file> at line L, column C: <reason>`. A code the table does not know (a newer library) gets a generic reason.

The first version used `prettyErrors: false` and kept the library's message, on the belief that its reasons were fixed sentences. Review found otherwise: `Block scalar header includes extra characters: |Hunter2`, `Could not resolve tag: !a!SECRET`, `Unsupported YAML version 9.SECRET`, `Invalid escape sequence \uSECR`, and lexer errors built as `<message>: "<source>"`. Cutting the message after a fixed prefix was rejected for the same reason the snippet was not cut out: it depends on the library's wording, and a missed case leaks with nothing to show it. A code cannot carry source text.

Parsing goes through `parseDocument` rather than `parse`, which throws the first error and prints warnings itself. Its `logLevel` is `error`: that stops the library printing warnings, `toJS`'s included (one quotes a key), and keeps the multiple-documents error, which `silent` also drops, so a stray `---` would silently lose the rest of the file (found in review).

The line and column come from `pos[0]`: count the line breaks before the offset. Both are 1-based, as the library prints them, and they match its `linePos` for CRLF, a BOM, and an error at the end of the input (checked in review).

### D2: An alias to an anchor that is not set is located by visiting the document

`password: *Hunter2` parses with no error: `*Hunter2` is an alias, and only `toJS()` finds that no anchor `Hunter2` exists, throwing a `ReferenceError` whose message names it. That failure is caught, and the first alias whose `resolve(doc)` is undefined gives the position. The message says a value starting with `*` is read as an alias, and to quote it. The only other failure of `toJS` is aliases expanding past the library's limit, which has no single position and is reported with that reason.

### D3: Warnings are returned and printed the same way

`parse` hands every warning to `process.emitWarning` with the library's message, so `password: !Hunter2` (an unknown tag, the value read as empty) printed the tag. The warnings are now returned, written like errors, and each caller prints them as `warning: <file> at line L, column C: <reason>`. They stay warnings: turning them into errors would stop files that load today. A value starting with `!` therefore reaches the run as empty, which the warning's reason says.

### D4: One function for both files

`parseYamlOrExplain(raw, file)` returns the data and the warnings, or throws an `Error`. Each caller wraps the error in its own type, so `ConfigError` and `TestFileError` handling is unchanged.

### D5: The line is not shown at all

The cost is that the user opens the file at the line given, instead of reading it in the terminal. Showing the line with its values hidden was rejected (proposal, non-goals): the line failed to parse, so which part of it is a value is exactly what is not known. Editors and CI annotations jump to a line and a column, which is what the message keeps.

## Risks

- **A reason in our words is less precise than the library's.** `a closing character is missing (a quote, ] or })` replaces `Missing closing "quote`. The position makes up for it.
- **`toJS` might throw for a third reason in a later version.** It would be reported as aliases expanding past the limit: nothing is quoted, though the reason would be wrong.
