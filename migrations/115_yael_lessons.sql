-- YAEL lessons v2 (docs/planning/YAEL_LESSONS_V2.md): «уроки-шпаргалки» in one data format, seeded from the repo
-- (created_by='seed') and authored by dot. data_json keeps the authoring form; normalizeLesson builds the rest.
CREATE TABLE yael_lessons (
  slug        TEXT PRIMARY KEY NOT NULL CHECK (slug GLOB '[a-z0-9]*' AND length(slug) BETWEEN 2 AND 64),
  ord         INTEGER NOT NULL DEFAULT 100,
  status      TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live','hidden')),
  data_json   TEXT NOT NULL CHECK (json_valid(data_json)),
  version     TEXT NOT NULL CHECK (length(version) = 64),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX ix_yael_lessons_live ON yael_lessons(status, ord);
