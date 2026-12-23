-- Learner-owned working copies and historical program definitions.
-- A draft is never the active plan or a source of context for an assistant.
CREATE TABLE learning_plan_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT,
  base_revision INTEGER,
  revision INTEGER NOT NULL CHECK(revision>0),
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  draft_json TEXT NOT NULL CHECK(json_valid(draft_json)),
  CHECK ((plan_id IS NULL AND base_revision IS NULL) OR (plan_id IS NOT NULL AND base_revision IS NOT NULL)),
  FOREIGN KEY(user_id,plan_id) REFERENCES learning_plans(user_id,id) ON DELETE CASCADE
);
CREATE INDEX learning_plan_drafts_owner ON learning_plan_drafts(user_id,updated_at DESC);
CREATE TABLE learning_plan_versions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  saved_at TEXT NOT NULL,
  approved_from TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK(change_kind IN ('edit','schedule')),
  completed_count INTEGER NOT NULL,
  program_json TEXT NOT NULL CHECK(json_valid(program_json)),
  PRIMARY KEY(user_id,plan_id,revision),
  FOREIGN KEY(user_id,plan_id) REFERENCES learning_plans(user_id,id) ON DELETE CASCADE
);
-- Temporary metadata for the website only. No words, source text, private titles or raw links.
CREATE TABLE learning_plan_samples (
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  material_hash TEXT NOT NULL,
  measured_ms INTEGER NOT NULL,
  sample_json TEXT NOT NULL CHECK(json_valid(sample_json)),
  PRIMARY KEY(user_id,plan_id,revision,material_hash),
  FOREIGN KEY(user_id,plan_id) REFERENCES learning_plans(user_id,id) ON DELETE CASCADE
);
CREATE INDEX learning_plan_samples_age ON learning_plan_samples(measured_ms);
CREATE TRIGGER learning_plan_forget_samples AFTER UPDATE OF revision ON learning_plans
BEGIN
  DELETE FROM learning_plan_samples WHERE user_id=NEW.user_id AND plan_id=NEW.id;
END;
-- Short-lived receipts only prevent a retry after a lost response from writing twice.
CREATE TABLE learning_plan_receipts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  op_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  plan_id TEXT,
  draft_id TEXT,
  expires_ms INTEGER NOT NULL,
  reply_json TEXT NOT NULL CHECK(json_valid(reply_json)),
  PRIMARY KEY(user_id,op_id)
);
CREATE INDEX learning_plan_receipt_expiry ON learning_plan_receipts(expires_ms);
CREATE TRIGGER learning_plan_receipts_delete AFTER DELETE ON learning_plans
BEGIN
  DELETE FROM learning_plan_receipts WHERE user_id=OLD.user_id AND plan_id=OLD.id;
END;
CREATE TRIGGER learning_plan_draft_receipts_delete AFTER DELETE ON learning_plan_drafts
BEGIN
  DELETE FROM learning_plan_receipts WHERE user_id=OLD.user_id AND draft_id=OLD.id;
END;
