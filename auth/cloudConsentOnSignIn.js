'use strict';
// Owner decision 2026-12-10: signing in with Google turns the cloud copy of texts on, so the person
// continues on any device and an assistant's material lands in "My materials" with no extra step.
// Only a person with no cloud decision on record gets it: an explicit "off" in the past stays off, and
// a grant of an older consent map is left for the normal re-consent prompt (never upgraded silently).
const CLOUD_KEY = 'cloud_texts';
const VERSION = require('../public/js/cloud-sync.js').CLOUD_TEXTS_CONSENT_VERSION;

function createCloudConsentOnSignIn({ listConsents, recordConsent }) {
  async function ensure(userId) {
    const { history } = await listConsents(userId);
    const own = (history || []).filter(r => r.consent_key === CLOUD_KEY);
    if (own.length) return Number(own[own.length - 1].granted) ? 'kept' : 'refused-before';
    await recordConsent(userId, CLOUD_KEY, true, VERSION);
    return 'granted';
  }
  return { ensure };
}

module.exports = { createCloudConsentOnSignIn };
