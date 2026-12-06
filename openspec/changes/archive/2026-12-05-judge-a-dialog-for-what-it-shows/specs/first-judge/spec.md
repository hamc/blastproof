## MODIFIED Requirements

### Requirement: Everything else goes to the LLM judge
The LLM judge SHALL decide the judgment, exactly as it does without a first judge, when:

- the first judge's probability is below the threshold;
- the input is larger than the first judge's context can take, in which case the first judge SHALL NOT be called;
- the first judge's answer cannot be read as a probability;
- the snapshot is a native dialog, in which case the first judge SHALL NOT be called.

A failure SHALL always carry the LLM judge's reason, the label check's, or the native dialog rule's, never a decision model's verdict alone.

#### Scenario: Below the threshold
- **WHEN** the first judge answers 0.4 with a threshold of 0.7
- **THEN** the LLM judge decides the judgment and its reason is the step's result

#### Scenario: A page too large
- **WHEN** the input exceeds what the first judge can take
- **THEN** no decision request is made for that judgment and the LLM judge decides it

#### Scenario: A native dialog
- **WHEN** the snapshot to be judged is a native dialog
- **THEN** no decision request is made for that judgment and the LLM judge decides it
