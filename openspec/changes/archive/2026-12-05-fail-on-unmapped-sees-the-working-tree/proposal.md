## Why

`--fail-on-unmapped` exists to block a changed file that nobody has classified, one that matches no `routes:` glob and no `ignore:` glob. It reads only the diff `<base>...HEAD`, so a file that is changed but not committed never reaches it:

```
$ blastproof run --impacted --fail-on-unmapped --dry-run
warning: 1 file(s) changed in the working tree are not in the diff against 'main':
  QA-TRASH.txt  (matched by no routes: or ignore: glob)
Nothing above was considered. Commit or stash them to include them.

Dry run: 0 test(s) selected
$ echo $?
0
```

#101 made the run name that file, and left the gate as it was on purpose (#104). The gate is green on exactly the file it exists to catch. The skill runs this exact command locally, before anything is committed (step 8, "close the loop"), so in the place an agent uses it the gate cannot fail.

#104 splits the question in two: whether the working tree should change which tests are **selected**, and whether the **gate** should see it. They do not cost the same. Selecting more runs tests on unfinished work, and that is a real trade-off. Classifying a file runs nothing and costs no model call.

## What Changes

- With `--fail-on-unmapped`, a file changed in the working tree but not in the diff counts toward the gate when it matches neither `routes:` nor `ignore:`. These are the files the uncommitted-work warning already names as "matched by no routes: or ignore: glob". Staged, unstaged and untracked files count alike, with `.gitignore` applied by git.
- The gate's error names those files as uncommitted, beside the diff's own unclassified files. It gives the same two remedies, plus a third for this case: an uncommitted file that is not part of the change can be stashed or added to `.gitignore`.
- When the gate is on and the working tree cannot be read, the run is blocked and says so. Before, the warning said nothing in that case.
- Without the flag nothing changes: the warning is the same, and no exit code changes.
- **Selection does not change.** The diff alone still decides which tests run.

## Non-goals

- **Selecting tests from the working tree.** That is the first piece of #104 and stays open.
- **`--base` pointing at a ref that already contains the work.** This is #104's third piece. It needs its own reproduction.
- **Exempting blastproof's own files.** A committed `.blastproof/config.yaml` is already unclassified in a diff today, and this does not change that (design D2).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli-run-command`: `--fail-on-unmapped` counts the unclassified files of the working tree that the diff left out.
- `diff-analysis`: the report of the work the diff excluded no longer says it changes no gate.

`cli-test-command` needs no delta: its flag has "the same meaning it carries on `run`".

## Impact

- `src/diff.ts`: `getUncommittedFiles` reports a working tree it cannot read, instead of resolving to `[]` (design D3).
- `src/report/uncommitted.ts`: the classification already done for the warning is exposed, so the gate reads the same list.
- `src/commands/run.ts`: `reportUnclassified` takes that list, on both of its call sites (dry run and full run).
- `tests/run.test.ts`: the test that pins exit 0 ("so the deferred half stays deferred") turns into a test that the run is blocked. New tests cover an ignored file, a mapped file, a clean tree, an unreadable tree, and the flag off.
- `docs/running.md`, `skills/blastproof/SKILL.md` and `skills/blastproof/references/cli.md`, `CHANGELOG.md`.
- No new dependency, no model call, and no change in CI, where the checkout is clean.
