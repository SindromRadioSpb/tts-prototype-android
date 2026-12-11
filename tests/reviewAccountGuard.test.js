'use strict';
// The ChatGPT plugin review account takes no uploads from devices (owner 2026-12-11): signing in to it on a browser
// that holds someone's own texts must not copy them into an account reviewers can see. Assistant materials pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const { reviewWriteRefusal } = require('../auth/reviewAccountGuard');

const DEMO = 'u_demo_review';

test('other accounts are never refused', () => {
  assert.equal(reviewWriteRefusal('u_someone', 'ingest', {}), null);
  assert.equal(reviewWriteRefusal('u_someone', 'artifact_put', { artifact_key: 'tb:1' }), null);
  assert.equal(reviewWriteRefusal('u_someone', 'artifact_delete', { artifact_key: 'tb:1' }), null);
});

test('the review account refuses word memory and own texts from a device', () => {
  assert.equal(reviewWriteRefusal(DEMO, 'ingest', { review_log: [] }), 'REVIEW_ACCOUNT_READ_ONLY');
  assert.equal(reviewWriteRefusal(DEMO, 'artifact_put', { artifact_key: '30f52865-ead4-4dd5-ae60-f63d8c28cee8' }), 'REVIEW_ACCOUNT_READ_ONLY');
  assert.equal(reviewWriteRefusal(DEMO, 'artifact_put', {}), 'REVIEW_ACCOUNT_READ_ONLY');
  assert.equal(reviewWriteRefusal(DEMO, 'artifact_delete', { artifact_key: 'tb:mine' }), 'REVIEW_ACCOUNT_READ_ONLY');
  assert.equal(reviewWriteRefusal(DEMO, 'something_new', {}), 'REVIEW_ACCOUNT_READ_ONLY');
});

test('assistant materials still sync both ways (a correction applied on the device goes back up)', () => {
  assert.equal(reviewWriteRefusal(DEMO, 'artifact_put', { artifact_key: 'assistant:ao_1' }), null);
  assert.equal(reviewWriteRefusal(DEMO, 'artifact_delete', { artifact_key: 'assistant:ao_1' }), null);
  assert.equal(reviewWriteRefusal(DEMO, 'ingest', { artifact_key: 'assistant:ao_1' }), 'REVIEW_ACCOUNT_READ_ONLY');
});
