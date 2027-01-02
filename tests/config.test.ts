import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyEnvOverrides,
  ConfigError,
  findInvertedRouteEntries,
  findUnknownConfigKeys,
  loadConfig,
} from '../src/config.js';
import { timeoutSeconds } from '../src/llm/provider.js';
import { resolveBudgetOptions } from '../src/commands/run.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blastproof-config-'));
  await mkdir(path.join(dir, '.blastproof'), { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeConfig(content: string): Promise<void> {
  await writeFile(path.join(dir, '.blastproof', 'config.yaml'), content);
}

describe('loadConfig', () => {
  it('loads a minimal valid config with defaults', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    const config = await loadConfig(dir);
    expect(config.base_url).toBe('http://localhost:3000');
    expect(config.llm.provider).toBe('anthropic');
    expect(config.browser.headless).toBe(true);
    expect(config.browser.timeout_ms).toBe(30_000);
    expect(config.max_retries_per_step).toBe(3);
    // Unset: runner/snapshot.ts's own default (200) applies, unchanged (task 3.2).
    expect(config.browser.max_snapshot_lines).toBeUndefined();
  });

  it('accepts an explicit browser.max_snapshot_lines', async () => {
    await writeConfig(
      ['base_url: http://localhost:3000', 'browser:', '  max_snapshot_lines: 400', ''].join('\n'),
    );
    const config = await loadConfig(dir);
    expect(config.browser.max_snapshot_lines).toBe(400);
  });

  it('loads a full config', async () => {
    await writeConfig(
      [
        'base_url: http://localhost:3000',
        'llm:',
        '  provider: ollama',
        '  model: qwen2.5',
        '  base_url: http://localhost:11434/v1',
        'browser:',
        '  headless: false',
        'routes:',
        '  "src/auth/**": ["/login"]',
        'max_retries_per_step: 5',
        '',
      ].join('\n'),
    );
    const config = await loadConfig(dir);
    expect(config.llm.provider).toBe('ollama');
    expect(config.llm.model).toBe('qwen2.5');
    expect(config.llm.base_url).toBe('http://localhost:11434/v1');
    expect(config.browser.headless).toBe(false);
    expect(config.routes).toEqual({ 'src/auth/**': ['/login'] });
    expect(config.max_retries_per_step).toBe(5);
  });

  it('fails with an actionable error when config is missing', async () => {
    await expect(loadConfig(dir)).rejects.toThrow(ConfigError);
    await expect(loadConfig(dir)).rejects.toThrow(/blastproof init/);
  });

  it('fails on invalid YAML', async () => {
    await writeConfig('base_url: [unclosed\n');
    await expect(loadConfig(dir)).rejects.toThrow(/Invalid YAML/);
  });

  it('names the offending field on schema violations', async () => {
    await writeConfig('base_url: not-a-url\n');
    await expect(loadConfig(dir)).rejects.toThrow(/base_url/);
  });

  it('rejects unknown llm providers', async () => {
    await writeConfig('base_url: http://localhost:3000\nllm:\n  provider: gemini\n');
    await expect(loadConfig(dir)).rejects.toThrow(/llm\.provider/);
  });
});

describe('applyEnvOverrides', () => {
  it('is a no-op when no variable is set', () => {
    const { data, applied } = applyEnvOverrides({ base_url: 'http://a' }, {});
    expect(data).toEqual({ base_url: 'http://a' });
    expect(applied).toEqual([]);
  });

  it('treats an empty string as unset', () => {
    const { data, applied } = applyEnvOverrides(
      { llm: { model: 'from-file' } },
      { BLASTPROOF_LLM_MODEL: '' },
    );
    expect((data.llm as Record<string, unknown>).model).toBe('from-file');
    expect(applied).toEqual([]);
  });

  it('merges into a section without dropping its other fields', () => {
    const { data } = applyEnvOverrides(
      { llm: { provider: 'anthropic', api_key_env: 'FROM_FILE' } },
      { BLASTPROOF_LLM_PROVIDER: 'openai' },
    );
    expect(data.llm).toEqual({ provider: 'openai', api_key_env: 'FROM_FILE' });
  });

  it('reports which variables contributed', () => {
    const { applied } = applyEnvOverrides(
      {},
      { BLASTPROOF_LLM_PROVIDER: 'openai', BLASTPROOF_BASE_URL: 'http://x' },
    );
    expect(applied.sort()).toEqual(['BLASTPROOF_BASE_URL', 'BLASTPROOF_LLM_PROVIDER']);
  });
});

describe('loadConfig environment overrides', () => {
  const FILE = [
    'base_url: http://from-file.example.com',
    'llm:',
    '  provider: anthropic',
    '  model: claude-haiku-4-5',
    '  api_key_env: FROM_FILE_KEY',
    '',
  ].join('\n');

  it('overrides each llm field from its variable', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, {
      BLASTPROOF_LLM_PROVIDER: 'openai',
      BLASTPROOF_LLM_MODEL: 'anthropic/claude-haiku-4.5',
      BLASTPROOF_LLM_BASE_URL: 'https://openrouter.ai/api/v1',
      BLASTPROOF_LLM_API_KEY_ENV: 'OPENROUTER_API_KEY',
    });
    expect(config.llm).toEqual({
      provider: 'openai',
      model: 'anthropic/claude-haiku-4.5',
      base_url: 'https://openrouter.ai/api/v1',
      api_key_env: 'OPENROUTER_API_KEY',
    });
  });

  it('leaves the other settings alone when only one field is overridden', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, { BLASTPROOF_LLM_PROVIDER: 'openai' });
    expect(config.llm.provider).toBe('openai');
    expect(config.llm.model).toBe('claude-haiku-4-5');
    expect(config.llm.api_key_env).toBe('FROM_FILE_KEY');
    expect(config.base_url).toBe('http://from-file.example.com');
  });

  it('keeps the app URL and the provider endpoint separate', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, {
      BLASTPROOF_BASE_URL: 'https://preview.example.com',
      BLASTPROOF_LLM_BASE_URL: 'https://openrouter.ai/api/v1',
    });
    expect(config.base_url).toBe('https://preview.example.com');
    expect(config.llm.base_url).toBe('https://openrouter.ai/api/v1');
  });

  it('resolves exactly from the file when no variable is set', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, {});
    expect(config.base_url).toBe('http://from-file.example.com');
    expect(config.llm.provider).toBe('anthropic');
  });

  it('rejects an invalid provider, naming the variable', async () => {
    await writeConfig(FILE);
    await expect(loadConfig(dir, { BLASTPROOF_LLM_PROVIDER: 'gemini' })).rejects.toThrow(
      /BLASTPROOF_LLM_PROVIDER/,
    );
  });

  it('rejects an invalid URL, naming the variable', async () => {
    await writeConfig(FILE);
    await expect(loadConfig(dir, { BLASTPROOF_BASE_URL: 'not-a-url' })).rejects.toThrow(
      /BLASTPROOF_BASE_URL/,
    );
  });

  it('does not blame a valid file when the override is at fault', async () => {
    await writeConfig(FILE);
    // The file alone loads fine, so the message must point at the environment.
    await expect(loadConfig(dir, {})).resolves.toBeDefined();
    const error = await loadConfig(dir, { BLASTPROOF_LLM_PROVIDER: 'gemini' }).catch((e) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.message).toContain('with overrides from');
  });
});

