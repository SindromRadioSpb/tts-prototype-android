-- Shadow review metadata only; never touches publication or ASR originals.
CREATE TABLE media_translation_reviews (
  job_id TEXT PRIMARY KEY REFERENCES media_jobs(job_id) ON DELETE CASCADE,
  revision_sha256 TEXT NOT NULL,
  asr_sha256 TEXT NOT NULL,
  archive_sha256 TEXT,
  author_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('draft','published')),
  rows_json TEXT NOT NULL,
  signals_json TEXT NOT NULL,
  verdict_json TEXT,
  reviewer_id TEXT,
  updated_at TEXT NOT NULL
);
