## MODIFIED Requirements

### Requirement: The mask compares by normalization, not by byte equality
The run-wide mask SHALL redact any occurrence of a registered value that matches it **case-insensitively, with runs of whitespace matched as runs of whitespace** — the same normalization this specification already applies when deciding whether a typed value came from the application. The literal and percent-encoded forms SHALL keep being redacted, so nothing masked today stops being masked. Any character of the value MAY be percent-encoded as UTF-8 where others are not, a space MAY be `+`, and a backslash MAY be `/`, since an address is written in all of these ways; none of them SHALL count as a near-miss. The forms the accessibility snapshot itself prints a value in, with `"` and `\` escaped and `'` doubled, SHALL be redacted too, and SHALL NOT count as a near-miss.

No further normalization SHALL be applied, and no catalogue of application-side transforms SHALL be maintained. A value the application re-encodes, hashes or truncates produces a string this comparison cannot recognise, and that limit is stated rather than papered over.

The comparison SHALL be a property of the mask itself, so every channel it already covers — the snapshot, the action record, the last result, the step text, the failure reason, the reports — gains it at once, rather than being widened at one call site.

#### Scenario: A value the page uppercased is still redacted
- **WHEN** a test fills a field from `{{env.PROBE_SECRET}}` whose value is `hunter2`, and the application echoes `Unknown promo code "HUNTER2".`
- **THEN** the snapshot crossing into the prompt reads `Unknown promo code "[redacted PROBE_SECRET]".`

#### Scenario: Spacing differences do not defeat it
- **WHEN** a registered value contains a space and the page renders it with different whitespace between the same words
- **THEN** the occurrence is redacted

#### Scenario: Every previously masked form stays masked
- **WHEN** a value appears byte-identically, or percent-encoded in a resolved URL
- **THEN** it is redacted exactly as before

#### Scenario: An unrecognisable transform is not claimed
- **WHEN** the application renders a registered value base64-encoded or hashed
- **THEN** the mask does not redact it, and the documentation says this is the boundary

#### Scenario: The snapshot's own escaping
- **WHEN** a button is named by a registered value `pa"ss`, which the snapshot prints as `button "pa\"ss"`
- **THEN** it reads `button "[redacted NAME]"`, and the run does not warn that the application reformatted the value

#### Scenario: An address is no near-miss
- **WHEN** a form sends a registered value `a b` and the address reads `/f?q=a+b`
- **THEN** it reads `/f?q=[redacted NAME]`, and the run does not warn that the application reformatted the value

#### Scenario: A page made to slow the mask
- **WHEN** a page repeats the characters of a registered value, or their encodings, thousands of times without holding the value
- **THEN** the time to mask it does not multiply with each repetition

#### Scenario: Two values that both match
- **WHEN** one variable holds `corp/ana`, another holds `corp\ana`, and the page shows `corp/ana`
- **THEN** it is redacted under the name of the first, whichever was registered first

#### Scenario: Two values that overlap
- **WHEN** one registered value is found inside, or across the edge of, another found in the same text
- **THEN** the label names the longer find, and everything either find covers is redacted
