# Design: a-run-a-program-can-read

## D1: A file, not standard output

On standard output, everything the run prints now would have to move to standard error. Coding agents commonly read the two merged, so the document would arrive in the middle of the log. A file is also what `--junit` and `--html` write, and it is still there when the agent needs a second look.

## D2: One fixed path, never stale

`--junit` defaults to a directory named after the session, which a program has to find out from the text it is trying not to parse. `run.json` is always in the same place.

A fixed place can hold an old answer. A run that exits 2 on a bad config and leaves the last run's file would be read as that run's result. So the file is written as `unfinished` before the config is read, and again on every way out, an exception included. A killed run stays `unfinished`. Writing first also finds an unwritable path before a model call is paid for. The one case left is a flag the CLI rejects, where the path was never read. It is written in place: a rename would replace a link, a pipe or `/dev/stdout` given as the path.

The command the user ran writes it, not a phase of it. The first version had `run` write it inside `test`, and the file said `passed` with exit code 0 while the drafts went on to end the command with 1 or 2.

Its own file is left out of the uncommitted files, or `--json out.json --fail-on-unmapped` would block on itself. `git status` names files from the repository's root and the path is relative to the project, which can be below it, so it is resolved from the root first. Compared by name, a real change called `out.json` at the root would have passed the gate.

## D3: What is in it

What the terminal and the reports say, from the same results and messages, so they cannot disagree and are masked already. `outcome` is the exit code in a word, with a run stopped by a budget or the provider told apart. `errors` holds what ended the run or failed a gate other than a test.

New is what the agent did in the failed step: each action, what an assertion claimed, and its result. The terminal prints this for every step. It is kept only for the step that failed, which is where a reader has to understand what happened.

## D4: A contract

The document is built field by field, never by copying an internal object, so an internal rename does not break a reader. A field that does not apply is absent. `version` goes up when a field changes meaning or goes away, not when one is added.

## D5: What a reader should not trust

A failure's reason, the actions and the browser's reports quote the application, and this file is meant for a model. blastproof cannot make that text safe, so the skill says it is data and not instructions, as our own prompts do.

A screenshot cannot be masked. The HTML report withholds it when the run held a secret (#110). The document gives the path, as the terminal does, with `screenshotMayShowSecrets`, and the skill says not to open it.
