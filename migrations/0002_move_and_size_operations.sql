-- Expand the command allow-list for MVP parity: move and size operations.
CREATE TABLE commands_new (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'list_files', 'read_file', 'edit_file', 'create_file',
    'delete_file', 'create_folder', 'delete_folder',
    'rename_file', 'rename_folder', 'move_file', 'move_folder',
    'get_file_size', 'get_directory_size', 'compress_zip', 'extract_zip'
  )),
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  result_json TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

INSERT INTO commands_new (
  id, device_id, action, payload_json, status, result_json,
  created_at, started_at, completed_at
)
SELECT
  id, device_id, action, payload_json, status, result_json,
  created_at, started_at, completed_at
FROM commands;

DROP TABLE commands;
ALTER TABLE commands_new RENAME TO commands;

CREATE INDEX IF NOT EXISTS idx_commands_device_status_created
  ON commands(device_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_commands_created
  ON commands(created_at);
