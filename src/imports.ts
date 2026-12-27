import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { printable } from './diff.js';
import { runWithConcurrency } from './runner/pool.js';

/**
 * Which files import a file, read from the source of the repository (design
 * follow-the-imports-to-the-routes). Paths are relative to the repository's
 * root, with forward slashes, as `git diff` gives them.
 */
export interface ImportGraph {
  importersOf(file: string): readonly string[];
}

const SCRIPT = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'];
const COMPONENT = ['vue', 'svelte', 'astro'];
const STYLE = ['css', 'scss', 'sass', 'less'];
const READ = new Set([...SCRIPT, ...COMPONENT, ...STYLE]);

const extensionOf = (file: string): string => path.posix.extname(file).slice(1).toLowerCase();

/**
 * Files that import application code and never ship with it, and built or
 * declaration files. A test mapped along with its page would select that page
 * for whatever else the test happens to import.
 */
const NOT_SHIPPED = /(^|\/)(__tests__|__mocks__)\/|\.(test|spec|stories)\.[^./]+$|\.min\.(js|css)$|\.d\.[cm]?ts$/i;

/** Larger files are bundles or data, and no one writes imports in them. */
const MAX_SOURCE_BYTES = 1_000_000;

// Every pattern runs on source a pull request can write, so each is linear: no
// two quantifiers in a row can match the same text (design D2).
//
// The clause may not run over the start of another statement, or it would lend
// that statement's module to this one, and its `type` with it.
const FROM =
  /(?<![\w$.])(?:import|export)(?![\w$])((?:(?!(?<![\w$])(?:import|export)(?![\w$]))[\p{L}\p{N}_$\s{},*'"-])*?)(?<![\w$])from\s*(['"])([^'"\n]+)\2/gu;
const BARE = /(?<![\w$.])import\s*(['"])([^'"\n]+)\1/g;
// `a.require(…)` is not one, `...require(…)` is.
const CALL = /(?<![\w$]|(?<!\.\.)\.)(?:import|require)\s*\(\s*(['"`])([^'"`\n$]+)\1/g;
const WORKER = /(?<![\w$])new\s+URL\s*\(\s*(['"`])([^'"`\n$]+)\1\s*,\s*import\.meta\.url/g;
const TAG_SOURCE = /<(?:script|style)\s[^<>]*?(?<=\s)src=(['"])([^'"<>]+)\1/g;
const STYLE_STATEMENT = /@(?:import|use|forward)(?![\w-])([^;{}\n]*)/g;
const STYLE_PATH = /(['"])([^'"]+)\1|url\(([^'"()]+)\)/g;

/** The source without its block comments, and without what follows a `//` that is not a URL's. */
function withoutComments(source: string): string {
  let kept = '';
  let at = 0;
  for (let open = source.indexOf('/*'); open !== -1; open = source.indexOf('/*', at)) {
    const close = source.indexOf('*/', open + 2);
    if (close === -1) break;
    kept += `${source.slice(at, open)} `;
    at = close + 2;
  }
  return (kept + source.slice(at)).replace(/(?<!:)\/\/.*/g, '');
}

/**
 * The module specifiers a file names, read by pattern rather than by a parser
 * (design D2). Read twice: comments sit inside imports, and what looks like a
 * comment may be inside a string (`'src/**'`), so neither reading alone finds
 * every import. One that is not real adds a route and hides none. An import of
 * types alone is left out, since nothing of it is in the page.
 */
export function specifiersOf(file: string, source: string): string[] {
  const found = new Set<string>();
  const extension = extensionOf(file);
  const isStyle = STYLE.includes(extension);
  const isComponent = COMPONENT.includes(extension);
  for (const code of [source.replace(/^[ \t]*(?:\/\/|\*(?!\/)).*/gm, ''), withoutComments(source)]) {
    if (!isStyle) {
      for (const [, clause, , specifier] of code.matchAll(FROM)) {
        // `import type from './type'` imports a value named `type`.
        if (!/^\s*type\s+[^,\s]/.test(clause!)) found.add(specifier!);
      }
      for (const pattern of [BARE, CALL, WORKER]) {
        for (const match of code.matchAll(pattern)) found.add(match[2]!);
      }
    }
    if (isComponent) for (const match of code.matchAll(TAG_SOURCE)) found.add(match[2]!);
    if (isStyle || isComponent) {
      for (const [, statement] of code.matchAll(STYLE_STATEMENT)) {
        for (const match of statement!.matchAll(STYLE_PATH)) {
          const specifier = (match[2] ?? match[3])!.trim();
          found.add(specifier);
          // A stylesheet's path is relative to it, with or without the dot.
          if (!/^(\.|\/|@|~|[a-z]+:)/i.test(specifier)) found.add(`./${specifier}`);
        }
      }
    }
  }
  return [...found];
}

/** Parses JSON with comments and trailing commas, as `tsconfig.json` allows. */
function parseLooseJson(text: string): unknown {
  let plain = '';
  // Held until what follows it is known.
  let comma = false;
  const add = (part: string): void => {
    plain += comma ? `,${part}` : part;
    comma = false;
  };
  for (let at = text.startsWith('\uFEFF') ? 1 : 0; at < text.length; at++) {
    const char = text[at]!;
    if (char === '"') {
      const start = at++;
      while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
      add(text.slice(start, at + 1));
    } else if (char === '/' && text[at + 1] === '/') {
      while (at + 1 < text.length && text[at + 1] !== '\n') at++;
    } else if (char === '/' && text[at + 1] === '*') {
      const close = text.indexOf('*/', at + 2);
      at = close === -1 ? text.length : close + 1;
    } else if (char === ',') {
      add('');
      comma = true;
    } else if (char === '}' || char === ']') {
      comma = false;
      plain += char;
    } else if (!/\s/.test(char)) add(char);
  }
  return JSON.parse(plain);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One configuration's `paths` and `baseUrl`, each already resolved to a path from the root. */
interface Aliases {
  baseUrl?: string;
  paths: Entry[];
}

/** The same two, as given, and where. */
interface Merged {
  baseUrl?: { given: string; dir: string };
  paths?: { given: Record<string, unknown>; dir: string };
}

interface WorkspacePackage {
  dir: string;
  manifest: Record<string, unknown>;
}

/** Joins and normalises, or `undefined` for a path that leaves the repository. */
function within(dir: string, relative: string): string | undefined {
  const joined = path.posix.normalize(path.posix.join(dir, relative)).replace(/\/$/, '');
  return joined === '..' || joined.startsWith('../') || path.posix.isAbsolute(joined) ? undefined : joined;
}

/** Where a build puts what `src/` holds. */
const BUILD_DIR = /^(\.\/)?(dist|build|lib|out|esm|cjs)\//;

/** Turns specifiers into files of the repository. */
class Resolver {
  private readonly aliases = new Map<string, Aliases[]>();
  private readonly merges = new Map<string, Merged>();
  private readonly resolved = new Map<string, string[]>();

  constructor(
    private readonly files: ReadonlySet<string>,
    /** Every configuration file, parsed, by its path. */
    private readonly configs: ReadonlyMap<string, Record<string, unknown>>,
    /** Every package of this repository, by its name; a template can repeat one. */
    private readonly packages: ReadonlyMap<string, WorkspacePackage[]>,
    /** Every `package.json`, by its directory. */
    private readonly manifests: ReadonlyMap<string, Record<string, unknown>>,
  ) {}

  resolve(specifier: string, from: string): string[] {
    const key = `${path.posix.dirname(from)}\0${specifier}`;
    let found = this.resolved.get(key);
    if (!found) this.resolved.set(key, (found = this.find(specifier, from)));
    return found;
  }

  private find(specifier: string, from: string): string[] {
    const query = specifier.slice(1).search(/[?#]/);
    const bare = query === -1 ? specifier : specifier.slice(0, query + 1);
    const dir = path.posix.dirname(from);
    if (/^\.\.?(\/|$)/.test(bare)) return this.one(within(dir, bare));
    if (bare.startsWith('/')) return this.upwards(dir, [`.${bare}`]);
    for (const aliases of this.aliasesFor(dir)) {
      const found = this.aliased(bare, aliases);
      if (found.length > 0) return found;
    }
    const found = bare.startsWith('#') ? this.internal(bare, dir) : this.workspace(bare);
    return found.length > 0 ? found : this.conventional(bare, dir);
  }

  private one(base: string | undefined): string[] {
    const file = base === undefined ? undefined : this.file(base);
    return file === undefined ? [] : [file];
  }

  /** The file a path without its extension, or with the one it is built to, names. */
  private file(base: string): string | undefined {
    const candidates = [base];
    // `./money.js` in a TypeScript file is money.ts.
    const built = /^(.*)\.([mc]?)jsx?$/.exec(base);
    if (built) candidates.push(`${built[1]}.${built[2]}ts`, `${built[1]}.${built[2]}tsx`);
    const extensions = [...SCRIPT, ...COMPONENT, 'json', ...STYLE];
    for (const extension of extensions) candidates.push(`${base}.${extension}`);
    const partial = path.posix.join(path.posix.dirname(base), `_${path.posix.basename(base)}`);
    for (const extension of STYLE) candidates.push(`${partial}.${extension}`);
    candidates.push(partial);
    const inside = base === '.' ? '' : `${base}/`;
    for (const extension of extensions) candidates.push(`${inside}index.${extension}`);
    for (const extension of STYLE) candidates.push(`${inside}_index.${extension}`);
    return candidates.find((candidate) => this.files.has(candidate));
  }

  /** The first of `targets` found in `dir` or in a directory above it. */
  private upwards(dir: string, targets: string[]): string[] {
    for (let at = dir; ; at = path.posix.dirname(at)) {
      for (const target of targets) {
        const found = this.one(within(at, target));
        if (found.length > 0) return found;
      }
      if (at === '.') return [];
    }
  }

  /**
   * The aliases frameworks set up where git does not see them, in a generated
   * tsconfig or the bundler's own configuration: `@/`, `~/` and `$lib/`.
   */
  private conventional(specifier: string, dir: string): string[] {
    const [, alias, rest] = /^(@|~~?|\$lib)\/(.+)$/.exec(specifier) ?? [];
    if (rest === undefined) return [];
    return this.upwards(dir, alias === '$lib' ? [`src/lib/${rest}`] : [`src/${rest}`, `app/${rest}`, rest]);
  }

  private aliased(specifier: string, aliases: Aliases): string[] {
    for (const target of targetsOf(aliases.paths, specifier)) {
      const file = this.file(path.posix.normalize(target));
      if (file) return [file];
    }
    return aliases.baseUrl === undefined ? [] : this.one(within(aliases.baseUrl, specifier));
  }

  /**
   * The aliases in force in a directory: its own configuration's, then those of
   * the ones above it. TypeScript would stop at the first, and looking on can
   * only find an import it would not.
   */
  private aliasesFor(dir: string): Aliases[] {
    const known = this.aliases.get(dir);
    if (known) return known;
    const found: Aliases[] = [];
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const file = within(dir, name)!;
      if (!this.configs.has(file)) continue;
      found.push(this.aliasesIn(file, dir));
      // A solution file holds only references, and the aliases are in the
      // tsconfig.app.json it points at.
      const { references } = this.configs.get(file)!;
      const targets = (Array.isArray(references) ? references : []).map((reference) =>
        isRecord(reference) && isString(reference.path)
          ? this.config(reference.path.startsWith('.') ? reference.path : `./${reference.path}`, dir)
          : undefined,
      );
      for (const target of new Set(targets)) {
        if (target !== undefined) found.push(this.aliasesIn(target, path.posix.dirname(target)));
      }
    }
    if (dir !== '.') found.push(...this.aliasesFor(path.posix.dirname(dir)));
    this.aliases.set(dir, found);
    return found;
  }

  /** The configuration `extends` or `references` names from `dir`. */
  private config(target: string, dir: string): string | undefined {
    const bases: (string | undefined)[] = [];
    if (/^\.\.?(\/|$)/.test(target)) bases.push(within(dir, target));
    else {
      const [name, rest] = packageOf(target);
      for (const found of this.packages.get(name) ?? []) bases.push(within(found.dir, rest || 'tsconfig.json'));
    }
    return bases
      .flatMap((base) => (base === undefined ? [] : [base, `${base}.json`, path.posix.join(base, 'tsconfig.json')]))
      .find((candidate) => this.configs.has(candidate));
  }

  /**
   * `paths` and `baseUrl` as TypeScript merges them: each is the last one given,
   * down the `extends`. Kept per file, since one parent can be reached by many
   * ways, and as given, since `${configDir}` depends on who asks.
   */
  private merged(file: string): Merged {
    const known = this.merges.get(file);
    if (known) return known;
    // In place before its parents are read, so a cycle ends here.
    const merged: Merged = {};
    this.merges.set(file, merged);
    const config = this.configs.get(file)!;
    const dir = path.posix.dirname(file);
    for (const parent of [config.extends].flat().filter(isString)) {
      const target = this.config(parent, dir);
      if (target !== undefined) Object.assign(merged, this.merged(target));
    }
    const options = isRecord(config.compilerOptions) ? config.compilerOptions : {};
    if (isString(options.baseUrl)) merged.baseUrl = { given: options.baseUrl, dir };
    if (isRecord(options.paths)) merged.paths = { given: options.paths, dir };
    return merged;
  }

  private aliasesIn(file: string, leaf: string): Aliases {
    const { baseUrl: base, paths } = this.merged(file);
    const baseUrl = base && fromConfig(base.given, base.dir, leaf);
    const entries = Object.entries(paths?.given ?? {}).map(([pattern, targets]) => ({
      pattern,
      targets: [targets]
        .flat()
        .filter(isString)
        .map((target) => fromConfig(target, baseUrl ?? paths!.dir, leaf))
        .filter((target) => target !== undefined),
    }));
    return { ...(baseUrl !== undefined ? { baseUrl } : {}), paths: entries };
  }

  /** A `#name` of the nearest package.json's own `imports`, where Node looks for it. */
  private internal(specifier: string, dir: string): string[] {
    for (let at = dir; ; at = path.posix.dirname(at)) {
      const manifest = this.manifests.get(at);
      if (manifest) {
        // Every target, not the first: the conditions pick one per platform or
        // build, and which of them a page is built with is not known here.
        return targetsOf(entriesOf(manifest.imports), specifier).flatMap((target) =>
          // A target may itself be a package; a path in the package starts with a dot.
          target.startsWith('.') ? this.one(within(at, target)) : this.workspace(target),
        );
      }
      if (at === '.') return [];
    }
  }

  /** A package of this repository, imported by its name. */
  private workspace(specifier: string): string[] {
    const [name, rest] = packageOf(specifier);
    return (this.packages.get(name) ?? []).flatMap((found) => this.exported(found, rest));
  }

  private exported({ dir, manifest }: WorkspacePackage, rest: string): string[] {
    // `exports` is a map of subpaths, or, for a package with one, that one's target.
    const entries = entriesOf(manifest.exports);
    const subpath = rest === '' ? '.' : `./${rest}`;
    const exported = entries.some(({ pattern }) => pattern.startsWith('.'))
      ? targetsOf(entries, subpath)
      : rest === ''
        ? stringsIn(manifest.exports)
        : [];
    // What the manifest names is usually built, and so not in the repository.
    const files = exported.flatMap((target) => {
      const built = this.one(within(dir, target));
      return built.length > 0 ? built : this.one(within(dir, target.replace(BUILD_DIR, 'src/')));
    });
    if (files.length > 0) return files;
    const named = rest === '' ? [manifest.source, manifest.module, manifest.main].filter(isString) : [];
    const guesses = rest === '' ? ['src/index', 'index', 'src/main', 'lib/index'] : [rest, `src/${rest}`];
    for (const target of [...named, ...guesses]) {
      const file = this.one(within(dir, target));
      if (file.length > 0) return file;
    }
    return [];
  }
}

const isString = (value: unknown): value is string => typeof value === 'string';

/** `@acme/ui/button` as the package's name and the rest. */
function packageOf(specifier: string): [name: string, rest: string] {
  const parts = specifier.split('/');
  const name = parts.splice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  return [name, parts.join('/')];
}

/** A path a configuration in `dir` gives; `${configDir}` is the directory of the one that was asked for. */
function fromConfig(target: string, dir: string, leaf: string): string | undefined {
  const rest = /^\$\{configDir\}(.*)$/.exec(target)?.[1];
  return rest === undefined ? within(dir, target) : within(leaf, `.${rest}`);
}

/** Every string in an `exports` entry, whatever conditions it sits under. */
function stringsIn(value: unknown): string[] {
  if (isString(value)) return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (isRecord(value)) return Object.values(value).flatMap(stringsIn);
  return [];
}

/** A pattern with at most one `*`, and what it stands for: `paths`, `imports` and `exports` share the shape. */
interface Entry {
  pattern: string;
  targets: string[];
}

const entriesKnown = new WeakMap<object, Entry[]>();

function entriesOf(map: unknown): Entry[] {
  if (!isRecord(map)) return [];
  let entries = entriesKnown.get(map);
  if (!entries) entriesKnown.set(map, (entries = readEntries(map)));
  return entries;
}

function readEntries(map: Record<string, unknown>): Entry[] {
  return Object.entries(map).map(([pattern, value]) => ({ pattern, targets: stringsIn(value) }));
}

/** The targets for a name, the exact pattern first and then the longest prefix, as TypeScript and Node order them. */
function targetsOf(entries: readonly Entry[], name: string): string[] {
  return entries
    .map(({ pattern, targets }) => {
      const star = pattern.indexOf('*');
      if (star === -1) return pattern === name ? { length: Infinity, targets } : undefined;
      const [before, after] = [pattern.slice(0, star), pattern.slice(star + 1)];
      if (name.length < before.length + after.length || !name.startsWith(before) || !name.endsWith(after)) return undefined;
      const rest = name.slice(before.length, name.length - after.length);
      return { length: before.length, targets: targets.map((target) => target.replaceAll('*', () => rest)) };
    })
    .filter((match) => match !== undefined)
    .sort((a, b) => b.length - a.length)
    .flatMap(({ targets }) => targets);
}

/**
 * The patterns are linear and resolving is not quite, on a repository written to
 * be slow. Past this the run goes on without the imports, and says so; the
 * largest repository measured took half a second.
 */
const LIMIT_MS = 20_000;

/** Longer than any path is. Normalising one of 300 KB alone took 20 s. */
const MAX_SPECIFIER = 1_000;

/** How many files are read at once. */
const READERS = 32;

/** Builds the graph from file names and a reader, so it can be tested without a repository. */
export async function importGraph(
  files: readonly string[],
  read: (file: string) => Promise<string>,
  limitMs = LIMIT_MS,
): Promise<ImportGraph> {
  const all = new Set(files);
  // A file git lists and the disk does not have was deleted in the working tree.
  const text = async (file: string): Promise<string> => read(file).catch(() => '');

  const parsed = new Map<string, Record<string, unknown> | undefined>();
  const parse = async (file: string): Promise<Record<string, unknown> | undefined> => {
    if (!parsed.has(file)) {
      let value: unknown;
      try {
        value = parseLooseJson(await text(file));
      } catch {
        // Not valid, so whoever uses it is told by its own tools.
      }
      parsed.set(file, isRecord(value) ? value : undefined);
    }
    return parsed.get(file);
  };

  const configs = new Map<string, Record<string, unknown>>();
  const packages = new Map<string, WorkspacePackage[]>();
  const manifests = new Map<string, Record<string, unknown>>();
  for (const file of files) {
    const name = path.posix.basename(file);
    if (name !== 'package.json') {
      // Any name will do for a configuration that is extended: these are the
      // names in use, in a directory that may be called anything.
      if (/^(ts|js)config.*\.json$|^base\.json$/.test(name) || /(^|\/)[^/]*(ts-?config)[^/]*\/[^/]+\.json$/.test(file)) {
        const config = await parse(file);
        if (config) configs.set(file, config);
      }
      continue;
    }
    const manifest = await parse(file);
    if (!manifest) continue;
    const dir = path.posix.dirname(file);
    manifests.set(dir, manifest);
    if (isString(manifest.name)) {
      packages.set(manifest.name, [...(packages.get(manifest.name) ?? []), { dir, manifest }]);
    }
  }

  const resolver = new Resolver(all, configs, packages, manifests);
  const importers = new Map<string, Set<string>>();
  const sources = files.filter((file) => READ.has(extensionOf(file)) && !NOT_SHIPPED.test(file));
  const started = performance.now();
  await runWithConcurrency(sources, READERS, async (file) => {
    for (const specifier of specifiersOf(file, await text(file))) {
      if (performance.now() - started > limitMs) throw new Error(`they took longer than ${limitMs / 1000} s to read`);
      if (specifier.length > MAX_SPECIFIER) continue;
      for (const target of resolver.resolve(specifier, file)) {
        if (target === file) continue;
        const known = importers.get(target);
        if (known) known.add(file);
        else importers.set(target, new Set([file]));
      }
    }
  });
  const sorted = new Map([...importers].map(([file, set]) => [file, [...set].sort()]));
  return { importersOf: (file) => sorted.get(file) ?? [] };
}

/**
 * The graph of the repository `cwd` is in: the files git tracks and the ones it
 * would, as they are on disk.
 */
export async function repositoryImports(cwd: string): Promise<ImportGraph> {
  const git = simpleGit(cwd);
  const root = (await git.revparse(['--show-toplevel'])).trim();
  const listed = await simpleGit(root).raw(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  // A name that would have to be changed to be printed is left out: no tool makes one.
  const files = [...new Set(listed.split('\0'))].filter((file) => file !== '' && printable(file) === file).sort();
  return importGraph(files, async (file) => {
    const target = path.join(root, file);
    // A link can lead out of the repository, or to something with no end.
    const stats = await lstat(target);
    return stats.isFile() && stats.size <= MAX_SOURCE_BYTES ? readFile(target, 'utf8') : '';
  });
}
