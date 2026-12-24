-- Notes from readers about mistakes on the grammar pages. No account or address is stored.
CREATE TABLE IF NOT EXISTS grammar_reports (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  topic TEXT NOT NULL,
  part TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL CHECK(length(text)<=600),
  UNIQUE(day,topic,part,text)
);
