## Why

When `.blastproof/config.yaml` or a test file is not valid YAML, the error repeats the `yaml` library's message as it is (`src/config.ts`, `src/runner/testfile.ts`). That message quotes the source line it failed on, with a caret under the column (#224):

```
error: Invalid YAML in .blastproof/config.yaml: Nested mappings are not allowed in compact mappings at line 5, column 20:

    Helicone-Auth: Bearer sk-FAKE-SECRET-123: x
                   ^
```

A line can hold a literal secret: an `llm.headers` value (#222), an `auth.headers` or `auth.cookies` value, or a password written into a step instead of `{{env.VAR}}`. A syntax error on that line prints it to the console and, in CI, to the job log. For a test file it goes further: a broken test file is reported as a failed test whose reason is this message, so the line is also written into the JUnit and HTML reports. The secrets mask cannot help, because it knows only the values of `{{env.*}}` variables, and a literal value is not one.

The docs recommend `{{env.VAR}}` for anything secret, so this needs a file that ignores the advice and a syntax error. It still breaks the rule that secrets are never logged, and `llm.headers` has just added a place where a credential may be written.

## What Changes

- **An invalid YAML error names the file, the line, the column and the reason, and quotes no text from the file**: `Invalid YAML in .blastproof/config.yaml at line 5, column 20: Nested mappings are not allowed in compact mappings`.
- **The reason is ours, chosen by the library's error code**, never the library's message: several of its messages are built from the source (a tag, a block scalar header, an escape, an alias name, a lexer token), found in review.
- **A YAML warning is printed the same way**, located and quoting nothing. The library printed its warnings itself through `process.emitWarning`, with the source in them: `password: !Hunter2` is read as an unknown tag, the value becomes empty, and the warning quoted `!Hunter2`.
- The same for the configuration and for test files, through one shared function.

## Non-goals

- **Schema errors.** After the YAML parses, zod's messages name the field (`llm.headers.x-a: Expected string`), and the refinements written here name keys, not values. A zod enum message quotes the value it received, but only on enum fields (`priority`, `provider`), which never hold a secret.
- **Other files.** A captured auth session and the saved replay actions are JSON that blastproof writes itself, not files a user edits.
- **Showing the line some other way**, such as with its values replaced. Telling a key from a value in a line that failed to parse is the parser's job, and it just failed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `preflight`: the configuration's invalid YAML error.
- `yaml-test-format`: a test file's invalid YAML error.

## Impact

- `src/yaml.ts` (new, small): `parseYamlOrExplain(raw, file)`, parsing with `parseDocument`, a reason per error code, the error's offset turned into a line and a column, and warnings returned for the caller to print.
- `src/config.ts`, `src/runner/testfile.ts`: use it.
- `tests/`: a value on the failing line appears in neither message, and the line and column are right, for both files.
- `CHANGELOG.md`.
- No new dependency.
