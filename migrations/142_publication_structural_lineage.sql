CREATE TABLE publication_structural_lineage(
  slug TEXT NOT NULL,
  public_work_id TEXT NOT NULL,
  from_sha256 TEXT NOT NULL CHECK(length(from_sha256)=64),
  to_sha256 TEXT NOT NULL CHECK(length(to_sha256)=64 AND from_sha256<>to_sha256),
  delta_json TEXT NOT NULL CHECK(json_valid(delta_json)),
  PRIMARY KEY(slug,public_work_id,to_sha256)
);
