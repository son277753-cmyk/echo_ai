'use strict';
/**
 * Builds the self-contained app bundle in dist/app/: the web front end plus the
 * API core bundled to run in-process (no server). Used by the Android and
 * desktop builds.
 */
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', 'app');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), out, { recursive: true });

esbuild.buildSync({
  entryPoints: [path.join(root, 'client', 'local.js')],
  outfile: path.join(out, 'local-api.js'),
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100'],
  legalComments: 'none',
});

const indexFile = path.join(out, 'index.html');
const html = fs.readFileSync(indexFile, 'utf8');
if (!html.includes('<script src="app.js"></script>')) throw new Error('index.html: app.js script tag not found');
fs.writeFileSync(indexFile, html.replace('<script src="app.js"></script>', '<script src="local-api.js"></script>\n  <script src="app.js"></script>'));

console.log(`App bundle written to ${path.relative(root, out)}`);
