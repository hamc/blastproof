import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planCommand } from '../src/commands/plan.js';
import { runCommand } from '../src/commands/run.js';
import { describeImporters, importsFor, mapImpact } from '../src/impact.js';
import { importGraph, specifiersOf } from '../src/imports.js';

const exec = promisify(execFile);

/** A graph over files given as path → source. */
const graphOf = (files: Record<string, string>) =>
  importGraph(Object.keys(files).sort(), async (file) => files[file]!);

describe('specifiersOf', () => {
  it.each([
    ["import a from './a'", ['./a']],
    ["import a, { b as c } from \"./a\"", ['./a']],
    ["import * as a from './a'", ['./a']],
    ["import {\n  a,\n  type B,\n} from './a';", ['./a']],
    ["import{a}from'./a'", ['./a']],
    ["import './a.css'", ['./a.css']],
    ["export * from './a'; export { b } from './b'", ['./a', './b']],
    ["const a = await import('./a')", ['./a']],
    ["lazy(() => import(/* webpackChunkName: 'x' */ './a'))", ['./a']],
    ["const a = require('./a')", ['./a']],
    ["new Worker(new URL('./w.ts', import.meta.url))", ['./w.ts']],
    ["import type from './a'", ['./a']],
    ["import type, { a } from './a'", ['./a']],
    ["import {\n  a, // why\n} from './a'", ['./a']],
    ["import a /* x */ from './a'", ['./a']],
    ["import { /* c */ a } from './a'", ['./a']],
    ["import /* x */ './a'", ['./a']],
    ["import(// c\n './a')", ['./a']],
    ["import { café } from './a'", ['./a']],
    ["import { $export, b } from './a'", ['./a']],
    ["import { 'a-b' as c } from './a'", ['./a']],
    ["module.exports = { ...require('./a') }", ['./a']],
    ["new URL('./w.ts', /* c */ import.meta.url)", ['./w.ts']],
    ["const glob = 'src/**'; import('./a'); const b = 1 /* end */", ['./a']],
  ])('reads %s', (source, expected) => {
    expect(specifiersOf('x.ts', source)).toEqual(expected);
  });

  it.each([
    ["import type { A } from './a'"],
    ["export type { A } from './a'"],
    ["import type A from './a'"],
    ["// import a from './a'"],
    ["/**\n * import a from './a'\n */"],
    ["foo.import('./a'); myrequire('./a')"],
    ['import(`./pages/${name}`)'],
  ])('reads nothing in %s', (source) => {
    expect(specifiersOf('x.ts', source)).toEqual([]);
  });

  it('does not let a type import or an export swallow the statement after it', () => {
    expect(specifiersOf('x.ts', "export type { A }\nimport b from './b'")).toEqual(['./b']);
    expect(specifiersOf('x.ts', "export default class X {}\nimport b from './b'")).toEqual(['./b']);
  });

  it('keeps an import that follows a URL on the line, or a comment marker in a string', () => {
    expect(specifiersOf('x.ts', "const u = 'https://x.dev'; import('./a')")).toEqual(['./a']);
  });

  it('reads the script and the style of a component, and a stylesheet', () => {
    expect(specifiersOf('X.vue', "<script setup>\nimport a from './a'\n</script>\n<style>@import './x.css';</style>")).toEqual(['./a', './x.css']);
    expect(specifiersOf('X.vue', '<script lang="ts" src="./a.ts"></script><style src="./x.css"></style>')).toEqual(['./a.ts', './x.css']);
    expect(specifiersOf('x.scss', "@use 'tokens';\n@import url('./b.css');")).toEqual(['tokens', './tokens', './b.css']);
    expect(specifiersOf('x.less', '@import (reference) "./a", "./b";\n@import url(./c.css);')).toEqual(['./a', './b', './c.css']);
  });
});