describe('auth recipe', () => {
  it('accepts a steps strategy', async () => {
    await writeConfig(
      'base_url: http://localhost:3000\nauth:\n  steps:\n    - navigate to /login\n  verify: signed in\n',
    );
    const config = await loadConfig(dir, {});
    expect(config.auth?.steps).toEqual(['navigate to /login']);
    expect(config.auth?.verify).toBe('signed in');
    expect(config.auth?.cache).toBe(false);
  });

  it('accepts a storage_state strategy', async () => {
    await writeConfig('base_url: http://localhost:3000\nauth:\n  storage_state: .blastproof/auth.json\n');
    const config = await loadConfig(dir, {});
    expect(config.auth?.storage_state).toBe('.blastproof/auth.json');
  });

  it('accepts headers and cookies together as one strategy', async () => {
    await writeConfig(
      [
        'base_url: http://localhost:3000',
        'auth:',
        '  headers:',
        '    Authorization: "Bearer {{env.TOKEN}}"',
        '  cookies:',
        '    - name: session',
        '      value: "{{env.SESSION}}"',
        '',
      ].join('\n'),
    );
    const config = await loadConfig(dir, {});
    expect(config.auth?.headers).toEqual({ Authorization: 'Bearer {{env.TOKEN}}' });
    expect(config.auth?.cookies).toHaveLength(1);
  });

  it('rejects two strategies, naming both', async () => {
    await writeConfig(
      'base_url: http://localhost:3000\nauth:\n  steps:\n    - sign in\n  storage_state: a.json\n',
    );
    const error = await loadConfig(dir, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('steps');
    expect((error as Error).message).toContain('storage_state');
  });

  it('rejects an empty auth section', async () => {
    await writeConfig('base_url: http://localhost:3000\nauth:\n  cache: true\n');
    await expect(loadConfig(dir, {})).rejects.toThrow(/configure one auth strategy/);
  });

  it('leaves auth undefined when the section is absent', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    const config = await loadConfig(dir, {});
    expect(config.auth).toBeUndefined();
  });
});

