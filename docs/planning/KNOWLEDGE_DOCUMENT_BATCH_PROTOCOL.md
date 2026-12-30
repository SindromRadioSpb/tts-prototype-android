# Whole-document private lesson batch protocol (R3)

Status: implementation contract for isolated 2026-12-30 branch. Extends the
single-page and manual document plan in KNOWLEDGE_DOCUMENT_ORDERS.md; does
not change public lesson publication or the remote original file protocol.

## Product contract

One explicit owner action requests preparation of the entire selected
edition, not a sequence of user actions on individual pages. Before consent,
the client reads only from the selected local PC (or E2E-encrypted approved
remote PC) to construct the existing deterministic document plan. The screen
shows title, number of physical pages/anchors, eligible parts, unavailable
ranges (with reasons), exact sources and planned text coverage. This is not
a promise to transcribe unreadable scans. An original file open/view action
does not authorize upload or a lesson order. Remote whole-file viewing uses
the existing opt-in encrypted file lease and user gesture, not a public
viewer or new path endpoint.

The account owner checks acknowledgement of the private cloud-text
processing recipient and explicitly accepts the exact whole-document plan;
nonblank gaps require acknowledgement too. One consent permits automatic
sequential bounded **foreground** staging of all eligible chunks and commit.
No per-page confirmation. Before consent, no private text or manifest is
sent to the cloud order API. General cloud_texts consent is necessary but
not sufficient. Closing the dialog, owner change, remote revocation, lost
session, source change, or cancellation stops fetching/staging immediately.
No service-worker/background upload. A committed batch may continue
processing the already explicitly submitted text after the PC is offline.
No new content may be fetched in the background. Resumption of an interrupted
staging process is explicit and revalidates the same exact plan and owner.

## Identity and manifest

Reuse public/js/knowledge/document-plan.mjs version 1 exactly:

    {version:1,scope:"whole-document",ownerId,documentId,editionId,
     sha256,title,count,pages,chunks,gaps,coverage,planId}

Canonical hash is lowercase hex SHA256 of UTF-8 JSON.stringify of
planPayload(plan) in that exact order, excluding planId. Strictly parse JSON
and reject duplicate/unknown fields, prototype keys, invalid Unicode,
non-safe integers and noncanonical IDs. Reconstruct ordered canonical
objects for hash comparison; do not hash arbitrary object insertion order.
Use exact existing SHA256/UUID/ANCHOR/title restrictions from planner and
assistant/knowledgeLesson.js. Page descriptors and optional fields must
match the planner's schema/order. No text, filename, paths, URL, command,
private metadata, or arbitrary source selectors in the manifest.

Pages: exactly count entries index 0..count-1 with anchor, optional
physical/printed, index, revision (nonnegative int, null only when planner
does not have revision), textSha256 (hex or null for unreadable), length
(UTF16 units), status. PDF physical numbering consecutive 1..count; all
anchors strictly increasing in original source order. Descriptor status
readable, needs-ocr, unreadable, verified-blank or no-reliable-text.
Each chunk: {id,anchor,physical?,printed?,index,start,end,excerptSha256,
rows,rawLines}. id = SHA256 UTF8 JSON.stringify([sha256,anchor,start,end,
excerptSha256]); start/end are UTF16 offsets, range nonempty, <=24000 chars,
rawLines/rows <=1000. Each gap: {anchor,physical?,printed?,index,start,end,
reason}; reason as planner, including non-hebrew. For each anchor, chunks
and gap ranges exact contiguous nonoverlapping partition of [0,length];
zero-length gap allowed only for empty/unreadable page. Never overlap,
reorder or duplicate chunks; readable/non-Hebrew range vs descriptor
consistency. Recompute coverage fields, counts, chars = plannedChars +
heldChars. Every eligible anchor must have a source descriptor, chunk
hash and exact revision; changed OCR invalidates planId. A source hash
alone does not identify an OCR edition. Full count/coverage must be real,
not fabricated from search hits. Verification of original device data is
the local/remote PC/client responsibility, not a claim server verified
the original document bytes itself.

