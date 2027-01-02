const ENV_PLACEHOLDER = /\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export class MissingEnvError extends Error {
  /** `whose` says what referenced it, when the reader could not tell from the name. */
  constructor(readonly variable: string, whose = '') {
    super(
      `${whose}Environment variable ${variable} is referenced via {{env.${variable}}} but is not set. ` +
        `Export it before running, e.g. \`export ${variable}=...\`.`,
    );
    this.name = 'MissingEnvError';
  }
}

type EnvSource = Record<string, string | undefined>;

/** Substitutes `{{env.VAR}}` placeholders from the environment. Throws MissingEnvError on unset vars. */
export function substituteEnv(text: string, env: EnvSource = process.env): string {
  return text.replace(ENV_PLACEHOLDER, (_match, name: string) => {
    const value = env[name];
    if (value === undefined) {
      throw new MissingEnvError(name);
    }
    return value;
  });
}

/** Returns the names of all env vars referenced by `{{env.VAR}}` placeholders in `text`. */
export function referencedEnvVars(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(ENV_PLACEHOLDER)) {
    if (match[1]) names.add(match[1]);
  }
  return [...names];
}

/**
 * Rewrites every `{{env.NAME}}` as the label the mask gives NAME's value (design
 * ask-the-judge-about-the-step, D1), for text the judge reads.
 *
 * The mask replaces values, and a placeholder is not a value: it names one. So a
 * step saying `{{env.TEST_OTHER}}` reached the judge as written while the page
 * read `[redacted TEST_EMAIL]`, and the judge accepted an executor's claim that
 * the two were the same — every time, on the inputs captured from a live run.
 * In one vocabulary the difference is on the surface.
 *
 * Lives beside `ENV_PLACEHOLDER` and `redactionLabel` so the definition of a
 * placeholder and the definition of a label cannot drift apart (#66 found two
 * regexes for "a placeholder" that already disagreed). Never applied to what the
 * executor reads: it must type the placeholder for the value to be substituted.
 */
