/**
 * Extract fenced code blocks from a Markdown page.
 *
 * Self-contained on purpose: no imports and no references to module state, so
 * the generated dist/mcp-server.js can inline it with `extractCodeExamples.toString()`.
 *
 * Returns [{ language, code, title, meta }]. `language` is the first info-string
 * word ('' if none), `meta` the rest of the info string, `title` the value of
 * title="..." / title=... in the info string (or null).
 */
export function extractCodeExamples(markdown) {
  let text = String(markdown == null ? '' : markdown).replace(/\r\n?/g, '\n');
  if (/^---[ \t]*\n/.test(text)) {
    const end = text.slice(4).search(/^---[ \t]*$/m);
    if (end !== -1) text = text.slice(4 + end).replace(/^---[ \t]*\n?/, '');
  }
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
    if (!open || (open[2][0] === '`' && open[3].includes('`'))) continue;
    const indent = open[1].length;
    const ch = open[2][0];
    const len = open[2].length;
    const info = open[3].trim();
    const body = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = lines[j].match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === ch && close[1].length >= len) break;
      body.push(lines[j].replace(new RegExp(`^ {0,${indent}}`), ''));
    }
    if (j >= lines.length && body[body.length - 1] === '') body.pop(); // unclosed: drop the file's final newline
    i = j; // resume after the closing fence (or EOF when unclosed)
    const m = info.match(/^(\S*)\s*(.*)$/);
    const first = m[1].includes('=') ? '' : m[1];
    const meta = m[1].includes('=') ? info : m[2];
    const t = info.match(/\btitle=(?:"([^"]*)"|'([^']*)'|(\S+))/);
    out.push({ language: first, code: body.join('\n'), title: t ? (t[1] ?? t[2] ?? t[3]) : null, meta });
  }
  return out;
}
