-- Earlier editions and what dot answered are lost; the current edition of every lesson stays.
DROP TABLE IF EXISTS library_lesson_fixes;
DROP TABLE IF EXISTS library_lesson_versions;
ALTER TABLE library_lessons DROP COLUMN version;
ALTER TABLE library_lessons DROP COLUMN work;
