const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
const studio = fs.readFileSync(path.join(root, "public/js/studio-import.js"), "utf8");
const sw = fs.readFileSync(path.join(root, "public/sw.js"), "utf8");
const localDb = fs.readFileSync(path.join(root, "public/db/local-db.js"), "utf8");
const onboarding = fs.readFileSync(path.join(root, "public/js/local-asr-onboarding.js"), "utf8");

// Owner decision 2026-10-18: out of invite beta. A browser that opted in and holds a token opens
// on Local; any other browser opens on Gemini, which stays first in the list.
test("Local provider UI is hidden until opt-in and opens on Local only with a pairing token", () => {
  assert.match(html, /id="v3ImportAudioProviderWrap"[^>]*hidden/);
  const select = html.match(/<select id="v3ImportAudioProvider"[\s\S]*?<\/select>/)[0];
  assert.ok(select.indexOf('value="gemini"') < select.indexOf('value="local"'));
  assert.match(studio, /var localPreferred = localAsrExperimental\(\) && !!window\.LocalAsrClient\.getPairingToken\(\);/);
  // Ф1.1 (2026-12-15): the cloud default is Gemini Transcribe word by word; Local still wins only with a pairing token.
  assert.match(studio, /provider\.value = localPreferred \? "local" : "gemini-words";/);
  assert.ok(select.indexOf('value="gemini-words"') < select.indexOf('value="gemini"'));
  assert.match(studio, /LocalAsrClient\.isExperimentalEnabled\(\)/);
});

test("Local-to-Gemini switch has explicit consent and no implicit fallback call", () => {
  assert.match(studio, /localAsrCloudConsent/);
  assert.match(studio, /fallbackConsent/);
  assert.doesNotMatch(
    fs.readFileSync(path.join(root, "public/js/local-asr-client.js"), "utf8"),
    /GeminiFiles|generativelanguage\.googleapis\.com/
  );
});

test("normalizer and client load before Studio and are both precached", () => {
  const normalizer = html.indexOf('/js/local-asr-normalizer.js');
  const client = html.indexOf('/js/local-asr-client.js');
  const onboarding = html.indexOf('/js/local-asr-onboarding.js');
  const adapter = html.indexOf('/js/studio-import.js');
  assert.ok(normalizer > 0 && client > normalizer && onboarding > client && adapter > onboarding);
  assert.match(sw, /"\/js\/local-asr-normalizer\.js"/);
  assert.match(sw, /"\/js\/local-asr-client\.js(?:\?v=\d+)?"/);
  assert.match(sw, /"\/js\/local-asr-onboarding\.js"/);
});

test("beta onboarding is runtime-default-off and remains an exposure seam, not schema entitlement", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.match(server, /LOCAL_ASR_BETA_ENABLED \|\| "false"/);
  assert.match(server, /supportedBrowsers: \["Chrome"\]/);
  assert.doesNotMatch(server, /supportedBrowsers: \[[^\]]*"Edge"/);
  assert.match(onboarding, /location\.hash === "#local-asr-beta"/);
  assert.match(onboarding, /LocalAsrClient\.enroll\(\)/);
  assert.doesNotMatch(onboarding, /\/api\/.*entitle|user_entitlement|migration/i);
});

test("onboarding states the privacy boundary and never calls Gemini", () => {
  assert.match(onboarding, /THIS COMPUTER/);
  assert.match(onboarding, /CLOUD OFF/);
  assert.doesNotMatch(onboarding, /GeminiFiles|generativelanguage\.googleapis\.com|upload\/v1beta/);
  assert.match(studio, /localAsrOom/);
  assert.match(studio, /localAsrDiskLow/);
  assert.match(studio, /localAsrModelIntegrity/);
});

// Owner, 2026-10-18: Companion 0.4.0+ only. The browser never shows or takes a token: one
// "Connect" button, "Yes" in the Companion window, then one status line.
test("connection is one button: no token field anywhere in Studio, the token persists in this browser", () => {
  assert.doesNotMatch(html, /id="v3ImportLocalAsrToken"|id="v3ImportLocalAsrPair"/);
  assert.doesNotMatch(onboarding, /id="localAsrToken"|id="localAsrConnect"/);
  assert.match(html, /id="v3ImportLocalAsrAuto"[^>]*onclick="StudioImport\.pairLocalAsrAuto\(\)"/);
  assert.match(onboarding, /id="localAsrPairOneClick"/);
  assert.match(onboarding, /LOCAL_ASR_COMPANION_GUIDE/);
  const client = fs.readFileSync(path.join(root, "public/js/local-asr-client.js"), "utf8");
  assert.match(client, /function setPairingToken[\s\S]*?browserStore\("local"\)/);
  assert.match(client, /function unenroll[\s\S]*?local\.removeItem\(TOKEN_KEY\)/);
});

