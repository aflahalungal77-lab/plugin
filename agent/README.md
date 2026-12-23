# Universal AI File Manager — Local Agent

The agent runs on the user's computer and makes outbound HTTPS requests to the Cloudflare Worker. It does not expose a local HTTP server or open an inbound port.

## Requirements
- Python 3.10+
- A deployed Worker with D1 configured
- Worker API key

## Configure (Linux/macOS)
From this directory:
```bash
cp .env.example .env
```
Edit `.env`, then export its variables into the current shell:
```bash
set -a
. ./.env
set +a
python3 agent.py
```

Windows PowerShell: set the same `PLUGIN_*` environment variables in the current terminal, then run `py agent.py`.

## Allowed folders
Only folders in `PLUGIN_ALLOWED_ROOTS` are accessible. Relative paths are resolved against those roots. The default is Documents, Downloads, and Desktop when present. Use a narrow list; do not grant the whole home directory or system folders.

## Safety
- Path resolution rejects paths outside configured roots.
- Symlinks are not followed for file reads, writes, deletes, or archive creation.
- File reads are limited to 1 MB.
- Existing files are not overwritten by create/rename/archive operations.
- File/folder deletion requires an explicit confirmation flag from the Worker request.
- ZIP extraction rejects traversal paths and symlink entries.
- The agent performs only the listed filesystem actions; it does not run shell commands or arbitrary code.\n\n## Supported operations\n- List directory contents and read UTF-8 text files (1 MB maximum).\n- Create and edit files; create and delete folders.\n- Rename and move files/folders without overwriting destinations.\n- Get file and recursive directory sizes in bytes.\n- Compress selected files/folders to ZIP and safely extract ZIP archives.\n\nThe legacy MVP route `compress-directory` referenced a `compress_directory` function that was absent from its `files.py`; this agent exposes ZIP compression instead.

Keep `.env` and the API key private. The Worker API key currently authenticates the agent and API callers; use a dedicated key for this agent deployment.
