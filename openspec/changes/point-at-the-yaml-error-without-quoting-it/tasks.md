# Tasks: point-at-the-yaml-error-without-quoting-it

## 1. Implementation

- [x] 1.1 `src/yaml.ts`: `parseYamlOrExplain(raw, file)` with `parseDocument`, a reason per error code, line and column from `pos[0]`, the unresolved alias located, warnings returned (design D1–D4)
- [x] 1.2 `src/config.ts` and `src/runner/testfile.ts` use it, each keeping its error type and printing the warnings

## 2. Tests

- [x] 2.1 For each error shape (nested mapping, bad indent, unclosed quote, unclosed flow sequence, block scalar header, tag handle, `%YAML` directive, escape, CRLF), with the value on the failing line: the line and column match the library's, and the value is not in the message; an unresolved alias; a warning; a BOM and an error at the end of the input; a stray `---` or `...`; an alias bomb
- [x] 2.2 A run with a broken test file: the value is in no console output and in neither the JUnit nor the HTML report
- [x] 2.3 The existing `Invalid YAML` tests still pass

## 3. Finish

- [x] 3.1 `CHANGELOG.md`
- [x] 3.2 `npm run build`, `npm run typecheck`, `npm test` pass
- [ ] 3.3 Archive in the same pull request, as its own commit
