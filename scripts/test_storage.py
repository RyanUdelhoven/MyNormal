"""Exercise the Compose contract with fictional storage. Do not load local credentials."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import sqlite3
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]


def config(path=None):
    env = {k: os.environ[k] for k in ("PATH", "HOME") if k in os.environ}
    if path is not None:
        env["MEASUREMENTS_DATA_DIR"] = str(path)
    return subprocess.run(
        ["docker", "compose", "--env-file", os.devnull, "-f", "compose.yml", "config", "--format", "json"],
        cwd=ROOT, capture_output=True, text=True, env=env, check=False,
    )


class Storage(unittest.TestCase):
    def test_existing_data_never_initializes_or_accepts_a_different_database(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work).resolve() / "mynormal.sqlite"

            def check(mode):
                return subprocess.run(
                    ["node", "--no-warnings", str(ROOT / "scripts" / "verify-storage.mjs"), str(path)],
                    env={"PATH": os.environ["PATH"], "DATASET_MODE": mode},
                    capture_output=True, text=True, check=False,
                ).returncode

            self.assertNotEqual(check("existing"), 0)
            self.assertFalse(path.exists())
            self.assertNotEqual(check("typo"), 0)
            self.assertEqual(check("demo"), 0)
            self.assertFalse(path.exists())
            db = sqlite3.connect(path)
            db.execute("CREATE TABLE wrong (id INTEGER)")
            db.close()
            self.assertNotEqual(check("existing"), 0)
            db = sqlite3.connect(path)
            db.executescript("CREATE TABLE journal(id INTEGER PRIMARY KEY,metadata TEXT,revision INTEGER); CREATE TABLE entries(date TEXT PRIMARY KEY,body TEXT,id TEXT); INSERT INTO journal VALUES (1,'{\"version\":1,\"metrics\":[]}',0)")
            db.close()
            self.assertEqual(check("existing"), 0)
            link = path.with_suffix(".saved")
            path.rename(link)
            path.symlink_to(link)
            self.assertNotEqual(check("existing"), 0)

    def test_server_refuses_to_initialize_missing_personal_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp).resolve() / "mynormal.sqlite"
            server = ROOT / "server.mjs"
            result = subprocess.run(["node", "--no-warnings", str(server)], cwd=tmp,
                env={"PATH":os.environ["PATH"], "DB_PATH":str(path),
                     "PORT":"0","DATASET_MODE":"existing"}, timeout=2, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(path.exists())
            self.assertIn(b"dataset directory",result.stderr)

    def test_requires_explicit_source(self):
        output = config()
        self.assertNotEqual(output.returncode, 0)
        self.assertIn("MEASUREMENTS_DATA_DIR", output.stderr)

    def test_one_external_dataset(self):
        with tempfile.TemporaryDirectory(prefix="external storage ") as path:
            result = config(Path(path).resolve())
            self.assertEqual(result.returncode, 0, result.stderr)
            service = json.loads(result.stdout)["services"]["web"]
            mount, = service["volumes"]
            self.assertEqual(mount["type"], "bind")
            self.assertEqual(Path(mount["source"]).resolve(), Path(path).resolve())
            self.assertEqual(mount["target"], "/data")
            self.assertIs(mount["bind"]["create_host_path"], False)
            self.assertEqual(service["environment"]["DATASET_MODE"], "existing")


if __name__ == "__main__":
    unittest.main()
