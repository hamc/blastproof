import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// design point-at-the-yaml-error-without-quoting-it (#224)

const { launchMock } = vi.hoisted(() => ({ launchMock: vi.fn() }));
vi.mock('playwright', () => ({ chromium: { launch: launchMock } }));

import { runCommand } from '../src/commands/run.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { parseTestFile, TestFileError } from '../src/runner/testfile.js';
import { parseYamlOrExplain } from '../src/yaml.js';

const SECRET = 'sk-FAKE-yaml-5e2c';

/**
 * Error shapes with the secret on the failing line: the design's four, and
 * those whose library message is built from the source (review).
 */
const SHAPES: [string, string][] = [
  ['a nested mapping', `llm:\n  headers:\n    Helicone-Auth: Bearer ${SECRET}: x\n`],
  ['a bad indent', `auth:\n  headers:\n    X-Token: a\n   bad: ${SECRET}\n`],
  ['an unclosed quote', `auth:\n  headers:\n    X-Token: "${SECRET}\n`],
  ['an unclosed flow sequence', `auth:\n  cookies: [${SECRET}\n`],
  ['a block scalar header', `auth:\n  headers:\n    X-Token: |${SECRET}\n`],
  ['an unknown tag handle', `auth:\n  headers:\n    X-Token: !a!${SECRET} v\n`],
  ['a YAML directive', `%YAML 9.${SECRET}\n---\na: 1\n`],
  ['an invalid escape', `auth:\n  headers:\n    X-Token: "\\u${SECRET}"\n`],
  ['CRLF line endings', `auth:\r\n  headers:\r\n    X-Token: Bearer ${SECRET}: x\r\n`],
];

