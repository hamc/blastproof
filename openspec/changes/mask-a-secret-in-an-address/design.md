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

A variable whose value is what the page shows is now named over one that only prints like it.

## D2: No backtracking

The page is written by whoever wrote the application, or by somebody posting to it, and the pattern runs over it. Each alternative for a character has a fixed length, and for the same character two can match at one place only for `%`, where the next characters of the value tell them apart. The case of a hex digit is a class within one alternative: as two alternatives, `%5C` and `%5c` both matched the same text in a comparison without regard to case, and a page of `%5C` held the mask for two minutes. A run of spaces is one run of spaces, or as many `+` and `%20` as there were spaces, never any number of them. The tests run pages built from the pieces against values built from them.

## D3: What is still not covered

- A page in another charset than UTF-8 encodes `é` in a query as that charset does.
- A path drops `/./` and `/../`, and an address drops tabs and line breaks. A value holding them is no longer there whole.
- A value encoded twice, as in an address inside an address.

These are left to the limit the documentation states.
