# Tasks: fail-on-unmapped-sees-the-working-tree

## 1. The working tree's unclassified files

- [x] 1.1 `getUncommittedFiles` returns the paths or the failure to read them; the warning treats a failure as nothing to report (design D3)
- [x] 1.2 `src/report/uncommitted.ts` exposes the unclassified files it already finds (not in the diff, matched by neither `ignore:` nor `routes:`), and the warning is built from the same classification (design D1)

## 2. The gate

- [x] 2.1 `reportUnclassified` counts those files on both call sites (dry run and full run), names them as uncommitted, and adds the stash / `.gitignore` remedy (design D1)
- [x] 2.2 With the flag on, a working tree that cannot be read blocks the run with its own message (design D3)
- [x] 2.3 Tests in `tests/run.test.ts`: the exit-0 pin turns into a blocked run; an ignored file and a mapped file do not block; a clean tree leaves exit code and output unchanged (design D5); an unreadable tree blocks only with the flag; without the flag, exit code unchanged
- [x] 2.4 A test through `blastproof test --fail-on-unmapped`, which passes the flag to `run`

## 3. Documentation and wrap-up

- [x] 3.1 `docs/running.md`: the three buckets paragraph says the gate reads uncommitted files too
- [x] 3.2 `skills/blastproof/SKILL.md` step 8 and `references/cli.md`: the check includes uncommitted files, including the ones `init` just wrote, and how to resolve them (design D2)
- [x] 3.3 `CHANGELOG.md`: the behaviour change for a local run on a dirty tree
- [x] 3.4 `npm run build`, `npm run typecheck`, `npm test` pass
- [x] 3.5 Archive in the same pull request, as its own commit
