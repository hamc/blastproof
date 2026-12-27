import picomatch from 'picomatch';
import { repositoryImports, type ImportGraph } from './imports.js';

export interface ImpactResult {
  /** Sorted, de-duplicated routes affected by the changed files. */
  affectedRoutes: string[];
  /**
   * Sorted changed files matching neither a `routes:` glob nor an `ignore:` glob —
   * files whose blast radius nobody has declared (design D1).
   */
  unmappedFiles: string[];
  /** Sorted changed files declared irrelevant via `ignore:`. */
  ignoredFiles: string[];
  /**
   * Files imported from routes no glob gives them (design
   * follow-the-imports-to-the-routes). An unclassified one is still unclassified,
   * and its routes here are affected; a mapped one keeps to its mapping (D4).
   */
  importedFrom: ImportedFile[];
}

export interface ImportedFile {
  file: string;
  /** The routes its own mapping declares, or `undefined` when no glob matches it. */
  declared?: string[];
  /** Shortest paths first, each adding a route the ones before it did not. */
  through: { path: ImportPath; routes: string[] }[];
}

/** A chain of imports: the file first, then each importer, the last one mapped by a glob. */
export type ImportPath = string[];

/** The `routes:` and `ignore:` globs, compiled. */
function classifier(routes: Record<string, string[]>, ignore: string[]) {
  const matchers = Object.entries(routes).map(([glob, urls]) => ({ isMatch: picomatch(glob, { dot: true }), urls }));
  const ignored = ignore.map((glob) => picomatch(glob, { dot: true }));
  return {
    isIgnored: (file: string): boolean => ignored.some((matches) => matches(file)),
    /** The file's routes, or `undefined` when no glob matches it. A glob may map to none. */
    routesOf: (file: string): string[] | undefined => {
      const hits = matchers.filter(({ isMatch }) => isMatch(file));
      return hits.length === 0 ? undefined : [...new Set(hits.flatMap(({ urls }) => urls))].sort();
    },
  };
}

/**
 * The mapped files a file's importers lead to, one for each route that adds to `declared`: up from it, breadth first, to the
 * first file on each path that a glob matches (design D3). It does not go past a
 * mapped file: that mapping is somebody's statement of what the file affects,
 * and past it is the application's root, which imports every page and would
 * select every test for every change.
 */
function mappedImporters(
  file: string,
  declared: string[] | undefined,
  graph: ImportGraph,
  { isIgnored, routesOf }: ReturnType<typeof classifier>,
): ImportedFile['through'] {
  const found: ImportedFile['through'] = [];
  /** The file each one was reached from: a whole path kept for each took 600 MB on a long chain. */
  const reachedFrom = new Map<string, string | undefined>([[file, undefined]]);
  const pathTo = (end: string): ImportPath => {
    const path: ImportPath = [];
    for (let at: string | undefined = end; at !== undefined; at = reachedFrom.get(at)) path.push(at);
    return path.reverse();
  };
  const known = new Set(declared);
  const queue = [file];
  for (const at of queue) {
    for (const importer of graph.importersOf(at)) {
      if (reachedFrom.has(importer)) continue;
      reachedFrom.set(importer, at);
      if (isIgnored(importer)) continue;
      const theirs = routesOf(importer);
      if (theirs === undefined) {
        queue.push(importer);
        continue;
      }
      // Mapped to all this file is and more: a router or a layout, which would
      // otherwise be named for every page it composes (design D4).
      if (declared !== undefined && declared.every((url) => theirs.includes(url))) continue;
      const routes = theirs.filter((url) => !known.has(url));
      if (routes.length === 0) continue;
      found.push({ path: pathTo(importer), routes });
      for (const url of routes) known.add(url);
    }
  }
  return found;
}

/**
 * Maps changed files to affected routes using the config `routes:` glob→URL-list
 * entries, and the imports when given (pure, no I/O). Paths are normalized to
 * forward slashes before matching.
 *
 * Three outcomes, not two (design D1): a file matching `ignore:` is knowingly
 * irrelevant, one matching a `routes:` glob contributes its routes, and one
 * matching neither is unclassified. Only the last is reported as unmapped — which
 * is what makes that report, and the gate built on it, worth acting on.
 *
 * The imports add routes and never classify (design
 * follow-the-imports-to-the-routes, D2). They are read by pattern, so one can be
 * missed, and a missed importer must cost a suggestion and not a gate.
 */
export function mapImpact(
  changedFiles: string[],
  routes: Record<string, string[]>,
  ignore: string[] = [],
  graph?: ImportGraph,
): ImpactResult {
  const globs = classifier(routes, ignore);
  const affected = new Set<string>();
  const unmapped: string[] = [];
  const ignored: string[] = [];
  const importedFrom: ImportedFile[] = [];

  for (const changed of changedFiles) {
    const file = changed.replace(/\\/g, '/');

    // Ignore wins: a file declared irrelevant contributes nothing, even if some
    // glob would also match it. Otherwise "irrelevant" would not mean irrelevant.
    if (globs.isIgnored(file)) {
      ignored.push(file);
      continue;
    }

    const declared = globs.routesOf(file);
    if (declared === undefined) unmapped.push(file);
    for (const url of declared ?? []) affected.add(url);

    const through = graph ? mappedImporters(file, declared, graph, globs) : [];
    if (through.length === 0) continue;
    importedFrom.push({ file, ...(declared !== undefined ? { declared } : {}), through });
    if (declared === undefined) for (const { routes: added } of through) for (const url of added) affected.add(url);
  }

  return {
    affectedRoutes: [...affected].sort(),
    unmappedFiles: unmapped.sort(),
    ignoredFiles: ignored.sort(),
    importedFrom: importedFrom.sort((a, b) => (a.file < b.file ? -1 : 1)),
  };
}

/**
 * The repository's imports, or `undefined` when nothing could use them. A
 * repository that cannot be read costs the routes they would have added, and
 * says so (design D6).
 */
export async function importsFor(
  files: string[],
  config: { routes?: Record<string, string[]>; ignore?: string[] },
  cwd: string,
): Promise<ImportGraph | undefined> {
  const routes = config.routes ?? {};
  if (Object.keys(routes).length === 0) return undefined;
  const { isIgnored } = classifier(routes, config.ignore ?? []);
  if (files.every((file) => isIgnored(file))) return undefined;
  try {
    return await repositoryImports(cwd);
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).split(/\r?\n/).find((line) => line.trim() !== '');
    console.warn(`warning: the repository's imports could not be read (${why ?? 'unknown reason'}), so no route was added through them.`);
    return undefined;
  }
}

/** `imported by src/cart/total.ts, imported by src/cart/page.tsx`, the middle of a long one left out. */
export function describeImporters([, ...importers]: ImportPath): string {
  const named = importers.map((importer) => `imported by ${importer}`);
  if (named.length > 3) named.splice(1, named.length - 2, `… ${named.length - 2} more`);
  return named.join(', ');
}
