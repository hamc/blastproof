import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateText } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// design send-the-headers-a-gateway-requires

const { launchMock, executeTestMock } = vi.hoisted(() => ({
  launchMock: vi.fn(),
  executeTestMock: vi.fn(),
}));

vi.mock('playwright', () => ({ chromium: { launch: launchMock } }));
vi.mock('../src/runner/executor.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/runner/executor.js')>();
  return { ...original, executeTest: executeTestMock };
});

import { planCommand } from '../src/commands/plan.js';
import { EXIT_USAGE, runCommand } from '../src/commands/run.js';
import { applyEnvOverrides, ConfigError, loadConfig, type LlmConfig } from '../src/config.js';
import type { AgentBrain } from '../src/llm/brain.js';
import { createModel, InvalidHeaderValueError, MissingHeaderEnvError } from '../src/llm/provider.js';

const SECRET = 'hdr-secret-7f3a91';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-headers-'));
  await mkdir(path.join(dir, '.blastproof', 'tests'), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

async function writeConfig(llm: string[]): Promise<void> {
  await writeFile(
    path.join(dir, '.blastproof', 'config.yaml'),
    ['base_url: http://localhost:4173', 'llm:', ...llm.map((line) => `  ${line}`), ''].join('\n'),
  );
}

describe('llm.headers in the configuration (D2)', () => {
  it('loads a map of header names to text', async () => {
    await writeConfig(['provider: openai', 'headers:', '  x-gateway-session: run-1', '  Helicone-Auth: "Bearer {{env.HELICONE_KEY}}"']);
    const config = await loadConfig(dir, {});
    expect(config.llm.headers).toEqual({ 'x-gateway-session': 'run-1', 'Helicone-Auth': 'Bearer {{env.HELICONE_KEY}}' });
  });

  it.each(['Authorization', 'authorization', 'X-API-Key', 'anthropic-version', 'Content-Type', 'content-length', 'HOST', 'user-agent'])(
    'refuses %s, naming it',
    async (name) => {
      await writeConfig(['provider: anthropic', 'headers:', `  ${name}: value-not-shown`]);
      const error = await loadConfig(dir, {}).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toContain(`llm.headers.${name}`);
      expect((error as Error).message).toContain(`"${name}"`);
      expect((error as Error).message).not.toContain('value-not-shown');
    },
  );

  it('points a credential header at api_key_env', async () => {
    await writeConfig(['provider: openai', 'headers:', '  Authorization: Bearer x']);
    await expect(loadConfig(dir, {})).rejects.toThrow(/llm\.api_key_env/);
  });

  it('refuses User-Agent, saying the SDK would replace it', async () => {
    await writeConfig(['provider: openai', 'headers:', '  User-Agent: blastproof']);
    await expect(loadConfig(dir, {})).rejects.toThrow(/llm\.headers\.User-Agent[\s\S]*never be sent/);
  });

  it('refuses one name in two letter cases', async () => {
    await writeConfig(['provider: openai', 'headers:', '  X-A: one', '  x-a: two']);
    await expect(loadConfig(dir, {})).rejects.toThrow(/"x-a" is also set as "X-A"/);
  });

  it.each([
    ['ollama', /provider: openai with llm\.base_url/],
    ['anthropic', /x-api-key\), or use provider: openai/],
  ])('gives %s a remedy that works for it', async (provider, remedy) => {
    await writeConfig([`provider: ${provider}`, 'headers:', '  Authorization: Bearer x']);
    await expect(loadConfig(dir, {})).rejects.toThrow(remedy);
  });

  it('refuses a value that is not text', async () => {
    await writeConfig(['provider: openai', 'headers:', '  x-a:', '    nested: 1']);
    await expect(loadConfig(dir, {})).rejects.toThrow(/llm\.headers\.x-a/);
  });
});

