'use strict';
// Accounts for everyone (plan 2026-12-10, Task 7): Google's consent screen needs a privacy policy and
// terms of service. They must say what the account actually stores, and carry no personal mailbox.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const pub = path.join(__dirname, '..', 'public');
const read = f => fs.readFileSync(path.join(pub, f), 'utf8');

test('privacy page says what is and is not stored, in ru and en', () => {
  const html = read('privacy.html');
  assert.match(html, /<html lang="ru"/);
  for (const id of ['stored', 'notStored', 'deletion', 'contact']) {
    assert.match(html, new RegExp(`id="ru-${id}"`), `ru-${id}`);
    assert.match(html, new RegExp(`id="en-${id}"`), `en-${id}`);
  }
  assert.match(html, /\bsub\b/);
  assert.match(html, /адрес почты и имя не хранятся/i);
  assert.match(html, /email address and name are not stored/i);
  assert.match(html, /github\.com\/SindromRadioSpb\/tts-prototype-android\/issues/);
  // 2026-12-11 owner: the project contact is peter@kolosei.com (the plugin review needs a support contact); never a personal gmail.
  assert.doesNotMatch(html.replace(/mailto:peter@kolosei\.com/g, ''), /mailto:|@gmail\.com/i, 'no personal mailbox');
  // Final review I-4: sessions keep IP and User-Agent; features send text to processors
  assert.match(html, /IP-адрес и строка браузера \(User-Agent\)/);
  assert.match(html, /IP address and browser string \(User-Agent\)/);
  assert.doesNotMatch(html, /передачи данных третьим лицам нет|no sharing with third parties/i);
  assert.match(html, /Google Cloud/);
});

test('terms page exists in ru and en and links to privacy', () => {
  const html = read('terms.html');
  assert.match(html, /id="ru-terms"/);
  assert.match(html, /id="en-terms"/);
  assert.match(html, /href="\/privacy\.html"/);
  assert.doesNotMatch(html.replace(/mailto:peter@kolosei\.com/g, ''), /mailto:|@gmail\.com/i);
});

// 2026-12-11 catalog prep: the ChatGPT plugin review needs privacy, terms and support that cover the assistant.
test('privacy covers the assistant: what it receives, what is kept, who processes, how long', () => {
  const html = read('privacy.html');
  for (const id of ['ru-assistant', 'en-assistant']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /токены доступа хранятся только в виде хэшей/);
  assert.match(html, /OpenAI/);
  assert.match(html, /Disconnecting the assistant revokes its access at once/);
  assert.match(html, /href="\/support\.html"/);
});

test('support page: ru and en, the contact address, how to connect and disconnect', () => {
  const html = read('support.html');
  assert.match(html, /id="ru-support"/);
  assert.match(html, /id="en-support"/);
  assert.match(html, /mailto:peter@kolosei\.com/);
  assert.match(html, /href="\/privacy\.html"/);
  assert.match(html, /href="\/terms\.html"/);
  assert.match(html, /\/assistant\.html/);
  assert.doesNotMatch(html.replace(/mailto:peter@kolosei\.com/g, ''), /mailto:|@gmail\.com/i);
});

test('both pages are served as static files', async (t) => {
  const app = express(); app.use(express.static(pub));
  const srv = http.createServer(app); await new Promise(r => srv.listen(0, r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  for (const p of ['/privacy.html', '/terms.html', '/support.html']) assert.equal((await fetch(base + p)).status, 200, p);
});

test('cloud dialog and room links point at the pages', () => {
  const html = read('library.html');
  const box = html.slice(html.indexOf('id="roomCloudLoginBox"'), html.indexOf('id="roomCloudPanel"'));
  assert.match(box, /href="\/privacy\.html"/);
  assert.match(box, /href="\/terms\.html"/);
  const links = html.slice(html.indexOf('class="room-about-links"'), html.indexOf('id="roomFooterVersion"'));
  assert.match(links, /href="\/privacy\.html"/);
});
