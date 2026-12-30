-- Durable private document orders. Text exists only while staged; admission moves
-- it into the ordinary private assistant queue atomically.
CREATE TABLE IF NOT EXISTS assistant_document_orders (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 plan_id TEXT NOT NULL,
 document_id TEXT NOT NULL,
 edition_id TEXT NOT NULL,
 grant_id TEXT NOT NULL,
 manifest TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('STAGING','RUNNING','PAUSED','COMPLETE','PARTIAL','FAILED','CANCELLED','REVOKED','EXPIRED')),
 reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0),
 parts_total INTEGER NOT NULL CHECK(parts_total>0),
 has_gaps INTEGER NOT NULL CHECK(has_gaps IN (0,1)),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 UNIQUE(user_id,plan_id), UNIQUE(id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_document_orders_owner ON assistant_document_orders(user_id,status,created_at);
CREATE TABLE IF NOT EXISTS assistant_document_parts (
 parent_id TEXT NOT NULL,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 chunk_id TEXT NOT NULL,
 input_json TEXT,
 child_id TEXT,
 owned INTEGER NOT NULL DEFAULT 0 CHECK(owned IN (0,1)),
 PRIMARY KEY(parent_id,ordinal), UNIQUE(parent_id,chunk_id),
 FOREIGN KEY(parent_id,user_id) REFERENCES assistant_document_orders(id,user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_doc_parts_child ON assistant_document_parts(user_id,child_id);
CREATE TRIGGER IF NOT EXISTS document_order_parts_create AFTER INSERT ON assistant_document_orders
BEGIN
 INSERT INTO assistant_document_parts(parent_id,user_id,ordinal,chunk_id)
 SELECT NEW.id,NEW.user_id,CAST(j.key AS INTEGER),json_extract(j.value,'$.id')
 FROM json_each(NEW.manifest,'$.chunks') j;
END;
-- A single UPDATE under SQLite's writer lock admits exactly one part. Its
-- ordinary order and receipt are created within the same statement/transaction.
CREATE TRIGGER IF NOT EXISTS document_order_part_admit AFTER UPDATE OF child_id ON assistant_document_parts
WHEN OLD.child_id IS NULL AND NEW.child_id IS NOT NULL
BEGIN
 INSERT INTO assistant_orders(order_id,user_id,kind,status,inputs_json,options_json,title,tags_json,created_at)
 SELECT NEW.child_id,NEW.user_id,'material','QUEUED',json_extract(OLD.input_json,'$.inputs'),
 json_extract(OLD.input_json,'$.options'),json_extract(OLD.input_json,'$.title'),'[]',
 strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE NEW.owned=1;
 UPDATE assistant_document_parts SET input_json=NULL WHERE parent_id=NEW.parent_id AND ordinal=NEW.ordinal;
END;
CREATE TRIGGER IF NOT EXISTS document_order_stop AFTER UPDATE OF status ON assistant_document_orders
WHEN OLD.status<>NEW.status AND NEW.status IN ('CANCELLED','REVOKED','EXPIRED')
BEGIN
 UPDATE assistant_document_parts SET input_json=NULL WHERE parent_id=NEW.id;
 UPDATE assistant_orders SET status='READY',result_key='assistant:'||order_id,inputs_json=NULL,
 delivered_at=COALESCE(delivered_at,NEW.updated_at)
 WHERE user_id=NEW.user_id AND status='TAKEN' AND order_id IN
 (SELECT child_id FROM assistant_document_parts WHERE parent_id=NEW.id AND owned=1)
 AND EXISTS(SELECT 1 FROM learner_artifacts a WHERE a.user_id=NEW.user_id AND a.kind='text_bundle' AND a.artifact_key='assistant:'||assistant_orders.order_id
 AND json_valid(a.payload_json)
 AND json_extract(a.payload_json,'$.texts[0].source_meta.assistant.order_id')=assistant_orders.order_id
 AND json_extract(a.payload_json,'$.texts[0].source_meta.knowledge.excerptSha256')=json_extract(assistant_orders.inputs_json,'$[0].source.excerptSha256'));
 UPDATE assistant_orders SET status='CANCELLED',inputs_json=NULL WHERE user_id=NEW.user_id AND
 status IN ('QUEUED','TAKEN','FAILED','DECLINED') AND order_id IN
 (SELECT child_id FROM assistant_document_parts WHERE parent_id=NEW.id AND owned=1);
 DELETE FROM assistant_order_parts WHERE user_id=NEW.user_id AND order_id IN
 (SELECT child_id FROM assistant_document_parts WHERE parent_id=NEW.id AND owned=1);
END;
-- Any newer consent record replaces the consent snapshot. Never automatically
-- resume staged text or child jobs under a different grant, even a regrant.
CREATE TRIGGER IF NOT EXISTS document_order_consent_changed AFTER INSERT ON consent_records
WHEN NEW.consent_key='cloud_texts' AND NEW.id=(SELECT id FROM consent_records WHERE user_id=NEW.user_id
 AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1)
BEGIN
 UPDATE assistant_document_orders SET status='REVOKED',reserved_bytes=0,updated_at=NEW.created_at
 WHERE user_id=NEW.user_id AND grant_id<>NEW.id AND status IN ('STAGING','RUNNING','PAUSED');
END;
