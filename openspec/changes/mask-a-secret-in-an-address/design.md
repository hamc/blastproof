# Design: mask-a-secret-in-an-address

## D1: Each character, not the whole value

Chromium was asked to put the same values in a query, a path, a fragment, a link and a form, and through `encodeURIComponent` and `URLSearchParams`. `it's "x` came out four ways:

| Written by | |
|---|---|
| a path or a fragment | `it's%20%22x` |
| a query | `it%27s%20%22x` |
| a form, `URLSearchParams` | `it%27s+%22x` |
| `encodeURIComponent` | `it's%20%22x` |

A list of whole forms is always one short. So each character that is not an ASCII letter or digit matches itself or its UTF-8 percent encoding, a space also `+`, and a backslash also `/`, which is what a path turns it into.

The snapshot escapes an address as it escapes any text, after the browser encoded it. Applying the encodings to a value already escaped missed `\\%22`, which a fuzz in the browser found. So the two are decided together for each character: as this way of printing prints it, or encoded.

## D2: No backtracking

The page is written by whoever wrote the application, or by somebody posting to it, and the pattern runs over it. Each alternative for a character but a space has a fixed length, and for the same character two can match at one place only for `%`, where the next characters of the value tell them apart. The case of a hex digit is a class within one alternative: as two alternatives, `%5C` and `%5c` both matched the same text in a comparison without regard to case, and a page of `%5C` held the mask for two minutes. A run of spaces is one run of spaces, or as many `+` and `%20` as there were spaces, never any number of them. The tests run pages built from the pieces against values built from them.

A value that starts with a space is still looked for from every space of a long run, as before this change. That grows with the square of the run, which a snapshot collapses, and not exponentially.

## D3: What is still not covered

- A page in another charset than UTF-8 encodes `é` in a query as that charset does.
- A path drops `/./` and `/../`, and an address drops tabs and line breaks. A value holding them is no longer there whole.
- A form sends a line break as `%0D%0A`, and a letter outside ASCII that the application uppercased is encoded as another letter.
- A value that can overlap itself, glued to another: with `1111` and `x1`, the last `1` of `x11111` is left.
- A value encoded twice, as in an address inside an address.

These are left to the limit the documentation states.

## D4: What was found decides, not the order of looking

The mask replaced one value after another, longest first, so that `demo` did not mask inside `demo123`. With a pattern that finds text of several lengths, the length of the value no longer says which find is longer. The first version labelled `corp/ana` as the variable holding `corp\ana` when another held exactly that, which is the confusion the labels exist to end (#87), and it left `p%` of `p@12` beside a PIN of `4012` found inside `p%4012`.

So every value is looked for in the text as it came. Of two finds that overlap, the longer names the label, then the one equal to its value, then the one only printed or encoded, then the one in another case or spacing. Everything either covers is redacted, where a second value used to leave its other half. Within one call a label is never searched, because nothing is searched twice. Text that is masked again in a later call still has its labels searched, as before.

Another sort was considered: by the length of the value with every character encoded. It fixed these cases and not a value that itself holds `%20`.
