-- Existing connections get no additional access. All plan data belongs to the learner.
ALTER TABLE assistant_study_access ADD COLUMN plan INTEGER NOT NULL DEFAULT 0 CHECK(plan IN (0,1));

CREATE TABLE learning_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('active','paused')),
  revision INTEGER NOT NULL CHECK(revision>0),
  schema_version INTEGER NOT NULL DEFAULT 1,
  program_json TEXT NOT NULL,
  checkpoint_json TEXT,
  calibration_from INTEGER NOT NULL DEFAULT 0 CHECK(calibration_from>=0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_from TEXT NOT NULL,
  UNIQUE(user_id,id)
);
CREATE UNIQUE INDEX learning_plans_active ON learning_plans(user_id) WHERE state='active';
CREATE INDEX learning_plans_updated ON learning_plans(user_id,updated_at DESC);

CREATE TABLE learning_plan_results (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  completed_at TEXT NOT NULL,
  approved_from TEXT NOT NULL,
  result_json TEXT NOT NULL,
  PRIMARY KEY(user_id,plan_id,lesson_id),
  UNIQUE(user_id,plan_id,ordinal),
  FOREIGN KEY(user_id,plan_id) REFERENCES learning_plans(user_id,id) ON DELETE CASCADE
);

-- A tool can only stage a proposal. Only a first-party decision can change a plan.
CREATE TABLE learning_plan_offers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES assistant_connections(connection_id) ON DELETE CASCADE,
  grant_revision TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('program','result')),
  client TEXT NOT NULL,
  plan_id TEXT,
  base_revision INTEGER,
  fingerprint TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_ms INTEGER NOT NULL,
  UNIQUE(user_id,connection_id,grant_revision,fingerprint)
);
CREATE INDEX learning_plan_offers_expiry ON learning_plan_offers(expires_ms);
CREATE INDEX learning_plan_offers_owner ON learning_plan_offers(user_id,created_at DESC);
CREATE TRIGGER learning_plan_offer_grant_removed AFTER DELETE ON assistant_study_access
BEGIN
  DELETE FROM learning_plan_offers WHERE connection_id=OLD.connection_id;
END;
CREATE TRIGGER learning_plan_offer_grant_changed AFTER UPDATE OF revision,plan ON assistant_study_access
BEGIN
  DELETE FROM learning_plan_offers WHERE connection_id=OLD.connection_id;
END;
CREATE TRIGGER learning_plan_offer_revoked AFTER UPDATE OF revoked_at ON assistant_connections
WHEN NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM learning_plan_offers WHERE connection_id=NEW.connection_id;
END;
