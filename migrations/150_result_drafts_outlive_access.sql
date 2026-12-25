-- A session summary belongs to the learner. Reconnecting an assistant or changing its access
-- must not remove a summary that waits for the learner's own confirmation. Drafts of programs still go.
DROP TRIGGER learning_plan_offer_grant_removed;
DROP TRIGGER learning_plan_offer_grant_changed;
DROP TRIGGER learning_plan_offer_revoked;
CREATE TRIGGER learning_plan_offer_grant_removed AFTER DELETE ON assistant_study_access
BEGIN
  DELETE FROM learning_plan_offers WHERE connection_id=OLD.connection_id AND kind='program';
END;
CREATE TRIGGER learning_plan_offer_grant_changed AFTER UPDATE OF revision,plan ON assistant_study_access
BEGIN
  DELETE FROM learning_plan_offers WHERE connection_id=OLD.connection_id AND kind='program';
END;
CREATE TRIGGER learning_plan_offer_revoked AFTER UPDATE OF revoked_at ON assistant_connections
WHEN NEW.revoked_at IS NOT NULL
BEGIN
  DELETE FROM learning_plan_offers WHERE connection_id=NEW.connection_id AND kind='program';
END;
