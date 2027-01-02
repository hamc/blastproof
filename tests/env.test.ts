import { describe, expect, it } from 'vitest';
import {
  maskSecrets,
  MissingEnvError,
  labelledVariables,
  piecesOf,
  placeholdersAsLabels,
  referencedEnvVars,
  SecretsMask,
  substituteEnv,
} from '../src/runner/env.js';

describe('substituteEnv', () => {
  it('substitutes placeholders from the environment', () => {
    const env = { TEST_PASSWORD: 's3cret' };
    expect(substituteEnv('fill password with {{env.TEST_PASSWORD}}', env)).toBe(
      'fill password with s3cret',
    );
  });

  it('substitutes multiple and whitespace-tolerant placeholders', () => {
    const env = { A: '1', B: '2' };
    expect(substituteEnv('{{ env.A }} and {{env.B}}', env)).toBe('1 and 2');
  });

  it('throws MissingEnvError naming the variable when unset', () => {
    const err = (() => {
      try {
        substituteEnv('login with {{env.MISSING_VAR}}', {});
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(MissingEnvError);
    expect((err as Error).message).toContain('MISSING_VAR');
  });

  it('leaves non-env placeholders untouched', () => {
    expect(substituteEnv('hello {{name}}', {})).toBe('hello {{name}}');
  });
});

describe('referencedEnvVars', () => {
  it('collects unique variable names', () => {
    expect(referencedEnvVars('{{env.A}} {{env.B}} {{env.A}} {{other}}')).toEqual(['A', 'B']);
  });
});

describe('maskSecrets', () => {
  it('replaces every occurrence of each secret with an unnamed label, having no names', () => {
    expect(maskSecrets('pw=s3cret, again s3cret', ['s3cret'])).toBe('pw=[redacted], again [redacted]');
  });

  it('ignores empty secrets and escapes regex characters', () => {
    expect(maskSecrets('nothing here', [''])).toBe('nothing here');
    expect(maskSecrets('value a.b+c here', ['a.b+c'])).toBe('value [redacted] here');
  });
});

describe('placeholdersAsLabels (ask-the-judge-about-the-step)', () => {
  it('rewrites each placeholder as the label its value is masked to', () => {
    expect(placeholdersAsLabels('verify it shows {{env.TEST_OTHER}}')).toBe('verify it shows [redacted TEST_OTHER]');
    expect(placeholdersAsLabels('{{env.A}} and {{ env.B }}')).toBe('[redacted A] and [redacted B]');
  });

  it('leaves text without a placeholder untouched, including values', () => {
    const text = 'Unknown promo code "HUNTER2". [redacted PROBE_SECRET] {env.NOT} {{ENV.X}}';
    expect(placeholdersAsLabels(text)).toBe(text);
  });

  it('produces exactly the label the mask writes for that variable', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.TEST_EMAIL}}', { TEST_EMAIL: 'qa@acme.test' });
    expect(placeholdersAsLabels('{{env.TEST_EMAIL}}')).toBe(mask.mask('qa@acme.test'));
  });
});

describe('labelledVariables', () => {
  it('returns each named label once, and ignores unnamed ones', () => {
    expect(labelledVariables('[redacted A] [redacted B] [redacted A] [redacted]')).toEqual(['A', 'B']);
    expect(labelledVariables('no labels, {{env.A}}')).toEqual([]);
  });
});