function explain(raw: string): string {
  try {
    parseYamlOrExplain(raw, 'f.yaml');
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a parse error');
}

/** The position the library prints with its default, pretty errors. */
function libraryPosition(raw: string): { line: number; col: number } {
  try {
    parse(raw);
  } catch (error) {
    return (error as { linePos: { line: number; col: number }[] }).linePos[0]!;
  }
  throw new Error('expected a parse error');
}

describe('parseYamlOrExplain', () => {
  it.each(SHAPES)('%s: the position the library gives, and no text from the file', (_shape, raw) => {
    const { line, col } = libraryPosition(raw);
    const message = explain(raw);
    expect(message).toMatch(new RegExp(`^Invalid YAML in f\\.yaml at line ${line}, column ${col}: \\S`));
    expect(message).not.toMatch(/sk-/);
    expect(message).not.toContain('\n');
  });

  it('an alias to an anchor that is not set is located, without its name', () => {
    const message = explain(`auth:\n  headers:\n    X-Token: *${SECRET}\n`);
    expect(message).toMatch(/^Invalid YAML in f\.yaml at line 3, column 14: .*alias/);
    expect(message).not.toContain(SECRET);
  });

  it('a warning is returned located and quoting nothing, and the library prints nothing', () => {
    const emitted = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const { data, warnings } = parseYamlOrExplain(`auth:\n  headers:\n    X-Token: !${SECRET}\n`, 'f.yaml');
    expect(emitted).not.toHaveBeenCalled();
    expect(warnings).toEqual([expect.stringMatching(/^f\.yaml at line 3, column 14: a tag/)]);
    expect(warnings.join('')).not.toContain(SECRET);
    expect(data).toEqual({ auth: { headers: { 'X-Token': '' } } });
  });

  it.each([
    ['---', 'a: 1\n---\nb: 2\n'],
    ['...', 'a: 1\n...\nb: 2\n'],
  ])('a stray %s fails rather than dropping the rest of the file', (_marker, raw) => {
    expect(explain(raw)).toMatch(/^Invalid YAML in f\.yaml at line \d+, column \d+: the file holds more than one document$/);
  });

  it('aliases expanding past the limit get their own reason', () => {
    const levels = ['a: &a [x, x, x, x, x, x, x, x, x, x]'];
    for (let i = 1; i < 8; i++) levels.push(`${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(10).fill(`*${String.fromCharCode(96 + i)}`).join(', ')}]`);
    expect(explain(`${levels.join('\n')}\n`)).toBe('Invalid YAML in f.yaml: aliases expand beyond the allowed size');
  });

  it('parses valid YAML as before', () => {
    expect(parseYamlOrExplain('a: [1, 2]\n', 'f.yaml')).toEqual({ data: { a: [1, 2] }, cuts: [], warnings: [] });
  });

  // design say-when-a-comment-cuts-a-step (#261)
  describe('a sentence a comment cuts short', () => {
    const SENTENCES = ['summary', 'setup', 'steps', 'verify'];
    const cuts = (raw: string) => parseYamlOrExplain(raw, 'f.yaml', (keys) => SENTENCES.includes(keys.at(-1)!)).cuts;

    it('is found where the # is glued to the next character, or a double quote is left open', () => {
      expect(cuts('summary: Order #7\nsteps:\n  - open it\n  - verify "Refund order #BP-1" is shown\n')).toEqual([
        { field: 'summary', line: 1, column: 16 },
        { field: 'steps', index: 2, line: 4, column: 26 },
      ]);
      expect(cuts('steps:\n  - verify "Order # 5" is shown\r\n  - next\r\n')).toEqual([
        { field: 'steps', index: 1, line: 2, column: 19 },
      ]);
      expect(cuts('steps: [open order #7\n]')).toEqual([{ field: 'steps', index: 1, line: 1, column: 20 }]);
      expect(cuts('steps:\n  - a step\n    going on #7')).toEqual([{ field: 'steps', index: 1, line: 3, column: 14 }]);
    });

    it('is found in an auth recipe, under a role too', () => {
      expect(cuts('auth:\n  steps:\n    - open #7\n  roles:\n    admin:\n      verify: sees #8\n')).toEqual([
        { field: 'steps', index: 1, line: 3, column: 12 },
        { field: 'verify', line: 6, column: 20 },
      ]);
    });

    it('is not a comment somebody meant, a quoted value, a # inside a word, or another field', () => {
      expect(
        cuts(
          [
            'summary: A test # about carts',
            'priority: P0 #high',
            'steps: #all of them',
            '  - fill the note field   # runs',
            '  - fill it with x #',
            '  - fill it with y ## note',
            '  - fill it with z ##note',
            '  - "verify order #7"',
            "  - 'verify \"order #7\"' #quoted",
            '  - open /#/login and C# code',
            '  - |',
            '    verify order #7',
            '  #- verify the old thing',
            '  - last',
            '#end',
          ].join('\n'),
        ),
      ).toEqual([]);
    });
  });

  it('a BOM and an error at the end of the input are located as the library does', () => {
    for (const raw of ['\uFEFFa:\n  b: c: d\n', 'a: "unclosed\nb: 1']) {
      const { line, col } = libraryPosition(raw);
      expect(explain(raw)).toContain(`at line ${line}, column ${col}:`);
    }
  });
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-yaml-'));
  await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

describe('the configuration', () => {
  it.each(SHAPES)('%s: a ConfigError locating it, quoting nothing', async (_shape, raw) => {
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), raw);
    const error = await loadConfig(dir, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toMatch(/^Invalid YAML in \.blastproof[\\/]config\.yaml at line \d+, column \d+: /);
    expect((error as Error).message).not.toContain(SECRET);
  });
});

describe('a test file', () => {
  const broken = `summary: Log in\nsteps:\n  - type the password ${SECRET}: into: the field\n`;

  it('a TestFileError locating it, quoting nothing', async () => {
    const file = path.join(dir, 'broken.yaml');
    await writeFile(file, broken);
    const error = await parseTestFile(file).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TestFileError);
    expect((error as Error).message).toMatch(/at line \d+, column \d+: /);
    expect((error as Error).message).not.toContain(SECRET);
  });

  it('a run reports it as a failed test, and the value is in no console line and no report', async () => {
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), 'base_url: http://localhost:4173\nllm:\n  provider: anthropic\n  api_key_env: BP_YAML_TEST_KEY\n');
    await writeFile(path.join(dir, '.blastproof', 'tests', 'broken.yaml'), broken);
    const out: string[] = [];
    const capture = (...args: unknown[]) => {
      out.push(args.map(String).join(' '));
    };
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));
    process.env.BP_YAML_TEST_KEY = 'k';
    try {
      await runCommand({ cwd: dir, tags: [], junit: true, html: true });
    } finally {
      delete process.env.BP_YAML_TEST_KEY;
    }

    const texts: string[] = [];
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(html|xml)$/.test(entry.name)) {
        texts.push(await readFile(path.join(entry.parentPath, entry.name), 'utf8'));
      }
    }
    expect(texts.some((text) => text.includes('<testsuite'))).toBe(true);
    expect(texts.some((text) => text.includes('<html'))).toBe(true);
    expect(texts.join('\n')).toMatch(/at line \d+, column \d+/);
    expect(out.join('\n')).toMatch(/Invalid YAML in .*broken\.yaml at line \d+, column \d+/);
    expect(out.join('\n')).not.toContain(SECRET);
    expect(texts.join('\n')).not.toContain(SECRET);
  });
});

