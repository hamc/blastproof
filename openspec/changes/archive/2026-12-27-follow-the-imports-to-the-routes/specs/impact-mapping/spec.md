## ADDED Requirements

### Requirement: Routes reached by import
A changed file matching no `routes:` or `ignore:` glob SHALL also affect the routes of the files that import it, directly or through other files. The search SHALL stop on each path at the first importer a glob matches, taking its routes when a `routes:` glob matches it and nothing when an `ignore:` glob does. The file SHALL still be reported as unclassified. The impact report SHALL show, for each route found this way, a path of importers that leads to it.

#### Scenario: A shared module selects the pages that import it
- **WHEN** `src/lib/money.ts` matches no glob, `src/cart/total.ts` imports it, and `src/cart/**` maps to `/cart`
- **THEN** `/cart` is affected, the file is reported as unclassified, and the report shows it is imported by `src/cart/total.ts`

#### Scenario: The application's root does not select everything
- **WHEN** `src/cart/Cart.tsx` maps to `/cart` and is imported by `src/App.tsx`, which maps to every route
- **THEN** a change to `src/cart/Cart.tsx` affects `/cart` alone

### Requirement: A mapping its importers contradict is reported
When a changed file matches a `routes:` glob and is imported from a route its own mapping leaves out, the impact report SHALL name the file, the importer and the route. This SHALL NOT change what is selected or any exit code. An importer whose routes include all of the file's own SHALL NOT be named.

#### Scenario: A shared module mapped to one page of two
- **WHEN** `src/lib/dates.ts` maps to `/cart` and is imported by a file mapped to `/orders`
- **THEN** the report names `/orders` for it, and only `/cart` is affected

#### Scenario: A page imported by its router
- **WHEN** a page mapped to `/cart` is imported by a router mapped to `/cart` and `/orders`
- **THEN** nothing is reported

### Requirement: Imports that cannot be read
When the repository's imports cannot be read, the system SHALL say so, SHALL map by globs alone, and SHALL NOT fail the run for that reason. Reading them SHALL stop at a time limit, checked before each import is resolved, and SHALL then count as having failed.

#### Scenario: The listing of files fails
- **WHEN** git cannot list the repository's files
- **THEN** a warning says the imports could not be read, and the globs alone decide what is affected

#### Scenario: A repository written to be slow
- **WHEN** reading the imports passes the time limit
- **THEN** a warning says so, and the globs alone decide what is affected

## MODIFIED Requirements

### Requirement: Unmapped file reporting
Changed files matching no `routes:` glob SHALL be reported as "unclassified"; unclassified files SHALL NOT fail the run on their own account, and SHALL contribute only the routes the files that import them are mapped to.

#### Scenario: Unclassified files listed
- **WHEN** the diff contains `docs/guide.md` and no glob matches it
- **THEN** the output lists `docs/guide.md` as unclassified and the run continues normally

### Requirement: Deterministic mapping
Impact mapping SHALL use the configured globs and the imports found in the repository's source. No LLM call SHALL be made to infer impact.

#### Scenario: Empty mapping configuration
- **WHEN** config has no `routes:` entries
- **THEN** every changed file is reported as unclassified and no routes are affected
