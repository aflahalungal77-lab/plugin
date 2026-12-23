import tempfile
import unittest
import zipfile
from pathlib import Path

from filesystem import FileOperationError, SafeFileSystem


class SafeFileSystemTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "allowed"
        self.root.mkdir()
        self.fs = SafeFileSystem([self.root])

    def tearDown(self):
        self.temp.cleanup()

    def test_create_read_edit_and_list(self):
        self.fs.create_file("hello.txt", "hello")
        self.assertEqual(self.fs.read_file("hello.txt")["content"], "hello")
        self.fs.edit_file("hello.txt", "updated")
        self.assertEqual(self.fs.read_file("hello.txt")["content"], "updated")
        self.assertEqual(self.fs.list_files(".")["items"][0]["name"], "hello.txt")

    def test_reject_outside_path(self):
        with self.assertRaises(FileOperationError):
            self.fs.resolve("../outside.txt")

    def test_delete_requires_confirmation(self):
        self.fs.create_file("x.txt", "x")
        with self.assertRaises(FileOperationError):
            self.fs.delete_file("x.txt", False)
        self.fs.delete_file("x.txt", True)

    def test_rename_refuses_overwrite(self):
        self.fs.create_file("a.txt", "a")
        self.fs.create_file("b.txt", "b")
        with self.assertRaises(FileOperationError):
            self.fs.rename("a.txt", "b.txt", expected_dir=False)

    def test_zip_traversal_rejected(self):
        archive = self.root / "bad.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("../escape.txt", "bad")
        with self.assertRaises(FileOperationError):
            self.fs.extract_zip("bad.zip", "out")


if __name__ == "__main__":
    unittest.main()
