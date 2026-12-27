## ADDED Requirements

### Requirement: A cached session belongs to its environment
A session cached by `auth.cache` SHALL record the named environment it was captured in, or that there was none, and SHALL be reused only by a run in the same one. Any other run SHALL sign in again and replace it.

#### Scenario: Switching environments
- **WHEN** a session was cached in `staging` and the next run names no environment
- **THEN** the login is performed, and staging's session is not used
