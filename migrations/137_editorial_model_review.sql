-- Separate opt-in model/editorial review, not a human-audio attestation.
ALTER TABLE media_asr_repairs ADD COLUMN review_mode TEXT NOT NULL DEFAULT 'standard' CHECK(review_mode IN ('standard','editorial_model_review'));
ALTER TABLE media_asr_repairs ADD COLUMN reviewer_id TEXT;
ALTER TABLE media_asr_repairs ADD COLUMN model_ledger_sha TEXT;
ALTER TABLE media_asr_repairs ADD COLUMN model_ledger_json TEXT;
ALTER TABLE media_asr_repairs ADD COLUMN model_review_status TEXT CHECK(model_review_status IN ('pending','pass','hold'));
ALTER TABLE media_targeted_ingress ADD COLUMN review_mode TEXT NOT NULL DEFAULT 'standard' CHECK(review_mode IN ('standard','editorial_model_review'));
ALTER TABLE media_targeted_ingress ADD COLUMN reviewer_id TEXT;
ALTER TABLE media_targeted_ingress ADD COLUMN model_ledger_sha TEXT;
ALTER TABLE media_targeted_ingress ADD COLUMN model_ledger_json TEXT;
ALTER TABLE media_targeted_ingress ADD COLUMN model_review_status TEXT CHECK(model_review_status IN ('pending','pass','hold'));
CREATE TRIGGER media_asr_model_review_apply BEFORE UPDATE OF status ON media_asr_repairs WHEN NEW.status='applied' AND OLD.status='staged' AND NEW.review_mode='editorial_model_review'
BEGIN
 SELECT CASE WHEN NEW.model_review_status IS NOT 'pass' OR NEW.model_ledger_sha IS NULL OR NEW.model_ledger_json IS NULL OR NEW.reviewer_id IS NULL OR json_extract(NEW.review_json,'$.evidence_type') IS NOT 'editorial_model_review' OR json_extract(NEW.review_json,'$.human_audio_verified') IS NOT 0 OR json_extract(NEW.review_json,'$.reviewer') IS NOT NEW.reviewer_id OR json_extract(NEW.review_json,'$.ledger_sha256') IS NOT NEW.model_ledger_sha OR NOT EXISTS(SELECT 1 FROM news_editors WHERE editor_id=substr(NEW.reviewer_id,8) AND created_by=NEW.owner_id AND status='ACTIVE') THEN RAISE(ABORT,'ASR_MODEL_REVIEW_REQUIRED') END;
END;
CREATE TRIGGER media_ingress_model_review_apply BEFORE UPDATE OF status ON media_targeted_ingress WHEN NEW.status='admitted' AND OLD.status='staged' AND NEW.review_mode='editorial_model_review'
BEGIN
 SELECT CASE WHEN NEW.model_review_status IS NOT 'pass' OR NEW.model_ledger_sha IS NULL OR NEW.model_ledger_json IS NULL OR NEW.reviewer_id IS NULL OR json_extract(NEW.review_json,'$.evidence_type') IS NOT 'editorial_model_review' OR json_extract(NEW.review_json,'$.human_audio_verified') IS NOT 0 OR json_extract(NEW.review_json,'$.reviewer') IS NOT NEW.reviewer_id OR json_extract(NEW.review_json,'$.ledger_sha256') IS NOT NEW.model_ledger_sha OR NOT EXISTS(SELECT 1 FROM news_editors WHERE editor_id=substr(NEW.reviewer_id,8) AND created_by=NEW.owner_id AND status='ACTIVE') THEN RAISE(ABORT,'ASR_MODEL_REVIEW_REQUIRED') END;
END;