describe('BLASTPROOF_LLM_HEADERS (D4)', () => {
  it('replaces the map from the file rather than merging into it', async () => {
    await writeConfig(['provider: openai', 'model: m', 'headers:', '  x-from-file: a']);
    const config = await loadConfig(dir, { BLASTPROOF_LLM_HEADERS: '{"x-opencode-session":"run-1"}' });
    expect(config.llm.headers).toEqual({ 'x-opencode-session': 'run-1' });
    expect(config.llm.model).toBe('m');
  });

  it('applies to a file with no llm section, and is named among the overrides', () => {
    const { data, applied } = applyEnvOverrides({}, { BLASTPROOF_LLM_HEADERS: '{"x-a":"1"}' });
    expect(data).toEqual({ llm: { headers: { 'x-a': '1' } } });
    expect(applied).toEqual(['BLASTPROOF_LLM_HEADERS']);
  });

  it('counts an empty value as unset', () => {
    expect(applyEnvOverrides({}, { BLASTPROOF_LLM_HEADERS: '' }).applied).toEqual([]);
  });

  it.each([
    ['not JSON', `{x-a: ${SECRET}`],
    ['an array', `["${SECRET}"]`],
    ['a string', `"${SECRET}"`],
    ['an object with a value that is not text', '{"x-a":1}'],
  ])('refuses %s, naming the variable and quoting nothing', (_label, raw) => {
    const error = (() => {
      try {
        applyEnvOverrides({}, { BLASTPROOF_LLM_HEADERS: raw });
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('BLASTPROOF_LLM_HEADERS');
    expect((error as Error).message).not.toContain(SECRET);
  });

  it('a reserved name from the override is refused, naming the variable', async () => {
    await writeConfig(['provider: openai']);
    await expect(loadConfig(dir, { BLASTPROOF_LLM_HEADERS: '{"Authorization":"Bearer x"}' })).rejects.toThrow(
      /BLASTPROOF_LLM_HEADERS[\s\S]*llm\.headers\.Authorization/,
    );
  });
});

describe('the headers reach every model request (D1, D3)', () => {
  /** Sends one request through the model and returns the headers the provider was sent. */
  async function headersSent(llm: LlmConfig, env: Record<string, string>): Promise<Headers> {
    const seen: Headers[] = [];
    vi.stubGlobal('fetch', async (_input: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      // 400 is not retried by the SDK, so one request is all there is.
      return new Response('{"error":{"message":"stub"}}', { status: 400, headers: { 'content-type': 'application/json' } });
    });
    const { model } = createModel(llm, env);
    await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => undefined);
    expect(seen).toHaveLength(1);
    return seen[0]!;
  }

  const gateway = { 'x-gateway-session': 'run-1', 'Helicone-Auth': 'Bearer {{env.HELICONE_KEY}}' };

  it.each([
    ['openai', { provider: 'openai', api_key_env: 'K', base_url: 'https://gw.test/v1', headers: gateway }, 'authorization', 'Bearer the-key'],
    ['anthropic', { provider: 'anthropic', api_key_env: 'K', base_url: 'https://gw.test/v1', headers: gateway }, 'x-api-key', 'the-key'],
    ['ollama', { provider: 'ollama', headers: gateway }, 'authorization', 'Bearer ollama'],
  ] as const)('%s: the headers, substituted, beside the untouched key', async (_name, llm, keyHeader, keyValue) => {
    const headers = await headersSent(llm as LlmConfig, { K: 'the-key', HELICONE_KEY: SECRET });
    expect(headers.get('x-gateway-session')).toBe('run-1');
    expect(headers.get('helicone-auth')).toBe(`Bearer ${SECRET}`);
    expect(headers.get(keyHeader)).toBe(keyValue);
  });

  // Why User-Agent is reserved (design D2): the SDK's call headers replace one given to the provider.
  // If this starts failing, the SDK changed and the reservation can be reconsidered.
  it('a User-Agent given to the provider does not reach the request', async () => {
    const headers = await headersSent({ provider: 'openai', api_key_env: 'K', headers: { 'User-Agent': 'blastproof' } } as LlmConfig, { K: 'k' });
    expect(headers.get('user-agent')).not.toMatch(/blastproof/);
  });

  it('sends nothing extra when unset', async () => {
    const headers = await headersSent({ provider: 'openai', api_key_env: 'K' } as LlmConfig, { K: 'k' });
    expect(headers.get('x-gateway-session')).toBeNull();
  });

  it('a variable set to nothing is missing', () => {
    expect(() =>
      createModel({ provider: 'openai', api_key_env: 'K', headers: { 'x-a': 'Bearer {{env.T}}' } } as LlmConfig, { K: 'k', T: '' }),
    ).toThrow(MissingHeaderEnvError);
  });

  it.each([
    ['from a variable', { 'x-a': 'Bearer {{env.T}}' }, { K: 'k', T: `${SECRET}\n` }],
    ['written in the file', { 'x-a': `${SECRET}\r\nx-b: 1` }, { K: 'k' }],
    ['with a NUL', { 'x-a': `${SECRET}\0` }, { K: 'k' }],
    ['with a character above U+00FF', { 'x-a': `${SECRET}€` }, { K: 'k' }],
  ])('a value with a line break or NUL %s is refused without quoting it', (_label, headers, env) => {
    const error = (() => {
      try {
        createModel({ provider: 'openai', api_key_env: 'K', headers } as LlmConfig, env);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(InvalidHeaderValueError);
    expect((error as Error).message).toContain('"x-a"');
    expect((error as Error).message).not.toContain(SECRET);
  });

  it('a placeholder whose variable is not set names the header and the variable', () => {
    expect(() =>
      createModel({ provider: 'openai', api_key_env: 'K', headers: { 'cf-aig-authorization': 'Bearer {{env.GATEWAY_TOKEN}}' } } as LlmConfig, { K: 'k' }),
    ).toThrow(MissingHeaderEnvError);
    expect(() =>
      createModel({ provider: 'openai', api_key_env: 'K', headers: { 'cf-aig-authorization': 'Bearer {{env.GATEWAY_TOKEN}}' } } as LlmConfig, { K: 'k' }),
    ).toThrow(/"cf-aig-authorization"[\s\S]*GATEWAY_TOKEN|GATEWAY_TOKEN[\s\S]*"cf-aig-authorization"/);
  });
});

describe('a run (D3)', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    launchMock.mockReset();
    executeTestMock.mockReset();
    launchMock.mockResolvedValue({
      newContext: async () => ({
        newPage: async () => ({ setDefaultTimeout: () => {} }),
        storageState: async () => ({ cookies: [], origins: [] }),
        close: async () => {},
      }),
      close: async () => {},
    });
    const capture = (...args: unknown[]) => {
      out.push(args.map(String).join(' '));
    };
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
  });

  async function writeProject(): Promise<void> {
    await writeConfig(['provider: openai', 'api_key_env: BP_HEADERS_TEST_KEY', 'headers:', '  Helicone-Auth: "Bearer {{env.BP_HEADERS_TEST_TOKEN}}"']);
    await writeFile(path.join(dir, '.blastproof', 'tests', 'a.yaml'), 'summary: Test A\npriority: P0\nsteps:\n  - verify x\n');
  }

  async function everyReport(): Promise<string> {
    const texts: string[] = [];
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(html|xml|json|jsonl|log|txt)$/.test(entry.name)) {
        texts.push(await readFile(path.join(entry.parentPath, entry.name), 'utf8'));
      }
    }
    expect(texts.some((text) => text.includes('<testsuite'))).toBe(true);
    expect(texts.some((text) => text.includes('<html'))).toBe(true);
    return texts.join('\n');
  }

  it('sends the header on the judge\'s calls, and its value is in no console line and no report', async () => {
    await writeProject();
    const sent: (string | null)[] = [];
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      if (!String(input).includes('/chat/completions')) return new Response('ok');
      sent.push(new Headers(init?.headers).get('helicone-auth'));
      return new Response(
        JSON.stringify({
          id: 'x',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"outcome":"o","reason":"r","pass":false}' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    executeTestMock.mockImplementation(async (_page: unknown, test: { path: string; summary: string; priority: string; tags: string[] }, options: { brain: AgentBrain }) => {
      const verdict = await options.brain.judge('verify x', 'x', '- heading "x"');
      return {
        file: test.path,
        summary: test.summary,
        priority: test.priority,
        tags: test.tags,
        status: 'failed' as const,
        steps: [],
        reason: verdict.reason,
        durationMs: 1,
      };
    });

    process.env.BP_HEADERS_TEST_KEY = 'k';
    process.env.BP_HEADERS_TEST_TOKEN = SECRET;
    try {
      await runCommand({ cwd: dir, tags: [], junit: true, html: true });
    } finally {
      delete process.env.BP_HEADERS_TEST_KEY;
      delete process.env.BP_HEADERS_TEST_TOKEN;
    }

    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((value) => value === `Bearer ${SECRET}`)).toBe(true);
    expect(out.join('\n')).not.toContain(SECRET);
    expect(await everyReport()).not.toContain(SECRET);
  });

  it('stops before the browser on a missing variable, naming the header and the variable', async () => {
    await writeProject();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));
    process.env.BP_HEADERS_TEST_KEY = 'k';
    try {
      expect(await runCommand({ cwd: dir, tags: [] })).toBe(EXIT_USAGE);
    } finally {
      delete process.env.BP_HEADERS_TEST_KEY;
    }
    expect(launchMock).not.toHaveBeenCalled();
    expect(out.join('\n')).toMatch(/BP_HEADERS_TEST_TOKEN[\s\S]*"Helicone-Auth"|"Helicone-Auth"[\s\S]*BP_HEADERS_TEST_TOKEN/);
  });

  it('stops before the browser on a value with a line break, quoting nothing', async () => {
    await writeProject();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));
    process.env.BP_HEADERS_TEST_KEY = 'k';
    process.env.BP_HEADERS_TEST_TOKEN = `${SECRET}\n`;
    try {
      expect(await runCommand({ cwd: dir, tags: [] })).toBe(EXIT_USAGE);
    } finally {
      delete process.env.BP_HEADERS_TEST_KEY;
      delete process.env.BP_HEADERS_TEST_TOKEN;
    }
    expect(launchMock).not.toHaveBeenCalled();
    expect(out.join('\n')).toContain('"Helicone-Auth"');
    expect(out.join('\n')).not.toContain(SECRET);
  });

  it('plan stops before the browser on a missing variable, too', async () => {
    await writeProject();
    await rm(path.join(dir, '.blastproof', 'tests', 'a.yaml'));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));
    process.env.BP_HEADERS_TEST_KEY = 'k';
    try {
      expect(await planCommand({ cwd: dir, routes: ['/'] })).toBe(EXIT_USAGE);
    } finally {
      delete process.env.BP_HEADERS_TEST_KEY;
    }
    expect(launchMock).not.toHaveBeenCalled();
    expect(out.join('\n')).toContain('BP_HEADERS_TEST_TOKEN');
  });
});
