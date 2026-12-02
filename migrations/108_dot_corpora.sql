-- Public corpora made by dot (docs/superpowers/specs/2026-12-02-dot-corpora-design.md, phase K1).
-- A dot corpus is one shelf in the Reading Room. Its materials are ordinary publications: they live in volumes, each
-- volume a publisher corpus of at most 500 materials, because every publish copies all rows of its corpus into a new
-- draft and edition (migration 104 deduplicates the bodies, not the rows). Up to 10 000 materials per corpus.
-- dot may hide a corpus or a material; only the owner deletes (soft for 30 days, then purged) and restores.
CREATE TABLE dot_corpora (
  corpus_id      TEXT PRIMARY KEY CHECK(corpus_id GLOB 'dc_*'),
  slug           TEXT NOT NULL UNIQUE,
  title          TEXT NOT NULL,
  title_json     TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(title_json)),
  description    TEXT NOT NULL DEFAULT '',
  category       TEXT NOT NULL DEFAULT '',
  taxonomy_json  TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(taxonomy_json)),
  lang_pair      TEXT NOT NULL DEFAULT 'he-ru',
  status         TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live','hidden','deleted')),
  material_count INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE TABLE dot_corpus_volumes (
  corpus_id      TEXT NOT NULL REFERENCES dot_corpora(corpus_id),
  volume_no      INTEGER NOT NULL CHECK(volume_no >= 1),
  pub_corpus_id  TEXT NOT NULL UNIQUE,
  pub_slug       TEXT NOT NULL UNIQUE,
  withdrawn      INTEGER NOT NULL DEFAULT 0 CHECK(withdrawn IN (0,1)),
  PRIMARY KEY(corpus_id, volume_no)
);
CREATE TABLE dot_corpus_materials (
  material_id    TEXT PRIMARY KEY CHECK(material_id GLOB 'dm_*'),
  corpus_id      TEXT NOT NULL REFERENCES dot_corpora(corpus_id),
  volume_no      INTEGER NOT NULL,
  source_work_id TEXT NOT NULL UNIQUE,
  public_work_id TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64),
  snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),
  title          TEXT NOT NULL,
  taxonomy_path  TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(taxonomy_path)),
  source_json    TEXT NOT NULL CHECK(json_valid(source_json)),
  generated      INTEGER NOT NULL DEFAULT 0 CHECK(generated IN (0,1)),
  status         TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live','hidden','deleted','purged')),
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  UNIQUE(corpus_id, content_sha256)
);
CREATE INDEX dot_corpus_materials_corpus ON dot_corpus_materials(corpus_id, status);
CREATE TABLE dot_corpus_events (
  event_id       TEXT PRIMARY KEY,
  corpus_id      TEXT NOT NULL,
  material_id    TEXT,
  action         TEXT NOT NULL,
  actor          TEXT NOT NULL,
  detail_json    TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail_json)),
  created_at     TEXT NOT NULL
);
CREATE INDEX dot_corpus_events_corpus ON dot_corpus_events(corpus_id, created_at);
