-- dot-editor corrections (docs/superpowers/specs/2026-12-01-dot-corrections-design.md).
-- A correction batch changes rows of published lessons through an ordinary revision; every change is journaled here,
-- and each republished lesson records "old snapshot -> new snapshot" so the Reading Room can update a learner's copy
-- in place instead of starting a new one. Rows are only appended or have their status moved (applied -> rolled_back).
CREATE TABLE publication_correction_batches (
  batch_id       TEXT PRIMARY KEY,
  label          TEXT NOT NULL,
  reason         TEXT NOT NULL DEFAULT '',
  actor_id       TEXT NOT NULL,
  source         TEXT NOT NULL CHECK(source IN ('dot','owner')),
  rolled_back_of TEXT REFERENCES publication_correction_batches(batch_id),
  applied        INTEGER NOT NULL DEFAULT 0,
  rejected       INTEGER NOT NULL DEFAULT 0,
  -- pending: the batch is being applied (or was interrupted); done: every row has its final status.
  state          TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done')),
  created_at     TEXT NOT NULL
);
CREATE INDEX ix_publication_correction_batches_created ON publication_correction_batches(created_at DESC);

CREATE TABLE publication_corrections (
  correction_id   TEXT PRIMARY KEY,
  batch_id        TEXT NOT NULL REFERENCES publication_correction_batches(batch_id),
  corpus_id       TEXT NOT NULL,
  slug            TEXT NOT NULL,
  public_work_id  TEXT NOT NULL,
  order_index     INTEGER NOT NULL CHECK(order_index >= 0),
  field           TEXT NOT NULL,
  before_text     TEXT,
  after_text      TEXT,
  defect          TEXT,
  start_ms        INTEGER,
  status          TEXT NOT NULL CHECK(status IN ('pending','applied','rejected','noop','rolled_back')),
  reject_code     TEXT,
  rolled_back_by  TEXT REFERENCES publication_correction_batches(batch_id),
  snapshot_before TEXT,
  snapshot_after  TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX ix_publication_corrections_batch ON publication_corrections(batch_id);
CREATE INDEX ix_publication_corrections_row ON publication_corrections(slug, public_work_id, order_index);

CREATE TABLE publication_snapshot_lineage (
  slug           TEXT NOT NULL,
  public_work_id TEXT NOT NULL,
  from_sha256    TEXT NOT NULL CHECK(length(from_sha256)=64),
  to_sha256      TEXT NOT NULL CHECK(length(to_sha256)=64),
  kind           TEXT NOT NULL CHECK(kind IN ('TEXT_ONLY')),
  changes_json   TEXT NOT NULL CHECK(json_valid(changes_json)),
  created_at     TEXT NOT NULL,
  PRIMARY KEY(slug, public_work_id, to_sha256)
);
CREATE INDEX ix_publication_snapshot_lineage_from ON publication_snapshot_lineage(slug, public_work_id, from_sha256);

-- A corrected lesson has older archives (one per correction). Deleting the lesson must erase all of them, not only the
-- current one recorded in published_corpus_purge_sources (068/069).
CREATE TABLE published_corpus_purge_packages (
  corpus_id      TEXT NOT NULL,
  public_work_id TEXT NOT NULL,
  package_sha256 TEXT NOT NULL CHECK(length(package_sha256)=64),
  PRIMARY KEY(corpus_id, public_work_id, package_sha256)
);
