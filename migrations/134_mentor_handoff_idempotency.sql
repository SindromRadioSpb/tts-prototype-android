-- Device handoff replay receipts: only a bounded operation identity and payload hash.
-- Keep a tombstone until the operation ID expires if its draft is deleted early.
CREATE TABLE mentor_handoff_operations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES mentor_devices(device_id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256) = 64),
  batch_id TEXT REFERENCES mentor_batches(batch_id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY(user_id, device_id, operation_id)
);
CREATE INDEX mentor_handoff_expires ON mentor_handoff_operations(expires_at);

-- An INSTEAD OF trigger keeps the draft and receipt in one SQLite statement.
-- Do not open an async JS transaction around these two records on the shared
-- connection: a rollback could undo an unrelated request's acknowledged write.
CREATE VIEW mentor_handoff_create AS
  SELECT NULL AS user_id, NULL AS device_id, NULL AS operation_id,
         NULL AS request_sha256, NULL AS batch_id, NULL AS expires_at,
         NULL AS created_at, NULL AS request_json, NULL AS plan_cutoff WHERE 0;
CREATE TRIGGER mentor_handoff_create_insert INSTEAD OF INSERT ON mentor_handoff_create
BEGIN
  DELETE FROM mentor_handoff_operations WHERE expires_at<=NEW.created_at;
  DELETE FROM mentor_batches WHERE user_id=NEW.user_id AND kind IN ('handoff','proposal') AND created_at<NEW.plan_cutoff;
  INSERT INTO mentor_batches(batch_id,user_id,kind,json,created_at,updated_at)
    VALUES(NEW.batch_id,NEW.user_id,'handoff',NEW.request_json,NEW.created_at,NEW.created_at);
  INSERT INTO mentor_handoff_operations(user_id,device_id,operation_id,request_sha256,batch_id,expires_at)
    VALUES(NEW.user_id,NEW.device_id,NEW.operation_id,NEW.request_sha256,NEW.batch_id,NEW.expires_at);
END;