describe('budget section (spec run-budget)', () => {
  it('leaves budget undefined when the section is absent — inert by default', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    const config = await loadConfig(dir, {});
    expect(config.budget).toBeUndefined();
  });

  it('accepts all three limits', async () => {
    await writeConfig(
      'base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 200\n  max_tokens: 500000\n  max_duration_s: 600\n',
    );
    const config = await loadConfig(dir, {});
    expect(config.budget).toEqual({ max_llm_calls: 200, max_tokens: 500000, max_duration_s: 600 });
  });

  it('accepts each limit independently', async () => {
    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 50\n');
    const config = await loadConfig(dir, {});
    expect(config.budget?.max_llm_calls).toBe(50);
    expect(config.budget?.max_tokens).toBeUndefined();
    expect(config.budget?.max_duration_s).toBeUndefined();
  });

  it('rejects a non-positive limit, naming the field', async () => {
    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 0\n');
    await expect(loadConfig(dir, {})).rejects.toThrow(/budget\.max_llm_calls/);
  });

  it('rejects a non-integer call count', async () => {
    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 1.5\n');
    await expect(loadConfig(dir, {})).rejects.toThrow(/budget\.max_llm_calls/);
  });

  it('allows a fractional deadline', async () => {
    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_duration_s: 90.5\n');
    const config = await loadConfig(dir, {});
    expect(config.budget?.max_duration_s).toBe(90.5);
  });

  it('overrides each field from its BLASTPROOF_MAX_* variable', async () => {
    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 999\n');
    const config = await loadConfig(dir, {
      BLASTPROOF_MAX_LLM_CALLS: '10',
      BLASTPROOF_MAX_TOKENS: '20000',
      BLASTPROOF_MAX_DURATION_S: '120',
    });
    expect(config.budget).toEqual({ max_llm_calls: 10, max_tokens: 20000, max_duration_s: 120 });
  });

  it('lets the environment win over the file (precedence: env > file)', async () => {
    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 999\n');
    const config = await loadConfig(dir, { BLASTPROOF_MAX_LLM_CALLS: '5' });
    expect(config.budget?.max_llm_calls).toBe(5);
  });

  it('rejects a non-numeric override, naming the variable', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    await expect(
      loadConfig(dir, { BLASTPROOF_MAX_LLM_CALLS: 'lots' }),
    ).rejects.toThrow(/BLASTPROOF_MAX_LLM_CALLS/);
  });

  // design bound-every-model-call, D2
  it('reads llm.timeout_s from the file and from BLASTPROOF_LLM_TIMEOUT_S, env winning', async () => {
    await writeConfig('base_url: http://localhost:3000\nllm:\n  provider: ollama\n  timeout_s: 900\n');
    expect((await loadConfig(dir, {})).llm.timeout_s).toBe(900);
    expect((await loadConfig(dir, { BLASTPROOF_LLM_TIMEOUT_S: '45' })).llm.timeout_s).toBe(45);
  });

  it('rejects a timeout that is not a positive number, naming the variable', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    await expect(loadConfig(dir, { BLASTPROOF_LLM_TIMEOUT_S: '0' })).rejects.toThrow(/BLASTPROOF_LLM_TIMEOUT_S/);
  });

  // design route-a-gateway-from-the-config
  it('reads llm.extra_body as an opaque object for an OpenAI-compatible provider', async () => {
    await writeConfig(
      'base_url: http://localhost:3000\nllm:\n  provider: openai\n  extra_body:\n    provider:\n      require_parameters: true\n      ignore: [Venice]\n',
    );
    const config = await loadConfig(dir, {});
    expect(config.llm.extra_body).toEqual({ provider: { require_parameters: true, ignore: ['Venice'] } });
    expect(findUnknownConfigKeys({ base_url: 'x', llm: { provider: 'openai', extra_body: { provider: {} } } })).toEqual([]);
  });

  it('refuses llm.extra_body with the anthropic provider, naming both', async () => {
    await writeConfig('base_url: http://localhost:3000\nllm:\n  provider: anthropic\n  extra_body:\n    foo: 1\n');
    await expect(loadConfig(dir, {})).rejects.toThrow(/llm\.extra_body: applies only to the OpenAI-compatible providers/);
  });

  it('defaults the call timeout by provider: 300 s hosted, 900 s for ollama', () => {
    expect(timeoutSeconds({ provider: 'anthropic' })).toBe(300);
    expect(timeoutSeconds({ provider: 'openai' })).toBe(300);
    expect(timeoutSeconds({ provider: 'ollama' })).toBe(900);
    expect(timeoutSeconds({ provider: 'ollama', timeout_s: 900 })).toBe(900);
  });

  it('gives every run its call timeout through the budget', () => {
    const config = { llm: { provider: 'ollama' } } as Parameters<typeof resolveBudgetOptions>[0];
    expect(resolveBudgetOptions(config, {}).callTimeoutMs).toBe(900_000);
  });
});

