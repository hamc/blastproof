# Design: mask-a-secret-the-snapshot-escaped

## D1: Four forms, measured

Chromium's snapshot was printed for values holding each special character, in a name, in text and in a field's value:

| Where | `pa"s\s'x` is printed |
|---|---|
| text that YAML leaves bare | `pa"s\s'x` |
| a name, or text that YAML quotes | `pa\"s\\s'x` |
| a name on a line that YAML quotes whole, as one holding `: ` | `pa\"s\\s''x` |
| the same, for a name that starts and ends with `/` | `pa"s\s''x` |

The issue named the second. The third was found here, and it reaches secrets with only an apostrophe. The fourth came from the review: Playwright does not escape a name that looks like a regular expression.

`SecretsMask.add` registers all four, of the value and of its percent-encoded form. Every channel reads through that mask, so all of them gain it at once. Longer forms are replaced first, as before, so the plain form cannot leave half of an escaped one behind.

These forms are our own snapshot's and are known exactly. That is what sets them apart from the transforms an application may apply, which the mask still does not enumerate. Finding one is no near-miss: the application did not reformat anything.

## D2: Alternatives rejected

- **Masking before the snapshot is printed:** Playwright prints it in the page, and the mask is ours.
- **Parsing each line, masking, and printing it again:** a parser that disagreed with Playwright on one line would leak there, in silence.

## D3: What is not covered

A control character in a secret is printed as `\u0001` in a name and `\x01` in text, and a line break in a placeholder or an address as `\n`. No password field takes either, and they are left to the limit the documentation already states.

An address the browser itself encoded is another matter: `new URL()` does not encode what `encodeURIComponent` does. That was so before, and is issue #248.
