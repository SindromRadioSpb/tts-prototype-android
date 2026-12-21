-- Evidence-only first intake is never a mentor asset nor a runnable media job.
CREATE TABLE media_targeted_ingress (
 request_id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 device_id TEXT NOT NULL REFERENCES mentor_devices(device_id) ON DELETE RESTRICT,
 video_id TEXT NOT NULL,
 meta_json TEXT NOT NULL,
 scope_json TEXT NOT NULL,
 reason TEXT NOT NULL,
 request_sha TEXT NOT NULL,
 parent_sha TEXT NOT NULL,
 source_bytes INTEGER,
 parent_json TEXT,
 standard_ready INTEGER NOT NULL DEFAULT 0 CHECK(standard_ready IN (0,1)),
 standard_proof_sha TEXT,
 evidence_sha TEXT,
 evidence_json TEXT,
 candidate_sha TEXT,
 candidate_bytes INTEGER,
 review_status TEXT CHECK(review_status IN ('pending','pass','hold')),
 review_sha TEXT,
 review_json TEXT,
 owner_token TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('requested','source_stored','staged','admitted','cancelled')),
 asset_id TEXT REFERENCES mentor_assets(asset_id) ON DELETE RESTRICT,
 batch_id TEXT REFERENCES mentor_batches(batch_id) ON DELETE RESTRICT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX media_targeted_ingress_one_video ON media_targeted_ingress(owner_id,video_id) WHERE status<>'cancelled';
CREATE TRIGGER media_targeted_ingress_admit BEFORE UPDATE OF status ON media_targeted_ingress
WHEN NEW.status='admitted' AND OLD.status='staged'
BEGIN
 SELECT CASE WHEN NEW.review_status IS NOT 'pass' OR NEW.evidence_sha IS NULL OR NEW.candidate_sha IS NULL OR NEW.review_sha IS NULL OR NEW.asset_id IS NULL OR NEW.batch_id IS NULL THEN RAISE(ABORT,'TARGETED_INGRESS_REVIEW_REQUIRED') END;
END;