describe('unknown configuration keys (design D5, spec preflight)', () => {
  it('finds nothing wrong with a fully valid config', () => {
    expect(
      findUnknownConfigKeys({
        base_url: 'http://localhost:3000',
        llm: { provider: 'anthropic' },
        budget: { max_llm_calls: 5 },
      }),
    ).toEqual([]);
  });

  it('names a top-level key the schema does not recognise', () => {
    expect(findUnknownConfigKeys({ base_url: 'http://x', retries: 3 })).toEqual(['retries']);
  });

  it('names a key nested inside a known section (task 3.2)', () => {
    expect(
      findUnknownConfigKeys({
        base_url: 'http://x',
        budget: { max_llm_calls: 5, max_requests: 10 },
      }),
    ).toEqual(['budget.max_requests']);
  });

  it('flags an entire unknown section by its own name, not by digging inside it', () => {
    // The trial's exact case: a `budget:` block pasted into a version that
    // predated the feature. With today's schema `budget` is recognised, so this
    // exercises the same mechanism against a still-unknown top-level section.
    expect(findUnknownConfigKeys({ base_url: 'http://x', experimental: { flag: true } })).toEqual([
      'experimental',
    ]);
  });

  it('never flags a route glob as an unknown key — routes: is a record, not a schema section', () => {
    expect(
      findUnknownConfigKeys({
        base_url: 'http://x',
        routes: { 'src/cart/**': ['/cart'], 'src/auth/**': ['/login'] },
      }),
    ).toEqual([]);
  });

  it('warns and keeps the run going — the section believed to be in effect does nothing (task 3.3)', async () => {
    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    });

    await writeConfig('base_url: http://localhost:3000\nbudget:\n  max_llm_calls: 5\n  max_wtf: 1\n');
    const config = await loadConfig(dir, {});

    expect(config.base_url).toBe('http://localhost:3000');
    expect(warnings.some((w) => w.includes('budget.max_wtf'))).toBe(true);
    expect(warnings.some((w) => /no effect/i.test(w))).toBe(true);
  });

  it('does not warn when the config has no unrecognised key', async () => {
    const warnings: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    });

    await writeConfig('base_url: http://localhost:3000\n');
    await loadConfig(dir, {});

    expect(warnings).toEqual([]);
  });
});

