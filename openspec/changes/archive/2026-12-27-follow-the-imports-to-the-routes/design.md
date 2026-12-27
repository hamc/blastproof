# Design

## D1. Files, not symbols

The graph says which file imports which, and nothing about which export changed. A change to one function of a module reaches every page that imports the module. That selects too much rather than too little, which is the safe direction for a gate, and it keeps the answer deterministic and explainable in one line.

## D2. The imports add routes, and never classify

A file no glob matches selects the tests its importers lead to and stays unclassified, so `--fail-on-unmapped` still blocks on it.

The first version of this change let the gate pass once every importer found was classified. Its review turned up eight ways for that to be wrong, each a green on a change that reaches a page nobody mapped: two unmapped files that import each other, a comment inside the braces of an import, `...require()`, an alias from a configuration git does not see, an importer left out of a sparse checkout, and more. Each could be fixed, and the next could not be known. An importer that is missed has to cost a suggestion, not a gate, so the imports are allowed to add and not to vouch.

What this gives up: a shared module still needs a line in `routes:` for a suite that uses the gate. The message now has the routes to put in it.

## D3. Read by pattern, with no new dependency

Imports are found with regular expressions, not with a parser. A parser for every dialect (TypeScript, JSX, Vue, Svelte, Astro) is several dependencies in a tool whose own pitch is that it gates other people's merges.

It covers `import`, `export … from`, `import()` and `require()` with a literal, `new URL('…', import.meta.url)`, `src` on a component's `<script>` and `<style>`, and `@import`/`@use`/`@forward` in stylesheets. An `import type` is left out, since nothing of it reaches the page. The source is read twice, as it is and without its comments, because a comment can sit inside an import and a string can look like a comment.

A pull request writes the source this reads, so every pattern is linear. The first version took minutes on 170 bytes of comments, and a test now holds each pattern to 100,000 repetitions of what would hurt it. Resolving is not linear for every repository somebody could write, so it has a limit of 20 s, past which the run goes on as D6 says. The limit is checked between imports, so a repository built for it can still overrun it, or run out of memory. That costs the job its time and never a false green.

Specifiers resolve as the project's own tools resolve them: extensions and `index`, `./x.js` for `x.ts`, `paths` and `baseUrl` merged down the `extends` of the nearest `tsconfig.json` or `jsconfig.json` and its `references`, a package of the same repository by its name and `exports`, and `#name` through `package.json`'s `imports`. Where conditions choose one file per platform, all of them count. `@/`, `~/` and `$lib/` that nothing declares are looked for where frameworks put them, because a generated tsconfig is not in git.

Measured against TypeScript's own parser and resolver on three public repositories:

| Repository | Files | Imports TypeScript resolves inside it | Found | Time |
| --- | --- | --- | --- | --- |
| taxonomy | 188 | 258 | 258 | 28 ms |
| excalidraw | 1482 | 1961 | 1961 | 250 ms |
| actual | 4979 | 5721 | 5721 | 469 ms |

The first measurement on `actual` found 1918 of 5721, because `package.json` `imports` were not read. That is why they are. The graph also holds edges the comparison does not have, 644 in excalidraw and 3590 in actual. All of excalidraw's and 3428 of actual's cross from one package of the workspace to another, by the package's name, which TypeScript could not resolve because the clones had no `node_modules`. The other 162 are within a package: in the sample of 20 read, the other files of a platform condition, and one worker started through `new URL`.

## D4. Stop at the first mapped file on each path

From the changed file, the importers are walked until a file some glob matches. Its routes count and the walk does not go past it. Past it is the application's root, which imports every page: going on would select every test for every change. An ignored importer contributes nothing and also ends its path. The report names one path for each route found, the shortest, however many files import the module.

A mapped file keeps its declared routes. Adding those of its importers would leave no way to say "this file is imported there and cannot affect it". The report names the difference instead. It is a line of the impact report and not a warning, because the same line appears for a page whose router is mapped to `/` alone. An importer whose routes include all of the file's own is not named: it composes pages, and would be named for every one of them. So a module mapped to `/cart` and imported by a page mapped to `/cart` and `/checkout` is not named either.

## D5. Tests and stories are not importers

A test mapped along with its page would select that page for whatever else the test imports.

## D6. A repository that cannot be read costs the added routes, not the run

The run says so and goes on with the globs alone.

The files read are the ones git tracks or would track, as they are on disk, up to 1 MB each. Links are not followed. A name with a control character or a text-direction mark in it is left out, and a changed file with one is printed with it replaced, since a terminal would act on it. A file missing from the disk (deleted, or outside a sparse checkout) imports nothing.

## Known limits

- An alias declared only in a bundler's configuration, other than the three above, is not seen, nor is an import whose path is computed, nor files a framework joins by convention.
- A deleted file has no importers left.
- Languages other than JavaScript and TypeScript, their component formats and stylesheets are not read.