// A pull request writes the source this reads, and one slow pattern would hang
// the job: the first version took minutes on 170 bytes of comments.
describe('hostile source', () => {
  const N = 100_000;
  it.each([
    ['comments inside an import call', `import(${'/**/'.repeat(N)}x`],
    ['comment lines inside an import call', `import(\n${'/** a */\n'.repeat(N)}`],
    ['unterminated comments', '/*'.repeat(N)],
    ['an import and spaces', `import${' '.repeat(N)}`],
    ['an import type and spaces', `import type${' '.repeat(N)}`],
    ['imports with no end', 'import '.repeat(N)],
    ['imports and names', 'import a '.repeat(N)],
    ['a clause full of from', `import ${'from '.repeat(N)}`],
    ['requires with no end', 'require('.repeat(N)],
    ['open tags', '<script '.repeat(N)],
    ['open quotes', "'".repeat(N)],
    ['style imports with no end', '@import '.repeat(N)],
    ['style urls with no end', `@import ${'url('.repeat(N)}`],
    ['minified code', 'const a=b(c,"d");function e(){return a?1:2}'.repeat(N / 10)],
  ])('is read in time linear in its length: %s', (_, source) => {
    const started = performance.now();
    for (const file of ['x.ts', 'x.vue', 'x.scss']) specifiersOf(file, source);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('is so in a tsconfig and in a specifier too', async () => {
    const files: Record<string, string> = {
      'a.ts': `import '${'?'.repeat(N)}\r'`,
      'tsconfig.json': '"\\'.repeat(N),
      'x/tsconfig.json': ',}'.repeat(N),
      'y/tsconfig.json': `{${'/*'.repeat(N)}`,
    };
    const started = performance.now();
    await graphOf(files);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('is so when each tsconfig extends the next one twice', async () => {
    const files: Record<string, string> = { 'src/a.ts': "import '@/m'", 'src/m.ts': '', 'tsconfig.json': '{ "extends": ["./tsconfig.0.json", "./tsconfig.0.json"] }' };
    for (let i = 0; i < 60; i++) files[`tsconfig.${i}.json`] = `{ "extends": ["./tsconfig.${i + 1}.json", "./tsconfig.${i + 1}.json"] }`;
    files['tsconfig.60.json'] = '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }';
    expect((await graphOf(files)).importersOf('src/m.ts')).toEqual(['src/a.ts']);
  });

  it('skips a specifier no path is as long as, and stops at the time limit', async () => {
    const files = { 'a.ts': `import './m'; import '${'../'.repeat(N)}m'`, 'm.ts': '' };
    const started = performance.now();
    expect((await graphOf(files)).importersOf('m.ts')).toEqual(['a.ts']);
    expect(performance.now() - started).toBeLessThan(2_000);
    await expect(importGraph(Object.keys(files), async () => "import './m'", -1)).rejects.toThrow('took longer than');
  });

  it('follows a chain of 5,000 files', async () => {
    const files: Record<string, string> = { 'src/cart/x.ts': "import '../../f4999'" };
    for (let i = 0; i < 5_000; i++) files[`f${i}.ts`] = i === 0 ? '' : `import './f${i - 1}'`;
    const result = mapImpact(['f0.ts'], { 'src/cart/**': ['/cart'] }, [], await graphOf(files));
    expect(result.affectedRoutes).toEqual(['/cart']);
    expect(result.importedFrom[0]!.through[0]!.path).toHaveLength(5_001);
  });
});

describe('importGraph', () => {
  const importers = async (files: Record<string, string>, file: string) => (await graphOf(files)).importersOf(file);

  it.each([
    ['without its extension', './money', 'src/money.ts'],
    ['as the file it is built to', './money.js', 'src/money.ts'],
    ['as a directory', './money', 'src/money/index.tsx'],
    ['with a query', './money.svg?raw', 'src/money.svg'],
    ['from the parent', '../lib/money', 'lib/money.ts'],
  ])('finds a file named %s', async (_, specifier, target) => {
    expect(await importers({ 'src/a.ts': `import '${specifier}'`, [target]: '' }, target)).toEqual(['src/a.ts']);
  });

  it('follows tsconfig paths, through extends, references, comments and trailing commas', async () => {
    const use = "import x from '@/lib/money'";
    const paths = '{ // aliases\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*",], } } }';
    expect(await importers({ 'src/a.ts': use, 'src/lib/money.ts': '', 'tsconfig.json': paths }, 'src/lib/money.ts')).toEqual(['src/a.ts']);
    for (const pointer of ['{ "extends": "./tsconfig.base.json" }', '{ "files": [], "references": [{ "path": "./tsconfig.base.json" }] }']) {
      const files = { 'src/a.ts': use, 'src/lib/money.ts': '', 'tsconfig.json': pointer, 'tsconfig.base.json': paths };
      expect(await importers(files, 'src/lib/money.ts')).toEqual(['src/a.ts']);
    }
  });

  it.each([
    ['its own baseUrl and a parent\'s paths', '{ "extends": "./tsconfig.base.json", "compilerOptions": { "baseUrl": "./src" } }', '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }'],
    ['its own paths and a parent\'s baseUrl', '{ "extends": "./tsconfig.base.json", "compilerOptions": { "paths": { "@/*": ["./*"] } } }', '{ "compilerOptions": { "baseUrl": "./src" } }'],
    ['paths from the configuration that was asked for', '{ "extends": "./config/base.json" }', '{ "compilerOptions": { "paths": { "@/*": ["${configDir}/src/*"] } } }'],
    ['an extended package', '{ "extends": "@acme/tsconfig/base.json" }', '{ "compilerOptions": { "paths": { "@/*": ["../../src/*"] } } }'],
    ['the reference that has them', '{ "references": [{ "path": "./tsconfig.node.json" }, { "path": "./tsconfig.base.json" }] }', '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }'],
  ])('merges a tsconfig with %s', async (_, own, base) => {
    const files = {
      'src/a.ts': "import '@/lib/money'",
      'src/lib/money.ts': '',
      'tsconfig.json': own,
      'tsconfig.node.json': '{ "compilerOptions": { "baseUrl": "./node" } }',
      'tsconfig.base.json': base,
      'config/base.json': base,
      'packages/tsconfig/package.json': '{ "name": "@acme/tsconfig" }',
      'packages/tsconfig/base.json': base,
    };
    expect(await importers(files, 'src/lib/money.ts')).toEqual(['src/a.ts']);
  });

  it('takes the exact alias before the longest one, and that before a shorter', async () => {
    const files = {
      'a.ts': "import '@/x'; import '@/ui/y'",
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./wide/*"], "@/ui/*": ["./ui/*"], "@/x": ["./exact.ts"] } } }',
      'exact.ts': '', 'wide/x.ts': '', 'wide/ui/y.ts': '', 'ui/y.ts': '',
    };
    const graph = await graphOf(files);
    expect(['exact.ts', 'ui/y.ts', 'wide/x.ts', 'wide/ui/y.ts'].map((file) => graph.importersOf(file).length)).toEqual([1, 1, 0, 0]);
  });

  it.each([
    ["import '$lib/money'", 'web/src/lib/money.ts'],
    ["import '@/lib/money'", 'web/src/lib/money.ts'],
    ["import '~/lib/money'", 'web/lib/money.ts'],
    ["import '/src/lib/money'", 'web/src/lib/money.ts'],
  ])('finds %s where frameworks put it, with no alias in the repository', async (source, target) => {
    expect(await importers({ 'web/src/routes/a.ts': source, [target]: '' }, target)).toEqual(['web/src/routes/a.ts']);
  });

  it('finds a Sass partial, and a directory of them', async () => {
    const files = { 'a.scss': "@use 'tokens'; @use 'lib'", '_tokens.scss': '', 'lib/_index.scss': '' };
    expect(await importers(files, '_tokens.scss')).toEqual(['a.scss']);
    expect(await importers(files, 'lib/_index.scss')).toEqual(['a.scss']);
  });

  it('finds the source of what a package exports built, and is not misled by a copy of the package', async () => {
    const files = {
      'web/a.ts': "import '@acme/ui/button'",
      'ui/package.json': '{ "name": "@acme/ui", "exports": { "./*": "./dist/parts/*.js" } }',
      'ui/src/parts/button.ts': '',
      'zz-template/package.json': '{ "name": "@acme/ui" }',
    };
    expect(await importers(files, 'ui/src/parts/button.ts')).toEqual(['web/a.ts']);
  });

  it('follows a package of the same repository, to its source when it names its build', async () => {
    const files = {
      'apps/web/a.ts': "import { b } from '@acme/ui'; import c from '@acme/ui/button'",
      'packages/ui/package.json': '{ "name": "@acme/ui", "main": "./dist/index.js", "exports": { ".": { "import": "./dist/index.js" }, "./*": "./src/parts/*.tsx" } }',
      'packages/ui/src/index.ts': '',
      'packages/ui/src/parts/button.tsx': '',
    };
    expect(await importers(files, 'packages/ui/src/index.ts')).toEqual(['apps/web/a.ts']);
    expect(await importers(files, 'packages/ui/src/parts/button.tsx')).toEqual(['apps/web/a.ts']);
  });

  it("follows a package.json's own imports, to every condition of one", async () => {
    const files = {
      'app/package.json': '{ "imports": { "#fs": { "electron": "./src/fs.electron.ts", "default": "./src/fs.ts" }, "#*": "./src/*.ts" } }',
      'app/src/deep/a.ts': "import '#fs'; import '#money'",
      'app/src/fs.ts': '',
      'app/src/fs.electron.ts': '',
      'app/src/money.ts': '',
    };
    for (const file of ['app/src/fs.ts', 'app/src/fs.electron.ts', 'app/src/money.ts']) {
      expect(await importers(files, file)).toEqual(['app/src/deep/a.ts']);
    }
  });

  it('leaves out tests and stories, and packages from outside', async () => {
    const files = { 'a.test.ts': "import './m'", '__tests__/b.ts': "import '../m'", 'c.stories.tsx': "import './m'", 'e.min.js': "import './m'", 'f.d.ts': "import './m'", 'd.ts': "import 'react'", 'm.ts': '' };
    expect(await importers(files, 'm.ts')).toEqual([]);
  });

  it('is not stopped by a file it cannot read, a broken or circular tsconfig or a path out of the repository', async () => {
    const graph = await importGraph(['a.ts', 'b.ts', 'b/c.ts', 'b/tsconfig.json', 'm.ts', 'tsconfig.json'], async (file) => {
      if (file === 'b.ts') throw new Error('deleted');
      if (file === 'b/tsconfig.json') return '{ "extends": "./tsconfig.json" }';
      return file === 'tsconfig.json' ? '{ nope' : "import './m'; import '../../etc/passwd'";
    });
    expect(graph.importersOf('m.ts')).toEqual(['a.ts']);
  });
});

describe('mapImpact with the imports (follow-the-imports-to-the-routes)', () => {
  const ROUTES = { 'src/cart/**': ['/cart'], 'src/checkout/**': ['/checkout'], 'src/App.tsx': ['/', '/cart', '/checkout'] };
  const APP = {
    'src/lib/money.ts': '',
    'src/lib/format.ts': "import './money'",
    'src/cart/Cart.tsx': "import '../lib/format'",
    'src/checkout/Total.tsx': "import '../lib/money'",
    'src/App.tsx': "import './cart/Cart'; import './checkout/Total'",
    'src/main.tsx': "import './App'",
  };
  const map = async (changed: string[], extra: Record<string, string> = {}, routes: Record<string, string[]> = ROUTES, ignore: string[] = []) =>
    mapImpact(changed, routes, ignore, await graphOf({ ...APP, ...extra }));

  it('adds the routes of what imports an unclassified file, by the shortest path, and leaves it unclassified', async () => {
    const result = await map(['src/lib/money.ts']);
    expect(result.affectedRoutes).toEqual(['/cart', '/checkout']);
    expect(result.unmappedFiles).toEqual(['src/lib/money.ts']);
    expect(result.importedFrom).toEqual([
      {
        file: 'src/lib/money.ts',
        through: [
          { path: ['src/lib/money.ts', 'src/checkout/Total.tsx'], routes: ['/checkout'] },
          { path: ['src/lib/money.ts', 'src/lib/format.ts', 'src/cart/Cart.tsx'], routes: ['/cart'] },
        ],
      },
    ]);
  });

  it('names each route once, however many files import the module', async () => {
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`src/cart/p${i}.ts`, "import '../lib/money'"]));
    expect((await map(['src/lib/money.ts'], many)).importedFrom[0]!.through).toHaveLength(2);
  });

  it('stops at a mapped file, so a page does not reach every route through the router', async () => {
    expect((await map(['src/cart/Cart.tsx'])).affectedRoutes).toEqual(['/cart']);
    expect((await map(['src/lib/format.ts'])).affectedRoutes).toEqual(['/cart']);
  });

  it('adds nothing through an ignored importer, nor for an ignored file, nor for one nothing imports', async () => {
    expect((await map(['src/lib/money.ts'], {}, ROUTES, ['src/lib/format.ts'])).affectedRoutes).toEqual(['/checkout']);
    expect((await map(['src/lib/money.ts'], {}, ROUTES, ['src/lib/**'])).affectedRoutes).toEqual([]);
    expect((await map(['scripts/x.ts'], { 'scripts/x.ts': '' })).importedFrom).toEqual([]);
  });

  it('ends on a cycle', async () => {
    const result = await map(['a.ts'], { 'a.ts': "import './b'", 'b.ts': "import './a'" });
    expect(result.unmappedFiles).toEqual(['a.ts']);
  });

  it('says when a mapping leaves out a route the file is imported from, and does not select it', async () => {
    const result = await map(['src/lib/money.ts'], {}, { ...ROUTES, 'src/lib/money.ts': ['/cart'] });
    expect(result.affectedRoutes).toEqual(['/cart']);
    expect(result.unmappedFiles).toEqual([]);
    expect(result.importedFrom).toEqual([
      { file: 'src/lib/money.ts', declared: ['/cart'], through: [{ path: ['src/lib/money.ts', 'src/checkout/Total.tsx'], routes: ['/checkout'] }] },
    ]);
  });

  it('does not say it for a page its router imports, nor for a complete mapping', async () => {
    expect((await map(['src/cart/Cart.tsx', 'src/checkout/Total.tsx'])).importedFrom).toEqual([]);
    expect((await map(['src/lib/money.ts'], {}, { ...ROUTES, 'src/lib/*': ['/cart', '/checkout'] })).importedFrom).toEqual([]);
  });

  it('leaves the middle of a long path out', () => {
    expect(describeImporters(['a', 'b', 'c'])).toBe('imported by b, imported by c');
    expect(describeImporters(['a', 'b', 'c', 'd', 'e'])).toBe('imported by b, … 2 more, imported by e');
  });
});

describe('run --impacted follows the imports of a real repository', () => {
  let dir: string;
  let printed: string[];
  const git = (...args: string[]) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir });
  const write = async (files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), content);
    }
  };
  const run = (extra: object = {}) => runCommand({ cwd: dir, tags: [], impacted: true, base: 'main', dryRun: true, ...extra });
  const text = () => printed.join('\n');

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'blastproof-imports-'));
    printed = [];
    for (const method of ['log', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void printed.push(args.join(' ')));
    }
    await write({
      '.blastproof/config.yaml': 'base_url: http://localhost:4173\nroutes:\n  "src/cart/**": ["/cart"]\n  "src/orders/**": ["/orders"]\nignore: [".blastproof/**"]\n',
      '.blastproof/tests/cart.yaml': 'summary: Cart total\nroutes: ["/cart"]\nsteps: [verify the total]\n',
      'src/lib/money.ts': 'export const vat = 0.2;\n',
      'src/lib/dates.ts': 'export const now = 1;\n',
      'src/cart/total.ts': "import { vat } from '../lib/money';\n",
      'src/orders/list.ts': "import { now } from '../lib/dates';\n",
    });
    await git('init', '-q', '-b', 'main');
    await git('add', '-A');
    await git('commit', '-qm', 'base');
    await git('switch', '-qc', 'change');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('selects the test of the page a shared module is imported by, and says why', async () => {
    await write({ 'src/lib/money.ts': 'export const vat = 0.25;\n' });
    await git('commit', '-qam', 'change');
    expect(await run()).toBe(0);
    expect(text()).toContain(
      '1 unclassified, matched by no routes: or ignore: glob:\n      src/lib/money.ts\n        imported by src/cart/total.ts: /cart',
    );
    expect(text()).toContain('Tests: 1 selected');
  });

  it('works from a directory inside the repository', async () => {
    await write({ 'web/.blastproof/config.yaml': 'base_url: http://x.test\nroutes:\n  "src/cart/**": ["/cart"]\n', 'web/.blastproof/tests/cart.yaml': 'summary: Cart total\nroutes: ["/cart"]\nsteps: [verify the total]\n', 'src/lib/money.ts': 'export const vat = 0.25;\n' });
    await git('add', '-A');
    await git('commit', '-qm', 'change');
    await run({ cwd: path.join(dir, 'web') });
    expect(text()).toContain('imported by src/cart/total.ts: /cart');
  });

  // The imports are read by pattern, so one can be missed: were the gate to pass
  // on them, src/admin.ts reaching the module by an alias nobody can see would
  // turn a red into a green (review of #1).
  it('never lets the imports pass the gate, and gives it the routes to start from', async () => {
    await write({ 'src/lib/money.ts': 'export const vat = 0.25;\n' });
    await git('commit', '-qam', 'change');
    expect(await run({ failOnUnmapped: true })).toBe(1);
    expect(text()).toContain('  src/lib/money.ts  (imported from /cart)');
  });

  it('reads uncommitted and untracked files too, and names the routes of an uncommitted module', async () => {
    await write({ 'src/lib/dates.ts': 'export const now = 2;\n', 'src/cart/new.ts': "import '../lib/dates';\n" });
    expect(await run({ failOnUnmapped: true })).toBe(1);
    expect(text()).toContain('src/lib/dates.ts -> /cart, /orders  (by import; matched by no routes: or ignore: glob)');
    expect(text()).toContain('src/lib/dates.ts  (uncommitted)');
  });

  it('says that a mapping leaves a route out', async () => {
    await write({
      '.blastproof/config.yaml': 'base_url: http://localhost:4173\nroutes:\n  "src/cart/**": ["/cart"]\n  "src/orders/**": ["/orders"]\n  "src/lib/dates.ts": ["/cart"]\nignore: [".blastproof/**"]\n',
      'src/lib/dates.ts': 'export const now = 2;\n',
    });
    await git('commit', '-qam', 'change');
    expect(await run({ failOnUnmapped: true })).toBe(0);
    expect(text()).toContain(
      '1 reach a route\n      src/lib/dates.ts is mapped to /cart, and also, not selected for it:\n        imported by src/orders/list.ts: /orders',
    );
  });

  it('gives plan the same routes, and names the file behind each', async () => {
    await write({ 'src/lib/dates.ts': 'export const now = 2;\n' });
    await git('commit', '-qam', 'change');
    await write({ 'src/lib/money.ts': 'export const vat = 0.25;\n' });
    expect(await planCommand({ cwd: dir, base: 'main', dryRun: true })).toBe(0);
    expect(text()).toMatch(/would generate a draft for:\n\s+\/orders/);
    expect(text()).toContain('src/lib/money.ts -> /cart  (by import;');
  });

  it('maps a file by the same imports whatever else changed, an image included', async () => {
    await write({ 'src/lib/logo.svg': '<svg/>', 'src/cart/head.ts': "import '../lib/logo.svg';\n" });
    await git('add', '-A');
    await git('commit', '-qm', 'base 2');
    await git('branch', '-f', 'main');
    await write({ 'src/lib/logo.svg': '<svg></svg>' });
    await git('commit', '-qam', 'change');
    await run();
    expect(text()).toContain('imported by src/cart/head.ts: /cart');
  });

  it.skipIf(process.platform === 'win32')('reads a changed file with an accent in its name, and skips one that could write to the terminal', async () => {
    await write({ 'src/lib/moeda-é.ts': 'export {};\n', 'src/cart/é.ts': "import '../lib/moeda-é';\n", 'src/orders/x\u009b2J.ts': "import '../lib/moeda-é';\n", 'src/lib/z\u009b31m\u202e.ts': 'export {};\n' });
    await git('add', '-A');
    await git('commit', '-qm', 'change');
    await run();
    expect(text()).toContain('src/lib/moeda-é.ts\n        imported by src/cart/é.ts: /cart');
    expect(text()).toContain('src/lib/z\uFFFD31m\uFFFD.ts');
    expect(text()).not.toMatch(/[\u0080-\u009f\u202e]/);
    expect(text()).not.toContain('imported by src/orders');
  });

  it('does not read a file too large to be source', async () => {
    await write({ 'src/lib/money.ts': 'export const vat = 0.25;\n', 'src/orders/bundle.js': `import '../lib/money';${' '.repeat(1_000_001)}` });
    await git('add', '-A');
    await git('commit', '-qm', 'change');
    await run();
    expect(text()).toContain('imported by src/cart/total.ts');
    expect(text()).not.toContain('bundle.js:');
  });

  it.skipIf(process.platform === 'win32')('makes the name of an untracked file safe to print', async () => {
    await write({ 'src/lib/q\u001b[2J.ts': 'export {};\n' });
    await run();
    expect(text()).toContain('src/lib/q\uFFFD[2J.ts');
    expect(text()).not.toContain('\u001b');
  });

  it.skipIf(process.platform === 'win32')('does not follow a link', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'blastproof-outside-'));
    await writeFile(path.join(outside, 'x.ts'), "import '../lib/money';\n");
    await symlink(path.join(outside, 'x.ts'), path.join(dir, 'src/orders/link.ts'));
    await write({ 'src/lib/money.ts': 'export const vat = 0.25;\n' });
    await git('add', '-A');
    await git('commit', '-qm', 'change');
    await run();
    expect(text()).not.toContain('link.ts:');
    await rm(outside, { recursive: true, force: true });
  });

  it('reads no imports when none could matter, and says when they cannot be read', async () => {
    const config = { routes: { 'src/**': ['/'] }, ignore: ['docs/**'] };
    expect(await importsFor(['docs/a.ts'], config, '/nowhere')).toBeUndefined();
    expect(await importsFor(['a.ts'], {}, '/nowhere')).toBeUndefined();
    expect(printed).toEqual([]);
    const outside = await mkdtemp(path.join(tmpdir(), 'blastproof-norepo-'));
    expect(await importsFor(['a.ts'], config, outside)).toBeUndefined();
    await rm(outside, { recursive: true, force: true });
    expect(text()).toContain('imports could not be read');
  });
});
