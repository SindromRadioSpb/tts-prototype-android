-- Destructive downgrade only after exporting plans. Ordinary rollback keeps additive tables.
DROP TRIGGER IF EXISTS learning_plan_offer_revoked;
DROP TRIGGER IF EXISTS learning_plan_offer_grant_changed;
DROP TRIGGER IF EXISTS learning_plan_offer_grant_removed;
DROP TABLE IF EXISTS learning_plan_offers;
DROP TABLE IF EXISTS learning_plan_results;
DROP TABLE IF EXISTS learning_plans;
ALTER TABLE assistant_study_access DROP COLUMN plan;
