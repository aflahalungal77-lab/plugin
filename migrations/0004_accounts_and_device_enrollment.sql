-- STAGING ONLY. Do not apply to the live Worker/D1 database.
-- This migration creates the persistence layer for account-based sign-in and
-- one-time device enrollment. Application routes must be deployed together
-- with this schema before enabling the new flow.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_email_normalized
  ON accounts(lower(email));

CREATE TABLE IF NOT EXISTS device_enrollments (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_enrollments_owner_expiry
  ON device_enrollments(owner_id, expires_at);

ALTER TABLE devices ADD COLUMN credential_hash TEXT;
ALTER TABLE devices ADD COLUMN credential_created_at TEXT;
ALTER TABLE devices ADD COLUMN revoked_at TEXT;

CREATE TABLE IF NOT EXISTS security_audit_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  device_id TEXT,
  event_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY (owner_id) REFERENCES accounts(id) ON DELETE SET NULL,
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_security_audit_owner_created
  ON security_audit_events(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_audit_device_created
  ON security_audit_events(device_id, created_at DESC);
