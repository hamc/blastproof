## ADDED Requirements

### Requirement: A native dialog is bounded by origin
A native dialog SHALL be shown to the model only when the frame that opened it is within the allowed origins, by the same comparison navigation uses. A dialog opened by a frame outside them, or one whose frame cannot be determined, SHALL be dismissed without being shown, and the run SHALL say once which origin raised it, or that it could not be determined.

#### Scenario: A dialog from the application
- **WHEN** a page of the application's origin calls `confirm()`
- **THEN** the dialog is shown to the model

#### Scenario: A dialog from an embedded third party
- **WHEN** an iframe from an origin neither the application's nor declared calls `alert()`
- **THEN** the dialog is dismissed, the model never reads its message, and the run names that origin once

#### Scenario: A dialog whose frame is unknown
- **WHEN** the frame that opened a dialog cannot be determined
- **THEN** the dialog is dismissed as if it came from outside the allowed origins