describe('a sentence a comment cuts short, as reported (#261)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bp-cut-'));
    await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), 'base_url: http://localhost:1\n');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });
  const test = (steps: string) => writeFile(path.join(dir, '.blastproof', 'tests', 't.yaml'), `summary: Refund\n${steps}`);

  it('a dry run shows the step as read, and passes', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await test('setup:\n  - open #1\nsteps:\n  - verify the button "Refund order #BP-1001"\n');
    expect(await runCommand({ cwd: dir, tags: [], dryRun: true })).toBe(0);
    const printed = error.mock.calls.flat().join('\n');
    expect(printed).toContain('setup step 1, line 3:\n      open\n');
    expect(printed).toContain('step 1, line 5:\n      verify the button "Refund order\n');
  });

  it('--fail-on-authoring refuses it, and nothing when there is none', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await test('steps:\n  - verify order #7\n');
    expect(await runCommand({ cwd: dir, tags: [], dryRun: true, failOnAuthoring: true })).toBe(1);
    expect(error.mock.calls.flat().join('\n')).toContain('--fail-on-authoring: 1 text(s) are cut short by a YAML comment.');
    await test("steps:\n  - 'verify order #7'\n");
    expect(await runCommand({ cwd: dir, tags: [], dryRun: true, failOnAuthoring: true })).toBe(0);
  });

  it("only the test's own text is looked at, and a value it references is masked", async () => {
    vi.stubEnv('BP_CUT_PW', SECRET);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await test(`verify: total is #42\nnotes:\n  steps:\n    - old #12\nsteps:\n  - open the page\n`);
    expect(await runCommand({ cwd: dir, tags: [], dryRun: true, failOnAuthoring: true })).toBe(0);
    await test(`steps:\n  - fill the code with {{env.BP_CUT_PW}}\n  - fill the password with ${SECRET} #1x\n`);
    expect(await runCommand({ cwd: dir, tags: [], dryRun: true, json: 'o.json' })).toBe(0);
    vi.unstubAllEnvs();
    const printed = error.mock.calls.flat().join('\n') + (await readFile(path.join(dir, 'o.json'), 'utf8'));
    expect(printed).toContain('fill the password with [redacted BP_CUT_PW]');
    expect(printed).not.toContain(SECRET);
  });

  it('a config is located and not quoted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await writeFile(
      path.join(dir, '.blastproof', 'config.yaml'),
      `base_url: http://localhost:1\nauth:\n  steps:\n    - fill the password with ${SECRET} #1x\n` +
        '  roles:\n    admin:\n      steps: [log in]\n      verify: sees #8\n' +
        'environments:\n  ci:\n    base_url: http://localhost:2\n    auth:\n      steps: [open #9\n        ]\n',
    );
    await loadConfig(dir);
    const printed = warn.mock.calls.flat().join('\n');
    expect(printed.match(/at line \d+/g)).toEqual(['at line 4', 'at line 8', 'at line 13']);
    expect(printed).toContain('config.yaml at line 4, column');
    expect(printed).toContain('"steps" text before it is cut short');
    expect(printed).not.toContain(SECRET);
  });
});
