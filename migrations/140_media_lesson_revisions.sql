-- Owner-reviewed revisions of existing published Mediatheque lessons.
CREATE TABLE media_lesson_revisions (
  revision_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES media_jobs(job_id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  work_id TEXT NOT NULL,
  target TEXT NOT NULL,
  base_hash TEXT NOT NULL,
  base_edition_id TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('editing','preview','rejected','published','rolled_back','closed')),
  total_rows INTEGER,
  rows_json TEXT NOT NULL DEFAULT '[]',
  draft_hash TEXT NOT NULL,
  page_receipts_json TEXT NOT NULL DEFAULT '[]',
  candidate_archive BLOB,
  base_archive BLOB,
  preview_hash TEXT,
  preview_json TEXT,
  published_hash TEXT,
  receipt_json TEXT,
  rollback_receipt_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX media_lesson_revisions_one_open
  ON media_lesson_revisions(job_id) WHERE state IN ('editing','preview');
CREATE INDEX media_lesson_revisions_owner ON media_lesson_revisions(owner_id,created_at DESC);
CREATE INDEX media_lesson_revisions_editor ON media_lesson_revisions(target,state,created_at DESC);



CREATE TRIGGER media_lesson_revisions_job_closed
AFTER UPDATE OF status,withdrawn_at,asr_zip_sha256,published_slug,published_work_id ON media_jobs
WHEN NEW.status <> 'published' OR NEW.withdrawn_at IS NOT NULL OR
  NEW.asr_zip_sha256 IS NOT OLD.asr_zip_sha256 OR NEW.published_slug IS NOT OLD.published_slug OR
  NEW.published_work_id IS NOT OLD.published_work_id
BEGIN
  UPDATE media_lesson_revisions SET state='closed',candidate_archive=NULL,base_archive=NULL,rows_json='[]',
    page_receipts_json='[]',preview_json=NULL,receipt_json=NULL,rollback_receipt_json=NULL
    WHERE job_id=NEW.job_id AND state<>'closed';
END;
CREATE TRIGGER media_lesson_revisions_work_purged
AFTER INSERT ON published_corpus_edition_purges
BEGIN
  UPDATE media_lesson_revisions SET state='closed',candidate_archive=NULL,base_archive=NULL,rows_json='[]',
    page_receipts_json='[]',preview_json=NULL,receipt_json=NULL,rollback_receipt_json=NULL
    WHERE slug=(SELECT slug FROM published_corpora WHERE corpus_id=NEW.corpus_id)
      AND work_id=NEW.public_work_id AND state<>'closed';
END;
