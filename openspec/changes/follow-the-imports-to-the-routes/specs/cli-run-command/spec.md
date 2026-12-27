## MODIFIED Requirements

### Requirement: Fail on unclassified files
The `run` command SHALL support `--fail-on-unmapped`, failing the run with exit code 1 when the diff contains a file matching neither a `routes:` glob nor an `ignore:` glob. The failure message SHALL name the unclassified files and state both resolutions: mapping them in `routes:` or declaring them irrelevant in `ignore:`. A file that mapped files import SHALL count as well, and the message SHALL name the routes it is imported from.

A file changed in the working tree but absent from the diff (staged, unstaged or untracked, with `.gitignore` applied) SHALL count toward the same failure when it matches neither a `routes:` glob nor an `ignore:` glob. The message SHALL name such a file as uncommitted. It SHALL also state that an uncommitted file that is not part of the change can be stashed or added to `.gitignore`. An uncommitted file matching a `routes:` glob or an `ignore:` glob SHALL NOT count.

When the flag is set and the working tree cannot be read, the run SHALL fail with exit code 1, stating that the working tree could not be read.

#### Scenario: Unclassified file blocks the run
- **WHEN** the user runs `blastproof run --impacted --fail-on-unmapped` and the diff changes `src/lib/money.ts`, which matches no glob
- **THEN** the process exits with code 1 and the output names that file and both ways to resolve it

#### Scenario: An unclassified uncommitted file blocks the run
- **WHEN** the user runs `blastproof run --impacted --fail-on-unmapped --dry-run`, the diff contains no unclassified file, and the untracked file `QA-TRASH.txt` matches no glob
- **THEN** the process exits with code 1, names `QA-TRASH.txt` as uncommitted, and states that it can be mapped, ignored, stashed or added to `.gitignore`

#### Scenario: A classified uncommitted file does not block
- **WHEN** the only uncommitted files match a `routes:` glob or an `ignore:` glob
- **THEN** the run is not failed by this flag

#### Scenario: A clean working tree
- **WHEN** the working tree has no changes, which is the case every CI checkout produces
- **THEN** the exit code and the output are what the diff alone gives

#### Scenario: The working tree cannot be read
- **WHEN** `--fail-on-unmapped` is set and the working tree's status cannot be read
- **THEN** the process exits with code 1 and says the working tree could not be read

#### Scenario: Ignored files do not block
- **WHEN** the diff changes only files matching `ignore:` globs
- **THEN** the run is not failed by this flag

#### Scenario: The flag is additive
- **WHEN** a run meets its `--min-score` threshold but the diff contains an unclassified file and `--fail-on-unmapped` is set
- **THEN** the process exits with code 1

#### Scenario: Without the flag
- **WHEN** the diff or the working tree contains an unclassified file and the flag is not set
- **THEN** the file is reported and the exit code is unaffected

#### Scenario: A shared module mapped files import
- **WHEN** the diff changes `src/lib/money.ts`, which matches no glob and is imported by a file mapped to `/cart`
- **THEN** the process exits with code 1 and names the file and `/cart`
