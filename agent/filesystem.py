"""Safe, cross-platform filesystem operations for the local agent."""
from __future__ import annotations

import os
import shutil
import zipfile
from pathlib import Path, PurePosixPath
from typing import Iterable

MAX_READ_BYTES = 1_000_000
MAX_WRITE_BYTES = 1_000_000
MAX_LIST_ITEMS = 2_000
MAX_ARCHIVE_FILES = 10_000
CHUNK_SIZE = 1024 * 1024


class FileOperationError(Exception):
    """An expected filesystem operation error."""


class SafeFileSystem:
    def __init__(self, allowed_roots: Iterable[str | Path]):
        roots = []
        for root in allowed_roots:
            path = Path(root).expanduser().resolve()
            path.mkdir(parents=True, exist_ok=True)
            roots.append(path)
        if not roots:
            raise ValueError("At least one allowed root is required")
        self.roots = tuple(dict.fromkeys(roots))

    def resolve(self, value: str | Path, *, must_exist: bool = False) -> Path:
        if not isinstance(value, (str, Path)) or not str(value).strip():
            raise FileOperationError("A non-empty path is required")
        raw = Path(value).expanduser()
        candidates = [raw] if raw.is_absolute() else [root / raw for root in self.roots]
        for candidate in candidates:
            try:
                absolute = candidate.absolute()
                current = Path(absolute.anchor)
                for part in absolute.parts[1:]:
                    current = current / part
                    if current.is_symlink():
                        raise FileOperationError("Symbolic links are not allowed")
                resolved = candidate.resolve(strict=must_exist)
                for root in self.roots:
                    if resolved == root or root in resolved.parents:
                        return resolved
            except (OSError, RuntimeError):
                continue
        raise FileOperationError("Path is outside the configured allowed folders")

    def list_files(self, value: str) -> dict:
        folder = self.resolve(value, must_exist=True)
        if not folder.is_dir():
            raise FileOperationError("Path is not a directory")
        items = []
        try:
            with os.scandir(folder) as entries:
                for index, entry in enumerate(entries):
                    if index >= MAX_LIST_ITEMS:
                        break
                    try:
                        path = Path(entry.path)
                        if entry.is_symlink():
                            kind = "symlink"
                            size = None
                        elif entry.is_dir(follow_symlinks=False):
                            kind = "directory"
                            size = None
                        else:
                            kind = "file"
                            size = entry.stat(follow_symlinks=False).st_size
                        items.append({"name": entry.name, "path": str(path), "type": kind, "size": size})
                    except OSError:
                        continue
        except PermissionError as exc:
            raise FileOperationError("Permission denied") from exc
        return {"path": str(folder), "items": items, "truncated": len(items) >= MAX_LIST_ITEMS}

    def read_file(self, value: str) -> dict:
        path = self.resolve(value, must_exist=True)
        if not path.is_file() or path.is_symlink():
            raise FileOperationError("Path is not a regular file")
        size = path.stat().st_size
        if size > MAX_READ_BYTES:
            raise FileOperationError(f"File is larger than {MAX_READ_BYTES} bytes")
        try:
            return {"path": str(path), "content": path.read_text(encoding="utf-8"), "size": size}
        except UnicodeDecodeError as exc:
            raise FileOperationError("File is not valid UTF-8 text") from exc

    def create_file(self, value: str, content: str) -> dict:
        if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_WRITE_BYTES:
            raise FileOperationError(f"File content must be text no larger than {MAX_WRITE_BYTES} bytes")
        path = self.resolve(value)
        if path.exists():
            raise FileOperationError("Target already exists; refusing to overwrite")
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            with path.open("x", encoding="utf-8") as handle:
                handle.write(content)
        except FileExistsError as exc:
            raise FileOperationError("Target already exists; refusing to overwrite") from exc
        return {"path": str(path), "created": True, "size": path.stat().st_size}

    def edit_file(self, value: str, content: str, confirmed: bool = False) -> dict:
        if not confirmed:
            raise FileOperationError("File overwrite requires explicit confirmation")
        if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_WRITE_BYTES:
            raise FileOperationError(f"File content must be text no larger than {MAX_WRITE_BYTES} bytes")
        path = self.resolve(value, must_exist=True)
        if not path.is_file() or path.is_symlink():
            raise FileOperationError("Path is not a regular file")
        path.write_text(content, encoding="utf-8")
        return {"path": str(path), "updated": True, "size": path.stat().st_size}

    def create_folder(self, value: str) -> dict:
        path = self.resolve(value)
        path.mkdir(parents=True, exist_ok=True)
        return {"path": str(path), "created": True}

    def delete_file(self, value: str, confirmed: bool) -> dict:
        if not confirmed:
            raise FileOperationError("Deletion requires explicit confirmation")
        path = self.resolve(value, must_exist=True)
        if not path.is_file() or path.is_symlink():
            raise FileOperationError("Path is not a regular file")
        path.unlink()
        return {"path": str(path), "deleted": True}

    def delete_folder(self, value: str, confirmed: bool) -> dict:
        if not confirmed:
            raise FileOperationError("Folder deletion requires explicit confirmation")
        path = self.resolve(value, must_exist=True)
        if not path.is_dir() or path.is_symlink():
            raise FileOperationError("Path is not a regular directory")
        if path in self.roots:
            raise FileOperationError("Cannot delete an allowed root folder")
        shutil.rmtree(path)
        return {"path": str(path), "deleted": True}

    def rename(self, old_value: str, new_value: str, *, expected_dir: bool) -> dict:
        source = self.resolve(old_value, must_exist=True)
        target = self.resolve(new_value)
        if source == target:
            raise FileOperationError("Source and destination are the same")
        if source.is_symlink() or (expected_dir and not source.is_dir()) or (not expected_dir and not source.is_file()):
            raise FileOperationError("Source has an unexpected type")
        if target.exists():
            raise FileOperationError("Destination already exists; refusing to overwrite")
        if expected_dir and source in target.parents:
            raise FileOperationError("Cannot move a folder inside itself")
        target.parent.mkdir(parents=True, exist_ok=True)
        source.rename(target)
        return {"oldPath": str(source), "newPath": str(target), "renamed": True}

    def get_file_size(self, value: str) -> dict:
        path = self.resolve(value, must_exist=True)
        if not path.is_file() or path.is_symlink():
            raise FileOperationError("Path is not a regular file")
        return {"path": str(path), "size": path.stat().st_size, "unit": "bytes"}

    def get_directory_size(self, value: str) -> dict:
        folder = self.resolve(value, must_exist=True)
        if not folder.is_dir() or folder.is_symlink():
            raise FileOperationError("Path is not a regular directory")
        total = 0
        for current, dirs, files in os.walk(folder, followlinks=False):
            dirs[:] = [name for name in dirs if not (Path(current) / name).is_symlink()]
            for name in files:
                item = Path(current) / name
                try:
                    if not item.is_symlink() and item.is_file():
                        total += item.stat().st_size
                except OSError:
                    continue
        return {"path": str(folder), "size": total, "unit": "bytes"}

    def move(self, old_value: str, new_value: str, *, expected_dir: bool) -> dict:
        return self.rename(old_value, new_value, expected_dir=expected_dir)

    def compress_zip(self, values: list[str], destination: str) -> dict:
        if not isinstance(values, list) or not values:
            raise FileOperationError("At least one source path is required")
        sources = [self.resolve(value, must_exist=True) for value in values]
        target = self.resolve(destination)
        if target.exists():
            raise FileOperationError("Archive destination already exists")
        for source in sources:
            if source.is_dir() and (target == source or source in target.parents):
                raise FileOperationError("Archive destination cannot be inside a source folder")
        target.parent.mkdir(parents=True, exist_ok=True)
        count = 0
        with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for source in sources:
                paths = [source] if source.is_file() else source.rglob("*")
                for item in paths:
                    if item.is_symlink():
                        continue
                    if item.is_file():
                        count += 1
                        if count > MAX_ARCHIVE_FILES:
                            raise FileOperationError("Archive contains too many files")
                        archive.write(item, item.relative_to(source.parent).as_posix())
        return {"archive": str(target), "files": count, "size": target.stat().st_size}

    def extract_zip(self, archive_value: str, destination: str) -> dict:
        archive_path = self.resolve(archive_value, must_exist=True)
        target = self.resolve(destination)
        if not archive_path.is_file() or not zipfile.is_zipfile(archive_path):
            raise FileOperationError("Source is not a valid ZIP archive")
        if target.exists() and (not target.is_dir() or any(target.iterdir())):
            raise FileOperationError("Extraction destination must be a new or empty folder")
        target.mkdir(parents=True, exist_ok=True)
        extracted = 0
        with zipfile.ZipFile(archive_path) as archive:
            members = archive.infolist()
            if len(members) > MAX_ARCHIVE_FILES:
                raise FileOperationError("Archive contains too many entries")
            total_uncompressed = sum(member.file_size for member in members)
            if total_uncompressed > 100 * 1024 * 1024:
                raise FileOperationError("Archive expands beyond the 100 MB safety limit")
            seen = set()
            for member in members:
                name = member.filename.replace("\\", "/")
                pure = PurePosixPath(name)
                if pure.is_absolute() or any(part in ("..", "") for part in pure.parts):
                    raise FileOperationError("Unsafe path detected inside ZIP archive")
                mode = (member.external_attr >> 16) & 0o170000
                if mode == 0o120000:
                    raise FileOperationError("ZIP symlinks are not allowed")
                output = (target / Path(*pure.parts)).resolve()
                if target.resolve() not in (output, *output.parents):
                    raise FileOperationError("Archive entry escapes extraction destination")
                if output in seen:
                    raise FileOperationError("Archive contains duplicate destination paths")
                seen.add(output)
            for member in members:
                output = target / Path(*PurePosixPath(member.filename.replace("\\", "/")).parts)
                if member.is_dir():
                    output.mkdir(parents=True, exist_ok=True)
                    continue
                output.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as source, output.open("xb") as sink:
                    shutil.copyfileobj(source, sink, CHUNK_SIZE)
                extracted += 1
        return {"archive": str(archive_path), "destination": str(target), "files": extracted}
