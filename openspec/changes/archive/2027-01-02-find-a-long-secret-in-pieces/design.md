# Design: find-a-long-secret-in-pieces

## D1: Pieces, not a limit

Measured in Node, a pattern stops compiling at:

| the value | length | error |
| --- | --- | --- |
| letters and digits | 32.8 KB | `Regular expression too large` |
| spaces between letters | 7.8 KB | `Stack overflow` |
| JSON | 7.1 KB | `Stack overflow` |
| quotes | 6.1 KB | `Stack overflow` |

Refusing a value above a limit was considered. A JSON credential of 7 KB is a real value, and `Stack overflow` depends on how deep the caller already is, so no limit is certain.

So a value is cut every 500 characters. The first piece is searched for, and each other one must match where the last ended. When they do not all match, the search goes on from the next character, since a start can lie inside what the first piece matched.

## D2: Where a cut may be

A single pattern goes back and tries another way when what follows does not match. Pieces do not, so each must have one end only. The alternatives for a character never match the same text, save for `%`, which is itself or `%25`. Two ends are possible only when all that follows it in the piece is `25` repeated, since those same characters must match two places further on. No cut is made there, nor inside a run of whitespace, which is compared as one.

## D3: What is left

Some values hold thousands of characters in a row with no place for a cut: `%` followed only by `25` repeated, `%` alone repeated, or one run of whitespace. None is a likely secret, and none was masked before. The mask then raises an error naming the variable. The engine's own message is dropped, not wrapped: it is the value.

## Verification

With a cut every 2 characters in place of 500, the result and the near-misses were the same as the released mask's on 179,000 random texts of up to two overlapping values, in eight encodings.
