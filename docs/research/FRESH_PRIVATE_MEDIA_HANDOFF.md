# Fresh private media: integration and acceptance handoff

Status: development over main aa947a2, not deployed. The Hall browser
route and worker RPC are present in the candidate. Express mounting is gated
by the exact pilot account and configured origin. Tests exercise real SQLite
and Express on loopback with test identities. Browser/phone acceptance and a complete production result are still outstanding.
Existing materials remain unchanged.

## Contracts already present

- `buildEnvelope` packages only allowlisted lesson fields, complete context and
  occurrence-level media ranges. Equal text is not equal identity.
- `makeEnvelopeVerification({loadTrustedEvidence})` reprojects owner/grant-bound
  independent native revisions; the incoming manifest cannot supply its own evidence.
- `createFreshMediaStore` has a separate namespace, atomic writes, deterministic
  idempotence, bounds, and live consent recheck. The SQL is in migration 131 in the candidate branch. The staged trigger purges the fresh store in the same
  write as a cloud-consent revoke. Grant lookup breaks same-timestamp ties by
  append order because consent IDs are random.
- `installFreshMediaRoutes` wires cookie-session GET/POST, rate limits, same
  origin, CSRF prior to the bounded POST parser, and private no-store responses.
  Its private scope route gives the receiving tab a session-bound account and
  grant; a GET requires both to match the current cookie session. The default
  store accepts only an exact earlier pin. The internal pin method projects
  evidence into the releasable packet (no raw evidence is stored) and the same
  revoke trigger removes pins and releases. Do not mount a pin HTTP endpoint
  that accepts proposal JSON as evidence.
- The Hall session adapter chains account/grant discovery, receipt validation,
  one fenced SQLite install, reread, and a fresh same-account check before
  rendering. Tested through real Express and SQLite on loopback with synthetic
  login, including a cookie switch after the receipt. The candidate Hall shell mounts this adapter only for an unambiguous private link.

## Studio first-save boundary

`MaterialSave.commitCreate` now has an optional `captureFreshMediaFirstSave`
dependency. It runs only after the Studio text and native material have
committed, and only if the saved card has a verified media binding. It does
not run for retries that return an old task card or for an update. Its input
is a frozen native four-ID selector (new text, material, table and package).
The test exercises this entry point against real Studio SQLite tables and
checks exact native caption ancestry, the two separate row occurrences and
the refusal to make playback from finite but unverified timestamps.

`FreshMediaNativeSource.selectFirstSave` reads only native first-save
revisions and a source summary, not original bytes or local file paths. It
does not create a release, certify playback, or authorize cloud access. The candidate Studio passes the hook only through the unchecked-by-default
pilot option and the exact generated WAV. The separately authenticated,
csrf-protected Studio pilot route recognizes just this fixture; it supplies
reviewed context and original bounds itself, and refuses a client that sends
different cue bounds, text, media hash, or the wrong account/grant. Normal
files and ordinary saves never enter this path. A failed pin leaves the
local save intact and the receipt says delivery was not confirmed.

## Next integration gates

1. Drive the real Studio save interaction with a fresh synthetic fixture:
   exact file and supplied reference subtitles, saved as a new material with
   the opt-in checkbox. Confirm the link receipt and matching pin. General
   user media and post-save Russian edits are not yet covered by the single
   fixture route; do not mistake fixture acceptance for those wider gates. Provider credentials, native paths and original
   media bytes are not part of the lesson envelope.
2. Validate the mounted server using a disposable signed-in pilot account.
   Migration 131 and the server parser exception are in the candidate; routes
   stay disabled without both FRESH_MEDIA_PILOT_ACCOUNT and
   FRESH_MEDIA_PILOT_ORIGIN. The optional FRESH_MEDIA_PILOT_SYNTHETIC_WAV is
   an existing, exact, preapproved generated file, never a user attachment.
   A wrong byte length or digest disables both fixture production and media
   delivery. No test/demo account enables other owners.
   Check account deletion and export with the real migrated schema. No MCP endpoint, public ID, or generic artifact fallback.
3. Exercise the specific Hall worker RPC in a temporary clean receiver profile using one
   durable local transaction before showing READY. Run snapshot staging inside
   the worker’s exclusive operation lease; use the current account/consent and
   navigation fence inside that transaction immediately before COMMIT, and
   roll back if the fence is lost after the insert. Attach context to exact
   occurrences, retain original text and pending edits, and never let an old
   payload overwrite an unrelated lesson or apply after owner/epoch changed.
   Preserve niqqud and both transliterations when available.
4. Actual replay requires the receiver independently to play bytes verified
   against the source clock or a verified source binding. Default local user
   audio stays local. Prove this with the synthetic fixture and a separate
   browser profile, not staging SQL, a visible button, or seek-only evidence.
   Test missing/wrong/revoked source (text remains readable where authorized),
   verified repeated utterances (separate intervals), and the explicit hole.
5. Separately test durable ASR resume across two controlled windows. The
   17-second synthetic audio does not cover more than one real planner window.
6. Design the private link as part of delivery, not as a local ID lookup. Use
   a versioned release identifier, resolve it within the current account/grant,
   and open the installed lesson only after the receiver commit. Do not redirect
   through the legacy `?my_text=` early missing-ID path or use the assistant
   catalog event as evidence of successful delivery. Do not auto-open after
   navigation, sign-out, or account changes.
7. Only then stage the release, test the production synthetic flow, and invite
   the owner to open one private link in Chrome on iPhone without re-upload.

