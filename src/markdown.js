import path from 'node:path';
import matter, { titleFromMarkdown, FrontmatterError } from './frontmatter.js';
import { preprocessDoc, assertNoPreprocessErrors } from './preprocess.js';
import { renderMarkdown } from './unified.js';
import { ensureLangs } from './highlighter.js';
import { findMathErrors } from './math.js';
import { cleanNotationForMarkdown } from './code-meta.js';
import { hasPythonApi, expandPythonApi } from './api-python/site.js';

function getVersionSlug(meta, opts) {
  if (meta?.versionSlug) return String(meta.versionSlug);
  if (opts.versionSlug) return String(opts.versionSlug);
  const version = opts.globalAttributes?.DOCSLIT_VERSION;
  if (version && version !== 'unversioned') return String(version);
  return null;
}

export async function parseDoc(rawContent, opts = {}) {
  let meta, rawBody;
  try {
    ({ data: meta, content: rawBody } = matter(rawContent));
  } catch (e) {
    throw e instanceof FrontmatterError && opts.pagePath ? e.withFile(path.relative(process.cwd(), opts.pagePath)) : e;
  }
  // The H1 fills in a missing title for navigation and <title>, but it is not
  // authored frontmatter, so it stays out of the Markdown copy (see below).
  let derivedTitle = false;
  if (!(typeof meta.title === 'string' ? meta.title.trim() : meta.title)) {
    const h1 = titleFromMarkdown(rawBody);
    if (h1) { meta.title = h1; derivedTitle = true; }
  }
  // Python API reference: `::: id` directives and [text][pkg.Obj] links (no-op unless python.packages is set)
  const body = hasPythonApi() ? expandPythonApi(rawBody, {
    warn: typeof opts.onWarning === 'function' ? (w) => opts.onWarning({ ...w, file: opts.pagePath || null, line: w.line + (rawContent.split('\n').length - rawBody.split('\n').length) }) : null,
  }) : rawBody;
  const preprocess = await preprocessDoc({
    rawBody: body,
    docsRoot: opts.docsRoot || '',
    pagePath: opts.pagePath || null,
    globalAttributes: opts.globalAttributes || {},
    pageAttributes: meta.attributes || {},
    readFile: opts.readFile,
    pathExists: opts.pathExists,
    strictFsSafety: opts.strictFsSafety !== false,
    projectRoot: opts.projectRoot || null,
    onDependencyRead: opts.onDependencyRead,
  });
  assertNoPreprocessErrors(preprocess);
  if (typeof opts.onWarning === 'function') {
    // Invalid TeX otherwise builds silently (a katex-error span). Line is body-relative
    // plus the frontmatter height; includes above the math can shift it slightly.
    const fmLines = rawContent.split('\n').length - body.split('\n').length;
    for (const e of findMathErrors(preprocess.content)) {
      opts.onWarning({ code: 'math-invalid', file: opts.pagePath || null, line: e.line + fmLines, message: `Invalid math: ${e.message}` });
    }
  }
  await ensureLangs(preprocess.content);
  const versionSlug = getVersionSlug(meta, opts);
  const renderMeta = {
    ...meta,
    ...(opts.pagePath ? { pagePath: opts.pagePath } : {}),
    ...(typeof opts.onWarning === 'function' ? { __onWarning: opts.onWarning } : {}),
    ...(versionSlug ? { versionSlug } : {}),
    ...(versionSlug && opts.basePath ? { basePath: opts.basePath } : {}),
  };
  const html = await renderMarkdown(preprocess.content, preprocess.passBlocks || [], renderMeta);
  const mdSource = cleanNotationForMarkdown(preprocess.agentContent ?? preprocess.content);
  let authoredMeta = meta || {};
  if (derivedTitle) {
    const { title: _derived, ...rest } = authoredMeta;
    authoredMeta = rest;
  }
  const preprocessedMarkdown = Object.keys(authoredMeta).length
    ? matter.stringify(mdSource, authoredMeta)
    : mdSource;
  return { meta, html, preprocess, preprocessedMarkdown };
}
