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
        with self.assertRaises(FileOperationError):
            self.fs.edit_file("hello.txt", "updated")
        self.fs.edit_file("hello.txt", "updated", confirmed=True)
        self.assertEqual(self.fs.read_file("hello.txt")["content"], "updated")
        self.assertEqual(self.fs.list_files(".")["items"][0]["name"], "hello.txt")

    def test_file_write_size_limit(self):
        with self.assertRaises(FileOperationError):
            self.fs.create_file("too-large.txt", "x" * 1_000_001)
        self.fs.create_file("small.txt", "ok")
        with self.assertRaises(FileOperationError):
            self.fs.edit_file("small.txt", "x" * 1_000_001, confirmed=True)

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

    def test_file_and_directory_sizes(self):
        self.fs.create_file("size.txt", "12345")
        self.fs.create_folder("folder")
        self.fs.create_file("folder/inner.txt", "123")
        self.assertEqual(self.fs.get_file_size("size.txt")["size"], 5)
        self.assertEqual(self.fs.get_directory_size("folder")["size"], 3)

    def test_move_file_and_folder(self):
        self.fs.create_file("before.txt", "move me")
        self.fs.move("before.txt", "after.txt", expected_dir=False)
        self.assertEqual(self.fs.read_file("after.txt")["content"], "move me")
        self.fs.create_folder("old-folder")
        self.fs.move("old-folder", "new-folder", expected_dir=True)
        self.assertTrue((self.root / "new-folder").is_dir())

    def test_zip_traversal_rejected(self):
        archive = self.root / "bad.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("../escape.txt", "bad")
        with self.assertRaises(FileOperationError):
            self.fs.extract_zip("bad.zip", "out")


if __name__ == "__main__":
    unittest.main()
