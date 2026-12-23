-- Explicit downgrade only. Export private drafts and program versions first.
DROP TRIGGER IF EXISTS learning_plan_forget_samples;
DROP TRIGGER IF EXISTS learning_plan_receipts_delete;
DROP TRIGGER IF EXISTS learning_plan_draft_receipts_delete;
DROP TABLE IF EXISTS learning_plan_receipts;
DROP TABLE IF EXISTS learning_plan_samples;
DROP TABLE IF EXISTS learning_plan_versions;
DROP TABLE IF EXISTS learning_plan_drafts;
