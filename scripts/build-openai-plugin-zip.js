#!/usr/bin/env node
'use strict';
// Builds the ChatGPT plugin ZIP from catalog/openai (spec 2026-12-11-openai-catalog-prep §9).
// Usage: node scripts/build-openai-plugin-zip.js --video https://…   → catalog/openai/dist/linguistpro.zip
//        node scripts/build-openai-plugin-zip.js --draft            → a first upload without the video (the dashboard
//        accepts a partial package; the video must be in before submitting for review)
// The demo video URL is filled in at build time; reviewer credentials never go into the ZIP (dashboard form only).
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const ROOT = path.join(__dirname, '..', 'catalog', 'openai');
const PLACEHOLDER = 'https://REPLACE-WITH-THE-DEMO-VIDEO-URL';

function packageFiles(video) {
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  if (video) plugin.extensions['com.openai'].review.demo_recording_url = video;
  else delete plugin.extensions['com.openai'].review.demo_recording_url;
  return {
    'plugin.json': JSON.stringify(plugin, null, 2).replace(/[^\x00-\x7f]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')) + '\n',
    'mcp.json': fs.readFileSync(path.join(ROOT, 'mcp.json')),
    'assets/logo.png': fs.readFileSync(path.join(ROOT, 'assets', 'logo.png')),
  };
}

async function build(video, out = path.join(ROOT, 'dist', 'linguistpro.zip'), { draft = false } = {}) {
  if (draft) video = '';
  else if (!/^https:\/\/[^\s]+$/.test(String(video || '')) || video === PLACEHOLDER) throw new Error('Pass --video https://… (the demo recording reviewers can open).');
  const zip = new JSZip();
  for (const [name, body] of Object.entries(packageFiles(video))) zip.file(name, body, { createFolders: false });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return out;
}

if (require.main === module) {
  const i = process.argv.indexOf('--video');
  const draft = process.argv.includes('--draft');
  build(i > 0 ? process.argv[i + 1] : '', undefined, { draft }).then(p => console.log('Built ' + p), e => { console.error(e.message); process.exit(1); });
}
module.exports = { build, packageFiles, PLACEHOLDER };
