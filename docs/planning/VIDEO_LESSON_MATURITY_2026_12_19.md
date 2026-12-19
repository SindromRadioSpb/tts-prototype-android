# Video lesson maturity — ongoing acceptance, 19 December 2026

Base: production 3.11.1058, origin/main `98dffb8c`. Worktree:
`E:/projects/tts-prototype-android/.worktrees/video-lesson-maturity`.
Runtime shipped as 3.11.1059 (`ac9b2d9c`, PR #79). End-to-end acceptance remains
open. Current release evidence and limits:
[Production 1059](../research/video-lesson-maturity/2026-12-19/PRODUCTION-1059.md).
The implementation notes below record the candidate work and are not final acceptance.

## Scope and boundaries

Keep the existing Muse creation, YouTube binding, timing storage and highlighting.
Do not alter original Smurfs or other published lessons. Use one separate private
50–100-real-utterance lesson from another video. No bulk resave. O-189 remains
separate; a failed fresh-cloud Room opening cannot count as passed acceptance.
Owner confirmed physical iPhone availability for listening on 19 December.

## Candidate work

- `videoOrderSource`: final text/time validation, row-numbered diagnostics,
  explicit structural-versus-listening distinction, boundary review gate for
  >750 ms leading/trailing slack or word mismatch. Slack is a review flag, not
  automatic trimming. `audio_review` records the agent's assertion with exact
  text and row interval, not independent audio verification.
- `videoRowEdit` + `videoEditWork` + MCP schemas: complete same-row Hebrew,
  translation, transliteration and contextual-gloss replacement with timing.
  Lexical edits require explicit audio review for supplied row/word timing.
  Punctuation/niqqud-only edits retain matching marks. Preview, CAS, exact retry,
  undo and bounded editorial transition history are implemented locally.
- `playback-source`, `local-db`, worker operation `assistant-video-edit.mjs`:
  synchronize text changes in place, retaining sentence IDs and learner state.
  A local text conflict refuses the merge instead of replacing the whole bundle.
- YouTube adapter retains iframe `endSeconds` protection for O-190, then cues
  the segment boundary after an artificial ENDED. Suppresses duplicate ENDED
  emitted by cueing. Real end of the entire video remains ENDED.

## Evidence so far

- Unit suites for order, editor, timing recovery and player pass locally.
- Isolated browser MCP → server → OPFS smoke includes text edit on same ID,
  repeat, reload, undo and repeat undo. Neighbor row, bookmarks, notes and
  progress are unchanged. Synthetic test, not actual Muse or listening evidence.
- Read-only public control snapshot
  `c093a1a290fe2932528452875021ef91e65c53658a375ac4deda21865620b447`:
  row 1 interval starts 517.86, first displayed word 520.62;
  row 38 starts 1380.68, first word 1382.42. Rows 10 and 35 contain zero
  durations; final validation drops their word layer. New report flags rows
  1, 6, 38 for boundary slack (and invalid-word rows for review). No source write.
- Real Chrome candidate harness first found a duplicate ENDED after cueing;
  candidate corrected. Repetition, neighbor and a 2.5-second main-thread block
  passed on the control video; the second playable video (`M7lc1UVf-VE`)
  reached its true end at 1343.661 seconds with an ordinary ENDED event.
  DevTools isolated Chrome was
  stuck UNSTARTED; that attempt is not playback evidence. Ordinary Chrome via
  Kapture plays the real source and reached CUED at 524.18 rather than end screen.

## Still required

Editor/worker conflict and rollback tests and connector schema are implemented.
Version and asset URLs are 3.11.1059. API smoke, full unit suite and PR CI passed;
backup, capacity and rollback gates passed; production assets and short playback
checks passed. Connector refreshed and a fresh Muse chat started for actual 50–100-row
creation, same-ID edit/retry/undo, PC and physical iPhone listening.
Release is deployed; completed acceptance is not claimed yet.

The open Muse chat already contains the owner's request and says it will refresh
its tool allowlist/documentation before the new-chat acceptance after release.
The 57-row public Gadi Eisenkot interview, YouTube `aihEaBOO7i8`, was read without
modifying it, but YouTube refused embedding in the playback harness. Select
another embeddable source for the private acceptance lesson. PC audio capture
was unavailable; technical playback evidence is not listening acceptance.