test("connected state replaces the button with a status and resets honestly", () => {
  assert.match(onboarding, /setConnectionState\(true\)[\s\S]*studio\.localAsrBeta\.connected/);
  assert.match(studio, /setLocalAsrConnectionState\(true\)[\s\S]*studio\.import\.localAsrReady/);
  assert.match(studio, /function renderLocalAsrConnectionState\(\)[\s\S]*?button\.hidden = localAsrConnected/);
  assert.match(html, /#localAsrPairOneClick\[data-connected="true"\]/);
});

test("Import keeps companion pairing feedback inside the Local setup block", () => {
  assert.match(
    html,
    /data-i18n="studio\.import\.localAsrPrivacyHint"[\s\S]*?id="v3ImportLocalAsrPairStatus"[^>]*aria-live="polite"/
  );
  const pairFlow = studio.match(/async function pairLocalAsr\(\)[\s\S]*?\n  }/)[0];
  assert.match(pairFlow, /setLocalAsrPairStatus\(key,/);
  assert.match(pairFlow, /error\.status === 401/);
  assert.doesNotMatch(pairFlow, /setStatus\(/);
});

test("Local ASR help is allowlisted, localized, and available in the offline shell", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  for (const filename of [
    "LOCAL_ASR_COMPANION_GUIDE.md",
    "LOCAL_ASR_COMPANION_GUIDE.en.md",
    "LOCAL_ASR_COMPANION_GUIDE.he.md",
  ]) {
    assert.ok(fs.existsSync(path.join(root, "docs", filename)), filename + " must exist");
    assert.match(server, new RegExp(filename.replace(/\./g, "\\.")));
    assert.match(sw, new RegExp("/docs/" + filename.replace(/\./g, "\\.")));
  }
});

test("Companion presents pairing as a primary task and bundles the same help canon", () => {
  // 2026-09-19: the window is bilingual, so its strings live in ai_local/companion_i18n.py.
  // The rule is unchanged - pairing stays a primary task and the help canon stays bundled -
  // but it is now checked where the text actually is, in both languages.
  const companion = fs.readFileSync(path.join(root, "ai-local/ai_local/companion.py"), "utf8");
  const strings = fs.readFileSync(path.join(root, "ai-local/ai_local/companion_i18n.py"), "utf8");
  const build = fs.readFileSync(path.join(root, "ai-local/scripts/build_companion.ps1"), "utf8");
  const installer = fs.readFileSync(path.join(root, "ai-local/installer/LinguistProLocalAsr.iss"), "utf8");
  for (const key of ["pairing.frame", "pairing.steps", "pairing.copy", "support.help"]) {
    assert.match(companion, new RegExp('self\\.t\\("' + key.replace(".", "\\.") + '"'), key + " must be shown");
    assert.match(strings, new RegExp('"' + key.replace(".", "\\.") + '":'), key + " must be defined");
  }
  assert.match(strings, /Connect LinguistPro in Chrome/);
  assert.match(strings, /Подключите LinguistPro в Chrome/);
  assert.match(strings, /Copy token for browser/);
  assert.match(strings, /Скопировать токен для браузера/);
  assert.doesNotMatch(strings, /Chrome\/Edge/);
  assert.match(strings, /Help \/ Справка/);
  assert.match(build, /LOCAL_ASR_COMPANION_GUIDE\.md/);
  assert.match(installer, /Local ASR help \(RU\)/);
});

test("380px pairing layout resets the row flex-basis after switching to column", () => {
  assert.match(
    html,
    /@media \(max-width: 420px\)[\s\S]*?\.v3-local-asr-pair-row input \{ flex:0 0 auto; width:100%; \}/
  );
});

test("mobile onboarding pairing controls cannot widen the Local ASR dialog", () => {
  assert.match(
    html,
    /\.local-asr-beta-panel \{[^}]*box-sizing:border-box;[^}]*max-width:100%;[^}]*\}/
  );
  assert.match(
    html,
    /@media \(max-width:600px\)[\s\S]*?\.local-asr-inline \{[^}]*min-width:0;[^}]*width:100%;[^}]*\}/
  );
  assert.match(
    html,
    /@media \(max-width:600px\)[\s\S]*?\.local-asr-inline input \{[^}]*box-sizing:border-box;[^}]*min-width:0;[^}]*max-width:100%;[^}]*width:100%;[^}]*\}/
  );
});

test("B+C import clears stale update authority and duplicate media is an explicit choice", () => {
  assert.match(studio, /v3SessionSet\(importSessionResetPatch\(\)\)/,
    "imported media must not inherit a prior card's baseTextId");
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/material-save.js'), 'utf8'), /findTextsByMediaSha/);
  assert.match(html, /allowDuplicateMedia/);
  assert.match(localDb, /export async function findTextsByMediaSha/);
  assert.match(localDb, /json_extract\(source_meta_json, '\$\.source\.audio\.media\.sha256'\)/);
});
