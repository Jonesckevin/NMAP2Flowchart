#!/usr/bin/env node
/**
 * Guards the shape of the built frontend.
 *
 * The import worker used to ship React and every OS logo because it reached the
 * icon registry for one function, and the main entry used to preload the XML
 * parser for a fallback almost nobody runs. Both are easy to reintroduce with an
 * innocent-looking import, so the build fails here instead of growing quietly.
 *
 *   node scripts/check-bundles.mjs          # after `vite build`
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ASSETS = path.join(DIST, 'assets');

/** KiB budgets. Deliberately loose: they catch a regression, not a benchmark. */
const WORKER_MAX_KIB = 120;
const DIST_GZIP_MAX_KIB = 512;

const failures = [];

function fail(message) {
  failures.push(message);
}

function filesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return filesIn(full);
    return [full];
  });
}

if (!existsSync(path.join(DIST, 'index.html')) || !existsSync(ASSETS)) {
  console.error('check-bundles: dist/ is missing – run the frontend build first.');
  process.exit(1);
}

const assets = filesIn(ASSETS);
const kib = (bytes) => Math.round((bytes / 1024) * 10) / 10;

// 1. The worker draws nothing: no React, no SVG, no icon glyphs.
const workers = assets.filter((file) => /import\.worker-.*\.js$/.test(path.basename(file)));
if (workers.length !== 1) {
  fail(`expected exactly one import worker chunk, found ${workers.length}`);
}
for (const worker of workers) {
  const code = readFileSync(worker, 'utf8');
  const name = path.basename(worker);
  if (/react-jsx-runtime|jsx-runtime\.production/.test(code)) {
    fail(`${name} pulled React in – the worker must not reach a React module (icons/registry.tsx is the usual culprit)`);
  }
  if (/viewBox|<svg/.test(code)) {
    fail(`${name} embeds SVG markup – icon glyphs and OS logos belong to the editor, not the worker`);
  }
  const size = Buffer.byteLength(code);
  if (size > WORKER_MAX_KIB * 1024) {
    fail(`${name} is ${kib(size)} KiB, over the ${WORKER_MAX_KIB} KiB budget`);
  }
  console.log(`worker  ${name}  ${kib(size)} KiB`);
}

// 2. The XML parser is demand-loaded for draw.io files and the inline fallback.
const index = readFileSync(path.join(DIST, 'index.html'), 'utf8');
const eager = [...index.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((match) => match[1]);
for (const pattern of [/xml-parser-/, /drawioFile-/, /runImport-/]) {
  const hit = eager.find((file) => pattern.test(file));
  if (hit) fail(`index.html loads ${hit} eagerly – that chunk must stay behind a dynamic import`);
}
console.log(`first load: ${eager.length} scripts + preloads`);

// 3. Whole-payload budget, measured the way a browser downloads it.
let raw = 0;
let gzipped = 0;
for (const file of filesIn(DIST)) {
  const bytes = readFileSync(file);
  raw += bytes.length;
  gzipped += gzipSync(bytes).length;
}
const gzipKib = kib(gzipped);
if (gzipKib > DIST_GZIP_MAX_KIB) {
  fail(`dist/ is ${gzipKib} KiB gzipped, over the ${DIST_GZIP_MAX_KIB} KiB budget`);
}
console.log(`dist    ${kib(raw)} KiB raw · ${gzipKib} KiB gzipped`);

if (failures.length > 0) {
  console.error('\ncheck-bundles failed:');
  for (const message of failures) console.error(`  • ${message}`);
  process.exit(1);
}