describe('an inverted routes: map', () => {
  /** The rejection message, or a failure if the config loaded when it should not have. */
  async function messageFromLoading(): Promise<string> {
    try {
      await loadConfig(dir, {});
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error('expected loadConfig to reject an inverted routes: map');
  }

  it('is refused rather than silently matching nothing', async () => {
    await writeConfig(
      ['base_url: http://localhost:3000', 'routes:', '  "/cart": ["src/cart/**"]', ''].join('\n'),
    );
    await expect(loadConfig(dir, {})).rejects.toThrow(ConfigError);
  });

  it('shows the correction using the reader\'s own entry', async () => {
    await writeConfig(
      ['base_url: http://localhost:3000', 'routes:', '  "/cart": ["src/cart/**"]', ''].join('\n'),
    );
    const message = await messageFromLoading();
    expect(message).toContain('the key is the file glob');
    expect(message).toContain('found:    "/cart": ["src/cart/**"]');
    expect(message).toContain('expected: "src/cart/**": ["/cart"]');
  });

  it('names one entry and counts the rest, rather than reprinting the map', async () => {
    expect(
      findInvertedRouteEntries({ '/cart': ['src/cart/**'], '/login': ['src/auth/**'] }),
    ).toEqual([
      { key: '/cart', file: 'src/cart/**' },
      { key: '/login', file: 'src/auth/**' },
    ]);

    await writeConfig(
      [
        'base_url: http://localhost:3000',
        'routes:',
        '  "/cart": ["src/cart/**"]',
        '  "/login": ["src/auth/**"]',
        '',
      ].join('\n'),
    );
    expect(await messageFromLoading()).toContain('(and 1 more)');
  });

  it('accepts a route holding a wildcard — one half looking odd is not evidence', async () => {
    // The false positive the two-sided rule exists to avoid: `*` in a route is
    // legitimate, and on its own says nothing about which way round the map is.
    await writeConfig(
      [
        'base_url: http://localhost:3000',
        'routes:',
        '  "src/products/**": ["/products/*"]',
        '',
      ].join('\n'),
    );
    const config = await loadConfig(dir, {});
    expect(config.routes).toEqual({ 'src/products/**': ['/products/*'] });
  });

  it('accepts an absolute-looking glob mapped to plain routes', async () => {
    // Key starts with a slash but carries a wildcard, and the values look like
    // routes rather than files: nothing here is inverted.
    await writeConfig(
      ['base_url: http://localhost:3000', 'routes:', '  "/src/cart/**": ["/cart"]', ''].join('\n'),
    );
    const config = await loadConfig(dir, {});
    expect(config.routes).toEqual({ '/src/cart/**': ['/cart'] });
  });

  it('catches it whatever the file extension is', () => {
    // Regression: the first version of the check enumerated code extensions and
    // let this repository's own inverted config through, because a demo app is
    // written in .html. Any trailing extension counts now, not a known list.
    for (const file of ['examples/demo-app/login.html', 'app/styles.css', 'lib/mod.rs']) {
      expect(findInvertedRouteEntries({ '/login': [file] })).toEqual([{ key: '/login', file }]);
    }
  });

  it('leaves a correct map alone', () => {
    expect(findInvertedRouteEntries({ 'src/cart/**': ['/cart', '/checkout'] })).toEqual([]);
  });
});

describe('first_judge section (design a-decision-model-judges-first, D1)', () => {
  it('is absent unless configured — the LLM judge alone, as before', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    const config = await loadConfig(dir, {});
    expect(config.first_judge).toBeUndefined();
  });

  it('defaults the key variable and the threshold', async () => {
    await writeConfig('base_url: http://localhost:3000\nfirst_judge:\n  model: liquid/d1-ultra\n');
    const config = await loadConfig(dir, {});
    expect(config.first_judge).toEqual({
      model: 'liquid/d1-ultra',
      api_key_env: 'OPENROUTER_API_KEY',
      threshold: 0.7,
    });
  });

  it('requires a model: there is no default to fall back on', async () => {
    await writeConfig('base_url: http://localhost:3000\nfirst_judge:\n  threshold: 0.8\n');
    await expect(loadConfig(dir, {})).rejects.toThrow(/first_judge\.model/);
  });

  it.each([0, 1, 1.2, -0.1])('rejects a threshold of %s, naming the field', async (threshold) => {
    await writeConfig(
      `base_url: http://localhost:3000\nfirst_judge:\n  model: liquid/d1-ultra\n  threshold: ${threshold}\n`,
    );
    await expect(loadConfig(dir, {})).rejects.toThrow(/first_judge\.threshold/);
  });

  it('is turned on by BLASTPROOF_FIRST_JUDGE_MODEL alone, with the defaults (spec config-overrides)', async () => {
    await writeConfig('base_url: http://localhost:3000\n');
    const config = await loadConfig(dir, { BLASTPROOF_FIRST_JUDGE_MODEL: 'liquid/d1-ultra' });
    expect(config.first_judge).toEqual({
      model: 'liquid/d1-ultra',
      api_key_env: 'OPENROUTER_API_KEY',
      threshold: 0.7,
    });
  });

  it('takes its threshold from BLASTPROOF_FIRST_JUDGE_THRESHOLD', async () => {
    await writeConfig('base_url: http://localhost:3000\nfirst_judge:\n  model: liquid/d1-ultra\n');
    const config = await loadConfig(dir, { BLASTPROOF_FIRST_JUDGE_THRESHOLD: '0.8' });
    expect(config.first_judge?.threshold).toBe(0.8);
  });

  it('rejects an invalid threshold override, naming the variable', async () => {
    await writeConfig('base_url: http://localhost:3000\nfirst_judge:\n  model: liquid/d1-ultra\n');
    await expect(loadConfig(dir, { BLASTPROOF_FIRST_JUDGE_THRESHOLD: '0' })).rejects.toThrow(
      /BLASTPROOF_FIRST_JUDGE_THRESHOLD/,
    );
  });

  it('warns about an unknown key inside it, like any other section', () => {
    expect(
      findUnknownConfigKeys({ base_url: 'http://x', first_judge: { model: 'm', base_url: 'http://y' } }),
    ).toEqual(['first_judge.base_url']);
  });
});

