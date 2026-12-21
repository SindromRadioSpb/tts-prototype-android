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
