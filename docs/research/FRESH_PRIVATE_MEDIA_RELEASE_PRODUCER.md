# Fresh private media release v1: producer contract (staged)

The pure Node module `lib/freshPersonalMediaRelease.js` has no storage, requests,
credentials, authorizing UI, server routes, legacy repair, or device writes.
`build(evidence)` returns only a content-addressed readiness envelope; it does
not publish anything. `verify(candidate,trustedEvidence)` rebuilds the envelope
from independently selected native evidence, rather than trusting a client hash
or asserted coverage. Use the command below before any integration:

```text
node --test tests/freshPersonalMediaRelease.test.js
```

## Producer from existing Studio data

1. **Select the fresh material only.** In the authenticated owning account's
   sync workflow, identify the stable material and its selected package, never
   a library alias. Start from the original device's verified exact bytes
   (hash, size) and independently identified audio stream and playback
   duration. Normalize ASR windows into integer milliseconds from the origin
   of that stream's original decoded presentation clock. Keep API/provider
   keys, local file path, actual original/audio bytes and any unrelated
   metadata out of the request. No resynthesis or upload of the original is
   needed for this proof. If original source identity/clock cannot be
   independently established, keep the material staged.
2. **Select current native revisions atomically.** Read the frozen material
   binding with `material-revision-repository.getCurrentRevision` and obtain
   the exact caption pair from the owning `media-package-repository`. Confirm
   same package and that the corrected caption revision descends from that
   raw revision. Map only `revision_id, segments, operations,
   canonical_sha256` for each caption revision. From the exact table
   project `table_revision_id, material_id, bound_caption_revision_id,
   bound_caption_revision_sha256, rows, provider_context, content_sha256,
   mapping_sha256`. Pass the existing native table shape, not a rekeyed export.
   The manifest recomputes both native digests, validates caption roles and
   digests, validates that corrected source IDs exist in the exact raw
   media revision, and requires an exact one-corrected-cue-per-learning-row
   mapping (a cue can have several raw ancestors after a merged caption).
   An unvalidated split/merge, mixed identity scheme, arbitrary retime or
   handwritten import without source anchors stays staged.
3. **Supply the committed context component.** Use the current portable
   `word-gloss-ai-layer-v1` produced for exactly that table and validated by
   the scoped correction/source authority. One row occurrence entry per
   native row, all current Hebrew words covered, and nonempty Russian.
   Validate entries against translation-sensitive existing gloss keys and
   ReaderMorph counts. Historical cache aliases, machine fallback marked
   incorrect, edited/locked manual local overrides, and dictionary entries
   are not a substitute for this fresh accepted contextual layer. Strict
   v1 does not cloud-publish manual user locks; local manual study state is
   separate. This does not by itself prove translation *quality*: semantic
   QA and provider/assistant/user authority belong to the source adapter.
4. **Make timing holes deliberate.** The producer sends independently reviewed
   stable row IDs with `source-untimed`, `unverified-range`, or
   `excluded-range`. Every other row gets exactly its proven in-bounds
   corrected interval within the original ancestors; label original row
   coverage separately from contextual word coverage. This contract **does
   not attest a YouTube playback clock or word-level replay**; use the
   separate `youtube-timing-projection` proof if that later goes live. A link
   or matching duration isn't clock proof. Do not approximate row extents.
5. **Publish only from trusted evidence.** At the later server integration,
   confirm ownership, current consent enrollment/fence and exact source
   revision, use `verify` in that context, and CAS the *new private head*.
   Keep learning text/context payloads separate from the manifest, scoped
   to the same account and exact release; no public artifact or owner role
   shortcut. Only mark release ready when all components and the head commit;
   apply component-only updates separately on receiving devices and report
   actual Hall rendering independently of transport and storage.

The implementation intentionally fails closed. It cannot walk repository
ancestry, independently verify an externally supplied clock/caption identity,
contact providers, infer whether a gloss is a dictionary guess, apply edits,
or synchronize a lesson from the public/private sites. Those are product
integration gates, not implied by the local tests.