Limits initial release: count <=10000, chunks <=12000, manifest UTF8 JSON
<=8 MiB, staged raw UTF8 <=64 MiB per batch, <=128 MiB and <=2 nonterminal
parents per owner, <=1 GiB global staged bytes. Fail clearly at cap, do
not silently split a request into extra cloud grants or truncate. Reserve a conservative upper bound of three UTF-8 bytes per planned UTF16 code unit, as implemented; this is at least actual UTF8 length for valid Unicode. Reservation lasts until terminal parent state, rather than risk oversubscription by decrementing staged bytes concurrently. Dynamic
capacity changes do not authorize uploads past caps. Existing child limits
(24000 UTF16 chars, 1000 raw and transformed rows, 20 active orders) remain.
Manifest validation and coverage arithmetic should be linear time, no
quadratic per-chunk search at maximum. Manifest and status GETs bounded
with receipts pagination; no text in GET/list/log/audit events/HTTP errors.

## Owner API

All routes under /api/me/assistant/document-orders use current account
auth (same owner gate as existing /api/me/assistant/orders), writes
require CSRF and exact-origin restrictions existing in gate; no editor,
MCP, anonymous or arbitrary account selector may create or mutate parent.
Response no-store. Strict input validation and bounded request bodies
before JSON parsing; rate and size caps before allocations. All parent and
child queries scope by owner_id and ID. Unknown/other account IDs are
indistinguishable from not found.

POST /api/me/assistant/document-orders
    {plan,confirmed:true,acceptGaps:boolean,privateLesson:true}
Creates durable id (random unguessable), binds latest cloud_texts grant ID,
planId and canonical manifest, explicit acceptance timestamp. Unique
(owner_id,plan_id), compare exact same manifest/consent on idempotent
repeat, do not overwrite existing parent. Response
    {ok:true,id,planId,status:"STAGING",received,partsTotal,...}
Never creates a child or stages plaintext. If repeated after a lost
response, return existing parent and actual status, not duplicate.
Consent required even after general account cloud consent is on.

POST /api/me/assistant/document-orders/:id/parts
    {parts:[{chunkId,text},...]}
Max four parts and 256 KiB actual request body. If a Unicode-heavy part
does not fit four, send one; if it exceeds single limit reject (do not cut
text/change hash). Parent only STAGING, same owner/latest grant. Part
must correspond to canonical manifest, exact UTF16 range length, UTF8
SHA, row/line count, valid Unicode, no NUL, contains Hebrew, and pass
knowledgeLesson(body,userId) using constructed source metadata and title
from parent. No raw knowledge locator or title override supplied by caller.
Optional printed locator remains bounded. Part insert idempotent by
(parent_id,chunk_id); identical replay returns existing receipt; conflict
reject. Entire upload request validates before staging mutation. Atomic conservative byte reservation at parent create bounds all subsequent staging; each part must match the reserved manifest. Return summary/received IDs. Never echo text.
A client must recheck original source verification, document/edition,
descriptor revision, whole page hash/length and exact chunk hash
immediately before upload. Do not trust stored localStorage progress as
authority.

POST /api/me/assistant/document-orders/:id/commit
    {planId}
Atomic transition STAGING -> RUNNING only when every eligible part is
staged exactly and current grant same. Repeat commit idempotent, returns
status without re-enqueue. A partially uploaded parent cannot be committed.
Uncommitted staging expires after 24h; purge staged text, retain bounded
metadata and terminal EXPIRED receipt, never enqueue it. Explicit fresh
consent required to restage/renew, no silent resurrection.

GET /api/me/assistant/document-orders/:id?cursor=0&limit=100
    {ok:true,id,planId,status,partsTotal,received,staged,queued,taken,
     ready,failed,cancelled,held,coverage,counts,receipts:[{chunkId,order_id?,
     status,text_key?}],cursor,nextCursor?}
