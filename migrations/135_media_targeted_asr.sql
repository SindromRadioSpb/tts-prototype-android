-- Existing standard repair remains unchanged. Targeted proposals never enter ordinary ingest.
ALTER TABLE media_asr_repairs ADD COLUMN mode TEXT NOT NULL DEFAULT 'standard' CHECK(mode IN ('standard','targeted_v1'));
ALTER TABLE media_asr_repairs ADD COLUMN scope_json TEXT;
ALTER TABLE media_asr_repairs ADD COLUMN evidence_sha TEXT;
ALTER TABLE media_asr_repairs ADD COLUMN review_sha TEXT;
ALTER TABLE media_asr_repairs ADD COLUMN review_status TEXT CHECK(review_status IN ('pending','pass','hold'));
ALTER TABLE media_asr_repairs ADD COLUMN review_json TEXT;
CREATE TRIGGER media_targeted_asr_gate BEFORE UPDATE OF status ON media_asr_repairs
WHEN NEW.status='applied' AND OLD.status='staged' AND NEW.mode='targeted_v1'
BEGIN
 SELECT CASE WHEN NEW.review_status IS NOT 'pass' OR NEW.evidence_sha IS NULL OR NEW.review_sha IS NULL OR NEW.review_json IS NULL THEN RAISE(ABORT,'ASR_TARGETED_REVIEW_REQUIRED') END;
END;
CREATE TABLE media_asr_repair_rollbacks (
 rollback_request_id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE REFERENCES media_asr_repairs(request_id) ON DELETE RESTRICT,
 job_id TEXT NOT NULL REFERENCES media_jobs(job_id) ON DELETE RESTRICT,
 owner_id TEXT NOT NULL,
 expected_sha TEXT NOT NULL,
 previous_sha TEXT NOT NULL,
 previous_bytes INTEGER NOT NULL,
 expected_count INTEGER NOT NULL,
 created_at TEXT NOT NULL
);
CREATE TRIGGER media_targeted_asr_rollback AFTER INSERT ON media_asr_repair_rollbacks
BEGIN
 UPDATE media_jobs SET asr_zip_sha256=NEW.previous_sha,asr_zip_bytes=NEW.previous_bytes,
   asr_repair_count=asr_repair_count+1,status='asr_ready',dot_editor_id=NULL,dot_lease_until=NULL,dot_lease_generation=NULL,
   error_code=NULL,error_detail=NULL,progress=NULL,step_detail=NULL,updated_at=NEW.created_at
 WHERE job_id=NEW.job_id AND source='owner' AND created_by=NEW.owner_id AND asr_zip_sha256=NEW.expected_sha
   AND asr_repair_count=NEW.expected_count AND status IN ('asr_ready','failed_publish') AND upload_count=0 AND archive_sha256 IS NULL
   AND published_slug IS NULL AND published_work_id IS NULL AND published_at IS NULL AND withdrawn_at IS NULL
   AND lease_key_id IS NULL AND lease_until IS NULL AND dot_lease_until IS NULL
   AND NOT EXISTS(SELECT 1 FROM media_asr_repairs WHERE job_id=NEW.job_id AND status IN ('requested','staged'))
   AND EXISTS(SELECT 1 FROM media_asr_repairs r JOIN mentor_tasks t ON t.task_id=r.task_id JOIN mentor_assets a ON a.asset_id=t.asset_id
      WHERE r.request_id=NEW.request_id AND r.job_id=NEW.job_id AND r.owner_id=NEW.owner_id AND r.mode='targeted_v1' AND r.status='applied'
      AND r.candidate_sha=NEW.expected_sha AND r.expected_sha=NEW.previous_sha AND r.expected_count+1=NEW.expected_count
      AND r.video_id=media_jobs.video_id AND media_jobs.url='https://www.youtube.com/watch?v='||r.video_id
      AND json_extract(media_jobs.mentor_json,'$.task_id')=r.task_id AND COALESCE(json_extract(media_jobs.mentor_json,'$.rights_at'),'')<>''
      AND t.job_id=NEW.job_id AND t.user_id=NEW.owner_id AND t.audience='public' AND t.review_zip IS NULL AND t.review_sha IS NULL
      AND a.user_id=NEW.owner_id AND a.video_id=r.video_id AND a.audio_sha=r.audio_sha);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'ASR_REPAIR_STALE') END;
END;
