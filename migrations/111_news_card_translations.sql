-- Provisional translations of public card metadata, independent of edition or lesson.
CREATE TABLE IF NOT EXISTS news_card_translations (
  item_key TEXT NOT NULL,
  field TEXT NOT NULL CHECK(field IN ('title','subtitle','lead')),
  source_text TEXT NOT NULL,
  translation TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(item_key, field)
) WITHOUT ROWID;