export function placeholdersAsLabels(text: string): string {
  return text.replace(ENV_PLACEHOLDER, (_match, name: string) => redactionLabel(name));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** How the snapshot prints text, one character at a time. */
type Printed = (char: string) => string;

const bare: Printed = (char) => char;
const escaped: Printed = (char) => (char === '"' || char === '\\' ? `\\${char}` : char);

/**
 * The ways an accessibility snapshot prints a value (design
 * mask-a-secret-the-snapshot-escaped, D1): as it is; with `"` and `\` escaped,
 * in a name or in text YAML has to quote; and either of them with `'` doubled,
 * in a name on a line YAML quotes whole, as it does one holding `: `. The first
 * of those two is a name that starts and ends with `/`, which is not escaped.
 */
const PRINTED: readonly Printed[] = [bare, escaped, doubled(bare), doubled(escaped)];

function doubled(print: Printed): Printed {
  return (char) => (char === "'" ? "''" : print(char));
}

/**
 * The comparison the mask makes (design say-when-the-page-reformatted-a-secret,
 * D1): the value itself, case-insensitively, with each run of whitespace matched
 * as a run of whitespace. It is the normalization this codebase already applies
 * in the other direction — deciding whether a typed value came from the page
 * (spec agentic-execution) — and it is deliberately the whole rule. A value the
 * application re-encodes or hashes produces a string no comparison here can
 * recognise, and enumerating transforms would imply a completeness this cannot
 * have.
 */
export function secretPattern(secret: string, print: Printed = bare): RegExp {
  return new RegExp(sourceOf(secret, print, '\\s+'), 'gi');
}

/** Characters of a value in one pattern. A whole one stops compiling at some six thousand (#251). */
const PIECE = 500;

/**
 * A value cut into pieces, each small enough for a pattern of its own (design
 * find-a-long-secret-in-pieces, D1). One pattern for the whole of a long value
 * does not compile, and the error the engine throws prints it.
 *
 * Each piece is matched where the one before it ended, so a piece must have one
 * end only. A `%` is the one character that can leave two, as itself or as `%25`,
 * and only while nothing but `25` repeated has followed it; no cut is made there,
 * nor inside a run of spaces, which is compared as one (D2).
 */
export function piecesOf(value: string): string[] {
  const chars = [...value];
  const pieces: string[] = [];
  let from = 0;
  // How a `%` stands with only `25` repeated after it: 1 after the `%` or a `5`, 2 after a `2`.
  let open = 0;
  for (const [at, char] of chars.entries()) {
    if (char === '%') open = 1;
    else if (open === 1 && char === '2') open = 2;
    else if (open === 2 && char === '5') open = 1;
    else open = 0;
    const next = chars[at + 1];
    if (next === undefined || at + 1 - from < PIECE || open > 0) continue;
    if (/\s/.test(char) && /\s/.test(next)) continue;
    pieces.push(chars.slice(from, at + 1).join(''));
    from = at + 1;
  }
  return [...pieces, chars.slice(from).join('')];
}

/** Where the pieces end when they match one after another from `at`, or -1. */
function endOf(text: string, pieces: readonly RegExp[], at: number): number {
  let end = at;
  for (const piece of pieces) {
    piece.lastIndex = end;
    if (!piece.test(text)) return -1;
    end = piece.lastIndex;
  }
  return end;
}

/**
 * Each character as the snapshot prints it, or as an address encodes it (design
 * mask-a-secret-in-an-address, D1). Which ones are encoded depends on the part
 * of the address and on who wrote it, so any may be; and the snapshot escapes
 * the address it shows, so both are decided for each character, never for the
 * whole. Every alternative but a run of spaces has a fixed length, and no two
 * match the same text, so the ways to match do not multiply along a page (D2).
 */
function sourceOf(secret: string, print: Printed, spaces?: string): string {
  return secret.replace(/\s+|[^\sA-Za-z0-9]/gu, (run) => {
    const encoded = [...run].map((char) => `(?:${addressForms(char).join('|')})`).join('');
    return `(?:${/\s/.test(run) ? (spaces ?? run) : escapeRegExp(print(run))}|${encoded})`;
  });
}

/** What the browser writes for a character in an address, beside the character. */
function addressForms(char: string): string[] {
  // One alternative for both cases of a hex digit: without regard to case, two
  // would match the same text, and a run of them would double the paths each time.
  const encoded = Buffer.from(char, 'utf8')
    .toString('hex')
    .replace(/../g, '%$&')
    .replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`);
  return [
    encoded,
    // A form sends a space as `+`, and a path turns `\` into `/`.
    ...(char === ' ' ? ['\\+'] : []),
    ...(char === '\\' ? ['/'] : []),
  ];
}

/**
 * What a redaction starts with. Exported for the one place that must recognise a
 * label rather than produce one: a typed value containing it is refused, since it
 * can only have been copied from masked text (design
 * label-a-redaction-with-its-variable, D3).
 */
export const REDACTION_PREFIX = '[redacted';

/**
 * The text that replaces a registered value (design D1). It names the variable
 * and nothing derived from the value — no length, no prefix, no hash — so two
 * redactions of one secret read the same and two different secrets read
 * differently. That is all masking preserves, and it is what a judgment needs:
 * with one shared `***`, a step verifying one secret passed against any other.
 */
export function redactionLabel(name?: string): string {
  return name === undefined ? `${REDACTION_PREFIX}]` : `${REDACTION_PREFIX} ${name}]`;
}

const LABEL = /\[redacted ([A-Za-z_][A-Za-z0-9_]*)\]/g;

/**
 * The variable names of every redaction label in `text`, as `redactionLabel`
 * writes them. Unnamed labels (`[redacted]`) carry no name and are not returned.
 */
export function labelledVariables(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(LABEL)) if (match[1]) names.add(match[1]);
  return [...names];
}

/** A registered value, the pattern that finds it and its label, built once per value. */
interface CompiledSecret {
  value: string;
  /** Finds where the value may start: its first piece. */
  pattern: RegExp;
  /** What must follow the first piece, each from where the last one ended. */
  rest: RegExp[];
  /** Every piece with the case and the spacing as supplied: what they match, the application did not reformat. */
  exact: RegExp[];
  label: string;
}

function compile(secrets: Iterable<string>, names?: ReadonlyMap<string, string>): CompiledSecret[] {
  return [...secrets].filter(Boolean).flatMap((value) => {
    const forms = new Map<string, Printed>();
    for (const print of PRINTED) {
      const form = [...value].map(print).join('');
      if (!forms.has(form)) forms.set(form, print);
    }
    // The label comes from the registered value, never from the text matched
    // (design D2): an uppercased echo and a percent-encoded URL are the same
    // secret, and must read as the same secret.
    const label = redactionLabel(names?.get(value));
    const [first, ...others] = piecesOf(value);
    return [...forms.values()].map((print) => ({
      value,
      pattern: secretPattern(first!, print),
      rest: others.map((piece) => new RegExp(sourceOf(piece, print, '\\s+'), 'iy')),
      exact: [first!, ...others].map((piece) => new RegExp(sourceOf(piece, print), 'y')),
      label,
    }));
  });
}

/** Every place the value is in `text`, none overlapping another. */
function* placesOf(text: string, { pattern, rest }: CompiledSecret): Generator<{ start: number; end: number }> {
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const start = match.index;
    const end = endOf(text, rest, start + match[0].length);
    if (end !== -1) yield { start, end };
    // The rest not being there says nothing about a start inside the first piece.
    pattern.lastIndex = end === -1 ? start + 1 : end;
  }
}

/** A secret's place in a text. */
interface Found {
  start: number;
  end: number;
  text: string;
  /** 2 for the value as supplied, 1 for it printed or encoded, 0 for it in another case or spacing. */
  likeness: 0 | 1 | 2;
  secret: CompiledSecret;
}

/**
 * Every secret is looked for in the text as it came, and what was found decides
 * between two that overlap, never the order they are looked for in (design
 * mask-a-secret-in-an-address, D4): the longer one, so `demo` never masks inside
 * `demo123`, and of two as long the one the text is most like. What either
 * covers is redacted.
 */
function maskCompiled(
  text: string,
  compiled: readonly CompiledSecret[],
  onNearMiss?: (secret: string, found: string) => void,
): string {
  const all: Found[] = [];
  for (const secret of compiled) {
    try {
      for (const { start, end } of placesOf(text, secret)) {
        const found = text.slice(start, end);
        const likeness = found === secret.value ? 2 : endOf(found, secret.exact, 0) === found.length ? 1 : 0;
        all.push({ start, end, text: found, likeness, secret });
      }
    } catch {
      // The engine's message holds the pattern, which is the value.
      throw new Error(`The value of ${secret.label} cannot be masked: it is too long for its characters. Use a shorter one.`);
    }
  }
  if (all.length === 0) return text;
  all.sort((a, b) => a.start - b.start);

  let masked = '';
  let from = 0;
  for (let i = 0; i < all.length; ) {
    let best = all[i]!;
    const { start } = best;
    let { end } = best;
    for (i++; i < all.length && all[i]!.start < end; i++) {
      const other = all[i]!;
      end = Math.max(end, other.end);
      if (other.text.length > best.text.length || (other.text.length === best.text.length && other.likeness > best.likeness)) {
        best = other;
      }
    }
    if (best.likeness === 0) onNearMiss?.(best.secret.value, best.text);
    masked += text.slice(from, start) + best.secret.label;
    from = end;
  }
  return masked + text.slice(from);
}

/**
 * Replaces every occurrence of each secret value with an unnamed label,
 * `[redacted]`, having no names to give it — `SecretsMask` is what labels by
 * variable. Empty values are ignored. `onNearMiss` is called with the registered value whenever the text
 * replaced differs from it in case or spacing — i.e. the application reformatted it.
 */
export function maskSecrets(
  text: string,
  secrets: Iterable<string>,
  onNearMiss?: (secret: string, found: string) => void,
): string {
  return maskCompiled(text, compile(secrets), onNearMiss);
}

/**
 * Stateful masker: register secret values once (e.g. per test), mask all output channels.
 */
export class SecretsMask {
  private readonly secrets = new Set<string>();
  /** Value -> the `{{env.*}}` variable it came from, so a warning can name it. */
  private readonly names = new Map<string, string>();
  private readonly nearMissed = new Set<string>();
  /** Built on first use after a registration, not on every masked string. */
  private compiled: CompiledSecret[] | undefined;

  /** Registers the current values of the env vars referenced in `text`. Throws MissingEnvError on unset vars. */
  registerFrom(text: string, env: EnvSource = process.env): void {
    for (const name of referencedEnvVars(text)) {
      const value = env[name];
      if (value === undefined) {
        throw new MissingEnvError(name);
      }
      this.add(value, name);
    }
  }

  /** Registers the env vars referenced in `text` that are set: an unset one has no value to leak. */
  registerSetFrom(text: string, env: EnvSource = process.env): void {
    for (const name of referencedEnvVars(text)) this.add(env[name] ?? '', name);
  }

  /**
   * Registers a value. The forms it takes on the way to a prompt, escaped by the
   * snapshot and encoded in an address, are found by its patterns (`compile`).
   * This cannot cover every transform a page might apply; see the README.
   */
  add(value: string, name?: string): void {
    if (!value) return;
    this.secrets.add(value);
    this.compiled = undefined;
    // First name wins: two variables holding the same value are the same secret,
    // and a warning naming either one sends the reader to the same place.
    if (name !== undefined && !this.names.has(value)) this.names.set(value, name);
  }

  mask(text: string): string {
    this.compiled ??= compile(this.secrets, this.names);
    return maskCompiled(text, this.compiled, (secret) => {
      const name = this.names.get(secret);
      if (name !== undefined) this.nearMissed.add(name);
    });
  }

  /**
   * The `{{env.*}}` variables whose value was redacted in a form differing from
   * the one supplied — the case a literal comparison would have missed
   * (design D2). Names only: a caller reporting this must never hold the value.
   */
  nearMissedVariables(): string[] {
    return [...this.nearMissed];
  }

  /**
   * Whether no value is registered — i.e. nothing in the run referenced
   * `{{env.*}}`. Says nothing about which values, so a caller deciding what a
   * report may carry never holds a secret to decide it.
   */
  isEmpty(): boolean {
    return this.secrets.size === 0;
  }
}
