-- R1b stores only approved public device grants and revocation epochs.
-- No pairing secret, private key, session data, nonce, query or ciphertext.
CREATE TABLE knowledge_remote_pcs (
  pc_id TEXT PRIMARY KEY CHECK(length(pc_id)=32 AND pc_id NOT GLOB '*[^0-9a-f]*'),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL CHECK(length(profile_id)=32 AND profile_id NOT GLOB '*[^0-9a-f]*'),
  key_x TEXT NOT NULL CHECK(length(key_x)=43 AND key_x NOT GLOB '*[^A-Za-z0-9_-]*'),
  key_y TEXT NOT NULL CHECK(length(key_y)=43 AND key_y NOT GLOB '*[^A-Za-z0-9_-]*'),
  generation INTEGER NOT NULL CHECK(generation>=1),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  UNIQUE(pc_id,user_id)
);
CREATE UNIQUE INDEX knowledge_remote_active_profile ON knowledge_remote_pcs(user_id,profile_id) WHERE revoked_at IS NULL;
CREATE INDEX knowledge_remote_pc_user ON knowledge_remote_pcs(user_id,revoked_at);
CREATE TABLE knowledge_remote_phones (
  pc_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  phone_id TEXT NOT NULL CHECK(length(phone_id)=32 AND phone_id NOT GLOB '*[^0-9a-f]*'),
  key_x TEXT NOT NULL CHECK(length(key_x)=43 AND key_x NOT GLOB '*[^A-Za-z0-9_-]*'),
  key_y TEXT NOT NULL CHECK(length(key_y)=43 AND key_y NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(pc_id,phone_id),
  FOREIGN KEY(pc_id,user_id) REFERENCES knowledge_remote_pcs(pc_id,user_id) ON DELETE CASCADE
);
CREATE INDEX knowledge_remote_phone_user ON knowledge_remote_phones(user_id);
CREATE TRIGGER knowledge_remote_pc_revoke AFTER UPDATE OF revoked_at ON knowledge_remote_pcs
WHEN NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL
BEGIN
  DELETE FROM knowledge_remote_phones WHERE pc_id=NEW.pc_id;
END;
