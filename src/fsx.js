/**
 * The small slice of fs-extra that DocsLit uses, built on node:fs. Default export mirrors
 * fs-extra's shape (promise-based node:fs methods plus the sync ones we call, plus helpers)
 * so call sites read the same: `import fs from './fsx.js'; await fs.outputFile(...)`.
 */
import * as fsp from 'node:fs/promises';
import {
  existsSync, readFileSync, readdirSync, realpathSync, statSync, mkdtempSync, writeFileSync,
  mkdirSync, rmSync, constants,
} from 'node:fs';
import path from 'node:path';
import { pathExists, ensureDir, emptyDir, readJson } from './fs-helpers.js';

export { pathExists, ensureDir, emptyDir, readJson };

export const pathExistsSync = existsSync;

export async function outputFile(file, data, options) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  return fsp.writeFile(file, data, options);
}

export function remove(target) {
  return fsp.rm(target, { recursive: true, force: true });
}

export function readJsonSync(file) {
  const contents = readFileSync(file, 'utf8');
  try {
    return JSON.parse(contents.replace(/^﻿/, ''));
  } catch (err) {
    err.message = `${file}: ${err.message}`;
    throw err;
  }
}

const stringifyJson = (data, options = {}) => JSON.stringify(data, options.replacer ?? null, options.spaces) + (options.EOL ?? '\n');

export function writeJson(file, data, options) {
  return fsp.writeFile(file, stringifyJson(data, options));
}

export function outputJson(file, data, options) {
  return outputFile(file, stringifyJson(data, options));
}

/** Copy a file or directory tree, overwriting existing files (fs-extra `copy` semantics). */
export function copy(src, dest) {
  return fsp.cp(src, dest, { recursive: true, force: true });
}

export default {
  ...fsp,
  constants,
  existsSync, readFileSync, readdirSync, realpathSync, statSync, mkdtempSync, writeFileSync, mkdirSync, rmSync,
  pathExists, pathExistsSync, ensureDir, emptyDir, outputFile, remove,
  readJson, readJsonSync, writeJson, outputJson, copy,
};
