#!/usr/bin/env node
'use strict';
// Builds the ChatGPT plugin ZIP from catalog/openai (spec 2026-12-11-openai-catalog-prep §9).
// Usage: node scripts/build-openai-plugin-zip.js --video https://…   → catalog/openai/dist/linguistpro.zip
// The demo video URL is filled in at build time; reviewer credentials never go into the ZIP (dashboard form only).
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const ROOT = path.join(__dirname, '..', 'catalog', 'openai');
const PLACEHOLDER = 'https://REPLACE-WITH-THE-DEMO-VIDEO-URL';

function packageFiles(video) {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  plugin.extensions['com.openai'].review.demo_recording_url = video;
  return {
    'plugin.json': JSON.stringify(plugin, null, 2) + '\n',
    'mcp.json': fs.readFileSync(path.join(ROOT, 'mcp.json')),
    'assets/logo.png': fs.readFileSync(path.join(ROOT, 'assets', 'logo.png')),
  };
}

async function build(video, out = path.join(ROOT, 'dist', 'linguistpro.zip')) {
  if (!/^https:\/\/[^\s]+$/.test(String(video || '')) || video === PLACEHOLDER) throw new Error('Pass --video https://… (the demo recording reviewers can open).');
  const zip = new JSZip();
  for (const [name, body] of Object.entries(packageFiles(video))) zip.file(name, body);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return out;
}

if (require.main === module) {
  const i = process.argv.indexOf('--video');
  build(i > 0 ? process.argv[i + 1] : '').then(p => console.log('Built ' + p), e => { console.error(e.message); process.exit(1); });
}
module.exports = { build, packageFiles, PLACEHOLDER };
