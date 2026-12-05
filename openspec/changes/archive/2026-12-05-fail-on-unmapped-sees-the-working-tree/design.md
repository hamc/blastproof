## Context

`run --impacted` computes the diff `<base>...HEAD` (`getChangedFiles`) and then reads the working tree (`getUncommittedFiles`, `git status`). `uncommittedWarning` (`src/report/uncommitted.ts`) keeps the files that are not in the diff and not matched by `ignore:`, and names them, with their routes or as "matched by no routes: or ignore: glob".

`reportUnclassified` (`src/commands/run.ts`) is the gate. It reads only `impact.unmappedFiles`, the diff's files that match no glob. It is called on two paths, the dry run and the end of a full run.

`name-what-the-diff-did-not-see` (#101) rejected teaching the gate about the working tree with one sentence: "a gate that fires on every dirty tree would be turned off within a day". This design has to answer that sentence. `tests/run.test.ts` pins the deferral ("leaves --fail-on-unmapped exiting 0").

## Decisions

### D1: The gate counts exactly the files the warning calls unclassified

These are uncommitted files that are not in the diff, not matched by `ignore:`, and not matched by `routes:`. A file `routes:` maps does not count: someone has said what it affects, and that is the whole question the gate asks. That answers #101's objection. The gate does not fire on a dirty tree. It fires on a file nobody has classified, which already blocks the run once that file is committed, with one exception: a rename's old path (Risks).

The list comes from the classification the warning already makes, through `mapImpact`, so the warning and the gate cannot disagree about a file. A second filter written for the gate was rejected for that reason.

### D2: Untracked files count, and so do blastproof's own

#104 asks whether untracked files are noise. They count, for three reasons:

- Git leaves out what `.gitignore` matches, so a log or a build output is not in the list.
- The case in #104 itself, `QA-TRASH.txt`, is an untracked file. Counting only tracked files would close the gate everywhere except the case that opened the issue.
- A new source file is untracked until its first `git add`. That is the file most likely to have no glob.

blastproof's own files get no exemption. After `init`, `.blastproof/config.yaml` and the test files are uncommitted and match no glob unless the user has ignored them. The skill's step 8 will now go red on them. That is the same verdict the first pull request gets in CI, where those files are in the diff and already block. Finding it on the machine, before the push, is the point of the check. An exemption written only for the working tree would make the two gates disagree about the same file. The skill text says this so an agent does not read the red as a fault (task 3.2).

### D3: When the gate is on and the working tree cannot be read, the run is blocked

`getUncommittedFiles` resolves to `[]` when `git status` fails (#101's D7). The reason was that a warning must never end a run. A gate is different: the user asked for "nothing unclassified", and a list we could not read cannot back that claim. With the flag, the run is blocked with `error: --fail-on-unmapped could not read the working tree: <reason>`. Without the flag the warning stays silent, as #101 decided.

`getUncommittedFiles` therefore returns either the paths or the failure, and the warning ignores the failure. `getChangedFiles` has already succeeded by then, so the repository exists. The case is rare, but a gate that turns a failure into a pass is a false green.

### D4: No new flag

#104 asks whether a flag is the right shape. `--fail-on-unmapped` already is the opt-in: whoever types it has asked for unclassified files to block. A second flag (`--fail-on-unmapped-uncommitted`, or a mode on the first) would be needed only by someone who wants the gate and also wants a file nobody classified to pass. That is the silence the flag exists to end. Rejected.

### D5: Inert in CI, by construction and by test

`actions/checkout` produces a clean tree, so the list is empty and the gate decides as before, unless an earlier step of the job writes into it (Risks). A test pins that a clean tree leaves the exit code and the output unchanged. CI does not exercise this change, so the test is the only proof that it stays inert there.

## Rejected alternatives

- **Count every uncommitted file that is not ignored, mapped or not.** This is the gate that "fires on every dirty tree". A mapped file has been classified, and the warning already names its routes.
- **Count tracked files only.** Leaves `QA-TRASH.txt` and every new file through (D2).
- **Exempt `.blastproof/**`.** The committed gate does not exempt it, and two gates disagreeing about one file is worse than a red the user resolves with one line (D2).
- **Select from the working tree too.** This is #104's first piece, a separate decision with a real cost (#101's rejected alternatives).

## Risks

- **The old path of a rename blocks locally and not in CI.** `getUncommittedFiles` reports both paths of a rename, as #101 decided for the warning: a page that moved changes the route it left. Once committed, `git diff --name-only` shows a rename by its new path only, so an unclassified old path that blocks the local check does not block CI. This is a red, never a green, and its remedy is the same as for a deleted file, which the committed diff does show: map or ignore the old path. Leaving rename sources out of the gate would need `getUncommittedFiles` to tell them apart, a wider change for a rare case.
- **A CI step that writes into the tree.** A clean checkout adds nothing (D5). A step before blastproof that writes a file git does not ignore (an install that rewrites a lockfile, a build, codegen) now counts. The docs and the CHANGELOG say so.

- **A local run that passed now fails.** Anyone who runs `--fail-on-unmapped` on a dirty tree with an unclassified file sees exit 1 where they saw 0. That is the intended change, and the CHANGELOG says so. The error names each file and three ways to resolve it.
- **A scratch file in a source directory.** A file under `src/` that is neither committed nor ignored now blocks the local check. The remedy is to stash it or add it to `.gitignore`, and the error says so. The skill's mapping guidance (`ignore:` needs a written reason for a source path) does not change: the remedy for an uncommitted file is git, not `ignore:`.
