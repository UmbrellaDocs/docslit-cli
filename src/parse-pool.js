/**
 * Parse a site's pages, in worker threads when there are enough of them, and enough cores, to
 * pay for the workers' start-up (each one loads the Markdown pipeline, ~0.3 s).
 * Measured on 4 cores: 10-14% faster clean builds from ~70 pages up, 0.2 s slower at 23 pages;
 * on 2 cores no gain at all, because the highlight and OG workers already use the second core.
 *
 * Results come back in job order, and warnings are reported in job order once all pages are
 * parsed, so output and logs do not depend on which worker finished first. A page whose parse
 * throws in a worker (or whose worker dies) is parsed again on the main thread, which raises
 * the same error the build always did.
 */
import { Worker } from 'node:worker_threads';
import os from 'node:os';
import { parsePageWithCache } from './build-helpers.js';
import { primeHighlightCache } from './highlighter.js';
import { mapLimit, DEFAULT_LIMIT } from './concurrency.js';

const workerUrl = new URL('./workers/parse-worker.js', import.meta.url);

/** Fewer pages than this parse on the main thread: worker start-up would cost more than it saves. */
export const PARSE_POOL_MIN_PAGES = 50;
/** Fewer cores than this parse on the main thread. */
export const PARSE_POOL_MIN_CORES = 4;
const MAX_WORKERS = 4;

function coreCount() {
  return typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
}

/** Workers to use for `pages` pages: DOCSLIT_PARSE_WORKERS overrides (0 = never). */
export function parseWorkerCount(pages, { env = process.env, cores = coreCount() } = {}) {
  const forced = env.DOCSLIT_PARSE_WORKERS;
  if (forced !== undefined && forced !== '') return Math.max(0, Math.floor(Number(forced) || 0));
  if (pages < PARSE_POOL_MIN_PAGES || cores < PARSE_POOL_MIN_CORES) return 0;
  return Math.min(cores - 1, MAX_WORKERS);
}

function parseOnMain(job, incremental, onWarning) {
  return parsePageWithCache({ ...job, parseOpts: { ...job.parseOpts, onWarning }, incremental });
}

/**
 * @param {Array<{id: string, mdPath: string, raw: string, parseOpts: object}>} jobs
 *   parseOpts must be cloneable (no functions); onWarning is added here.
 * @param {{config: object, cwd: string, incremental?: boolean, onWarning?: Function,
 *   highlights?: Array<[string, string]>}} options  highlights: cache entries the main thread
 *   already made (from the highlight workers), so parse workers can skip compiling grammars
 */
export async function parsePages(jobs, { config, cwd, incremental = false, onWarning = () => {}, highlights = [] }) {
  const size = Math.min(parseWorkerCount(jobs.length), jobs.length);
  if (size < 1) return mapLimit(jobs, DEFAULT_LIMIT, (job) => parseOnMain(job, incremental, onWarning));

  const results = new Array(jobs.length);
  const warnings = new Array(jobs.length);
  const retry = [];
  let next = 0;

  await new Promise((resolve) => {
    let live = 0;
    const settle = () => { if (live === 0) resolve(); };
    const start = () => {
      let worker;
      try {
        worker = new Worker(workerUrl, { workerData: { config, cwd, highlights } });
      } catch {
        return; // config not cloneable, or workers unavailable: the main thread parses the rest
      }
      live++;
      let current = -1;
      let done = false;
      const feed = () => {
        if (next >= jobs.length) { current = -1; done = true; worker.terminate(); return; }
        current = next++;
        worker.postMessage({ index: current, job: jobs[current], incremental });
      };
      worker.on('message', (msg) => {
        if (msg.ready) return feed();
        if (msg.highlights?.length) primeHighlightCache(msg.highlights);
        if (msg.result) { results[msg.index] = msg.result; warnings[msg.index] = msg.warnings; }
        else retry.push(msg.index);
        feed();
      });
      worker.on('error', () => {
        if (current >= 0) retry.push(current);
        current = -1;
        done = true;
      });
      worker.on('exit', () => {
        if (!done && current >= 0) retry.push(current);
        live--;
        settle();
      });
    };
    for (let i = 0; i < size; i++) start();
    settle();
  });

  // Pages no worker took (all workers failed to start or died) and pages that threw.
  for (let i = next; i < jobs.length; i++) retry.push(i);
  for (const list of warnings) for (const w of list || []) onWarning(w);
  for (const i of retry.sort((a, b) => a - b)) results[i] = await parseOnMain(jobs[i], incremental, onWarning);
  return results;
}
