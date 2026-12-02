/**
 * The docs-reading prompts shared by `docslit mcp <url>` and the generated
 * dist/mcp-server.js. Self-contained (no imports, no module state) so the build
 * can inline it with `buildDocsPrompts.toString()`; that keeps both servers'
 * prompt text identical.
 *
 * `where` is a noun phrase naming the docs, e.g. "the documentation at https://docs.example.com".
 * Returns [{ name, description, arguments, get(args) -> { description, messages } }].
 */
export function buildDocsPrompts(where) {
  const make = (name, argName, argDescription, description, intro) => ({
    name,
    description,
    arguments: [{ name: argName, description: argDescription, required: true }],
    get(args) {
      return { description, messages: [{ role: 'user', content: { type: 'text', text: intro(String((args || {})[argName])) } }] };
    },
  });
  return [
    make('answer_from_docs', 'question', 'The question to answer from the docs.', `Answer a question using only ${where}, with citations.`, (q) =>
      `Answer this question using only ${where}:\n\n${q}\n\nFirst call search_docs with the key terms of the question. Then call get_page on the best hits and read them. Answer only from those pages and cite the URL of each page you used. If the docs do not cover the question, say so plainly instead of guessing.`),
    make('implement_with_docs', 'task', 'The implementation task.', `Implement a task by following ${where} exactly.`, (t) =>
      `Implement this task using ${where}:\n\n${t}\n\nFirst call search_docs to find the relevant pages. Then call get_code_examples on those pages (and get_page where you need the surrounding text) before you write any code. Follow the documented APIs, option names and signatures exactly, and do not invent ones the docs do not show. Cite the URL of each page you relied on. If the docs do not cover part of the task, say so.`),
  ];
}