Receipt pagination defaults to 100, maximum 500; received counts staged or admitted parts. Optional owner list /api/me/assistant/document-orders with pagination,
metadata summaries only. Exact received/remaining/gap counts durable.
Receipt status distinct from overall parent. READY only if associated
child material accepted (READY/RECEIVED). Unknown/lost HTTP response does
not count as delivery. All fields served from DB, not latest 20 order
list. Page order and source part order preserved in receipts. Expose
manifest metadata separately only if needed to resume exact plan, bounded,
never text.

POST /api/me/assistant/document-orders/:id/pause
POST /api/me/assistant/document-orders/:id/resume
POST /api/me/assistant/document-orders/:id/cancel
    {planId}
Pause transitions RUNNING to PAUSED and prevents new admission; existing running child may finish. Closing a STAGING dialog suspends the foreground upload without server state transition.
Resume explicit owner action, no new grant unless original still valid;
source-changed staging requires fresh plan and consent. Cancel atomically
sets terminal CANCELLED, deletes remaining staged plaintext and prevents
new admissions. Cancel existing queued private children only when unique
to this parent and permitted by existing cancellation semantics; never
delete reused child/shared material or READY/RECEIVED lesson. Do not
silently requeue FAILED/DECLINED/CANCELLED children; expose distinct
receipt and explicit supported retry or new revision request. Revocation
of cloud_texts grant stops all staging/admission; delete remaining staged
text rather than retaining unauthorized pending material. Existing child
consent/revocation/deletion policy continues to apply. Resume applies only to PAUSED. CANCELLED, EXPIRED and revoked terminal parents cannot be resumed or silently restaged; return the terminal status on duplicate plan creation. A changed document/OCR edition yields a new planId requiring fresh explicit consent, preserving completed child references through existing source-key deduplication.

## Durable processing

SQLite additive migration: parent table keyed random id, owner_id,
plan_id, canonical manifest JSON and plan hash, state, captured grant id,
created/expiry/updated/commit timestamps, consent flags; unique index
(owner_id,plan_id). Parts table keyed (parent_id,chunk_id) with ordinal,
state, verified raw text while staged, byte count, child_order_id
reference optional, receipt metadata. Foreign owner linkage validated
on every SQL query. Parent/child association is never global by raw SHA.
No filesystem path storage. Staged copies are private server text; use
same access/encryption/retention policy as current private lessons.
Parent create transaction checks aggregate conservative reserved-byte caps and current grant; staging checks parent and grant atomically.
Successful child admission atomically inserts/links child and removes
staged text (one copy remains in existing private order); retain hashes,
locator, status/order ID. Do not duplicate raw content in logs or event JSON.

Reuse assistant/knowledgeLesson.js validation, lessonRows and existing
source key, assistant/ordersRepo.js exact OPEN_MAX=20, guide order
workflow. A conditional insert or transaction must verify parent RUNNING,
latest cloud grant unchanged, staged part still present, quota under 20
across all user active QUEUED/TAKEN, and dedup key. Owner identical
existing child may be linked if source SHA/anchor/start/end/excerpt key
matches. Never reset or duplicate a READY existing child. Parent receipt
tracks reused order's real lifecycle. Atomic unique association prevents
two tabs/workers enqueuing same part. Do not trust UI open_orders count.
Bounded admission/pump when parent commits and as existing child lifecycle
frees capacity, plus owner status/resume. No unbounded global background
worker; ordinary private mentor work stays ordinary, use owner-scoped
pump. If quota full parent WAITING_CAPACITY (or RUNNING with explicit
capacity flag), staged bytes remain under cap. Do not bypass cancellation
or grant recheck on subsequent admission. Reconcile child receipt states
from authoritative assistant_orders table, not a client-provided state.

