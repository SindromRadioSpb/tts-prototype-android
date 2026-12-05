-- A timed exam in parts (YAEL_EXAM_BLUEPRINT.md §1): when the learner finished a part early, { "P1": ms, ... }.
-- The schedule itself follows from created_at and the parts of the frozen bank.
ALTER TABLE yael_attempts ADD COLUMN parts_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(parts_json));
