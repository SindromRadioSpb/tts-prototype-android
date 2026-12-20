# Site queue: local ASR preflight, before first upload

Manual YouTube URLs, owner-selected Mediatheque candidates, and automatic candidate selection all enter the same existing home-PC worker. No extra worker, scheduler, source order, server publication route, or ASR engine installation is needed for the integration. The staged default Node worker calls the same Python core as Playlists, with the configured ASR Python/model and the existing yt-dlp executable. The media stays local. Cached audio is reused on retries (normal cache retention still applies).

- The queue shows “Checking transcription on the PC” while the worker performs the quality preflight. A discrepancy that cannot be reliably resolved stays on the PC for review; a technical ASR ZIP by itself is no longer sufficient to upload.
- A report checks the selected public YouTube ID, archive hash, original automatic Hebrew caption provenance, and unresolved findings. It is validated again using the exact archive bytes about to be sent. A provider refusal stops this run, puts the job back without consuming a failed attempt, and waits 30 minutes before claiming jobs again. No sign-in, cookies, alternate routing or different caption languages are used. Missing or faulty evidence does not become a “ready” archive.
- Videos with no available original Hebrew automatic captions still get baseline local ASR, the audio and diagnostic archive are retained under ordinary cache retention, and the owner sees a distinct review hold; the worker sends no archive. An explicit owner retry reuses cached audio and checks caption availability again. If captions remain unavailable, manual/alternate authorized evidence needs its own reviewed workflow; this release does not pretend to offer an override. A network error before confirming captions keeps audio and asks for retry, while provider throttling is a separate timed pause.
- The existing relay authorization and lease are unchanged. The worker checks its lease again immediately before the upload; the server's write checks the same lease snapshot when making the archive current, so cancellation during the ZIP write does not restore the job. The existing endpoint sends no external VTT, sidecar, media, or private model details.
- The server and workers that have not been updated keep their existing wire format. The site label does not claim that a historical archive was preflighted or that a new archive was independently reviewed by a person. Word timing still requires the existing strict server match.
- This changes **first transfer** for new jobs only. It does not replace sources of existing jobs in ASR-ready/editor-review/published states; replacing an unpublished source needs explicit revision support, preserved original digest and compare-and-swap. The worker task, installed Playlists, production job list and published works were not changed by staging or tests.

## Offline checks

From the repository root:

```text
node --test tests/mediaHomeWorker.test.js tests/mediaQueueRepo.test.js tests/mediaQueueRoutes.test.js tests/mediathequeVideoQueue.test.js
cd scripts/media/playlist-studio
python -B -m unittest test_home_worker_preflight
```

These tests exercise fake caption requests, a fake local GPU/ASR result, archive proof/hash verification, unresolved hold, cache reuse, provider pause, cancellation and temporary SQLite. They do not exercise production, the real user's scheduler or model, or upload any media.

## Coordinated rollout

1. First release the compatible server/UI with `MEDIA_QUEUE_PREFLIGHT_REQUIRED_FROM` unset. Existing and active jobs continue with their original source ZIP. Do not stop active processing or reinstall the companion over a running attempt. Validate the staged worker and Playlists package separately, including installer file list.
2. Update the worker and Playlists together, then verify that the worker capability is actually acknowledged and that hold/ready smoke fixtures behave without touching an existing task. For the Windows upgrade, take a snapshot of existing installed files and schedule a cold-app restart at an agreed time; use stable queue configuration and cached audio untouched. Use a newly authorized control video only for any later live smoke.
3. After confirming the upgraded worker, configure an exact future UTC cutover `MEDIA_QUEUE_PREFLIGHT_REQUIRED_FROM=YYYY-MM-DDTHH:mm:ss.sssZ` via deployment orchestration. This is an *activation control*, not a relaxed verification option. Old jobs (including active leases created before the time) do not get source replacements or cursor changes. Older workers are not offered post-cutover jobs; they may finish older ones. There is no automatic post-cutover fallback that uploads unreviewed ZIPs.
4. For post-cutover worker upload the server requires the current rolling deadline, exact archive digest, exact bound audio SHA, original Hebrew automatic-caption SHA, and no unresolved findings. It verifies a matching structured report **inside** the already allowed `review.json`, every listed member against the manifest, raw row count and bounded archive format. The authenticated relay's report remains an attestation, not independent human listening. Actual local VTT bytes are hashed before send; no VTT or audio is included in headers or uploaded separately.
5. Retrying a hold does not reuse an unverified archive; it reuses authorized cached audio where present. “Cancel” rejects stale heartbeat, fail and upload under the earlier rolling lease; do not kill an unrelated process. No source edits of the 22 currently assigned jobs are part of this cutover. Before any live change, review route/repository races and check a backup/rollback plan, then recheck one new job per source entry and no changes in published IDs.
