-- 119_user_identities — accounts for everyone (docs/superpowers/specs/2026-12-10-personal-dot-studio-design.md §6).
-- An external sign-in subject (Google `sub`) maps to exactly one LinguistPro user, and a user links at most
-- one subject per provider. Nothing else about the person is stored: no email, no name. The user_id column
-- puts the table in identityRepo's export/delete sweep; ON DELETE CASCADE covers it too.
CREATE TABLE IF NOT EXISTS user_identities (
  provider    TEXT NOT NULL CHECK (provider IN ('google')),
  subject     TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (provider, subject),
  UNIQUE (user_id, provider)
);