describe('replay (replay-the-actions-of-a-passing-step)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'blastproof-replay-config-'));
    await mkdir(path.join(dir, '.blastproof'), { recursive: true });
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), 'base_url: http://localhost:3000\n');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('is off by default', async () => {
    expect((await loadConfig(dir)).replay).toBe(false);
  });

  it('is read from the file', async () => {
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), 'base_url: http://localhost:3000\nreplay: true\n');
    expect((await loadConfig(dir)).replay).toBe(true);
  });

  it('is turned on and off from BLASTPROOF_REPLAY', async () => {
    vi.stubEnv('BLASTPROOF_REPLAY', 'true');
    expect((await loadConfig(dir)).replay).toBe(true);
    await writeFile(path.join(dir, '.blastproof', 'config.yaml'), 'base_url: http://localhost:3000\nreplay: true\n');
    vi.stubEnv('BLASTPROOF_REPLAY', 'false');
    expect((await loadConfig(dir)).replay).toBe(false);
  });

  it('refuses a value that is neither, naming the variable', async () => {
    vi.stubEnv('BLASTPROOF_REPLAY', 'sometimes');
    await expect(loadConfig(dir)).rejects.toThrow(/BLASTPROOF_REPLAY/);
  });
});

describe('environments (name-the-environments-a-suite-runs-in)', () => {
  const FILE = `base_url: http://localhost:4173
allowed_origins: ["https://pay.example.com"]
auth:
  steps: [sign in locally]
max_retries_per_step: 2
environments:
  staging:
    base_url: https://staging.example.com
    allowed_origins: ["https://login.example.com"]
    auth:
      headers: { Authorization: "Bearer {{env.STAGING_TOKEN}}" }
  preview:
    base_url: https://preview.example.com
`;

  it('uses nothing under environments: when none is named', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, {});
    expect(config.base_url).toBe('http://localhost:4173');
    expect(config.environment).toBeUndefined();
  });

  it('replaces each setting the environment gives, whole', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, {}, 'staging');
    expect(config.environment).toBe('staging');
    expect(config.base_url).toBe('https://staging.example.com');
    expect(config.allowed_origins).toEqual(['https://login.example.com']);
    // Merged, this would be two strategies at once.
    expect(config.auth?.steps).toBeUndefined();
    expect(config.auth?.headers).toEqual({ Authorization: 'Bearer {{env.STAGING_TOKEN}}' });
    expect(config.max_retries_per_step).toBe(2);
  });

  it('keeps the top-level settings the environment leaves out', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, {}, 'preview');
    expect(config.auth?.steps).toEqual(['sign in locally']);
    expect(config.allowed_origins).toEqual(['https://pay.example.com']);
  });

  it('is selected by the variable, and the flag wins over it', async () => {
    await writeConfig(FILE);
    expect((await loadConfig(dir, { BLASTPROOF_ENVIRONMENT: 'staging' })).environment).toBe('staging');
    expect((await loadConfig(dir, { BLASTPROOF_ENVIRONMENT: 'staging' }, 'preview')).environment).toBe('preview');
    expect((await loadConfig(dir, { BLASTPROOF_ENVIRONMENT: '' })).environment).toBeUndefined();
  });

  it('loses its base_url to BLASTPROOF_BASE_URL', async () => {
    await writeConfig(FILE);
    const config = await loadConfig(dir, { BLASTPROOF_BASE_URL: 'https://pr-42.example.com' }, 'staging');
    expect(config.base_url).toBe('https://pr-42.example.com');
    expect(config.environment).toBe('staging');
  });

  it('refuses a name the file does not define, listing the ones it does', async () => {
    await writeConfig(FILE);
    await expect(loadConfig(dir, { BLASTPROOF_ENVIRONMENT: 'prod' })).rejects.toThrow(
      /Unknown environment "prod" \(from BLASTPROOF_ENVIRONMENT\).*staging, preview/,
    );
    await expect(loadConfig(dir, {}, '')).rejects.toThrow(/Unknown environment "" \(from --environment\)/);
    await expect(loadConfig(dir, {}, 'toString')).rejects.toThrow(/Unknown environment/);
  });

  it('says so when the file defines none', async () => {
    await writeConfig('base_url: http://localhost:4173\n');
    await expect(loadConfig(dir, {}, 'staging')).rejects.toThrow(/defines none/);
  });

  it('validates every environment, selected or not', async () => {
    await writeConfig(`${FILE}  broken:\n    base_url: nowhere\n`);
    await expect(loadConfig(dir, {})).rejects.toThrow(/environments\.broken\.base_url/);
    await writeConfig(`${FILE}  broken:\n    allowed_origins: ["https://x.example.com"]\n`);
    await expect(loadConfig(dir, {})).rejects.toThrow(/environments\.broken\.base_url/);
  });

  it('names a key an environment cannot set, and not the environment itself', () => {
    expect(
      findUnknownConfigKeys({
        base_url: 'http://x',
        environments: { staging: { base_url: 'http://y', replay: true, auth: { stesp: [] } } },
      }),
    ).toEqual(['environments.staging.replay', 'environments.staging.auth.stesp']);
  });
});

