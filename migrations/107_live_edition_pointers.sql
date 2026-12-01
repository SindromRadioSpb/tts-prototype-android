-- Live corpora (docs/superpowers/specs/2026-12-01-live-corpora-design.md §3). The server says which immutable edition of
-- a corpus (or of one work) is current; without a row the edition named in code/catalog stays current. A dot
-- correction builds a new immutable edition and moves the pointer in the same transaction as its journal rows.
CREATE TABLE live_edition_pointers (
  corpus_id      TEXT NOT NULL,
  scope_id       TEXT NOT NULL,
  edition_ref    TEXT NOT NULL,
  edition_sha256 TEXT NOT NULL CHECK(length(edition_sha256)=64),
  payload_json   TEXT NOT NULL CHECK(json_valid(payload_json)),
  batch_id       TEXT,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY(corpus_id, scope_id)
);
