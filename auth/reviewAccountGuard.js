'use strict';
// The ChatGPT plugin review account (auth/demoReviewLogin.js) takes no uploads from devices (owner 2026-12-11).
// Device sync sends a browser's local data to whichever account is signed in; a reviewer or the owner signing in to
// the review account on a browser with their own texts would copy them into an account reviewers can see.
// Only assistant materials (artifact_key "assistant:…") pass: a correction applied on the device must go back up.
const { DEMO_USER_ID } = require('./demoReviewLogin');

const ASSISTANT_KEY = /^assistant:/;

// kind: 'ingest' | 'artifact_put' | 'artifact_delete'. Returns null (allowed) or an error code.
function reviewWriteRefusal(userId, kind, body) {
  if (String(userId || '') !== DEMO_USER_ID) return null;
  const key = String((body && body.artifact_key) || '');
  if ((kind === 'artifact_put' || kind === 'artifact_delete') && ASSISTANT_KEY.test(key)) return null;
  return 'REVIEW_ACCOUNT_READ_ONLY';
}

module.exports = { reviewWriteRefusal };
