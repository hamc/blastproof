## 1. Configuration

- [x] 1.1 `environments:` in the schema; the selected one laid over the file before the overrides (D1, D2)
- [x] 1.2 Unknown name refused; unknown keys inside an environment warned about
- [x] 1.3 Tests in `tests/config.test.ts`

## 2. Commands and session

- [x] 2.1 `--environment` on `run`, `plan` and `test`; the name in the first line and the dry run
- [x] 2.2 A cached session records its environment (D3), with tests
- [x] 2.3 The Action's `environment` input (D4), covered by the manifest test

## 3. Documentation

- [x] 3.1 `docs/configuration.md`, `docs/running.md`, the `init` template, the skill's CLI reference
- [x] 3.2 CHANGELOG
- [x] 3.3 Archive in the same pull request, as its own commit