Parent states: STAGING, RUNNING/WAITING_CAPACITY, PAUSED, COMPLETE,
PARTIAL, FAILED, CANCELLED, EXPIRED. COMPLETE iff all eligible parts
READY/RECEIVED AND no unresolved/nonblank gaps; verified blank pages
are permissible and separately counted. PARTIAL iff all processing is
terminal but at least one nonblank gap or unavailable/failed part remains,
some successful coverage. FAILED if no successful eligible work and
no further processing possible; don't claim document prepared. Distinguish
"entire plan submitted" from "entire document prepared". The latter
never holds if unreadable or non-Hebrew omitted ranges remain.

## Remote PC source adapter (no new public file route)

Authenticated E2E encrypted remote session operations with existing
same-account grant, read-only policy, TTL, size and replay controls:

    document_info {handle}
      -> {documentHandle,sha256,documentId,editionId,count,
          sourceVerified:true,firstAnchor,readableCount,missingCount}

    document_page {documentHandle,index,segment}
      -> {index,n,anchor,revision,sha256,documentId,editionId,
          physical?,printed?,needsOcr,verifiedBlank?,status?,unreadable?,
          text,totalLength,textSha256,segment,segments}

    document_cancel {documentHandle}

Only already-approved live page handle from current session can create
one document grant. No raw SHA as selector, no arbitrary paths. Bind
grant to session/account/profile/document SHA/edition/captured revision
set and current catalogue. Verify current source SHA using permitted
read-only original file handle; no OCR/model startup. Before each page
verify same current membership, revision, file lease; release on cancel,
revocation, disable, timeout or expiry. Never exceed parent session
expiry or current response plaintext cap 128 KiB including JSON encoding
and other metadata. Split source text at safe Unicode boundaries into
bounded numbered segments. Index and segment both zero-based, consecutive
within page; totalLength UTF16, textSha256 SHA256 UTF8 of full source
page, metadata invariant among segments. Descriptor-only empty page
has one empty segment and explicit gap status, never fabricate text.
Browser verifies every segment/index/count/full UTF16 length/hash/
locator/revision, reassembles one page in memory then invokes the common
existing planner; no silent truncated text. Adapter may produce same
prev/next anchor relationship as local; count and final boundary verified.
Re-read/verify plan source before upload, do not create fresh trust after
expiry without approved session. The existing local bridge document-info
and page APIs remain unchanged; browser adapter presents identical
planner contract. All data remains transient until owner consent.

## Tests / acceptance

- Synthetic PDF with ordered Hebrew pages, repeated text at different
  anchors, verified blank, OCR-needed, non-Hebrew ranges and Unicode
  combining/surrogate boundary; PC/remote exact planId/part hashes,
  no omissions; real page count vs indexed subset.
- One consent, 35+ eligible parts: automatically stage in bounds,
  commit precisely once, at most 20 active child orders concurrently
  including existing unrelated orders, admit remaining as capacity frees.
  Browser close/offline after commit does not lose already staged work;
  reopen owner status, exact older receipts beyond 20.
- Before consent no order API uploads, partially staged parent invisible to
  mentor, commit incomplete fails, cancelled/expired/revoked text purged;
  no pending upload from browser background.
- Exact duplicate/reordered parts/lost responses, stale hashes, changed
  source or OCR revision, malformed ranges/overlap/gaps/forged ID/oversize,
  crossed accounts and CSRF, concurrent tabs and quota races, no raw text
  in status/log/receipts; only identical idempotent retry.
- Same source already has READY child: reuse without changing progress;
  cancellation cannot delete existing READY material. Explicit pause,
  resume, cancel and grant revoke during staging/active processing.
- Remote forged handle, wrong session/index/segment, truncated/reordered
  segment, source changed and expiry/reconnect, no arbitrary path or
  plaintext fallback; no lesson upload without same explicit consent.
- Full-file open separate user-initiated tab on PC/iPhone, blank tab
  created by gesture where needed, verified original Blob only, safe
  unsupported fallback; no hidden uploads or remote public source URL.
- Verify UI displays submitted/prepared counts and gaps independently;
  no COMPLETE if held ranges; common local/remote behavior, dark/RTL,
  accessible progress and explicit cancellation/reconnect controls.
