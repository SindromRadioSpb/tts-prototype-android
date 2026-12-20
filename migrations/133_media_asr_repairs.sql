-- Explicit owner-requested repair; the old ASR archive and mentor_assets remain immutable.
ALTER TABLE media_jobs ADD COLUMN asr_repair_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE media_jobs ADD COLUMN dot_lease_generation TEXT;
ALTER TABLE mentor_tasks ADD COLUMN asr_review_token TEXT;
ALTER TABLE mentor_tasks ADD COLUMN asr_approved_generation TEXT;
CREATE TABLE media_asr_repairs (
  request_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES media_jobs(job_id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES mentor_tasks(task_id) ON DELETE RESTRICT,
  expected_status TEXT NOT NULL CHECK(expected_status IN ('asr_ready','failed_publish')),
  expected_sha TEXT NOT NULL,
  expected_count INTEGER NOT NULL,
  video_id TEXT NOT NULL,
  audio_sha TEXT NOT NULL,
  reason TEXT NOT NULL,
  owner_token TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('requested','staged','applied','cancelled')),
  worker_key TEXT,
  worker_generation TEXT,
  worker_until TEXT,
  candidate_sha TEXT,
  candidate_bytes INTEGER,
  evidence_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX media_asr_repairs_owner ON media_asr_repairs(owner_id,job_id);
CREATE UNIQUE INDEX media_asr_repairs_one_open ON media_asr_repairs(job_id)
  WHERE status IN ('requested','staged');
CREATE UNIQUE INDEX media_asr_repairs_applied_sha ON media_asr_repairs(job_id,candidate_sha)
  WHERE status='applied';
-- One atomic statement both commits the request and swaps only the matching active pointer.
-- RAISE(ABORT) rolls back the ledger change if any guard fails.
CREATE TRIGGER media_asr_repair_apply AFTER UPDATE OF status ON media_asr_repairs
WHEN NEW.status='applied' AND OLD.status='staged'
BEGIN
  UPDATE media_jobs SET asr_zip_sha256=NEW.candidate_sha, asr_zip_bytes=NEW.candidate_bytes,
    asr_repair_count=asr_repair_count+1, status='asr_ready', dot_editor_id=NULL,
    dot_lease_until=NULL, dot_lease_generation=NULL, error_code=NULL, error_detail=NULL,
    progress=NULL, step_detail=NULL, updated_at=NEW.updated_at
  WHERE job_id=NEW.job_id AND source='owner' AND created_by=NEW.owner_id
    AND video_id=NEW.video_id AND url='https://www.youtube.com/watch?v='||NEW.video_id
    AND asr_zip_sha256=NEW.expected_sha AND asr_repair_count=NEW.expected_count
    AND status=NEW.expected_status AND upload_count=0 AND archive_sha256 IS NULL
    AND published_slug IS NULL AND published_work_id IS NULL AND published_at IS NULL
    AND withdrawn_at IS NULL AND lease_key_id IS NULL AND lease_until IS NULL AND dot_lease_until IS NULL
    AND json_extract(mentor_json,'$.task_id')=NEW.task_id AND COALESCE(json_extract(mentor_json,'$.rights_at'),'')<>''
    AND EXISTS (SELECT 1 FROM mentor_tasks t JOIN mentor_assets a ON a.asset_id=t.asset_id
      WHERE t.task_id=NEW.task_id AND t.job_id=NEW.job_id AND t.user_id=NEW.owner_id
        AND t.audience='public' AND t.review_zip IS NULL AND t.review_sha IS NULL
        AND a.user_id=NEW.owner_id AND a.video_id=NEW.video_id AND a.audio_sha=NEW.audio_sha);
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'ASR_REPAIR_STALE') END;
END;