describe('SecretsMask', () => {
  it('registers values from placeholders and masks them', () => {
    const env = { USER: 'demo', PASSWORD: 'demo123' };
    const mask = new SecretsMask();
    mask.registerFrom('log in as {{env.USER}} with {{env.PASSWORD}}', env);
    expect(mask.mask('user demo typed demo123')).toBe('user [redacted USER] typed [redacted PASSWORD]');
  });

  // label-a-redaction-with-its-variable: with one shared `***`, a step verifying
  // one secret passed against a page showing another (3 of 3, measured).
  it('keeps two secrets distinguishable after masking, and neither value', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PROBE_SECRET}} {{env.OTHER_SECRET}}', {
      PROBE_SECRET: 'HUNTER2',
      OTHER_SECRET: 'SAVE99',
    });
    const step = mask.mask('verify the status message reads Unknown promo code "SAVE99".');
    const page = mask.mask('- status: Unknown promo code "HUNTER2".');

    expect(step).toBe('verify the status message reads Unknown promo code "[redacted OTHER_SECRET]".');
    expect(page).toBe('- status: Unknown promo code "[redacted PROBE_SECRET]".');
    for (const text of [step, page]) {
      expect(text).not.toMatch(/hunter2|save99/i);
    }
  });

  it('gives one secret one label, whichever form of it was matched', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.P}}', { P: 'open sesame' });
    expect(mask.mask('open sesame | OPEN   SESAME | open%20sesame')).toBe(
      '[redacted P] | [redacted P] | [redacted P]',
    );
  });

  it('labels a value two variables share by the first name registered', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.FIRST}} {{env.SECOND}}', { FIRST: 'same', SECOND: 'same' });
    expect(mask.mask('same')).toBe('[redacted FIRST]');
  });

  it('throws when a referenced variable is unset', () => {
    const mask = new SecretsMask();
    expect(() => mask.registerFrom('{{env.NOPE}}', {})).toThrow(MissingEnvError);
  });

  // #109: the app reformats the value before rendering it.
  it('redacts a value the page returned in another case', () => {
    for (const supplied of ['hunter2', 'Hunter2', 'HUNTER2']) {
      const mask = new SecretsMask();
      mask.registerFrom('fill the promo code with {{env.PROBE_SECRET}}', { PROBE_SECRET: supplied });
      expect(mask.mask('- status: Unknown promo code "HUNTER2".')).toBe(
        '- status: Unknown promo code "[redacted PROBE_SECRET]".',
      );
    }
  });

  it('redacts a value the page re-spaced', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PHRASE}}', { PHRASE: 'open sesame' });
    expect(mask.mask('said: open   sesame')).toBe('said: [redacted PHRASE]');
  });

  it('does not redact a form it cannot recognise, and claims nothing', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PROBE_SECRET}}', { PROBE_SECRET: 'hunter2' });
    const encoded = Buffer.from('hunter2').toString('base64');

    expect(mask.mask(`token=${encoded}`)).toBe(`token=${encoded}`);
    expect(mask.nearMissedVariables()).toEqual([]);
  });

  it('keeps masking the literal and percent-encoded forms, longest first', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.SHORT}} and {{env.LONG}}', { SHORT: 'demo', LONG: 'demo123' });

    expect(mask.mask('demo123 then demo')).toBe('[redacted LONG] then [redacted SHORT]');
    // The widened comparison must not let the short one eat the long one's prefix.
    expect(mask.mask('DEMO123')).toBe('[redacted LONG]');

    const spaced = new SecretsMask();
    spaced.registerFrom('{{env.PHRASE}}', { PHRASE: 'open sesame' });
    // The percent-encoded form is the same secret, so it reads as the same one.
    expect(spaced.mask('q=open%20sesame')).toBe('q=[redacted PHRASE]');
  });

  // #245: each line as Chromium's snapshot printed it, measured.
  it.each([
    ['pa"ss', String.raw`- button "pa\"ss" [ref=e2]`],
    ['pa"ss', '- paragraph [ref=e3]: pa"ss'],
    [`pa's"s`, `- paragraph [ref=e3]: pa's"s`],
    ['pa\\ss', String.raw`- button "pa\\ss" [ref=e2]`],
    ['pass\\', String.raw`- button "pass\\" [ref=e2]`],
    ["pa'ss", `- 'button "Token: pa''ss" [ref=e2]'`],
    ["a'", `- 'button "Key: a''" [ref=e2]'`],
    [`pa's"s\\: x`, String.raw`- 'button "pa''s\"s\\: x" [ref=e2]'`],
    [`pa's"s\\: x`, String.raw`- paragraph [ref=e3]: "pa's\"s\\: x"`],
    ['pa"ss', String.raw`- paragraph [ref=e3]: "code: pa\"ss"`],
    // A name between slashes is printed as it is, and YAML still quotes the line.
    [`: {"'x`, `- 'button /a: : {"''x/ [ref=e2]'`],
  ])('redacts %s as the snapshot escapes it', (secret, line) => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PW}}', { PW: secret });
    const masked = mask.mask(line);
    // The whole of it, and none of the line around it.
    expect(masked.replace(/Token: |Key: |code: /, '').replace(/\/a: (.*)\//, '"$1"')).toMatch(
      /^- (?:'?button "\[redacted PW\]" \[ref=e2\]'?|paragraph \[ref=e3\]: "?\[redacted PW\]"?)$/,
    );
    // Our snapshot changed it, not the application.
    expect(mask.nearMissedVariables()).toEqual([]);
  });

  // #248: each address as Chromium wrote it, measured.
  it.each([
    ['p@ss"w', 'url: http://x.test/p?q=p@ss%22w'],
    ['p@ss"w', 'url: http://x.test/p?q=p%40ss%22w'],
    [`it's "x`, 'url: http://x.test/p?q=it%27s%20%22x'],
    [`it's "x`, `url: http://x.test/p/it's%20%22x`],
    [`it's "x`, 'url: http://x.test/f?q=it%27s+%22x'],
    ['a b+c', 'url: http://x.test/p?q=a%20b+c'],
    ['a b+c', 'url: http://x.test/f?q=a+b%2Bc'],
    ['a  b', 'url: http://x.test/f?q=a++b'],
    ['pé%(x)', 'url: http://x.test/p/p%C3%A9%(x)'],
    ['pé%(x)', 'url: http://x.test/f?q=p%C3%A9%25%28x%29'],
    ['pé', 'url: http://x.test/f?q=p%c3%a9'],
    ['k🔑y', 'url: http://x.test/p/k%F0%9F%94%91y'],
    ['pa\\ss', 'url: http://x.test/p/pa/ss'],
    // The link's address encoded the quote, and the snapshot then escaped the backslash.
    ['${\\é"?(', String.raw`- /url: "http://x.test/p?q=${'$'}{\\%C3%A9%22?("`],
  ])('redacts %s in an address: %s', (secret, line) => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PW}}', { PW: secret });
    expect(mask.mask(line)).toMatch(/^(?:url|- \/url): "?http:\/\/x\.test\/(?:p\/|[pf]\?q=)\[redacted PW\]"?$/);
    expect(mask.nearMissedVariables()).toEqual([]);
  });

  it('still warns of an address in another case', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PW}}', { PW: 'open "sesame' });
    expect(mask.mask('/p?q=OPEN%20%22SESAME')).toBe('/p?q=[redacted PW]');
    expect(mask.nearMissedVariables()).toEqual(['PW']);
  });

  it('names the variable whose value is on the page over one that prints like it', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.A}} {{env.B}}', { A: 'pa"ss', B: 'pa\\"ss' });
    expect(mask.mask('- paragraph: pa\\"ss')).toBe('- paragraph: [redacted B]');
  });

  it.each<[Record<string, string>, string, string]>([
    // As long as each other: the one the text is most like, in either order.
    [{ A: 'corp/ana', B: 'corp\\ana' }, 'corp/ana', '[redacted A]'],
    [{ B: 'corp\\ana', A: 'corp/ana' }, 'corp/ana', '[redacted A]'],
    [{ A: 'a b', B: 'a+b' }, 'a+b', '[redacted B]'],
    [{ A: 'a%20b', B: 'a b' }, '/p?q=a%20b', '/p?q=[redacted A]'],
    [{ A: 'hunter two', B: 'HUNTER TWO' }, 'HUNTER TWO', '[redacted B]'],
    // One inside the encoding of another.
    [{ PIN: '4012', B: 'p@12' }, '?q=p%4012', '?q=[redacted B]'],
    [{ A: 'a%20', B: 'a bc' }, '/p?q=a%20bc', '/p?q=[redacted B]'],
    // Neither leaves a piece of the other, and a find that lost warns of nothing.
    [{ A: 'abcdef', B: 'cd' }, 'abcdef', '[redacted A]'],
    [{ A: 'xHUNTERx', B: 'hunter' }, 'xHUNTERx', '[redacted A]'],
    // Alike in everything: the first registered.
    [{ A: 'Hunter%20', B: 'Hunter ' }, 'Hunter%20', '[redacted A]'],
    [{ A: 'a/"', B: 'a\\"' }, 'a/%22', '[redacted A]'],
    [{ A: 'abcd', B: 'cdefg' }, 'x abcdefg y', 'x [redacted B] y'],
    [{ A: 'ab', B: 'cd' }, 'abcd', '[redacted A][redacted B]'],
    // A label is not searched again.
    [{ A: 'one', B: 'redacted' }, 'one', '[redacted A]'],
  ])('tells %j apart in %s', (env, text, expected) => {
    const mask = new SecretsMask();
    mask.registerFrom(Object.keys(env).map((name) => `{{env.${name}}}`).join(' '), env);
    expect(mask.mask(text)).toBe(expected);
    expect(mask.nearMissedVariables()).toEqual([]);
  });

  it('warns of a value the page only re-spaced', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.PW}}', { PW: 'open sesame' });
    expect(mask.mask('open  sesame')).toBe('[redacted PW]');
    expect(mask.nearMissedVariables()).toEqual(['PW']);
  });

  it.each(['%', '%2', '%25', '%2525', '\\', "'", '"', '+', ' +', '+ ', '\\/', '%5C', ' x'])(
    'takes no longer on a page made for a secret of %j',
    (piece) => {
      const mask = new SecretsMask();
      mask.registerFrom('{{env.PW}}', { PW: `${piece.repeat(20)}!` });
      const pages = ['%', '%25', '%2525', '\\', "'", '+', '%20', '/', '%5C', piece].map((part) => part.repeat(4000));
      const started = performance.now();
      for (const page of pages) expect(mask.mask(page)).toBe(page);
      expect(performance.now() - started).toBeLessThan(2000);
    },
  );

  it('records a near-miss by variable name, and only when the literal missed it', () => {
    const literal = new SecretsMask();
    literal.registerFrom('{{env.PROBE_SECRET}}', { PROBE_SECRET: 'HUNTER2' });
    literal.mask('Unknown promo code "HUNTER2".');
    expect(literal.nearMissedVariables()).toEqual([]);

    const reformatted = new SecretsMask();
    reformatted.registerFrom('{{env.PROBE_SECRET}}', { PROBE_SECRET: 'hunter2' });
    reformatted.mask('Unknown promo code "HUNTER2".');
    reformatted.mask('again: HUNTER2');
    // Names only, and once however many occurrences were redacted.
    expect(reformatted.nearMissedVariables()).toEqual(['PROBE_SECRET']);
    expect(reformatted.nearMissedVariables().join()).not.toContain('hunter2');
  });

  it('masks the same text identically when called repeatedly', () => {
    // The patterns are compiled once and reused, and a `g` regex carries
    // `lastIndex` between calls — a reused one that is not reset skips matches.
    const mask = new SecretsMask();
    mask.registerFrom('{{env.S}}', { S: 'hunter2' });
    const text = 'code HUNTER2 and again hunter2';

    const expected = 'code [redacted S] and again [redacted S]';
    expect(mask.mask(text)).toBe(expected);
    expect(mask.mask(text)).toBe(expected);
    expect(mask.mask(text)).toBe(expected);
  });

  it('masks a value registered after the first mask() call', () => {
    const mask = new SecretsMask();
    mask.registerFrom('{{env.A}}', { A: 'first' });
    expect(mask.mask('first second')).toBe('[redacted A] second');

    mask.registerFrom('{{env.B}}', { B: 'second' });
    expect(mask.mask('first second')).toBe('[redacted A] [redacted B]');
  });

  it('masks a value registered without a name, recording no near-miss for it', () => {
    const mask = new SecretsMask();
    mask.add('hunter2');
    expect(mask.mask('code HUNTER2')).toBe('code [redacted]');
    expect(mask.nearMissedVariables()).toEqual([]);
  });

  it('says whether it holds any value (withhold-a-screenshot-that-saw-a-secret)', () => {
    const mask = new SecretsMask();
    expect(mask.isEmpty()).toBe(true);

    // An empty value registers nothing, so it must not withhold anything either.
    mask.add('');
    mask.registerFrom('open the page', {});
    expect(mask.isEmpty()).toBe(true);

    mask.registerFrom('fill the promo code with {{env.PROBE_SECRET}}', { PROBE_SECRET: 'HUNTER2' });
    expect(mask.isEmpty()).toBe(false);
  });
});

