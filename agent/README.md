# Universal AI File Manager — Local Agent

The agent runs on your computer and makes outbound HTTPS requests to the Cloudflare Worker. It does not expose a local HTTP server or open an inbound port.

## Requirements

- Python 3.10+
- A deployed Worker with D1 and OAuth KV configured
- The Worker `AGENT_API_KEY` secret

## Configure on Linux/macOS

From this directory:

```bash
cp .env.example .env
chmod 600 .env
nano .env
```

Set `PLUGIN_API_URL`, `PLUGIN_AGENT_API_KEY`, a unique `PLUGIN_DEVICE_ID`, and the approved folders in `PLUGIN_ALLOWED_ROOTS`. Then run:

```bash
set -a
. ./.env
set +a
python3 agent.py
```

Windows PowerShell: set the same `PLUGIN_*` environment variables in the current terminal, then run `py agent.py`.

## Run as a background service on Ubuntu

After editing `.env` and setting the approved folders, install the user-level systemd service:

```bash
bash install-linux.sh
systemctl --user status universal-ai-file-manager
journalctl --user -u universal-ai-file-manager -f
```

The service starts at user login, restarts after failures, and can be removed with `bash uninstall-linux.sh`. It does not enable login lingering or run as root.

## Allowed folders

Only folders in `PLUGIN_ALLOWED_ROOTS` are accessible. Relative paths are resolved against those roots. The default is Documents, Downloads, and Desktop when present. Use a narrow list; do not grant the whole home directory or system folders.

## Safety

- Path resolution rejects paths outside configured roots.
- Symlinks are rejected for file reads, writes, deletes, and archive creation.
- File reads are limited to 1 MB; directory listings are limited to 2,000 entries.
- Existing files are not overwritten by create, rename, move, or archive operations.
- File overwrites and file/folder deletion require an explicit confirmation flag from the Worker request; the filesystem layer enforces it.
- ZIP extraction rejects traversal paths and symlink entries and limits expanded data to 100 MB.
- The agent performs only the listed filesystem actions; it does not run shell commands or arbitrary code.

## Supported operations

- List directory contents and read UTF-8 text files.
- Create and edit files; create and delete folders.
- Rename and move files/folders without overwriting destinations.
- Get file and recursive directory sizes in bytes.
- Compress selected files/folders to ZIP and safely extract ZIP archives.

Keep `.env` and the agent API key private. The management API key is not required by this agent.
