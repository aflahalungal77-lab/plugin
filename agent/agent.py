"""Outbound-polling local agent for the Cloudflare Worker command queue."""
from __future__ import annotations

import json
import os
import platform
import socket
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from filesystem import FileOperationError, SafeFileSystem

API_URL = os.environ.get("PLUGIN_API_URL", "").rstrip("/")
API_KEY = os.environ.get("PLUGIN_AGENT_API_KEY", "")
DEVICE_ID = os.environ.get("PLUGIN_DEVICE_ID", socket.gethostname().lower().replace(" ", "-") + "-" + uuid.getnode().to_bytes(6, "big").hex()[-6:])
DEVICE_NAME = os.environ.get("PLUGIN_DEVICE_NAME", socket.gethostname())
POLL_SECONDS = max(1, int(os.environ.get("PLUGIN_POLL_SECONDS", "3")))


def configured_roots() -> list[str]:
    raw = os.environ.get("PLUGIN_ALLOWED_ROOTS", "")
    if raw:
        return [part for part in raw.split(os.pathsep) if part.strip()]
    home = Path.home()
    defaults = [home / name for name in ("Documents", "Downloads", "Desktop")]
    existing = [str(path) for path in defaults if path.exists()]
    return existing or [str(home / "Documents")]


class WorkerClient:
    def request(self, method: str, path: str, payload: dict | None = None):
        body = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            API_URL + path,
            data=body,
            method=method,
            headers={
                "Authorization": f"Bearer {API_KEY}",
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "UniversalAIFileManager-Agent/1.0 (+https://github.com/aflahalungal77-lab/plugin)",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=25) as response:
                raw = response.read(2_000_000)
                return json.loads(raw.decode("utf-8")) if raw else {}
        except urllib.error.HTTPError as exc:
            detail = exc.read(4096).decode("utf-8", errors="replace")
            raise RuntimeError(f"Worker returned HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(f"Cannot reach Worker: {exc.reason}") from exc


def execute(fs: SafeFileSystem, action: str, payload: dict) -> dict:
    if action == "list_files":
        return fs.list_files(payload["path"])
    if action == "read_file":
        return fs.read_file(payload["path"])
    if action == "create_file":
        return fs.create_file(payload["path"], payload["content"])
    if action == "edit_file":
        return fs.edit_file(payload["path"], payload["content"], payload.get("confirmed") is True)
    if action == "create_folder":
        return fs.create_folder(payload["path"])
    if action == "delete_file":
        return fs.delete_file(payload["path"], payload.get("confirmed") is True)
    if action == "delete_folder":
        return fs.delete_folder(payload["path"], payload.get("confirmed") is True)
    if action == "rename_file":
        return fs.rename(payload["path"], payload["newPath"], expected_dir=False)
    if action == "rename_folder":
        return fs.rename(payload["path"], payload["newPath"], expected_dir=True)
    if action == "get_file_size":
        return fs.get_file_size(payload["path"])
    if action == "get_directory_size":
        return fs.get_directory_size(payload["path"])
    if action == "move_file":
        return fs.move(payload["path"], payload["newPath"], expected_dir=False)
    if action == "move_folder":
        return fs.move(payload["path"], payload["newPath"], expected_dir=True)
    if action == "compress_zip":
        return fs.compress_zip(payload["paths"], payload["destination"])
    if action == "extract_zip":
        return fs.extract_zip(payload["path"], payload["destination"])
    raise FileOperationError(f"Unsupported action: {action}")


def main():
    if not API_URL.startswith("https://"):
        raise SystemExit("PLUGIN_API_URL must be an HTTPS Worker URL")
    if not API_KEY:
        raise SystemExit("Set PLUGIN_AGENT_API_KEY before starting the agent")
    fs = SafeFileSystem(configured_roots())
    client = WorkerClient()
    client.request("POST", "/api/devices/register", {
        "id": DEVICE_ID, "name": DEVICE_NAME, "platform": platform.system().lower()
    })
    print(f"Agent connected as {DEVICE_ID}")
    print("Allowed folders:")
    for root in fs.roots:
        print(f" - {root}")
    while True:
        try:
            client.request("POST", "/api/devices/heartbeat", {"deviceId": DEVICE_ID})
            response = client.request("GET", f"/api/agent/commands?device_id={DEVICE_ID}")
            for command in response.get("commands", []):
                try:
                    result = execute(fs, command["action"], command.get("payload") or {})
                    report = {"commandId": command["id"], "deviceId": DEVICE_ID, "success": True, "result": result}
                except Exception as exc:
                    report = {"commandId": command["id"], "deviceId": DEVICE_ID, "success": False, "result": {"error": str(exc)}}
                client.request("POST", "/api/agent/response", report)
        except KeyboardInterrupt:
            print("\nAgent stopped.")
            return
        except Exception as exc:
            print(f"Connection/agent error: {exc}")
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
