import { isAlias, isPair, isScalar, parseDocument, visit, type Document, type ErrorCode, type YAMLError } from 'yaml';

/**
 * The reason for each of the library's error codes, in our words (design
 * point-at-the-yaml-error-without-quoting-it, D1). The library's own messages
 * are not used: several are built from the source (a tag, a block scalar
 * header, an escape, a lexer token), so any of them could carry a value
 * written in the file (#224).
 */
const REASONS: Record<ErrorCode, string> = {
  ALIAS_PROPS: 'an alias cannot have an anchor or a tag',
  BAD_ALIAS: 'an alias is not valid here',
  BAD_COLLECTION_TYPE: 'a tag does not match the collection it is on',
  BAD_DIRECTIVE: 'a % directive is not supported',
  BAD_DQ_ESCAPE: 'a double-quoted text has an invalid escape sequence',
  BAD_INDENT: 'the indentation is wrong',
  BAD_PROP_ORDER: 'an anchor or tag is in the wrong place',
  BAD_SCALAR_START: 'a plain value starts with a reserved character; quote it',
  BLOCK_AS_IMPLICIT_KEY: 'a value holds a ": " that starts a nested mapping; quote the value',
  BLOCK_IN_FLOW: 'a block is inside a [ ] or { } collection',
  DUPLICATE_KEY: 'a key is set twice in the same mapping',
  IMPOSSIBLE: 'the parser reached a state it does not expect',
  KEY_OVER_1024_CHARS: 'an implicit key is longer than 1024 characters',
  MISSING_CHAR: 'a closing character is missing (a quote, ] or })',
  MULTILINE_IMPLICIT_KEY: 'a key runs over more than one line',
  MULTIPLE_ANCHORS: 'a node has more than one anchor',
  MULTIPLE_DOCS: 'the file holds more than one document',
  MULTIPLE_TAGS: 'a node has more than one tag',
  NON_STRING_KEY: 'a key is not text',
  RESOURCE_EXHAUSTION: 'aliases expand beyond the allowed size',
  TAB_AS_INDENT: 'a tab is used for indentation; use spaces',
  TAG_RESOLVE_FAILED: 'a tag (!name) is not known, so its value is lost; quote a value that starts with !',
  UNEXPECTED_TOKEN: 'a character or token is not valid here',
};

const UNKNOWN_REASON = 'the file is not valid YAML';

/** The line and column of an offset, 1-based as the library prints them. */
function position(raw: string, offset: number): { line: number; column: number } {
  const before = raw.slice(0, offset);
  return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}

function located(raw: string, offset: number): string {
  const { line, column } = position(raw, offset);
  return `line ${line}, column ${column}`;
}

function describe(raw: string, problem: YAMLError): string {
  return `at ${located(raw, problem.pos[0])}: ${REASONS[problem.code] ?? UNKNOWN_REASON}`;
}

/** The first alias whose anchor is not set before it, the only way `toJS` throws on a parsed document. */
function unresolvedAliasOffset(doc: Document): number | undefined {
  let offset: number | undefined;
  visit(doc, {
    Alias(_key, node) {
      if (isAlias(node) && node.resolve(doc) === undefined) {
        offset = node.range?.[0];
        return visit.BREAK;
      }
    },
  });
  return offset;
}

/** The fields holding sentences people write, in a test file and in an `auth` recipe. */
const SENTENCE_FIELDS: ReadonlySet<string> = new Set(['summary', 'setup', 'steps', 'verify']);

/** A sentence a YAML comment cut short (design say-when-a-comment-cuts-a-step, D1). */
export interface CutText {
  /** The field it is in, or is an entry of. */
  field: string;
  /** 1-based position in the field's list; absent for a field that holds one sentence. */
  index?: number;
  /** Where the `#` is. */
  line: number;
  column: number;
}

/**
 * The sentences ` #` cut: in YAML it starts a comment inside an unquoted value
 * too, so `verify the button "Refund order #BP-1001"` loses its number and
 * nothing fails (#261). Told from a comment somebody meant by either of two
 * signs: the `#` is glued to what follows it, or a double quote is left open.
 */
function cutTexts(doc: Document, raw: string): CutText[] {
  const cuts: CutText[] = [];
  visit(doc, {
    Scalar(key, node, ancestors) {
      if (key === 'key' || node.type !== 'PLAIN' || typeof node.value !== 'string' || !node.range) return;
      const field = ancestors.filter((ancestor) => isPair(ancestor)).at(-1);
      const name = isPair(field) && isScalar(field.key) ? String(field.key.value) : '';
      if (!SENTENCE_FIELDS.has(name)) return;
      const end = node.range[1];
      // At most the rest of one line: a comment on the next line cuts nothing.
      const comment = /^[ \t]+#(.?)/.exec(raw.slice(end, (raw.indexOf('\n', end) + 1 || raw.length + 1) - 1));
      if (!comment) return;
      const glued = /[^\s#]/.test(comment[1]!);
      const open = node.value.split('"').length % 2 === 0;
      if (!glued && !open) return;
      const { line, column } = position(raw, end + comment[0].indexOf('#'));
      cuts.push({ field: name, ...(typeof key === 'number' ? { index: key + 1 } : {}), line, column });
    },
  });
  return cuts;
}

export interface ParsedYaml {
  data: unknown;
  /** Sentences a comment cut short, for the caller to report: a test's step is quoted there, a config's is not. */
  cuts: CutText[];
  /** Located warnings, quoting nothing from the file, for the caller to print. */
  warnings: string[];
}

/**
 * Parses YAML, or throws an Error naming the file, the line, the column and a
 * reason, and quoting no text from the file (design
 * point-at-the-yaml-error-without-quoting-it). The library's default message
 * ends with the failing line, which can hold a literal secret, and a test
 * file's message is written into the reports (#224).
 *
 * The library would print its warnings itself, through `process.emitWarning`,
 * with the source in them, so they are returned instead, written the same way
 * as errors (D3).
 */
export function parseYamlOrExplain(raw: string, file: string): ParsedYaml {
  // 'error', not 'silent': 'silent' also drops the multiple-documents error, and
  // a stray `---` then loses the rest of the file. 'error' keeps it, and still
  // stops the library printing warnings, `toJS`'s included, which quote keys.
  const doc = parseDocument(raw, { prettyErrors: false, logLevel: 'error' });
  const error = doc.errors[0];
  if (error) throw new Error(`Invalid YAML in ${file} ${describe(raw, error)}`);
  const warnings = doc.warnings.map((warning) => `${file} ${describe(raw, warning)}`);
  try {
    return { data: doc.toJS(), cuts: cutTexts(doc, raw), warnings };
  } catch {
    // An alias to an anchor that is not set throws here, with the alias's name
    // in its message: `password: *Hunter2` would quote the password. The only
    // other throw is aliases expanding past the library's limit.
    const offset = unresolvedAliasOffset(doc);
    if (offset === undefined) throw new Error(`Invalid YAML in ${file}: ${REASONS.RESOURCE_EXHAUSTION}`);
    throw new Error(
      `Invalid YAML in ${file} at ${located(raw, offset)}: a value starting with * is read as an alias to an anchor that is not set; quote the value`,
    );
  }
}
