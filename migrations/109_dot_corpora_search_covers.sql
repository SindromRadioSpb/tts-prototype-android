-- dot corpora K3/K4 (docs/superpowers/specs/2026-12-02-dot-corpora-design.md): search across every dot corpus and
-- corpus covers. The index holds the title and the text of each material (Hebrew without niqqud, the translation);
-- the service keeps it in step on upload, correction refresh and return, and fills anything missing hourly.
-- A cover is a colour and an emoji, and/or an image stored on the server's volume (same origin, so COEP allows it).
CREATE VIRTUAL TABLE dot_corpus_fts USING fts5(
  material_id UNINDEXED,
  corpus_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2'
);
ALTER TABLE dot_corpora ADD COLUMN cover_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(cover_json));