describe('a long secret (find-a-long-secret-in-pieces)', () => {
  const json = (n: number) => `{"k":"it's 100%/\\é=","n":1},`.repeat(n);
  const masked = (value: string, text: string) => {
    const mask = new SecretsMask();
    mask.add(value, 'BIG');
    return { text: mask.mask(text), near: mask.nearMissedVariables() };
  };
  const as: [string, (value: string) => string][] = [
    ['as it is', (value) => value],
    ['escaped', (value) => value.replace(/["\\]/g, '\\$&')],
    ['escaped, in a quoted line', (value) => value.replace(/["\\]/g, '\\$&').replace(/'/g, "''")],
    ['in an address', (value) => encodeURIComponent(value)],
    ['in a form', (value) => new URLSearchParams({ v: value }).toString().slice(2)],
  ];

  // One pattern for the whole value threw here, and its message held the value.
  it.each(as)('is masked whole at 50 KB: %s', (_name, print) => {
    const value = `${json(2000)}end`;
    expect(masked(value, `a ${print(value)} b ${print(value)} c`)).toEqual({ text: 'a [redacted BIG] b [redacted BIG] c', near: [] });
  });

  it('is masked when it is only letters and digits, and when a longer one holds it', () => {
    const key = 'aB3xYz9q'.repeat(6000);
    expect(masked(key, `x ${key}.`).text).toBe('x [redacted BIG].');
    const mask = new SecretsMask();
    mask.add(key, 'KEY');
    mask.add(`${key}-2`, 'KEY2');
    expect(mask.mask(`${key}-2 ${key}`)).toBe('[redacted KEY2] [redacted KEY]');
  });

  it('is found in another case or spacing, and reported as such', () => {
    const value = `${json(100)}end`;
    expect(masked(value, value.toUpperCase().replaceAll(' ', '\n  '))).toEqual({ text: '[redacted BIG]', near: ['BIG'] });
  });

  it('reports a value whose last space the page ran longer', () => {
    expect(masked('x ', 'x  y')).toEqual({ text: '[redacted BIG]y', near: ['BIG'] });
  });

  it('is not found where only its beginning is, and is found just after that', () => {
    const value = `${'ab'.repeat(400)}c`;
    expect(masked(value, 'ab'.repeat(500)).text).toBe('ab'.repeat(500));
    expect(masked(value, `ababab${value}`).text).toBe('ababab[redacted BIG]');
  });

  it('is cut where a piece has one end only', () => {
    const value = `${'x'.repeat(497)}%2525a${'y'.repeat(490)}    z`;
    const pieces = piecesOf(value);
    expect(pieces.join('')).toBe(value);
    expect(pieces.map((piece) => piece.length)).toEqual([503, 495]);
    for (const text of [value, encodeURIComponent(value)]) expect(masked(value, text).text).toBe('[redacted BIG]');
    const spaced = `${'x'.repeat(498)}    z`;
    expect(piecesOf(spaced)).toEqual([`${'x'.repeat(498)}    `, 'z']);
    expect(masked(spaced, `${'x'.repeat(498)} z`).text).toBe('[redacted BIG]');
  });

  it('never prints a value it cannot look for', () => {
    const value = `%${'25'.repeat(20_000)}`;
    const mask = new SecretsMask();
    mask.add(value, 'ODD');
    expect(() => mask.mask('a page')).toThrow(/^The value of \[redacted ODD\] cannot be masked: it is too long for its characters\. Use a shorter one\.$/);
  });
});
