#!/usr/bin/env node
// Static ES-module link check for the shipped extension.
//
// Why this exists: the vm test harness strips every `import` line out of
// analysis.js before executing it, so a broken relative path or a named import
// that the target module does not export passes `npm test` and still kills the
// real page with
//     Failed to load resource: net::ERR_FILE_NOT_FOUND
//     The requested module '...' does not provide an export named '...'
// — which is a black screen, not a failing test. This script parses the real
// module graph the browser will load and fails on either mistake.
//
// Run: node scripts/check-imports.mjs   (wired into `npm run check:imports`)

import { readdir, readFile } from 'node:fs/promises';
import { existsSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));

// Directories that are not part of the extension's runtime module graph.
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'web-ext-artifacts', 'calibration-runs',
  'tmp-ext-test', 'native', 'docs', 'test-results',
]);
// Vendored/minified engine glue: huge, generated, not hand-maintained.
const SKIP_FILES = [/^engine\/stockfish-[^/]+\.js$/];

const problems = [];
let checked = 0;

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(path.join(dir, entry.name), out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      const rel = path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/');
      if (SKIP_FILES.some((re) => re.test(rel))) continue;
      out.push(rel);
    }
  }
  return out;
}

// Strip comments and strings is unnecessary for the patterns we look for, but a
// plain regex over source can false-positive on strings. All import/export
// statements here are at the top of modules, so anchoring on line starts is
// enough and keeps this dependency-free.
function importSpecifiers(src) {
  const specs = [];
  const re = /^[ \t]*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm;
  for (const m of src.matchAll(re)) specs.push({ spec: m[1], statement: m[0] });
  // Bare side-effect imports: import "./x.js";
  const side = /^[ \t]*import\s*["']([^"']+)["']/gm;
  for (const m of src.matchAll(side)) specs.push({ spec: m[1], statement: m[0] });
  return specs;
}

function namedImports(statement) {
  // import { a, b as c } from "..."  → source names a and b
  const brace = statement.match(/\{([\s\S]*?)\}/);
  if (!brace) return null;
  const body = brace[1].trim();
  if (!body) return [];
  return body.split(',').map((part) => {
    const piece = part.trim();
    if (!piece) return null;
    const [sourceName] = piece.split(/\s+as\s+/);
    return sourceName.trim();
  }).filter(Boolean);
}

const exportCache = new Map();

function exportsOf(absFile) {
  if (exportCache.has(absFile)) return exportCache.get(absFile);
  let src = '';
  try { src = readFileSyncSafe(absFile); } catch { src = ''; }
  const names = new Set();
  let star = false;
  const push = (name) => { if (name && name !== '') names.add(name); };

  // export const/let/var x / export function x / export async function x / export class x
  for (const m of src.matchAll(/^[ \t]*export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)) push(m[1]);
  // export default
  if (/^[ \t]*export\s+default\b/m.test(src)) push('default');
  // export { a, b as c } [from "..."]
  for (const m of src.matchAll(/^[ \t]*export\s*\{([\s\S]*?)\}\s*(?:from\s*["'][^"']+["'])?/gm)) {
    for (const part of m[1].split(',')) {
      const piece = part.trim();
      if (!piece) continue;
      const right = piece.split(/\s+as\s+/);
      push((right[1] || right[0]).trim());
    }
  }
  // export * from "..."  (also export * as ns from "...")
  if (/^[ \t]*export\s*\*\s*(?:as\s+[\w$]+\s*)?from\b/m.test(src)) star = true;

  const result = { names, star };
  exportCache.set(absFile, result);
  return result;
}

function readFileSyncSafe(file) { return readFileSync(file, 'utf8'); }

function resolveRelative(fromAbs, spec) {
  const base = path.resolve(path.dirname(fromAbs), spec);
  const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

const files = await walk(root);
for (const rel of files) {
  const abs = path.join(root, rel);
  let src;
  try { src = await readFile(abs, 'utf8'); } catch { continue; }
  for (const { spec, statement } of importSpecifiers(src)) {
    checked++;
    if (!spec.startsWith('.')) continue; // bare specifier: browser resolves via import map/none
    const target = resolveRelative(abs, spec);
    if (!target) {
      problems.push(`${rel}: cannot resolve "${spec}"`);
      continue;
    }
    const isImport = /^[ \t]*import\b/.test(statement);
    if (!isImport) continue; // `export ... from` re-export: existence is enough
    const wanted = namedImports(statement);
    if (!wanted) continue; // namespace or default-only import
    const exports = exportsOf(target);
    if (exports.star) continue;
    for (const name of wanted) {
      if (!exports.names.has(name)) {
        problems.push(`${rel}: "${spec}" does not export "${name}"`);
      }
    }
  }
}

if (problems.length) {
  console.error(`\n${problems.length} module link problem(s) across ${checked} import(s):\n`);
  for (const p of problems) console.error('  ✗ ' + p);
  console.error('\nThe browser will fail to load these modules (ERR_FILE_NOT_FOUND / missing export).');
  process.exit(1);
}
console.log(`Module link check OK (${files.length} files, ${checked} imports).`);