describe('auth.roles (sign-in-as-a-named-role)', () => {
  const load = async (auth: string) => {
    await writeConfig(`base_url: http://localhost:4173\nauth:\n${auth}`);
    return loadConfig(dir, {});
  };

  it('accepts roles beside the default session, or alone', async () => {
    const both = await load('  steps: [sign in]\n  roles:\n    admin: { storage_state: a.json }\n');
    expect(both.auth?.roles?.admin).toEqual({ storage_state: 'a.json', cache: false });
    expect((await load('  roles:\n    admin: { storage_state: a.json }\n')).auth?.steps).toBeUndefined();
  });

  it('holds each role to one strategy, and an empty roles map to none', async () => {
    await expect(load('  roles:\n    admin: { verify: signed in }\n')).rejects.toThrow(/auth\.roles\.admin.*one auth strategy/);
    // A top-level verify or cache means a default session was meant (review of #12).
    for (const own of ['verify: signed in', 'cache: true']) {
      await expect(load(`  ${own}\n  roles:\n    admin: { headers: { X-Role: admin } }\n`)).rejects.toThrow(/one auth strategy/);
    }
    await expect(load('  roles:\n    admin: { steps: [a], storage_state: b }\n')).rejects.toThrow(/found steps and storage_state/);
    await expect(load('  roles: {}\n')).rejects.toThrow(/one auth strategy/);
  });

  it('takes verify beside any strategy, in silence, and verify_at where it says something', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warn.mockClear();
    const config = await load('  storage_state: a.json\n  verify: in\n  roles:\n    admin: { headers: { X-Role: a }, verify: in, verify_at: /admin }\n');
    expect(config.auth?.roles?.admin?.verify_at).toBe('/admin');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('refuses a verify_at nothing would read, and one that is not a path', async () => {
    await expect(load('  storage_state: a.json\n  verify_at: /account\n')).rejects.toThrow(/auth\.verify_at.*there is no verify/);
    await expect(load('  steps: [sign in]\n  verify: in\n  verify_at: /account\n')).rejects.toThrow(/auth\.verify_at.*login journey/);
    await expect(
      load('  roles:\n    admin: { storage_state: a.json, verify: in, verify_at: "https://x.dev/a" }\n'),
    ).rejects.toThrow(/auth\.roles\.admin\.verify_at.*must be a path/);
  });

  it('names an unknown key inside a role', () => {
    expect(
      findUnknownConfigKeys({ base_url: 'x', auth: { roles: { admin: { stesp: [] } } } }),
    ).toEqual(['auth.roles.admin.stesp']);
  });
});

it('says a file cannot choose its own environment', async () => {
  vi.restoreAllMocks(); // earlier tests in this file leave their spies on
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await writeConfig('base_url: http://localhost:4173\nenvironment: staging\n');
  expect((await loadConfig(dir, {})).environment).toBeUndefined();
  expect(warn.mock.calls.flat().join()).toMatch(/cannot choose its own environment.*--environment/);
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
