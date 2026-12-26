-- Add tenant ownership without changing the existing production database.
-- Existing single-owner devices are assigned to the current owner subject.
ALTER TABLE devices ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'owner';
CREATE INDEX IF NOT EXISTS idx_devices_owner_last_seen
  ON devices(owner_id, last_seen DESC);

-- Commands inherit ownership through their device relationship. This index
-- supports owner-scoped command lookups without duplicating tenant data.
CREATE INDEX IF NOT EXISTS idx_commands_device_id_id
  ON commands(device_id, id);
