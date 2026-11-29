import importlib.util
import json
import os
import tempfile
import unittest
from unittest.mock import patch

_dir = os.path.dirname(__file__)
_spec = importlib.util.spec_from_file_location("lxc_helper", os.path.join(_dir, "lxc-helper.py"))
lxc_helper = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lxc_helper)


class LxcGuestExec(unittest.TestCase):
    def test_guest_exec_runs_an_allowlisted_path_inside_the_container(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120):
            calls.append((cmd, args, input, timeout))
            return ""

        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            out = json.loads(
                lxc_helper.guest_exec(
                    run=fake_run,
                    body={"name": "web", "path": "bash", "args": ["-lc", "id joseph"], "input": "pem"},
                )
            )
        self.assertTrue(out["ok"])
        self.assertEqual(calls[0][1][:5], ["exec", "web", "--", "bash", "-lc"])
        self.assertEqual(calls[0][2], "pem")
        self.assertGreaterEqual(calls[0][3], 600)
        with self.assertRaises(lxc_helper.HelperError):
            lxc_helper.guest_exec(run=fake_run, body={"name": "web", "path": "/bin/rm", "args": ["-rf", "/"]})
        with self.assertRaises(lxc_helper.HelperError):
            lxc_helper.guest_exec(run=fake_run, body={"name": "../etc", "path": "bash", "args": ["-lc", "id"]})
        self.assertEqual(len(calls), 1)


class LxcHelperNixos(unittest.TestCase):
    def test_write_config_creates_share(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120):
            calls.append((cmd, args))
            return ""

        with tempfile.TemporaryDirectory() as tmp:
            env = {"XDG_DATA_HOME": tmp}
            with patch.dict(os.environ, env, clear=False):
                out = json.loads(
                    lxc_helper.write_nixos_config(
                        run=fake_run,
                        body={"name": "web", "configuration": "{ }\n", "cacheConf": "extra-substituters = http://x\n"},
                    )
                )
                self.assertTrue(out["ok"])
                root = os.path.join(tmp, "omarchy-connector", "nixos-configs", "web")
                self.assertEqual(out["path"], root)
                self.assertTrue(os.path.isdir(root))
                with open(os.path.join(root, "configuration.nix"), encoding="utf-8") as fh:
                    self.assertEqual(fh.read(), "{ }\n")
                with open(os.path.join(root, "nix-cache.conf"), encoding="utf-8") as fh:
                    self.assertIn("extra-substituters", fh.read())

    def test_read_config_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"XDG_DATA_HOME": tmp}, clear=False):
                out = json.loads(lxc_helper.read_nixos_config("app"))
                self.assertEqual(out, {"config": "", "present": False})

    def test_write_config_rejects_null_and_oversized(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"XDG_DATA_HOME": tmp}, clear=False):
                with self.assertRaises(lxc_helper.HelperError) as null:
                    lxc_helper.write_nixos_config(body={"name": "web", "configuration": "x\0y"})
                self.assertIn("null", str(null.exception).lower())
                with self.assertRaises(lxc_helper.HelperError) as big:
                    lxc_helper.write_nixos_config(body={"name": "web", "configuration": "x" * (512 * 1024 + 1)})
                self.assertIn("too large", str(big.exception))

    def test_ensure_nixos_image_refuses_other_urls(self):
        with self.assertRaises(lxc_helper.HelperError) as err:
            lxc_helper.ensure_nixos_image(body={"url": "https://evil.example/bundle.tar.xz"})
        self.assertIn("isn’t allowed", str(err.exception))

    def test_launch_nixos_share_adds_disk(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120):
            calls.append(args)
            return ""

        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"XDG_DATA_HOME": tmp}, clear=False):
                with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
                    lxc_helper.launch_containers(
                        run=fake_run,
                        body={
                            "name": "nix1",
                            "source": "images:nixos/24.11",
                            "configs": ["security.nesting=true"],
                            "diskGiB": 8,
                            "nixosShare": True,
                        },
                    )
        self.assertTrue(any(a[0] == "launch" for a in calls))
        mount = next(a for a in calls if a[0] == "config" and "modc-nixos-config" in a)
        self.assertIn("readonly=true", mount)
        self.assertTrue(any(x.startswith("source=") for x in mount))


if __name__ == "__main__":
    unittest.main()