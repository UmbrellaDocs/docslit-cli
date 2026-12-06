import { load, dump, JSON_SCHEMA } from 'js-yaml';

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const BOM_RE = /^\uFEFF/;

function stripBom(raw) {
  return BOM_RE.test(raw) ? raw.slice(1) : raw;
}

/**
 * Invalid frontmatter in a page. `line` is the line in the whole file (the opening `---` is
 * line 1) and `fix` a suggestion; `file` is set by callers that know the path. The CLI prints
 * the message without a stack trace (`userError`).
 */
export class FrontmatterError extends Error {
  constructor(message, { line = null, fix = null, file = null } = {}) {
    super(message);
    this.name = 'FrontmatterError';
    this.line = line;
    this.fix = fix;
    this.file = file;
    this.userError = true;
  }

  /** The same error, its message prefixed with the file it came from. */
  withFile(file) {
    if (this.file || !file) return this;
    const e = new FrontmatterError(`${file}: ${this.message}`, { line: this.line, fix: this.fix, file });
    e.reason = this.message;
    return e;
  }
}

// `key: value` where the unquoted value itself contains ": " (YAML reads it as a nested mapping).
const UNQUOTED_COLON_RE = /^(\s*[A-Za-z0-9_-]+):\s+((?!["'[{|>]).*:\s.*)$/;

function yamlError(e, yaml) {
  const yamlLine = e?.mark?.line;
  const line = Number.isInteger(yamlLine) ? yamlLine + 2 : null;
  const reason = String(e?.reason || e?.message || 'invalid YAML').replace(/\s*\(\d+:\d+\)$/, '');
  const lines = yaml.split(/\r?\n/);
  // js-yaml can report the line after the culprit; look at that line and the one before.
  for (const [i, text] of [[yamlLine, lines[yamlLine]], [yamlLine - 1, lines[yamlLine - 1]]]) {
    const m = UNQUOTED_COLON_RE.exec(text || '');
    if (m) {
      const key = m[1].trim();
      return new FrontmatterError(`Invalid frontmatter on line ${i + 2}: the value of "${key}" contains ": " and is not quoted`, {
        line: i + 2, fix: `Quote the value: ${key}: ${JSON.stringify(m[2].trim())}`,
      });
    }
  }
  const fix = 'Fix the YAML between the --- lines: one `key: value` per line, with consistent indentation.';
  return new FrontmatterError(`Invalid frontmatter${line ? ` on line ${line}` : ''}: ${reason}`, { line, fix });
}

/** Split off a frontmatter block without parsing it: { yaml, content }; yaml is null when absent. */
export function splitFrontmatter(raw) {
  const src = stripBom(raw);
  const match = src.match(FRONTMATTER_RE);
  return match ? { yaml: match[1], content: match[2] } : { yaml: null, content: src };
}

export function parseFrontmatter(raw) {
  const { yaml, content } = splitFrontmatter(raw);
  if (yaml === null) return { data: {}, content };

  let data;
  try {
    data = load(yaml, { schema: JSON_SCHEMA });
  } catch (e) {
    throw yamlError(e, yaml);
  }
  if (data != null && (typeof data !== 'object' || Array.isArray(data))) {
    throw new FrontmatterError('Frontmatter must be a YAML mapping of `key: value` lines', {
      line: 2, fix: 'Write the frontmatter as `key: value` lines, such as `title: My page`.',
    });
  }
  return { data: data ?? {}, content };
}

export function stringifyFrontmatter(content, data) {
  if (!data || typeof data !== 'object' || !Object.keys(data).length) return content;
  return `---\n${dump(data, { lineWidth: -1, noRefs: true })}---\n${content}`;
}

function matter(raw) {
  return parseFrontmatter(raw);
}
matter.stringify = stringifyFrontmatter;

export default matter;

/** Plain text of the first ATX `# ` H1 in a Markdown body (outside fenced code), or null. */
export function titleFromMarkdown(body) {
  let fence = null;
  for (const line of String(body || '').split(/\r?\n/)) {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const m = line.match(/^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/);
    if (!m) continue;
    const text = m[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(\*|_)(.+?)\1/g, '$2')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) return text;
  }
  return null;
}