## Cold-link acceptance

Use the exact URL sent in chat. Start in a signed-in clean receiver profile with
no lesson, hints, audio bytes, or prior sync for that release. Delay private
delivery after the link opens. Assert that it shows a pending state, then opens
the right reader with all six original occurrences and the full context layer
after a single atomic commit, without refresh or a second click. A local file
without a verified receiver source must stay explicitly unavailable, not show
an inert replay button. In a separate run with the official synthetic source
available to the receiver, assert real bounded playback on both identical
occurrences and the absent control on the one deliberate timing gap.

Repeat with delivery paused, then navigate to another reader or change the
authenticated account. Release the request after navigation and assert no
late auto-open, no disclosure to the second account, and no partial install.
Also run a delayed first response followed by a retry and ensure exactly one
current reader opens. Neither the seeded OPFS replay test nor the manual
artifact-sync smoke covers this path.

## Returning-browser acceptance

On a disposable receiver with the previous production shell cached and no test
lesson preinstalled, open the exact private URL. If the normal update banner is
shown, update once and confirm that the current Hall footer version matches the
release and that the same query/hash survives. The lesson, context layer and an
actual bounded replay must work; no clear-data or file upload may be needed.
Run this alongside, not in place of, the clean-profile and physical iPhone
checks. Reuse the established `npm run smoke:sw-update` test harness for the
returning-profile preparation and updater checks.

## Reproduce staged checks

Run `node --test tests/freshMedia*.test.js tests/freshPersonalMedia*.test.js tests/glossRowKey.test.js`
with project Express installed and Node 22+ providing node:sqlite. The native
playback smoke and single-source fixture are test assets kept outside this
project checkout; no owner data is required. Use an existing browser on any
approved test computer; do not download random browser binaries to bypass a
blocked official download.

### Actual Hall shell smoke

From the candidate checkout, run the following with the repo dependencies, a
working Chromium and the generated six-row fixture directory:

```sh
FRESH_MEDIA_FIXTURE_DIR=/path/to/generated-fixture node scripts/premium/fresh-private-media-browser-smoke.js
```

This opens the real candidate Hall shell and database worker against a
loopback SQLite/Express fixture. It first sends first-save-shaped evidence
through the real Studio pilot route (not automated UI input into Studio),
and requires a forged timestamp to be rejected. It asserts a cold read
without replay controls when the media request fails, all six context
entries, exact URL, then bounded playback on two separate repeated
utterances when the private byte route succeeds. No file is preseeded
in the receiving browser, which independently rehashes the fixture.
Another account must see no rows or bytes. With
`FRESH_MEDIA_HTTP_ONLY=1` the same harness runs the real pin, release, byte
delivery/denial and revoke checks without claiming browser playback.

Latest HTTP-only loopback checks passed. Cloud browser launch still needs a
working Chromium; the bundled executable is absent, the official download
returned 403, and the managed browser could not reach loopback. No browser
pass, production change, or device acceptance is claimed.

### Windows Chrome acceptance, 16 December

The candidate Hall/SQLite worker passed in an isolated desktop Chrome context
against the loopback server. The same private URL rendered six rows and six
context entries. Five rows had replay and the unverified row had none. The
identical utterances started/stopped at 3.550/4.606 s and 12.058/13.125 s,
against target bounds 3.550–4.600 s and 12.050–13.100 s. A second account
rendered zero private rows and revocation blocked the verified original.
The browser assertion was scoped to the player inside the Hall content, not
the dormant standard Room audio element. Actual Studio UI import/saving,
the returning service-worker profile, deployment and iPhone remain open.

### Studio → independent Chrome, 16 December

Use the same browser harness with FRESH_MEDIA_STUDIO_UI=1 to run the
ordinary Studio import dialog with a new synthetic WAV and paired HE/RU
subtitles. Only the external niqqud-model response is supplied by the test;
the import, opt-in toggle, task save, producer verification, database,
private link, Hall worker and audio element are real. The first Studio
response returned HTTP 201. The Hall opened that new Studio-generated
release with 6/6 context rows and 5/6 replay controls in a second clean
profile. The two repeated occurrences played at 3.550–4.616 s and
12.050–13.120 s. Both the owner and non-owner were synthetic test sessions.
With FRESH_MEDIA_LOCAL_PREVIEW=1, the verified run leaves a two-hour,
loopback-only synthetic replay preview that does not need file import.
The fixture WAV is generated and served only from the loopback test host.
No paid recognition, returning-app update, production or iPhone was tested.

### Returning Chrome check

FRESH_MEDIA_STUDIO_UI=1 and FRESH_MEDIA_RETURNING_UI=1 exercise the actual
previous shell 3.11.1042 from the baseline commit and the candidate
3.11.1043 on the same disposable browser origin. In returning Chrome the
normal update action brought the candidate and kept the release query and
canonical Room hash, as well as the existing profile test marker. All six
context rows rendered, the deliberate timing gap stayed without a replay
button, and row 2 replay ran from 3.550 to 4.601 seconds. No import or
storage reset on the receiver was used. Production and iPhone remain open.

### ASR seam, mocked windows

Before the fix, two repetitions at 884.920–885.005 and 885.075–885.160 s
collapsed in both fresh and resumed paths. The candidate requires
significant overlapping intervals and a reciprocal one-to-one match;
separate or ambiguous observations remain. The jittered observation of
one utterance is emitted once. Fresh and resumed output agrees, and
the resumed mock requests only the second window. No paid recognition
or real recording was used for the seam test.
