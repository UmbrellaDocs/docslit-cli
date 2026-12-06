/**
 * Worker thread: parse pages (Markdown → HTML) for src/parse-pool.js.
 *
 * workerData: { config, cwd }   the loaded docslit.json, for the per-process parser state
 *             (math options, Python API index) that loadConfig() sets up on the main thread
 * in:  { index, job: { id, mdPath, raw, parseOpts }, incremental }
 * out: { index, result: { id, meta, html, preprocessedMarkdown } | null, warnings, highlights }
 *      result is null when the parse threw: the main thread parses that page itself, so
 *      errors read exactly as they do without workers.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { setMathConfig } from '../math.js';
import { initPythonApi } from '../api-python/site.js';
import {
  recordHighlightsInsteadOfSaving, takeNewHighlights, loadHighlightCache, primeHighlightCache,
  setDeferGrammars, takeGrammarMiss,
} from '../highlighter.js';
import { parsePageWithCache } from '../build-helpers.js';

recordHighlightsInsteadOfSaving();
await loadHighlightCache();
primeHighlightCache(workerData.highlights || []);
setMathConfig(workerData.config.math);
await initPythonApi(workerData.config, workerData.cwd);

async function parse(job, incremental, warnings) {
  const parsed = await parsePageWithCache({
    ...job,
    parseOpts: { ...job.parseOpts, onWarning: (w) => warnings.push(w) },
    incremental,
  });
  return { id: parsed.id, meta: parsed.meta, html: parsed.html, preprocessedMarkdown: parsed.preprocessedMarkdown };
}

parentPort.on('message', async ({ index, job, incremental }) => {
  let warnings = [];
  let result = null;
  try {
    // An incremental parse writes the page cache, so it never runs with deferred grammars.
    if (!incremental) {
      setDeferGrammars(true);
      takeGrammarMiss();
      try { result = await parse(job, false, warnings); } finally { setDeferGrammars(false); }
      if (takeGrammarMiss()) { result = null; warnings = []; }
    }
    if (!result) result = await parse(job, incremental, warnings);
  } catch { /* the main thread re-parses this page and reports the error */ }
  parentPort.postMessage({ index, result, warnings: result ? warnings : [], highlights: takeNewHighlights() });
});
parentPort.postMessage({ ready: true });
