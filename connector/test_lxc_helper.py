import base64
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from io import StringIO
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


class LxcFirstSetup(unittest.TestCase):
    def test_password_and_key_go_in_on_stdin_not_argv(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append((args, input))
            return ""

        key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq chris@laptop"
        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            out = json.loads(
                lxc_helper.first_setup(
                    run=fake_run,
                    body={"name": "web", "password": "correct horse", "sshKey": key},
                )
            )
        self.assertTrue(out["ok"])
        self.assertEqual(calls[0][0], ["exec", "web", "--", "chpasswd"])
        self.assertEqual(calls[0][1], "root:correct horse\n")
        self.assertNotIn("correct horse", " ".join(calls[0][0]))
        self.assertEqual(
            calls[1][0],
            ["exec", "web", "--", "sh", "-c", "umask 077 && mkdir -p /root/.ssh && cat >> /root/.ssh/authorized_keys"],
        )
        self.assertEqual(calls[1][1], key + "\n")
        self.assertNotIn(key, " ".join(calls[1][0]))
        with self.assertRaises(lxc_helper.HelperError):
            lxc_helper.first_setup(run=fake_run, body={"name": "web", "password": "short"})
        with self.assertRaises(lxc_helper.HelperError):
            lxc_helper.first_setup(run=fake_run, body={"name": "web", "password": "correct:horse"})
        with self.assertRaises(lxc_helper.HelperError):
            lxc_helper.first_setup(run=fake_run, body={"name": "web", "sshKey": "not a key"})
        with self.assertRaises(lxc_helper.HelperError):
            lxc_helper.first_setup(run=fake_run, body={"name": "web", "password": "correct horse", "command": "rm -rf /"})
        self.assertEqual(len(calls), 2)

    def test_first_setup_retries_then_reports_the_password(self):
        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            raise lxc_helper.HelperError("container not ready")

        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            with patch.object(lxc_helper.time, "sleep", return_value=None):
                with self.assertRaises(lxc_helper.HelperError) as err:
                    lxc_helper.first_setup(run=fake_run, body={"name": "web", "password": "correct horse"})
        self.assertIn("root password", str(err.exception))
        self.assertNotIn("correct horse", str(err.exception))

    def test_main_dispatches_first_setup(self):
        seen = {}

        def fake(run=None, body=None):
            seen["body"] = body
            return '{"ok": true}'

        with patch.object(lxc_helper, "first_setup", fake):
            with patch.object(lxc_helper.sys, "argv", ["lxc-helper.py", "first-setup"]):
                with patch.object(lxc_helper.sys, "stdin", StringIO('{"name": "web", "password": "correct horse"}')):
                    code = lxc_helper.main()
        self.assertEqual(code, 0)
        self.assertEqual(seen["body"]["name"], "web")
        self.assertEqual(seen["body"]["password"], "correct horse")
        with patch.object(lxc_helper.sys, "argv", ["lxc-helper.py", "sh"]):
            self.assertEqual(lxc_helper.main(), 2)


class LxcConfigPortsSnapshots(unittest.TestCase):
    def test_config_allowlist_disk_and_rejected_keys(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append(args)
            if args[:2] == ["list", "web"]:
                return json.dumps([{"name": "web", "expanded_devices": {"root": {"size": "8GiB"}}}])
            if args[:4] == ["config", "device", "set", "web"]:
                raise lxc_helper.HelperError("not set yet")
            return ""

        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            with patch.object(lxc_helper, "host_cpus", return_value=4):
                with patch.object(lxc_helper, "host_memory_mib", return_value=2048):
                    lxc_helper.apply_config(
                        run=fake_run,
                        body={
                            "name": "web",
                            "set": {
                                "limits.cpu": "2",
                                "limits.memory": "512MiB",
                                "user.modc.notes": "hi",
                            },
                            "unset": ["limits.cpu.allowance"],
                            "diskGiB": 16,
                        },
                    )
                    with self.assertRaises(lxc_helper.HelperError) as bad:
                        lxc_helper.apply_config(run=fake_run, body={"name": "web", "set": {"security.privileged": "true"}})
                    self.assertIn("isn’t allowed", str(bad.exception))
                    with self.assertRaises(lxc_helper.HelperError) as shrink:
                        lxc_helper.apply_config(run=fake_run, body={"name": "web", "diskGiB": 4})
                    self.assertIn("grow but not shrink", str(shrink.exception))
                    with self.assertRaises(lxc_helper.HelperError):
                        lxc_helper.apply_config(run=fake_run, body={"name": "web", "set": {"limits.cpu": "8"}})
        joined = [" ".join(a) for a in calls]
        self.assertIn("config set web limits.cpu=2 limits.memory=512MiB user.modc.notes=hi", joined)
        self.assertIn("config unset web limits.cpu.allowance", joined)
        self.assertIn("config device override web root size=16GiB", joined)
        self.assertNotIn("security.privileged", " ".join(joined))

    def test_ports_match_the_local_proxy_device(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append(args)
            if args[:2] == ["list", "--format"]:
                return json.dumps(
                    [
                        {
                            "name": "other",
                            "devices": {"port-tcp-9000": {"type": "proxy", "listen": "tcp:0.0.0.0:9000", "connect": "tcp:127.0.0.1:80"}},
                        }
                    ]
                )
            return ""

        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            with self.assertRaises(lxc_helper.HelperError) as low:
                lxc_helper.add_port(run=fake_run, body={"name": "web", "protocol": "tcp", "hostPort": 80, "containerPort": 80})
            self.assertIn("1024", str(low.exception))
            with self.assertRaises(lxc_helper.HelperError) as taken:
                lxc_helper.add_port(run=fake_run, body={"name": "web", "protocol": "tcp", "hostPort": 9000, "containerPort": 80})
            self.assertIn("other already uses port 9000", str(taken.exception))
            lxc_helper.add_port(run=fake_run, body={"name": "web", "protocol": "tcp", "hostPort": 8080, "containerPort": 80})
            lxc_helper.remove_port(run=fake_run, body={"name": "web", "protocol": "udp", "hostPort": 8080})
        self.assertIn(
            ["config", "device", "add", "web", "port-tcp-8080", "proxy", "listen=tcp:0.0.0.0:8080", "connect=tcp:127.0.0.1:80"],
            calls,
        )
        self.assertIn(["config", "device", "remove", "web", "port-udp-8080"], calls)

    def test_snapshot_name_rule(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append(args)
            return ""

        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            with self.assertRaises(lxc_helper.HelperError):
                lxc_helper.snapshot_action(run=fake_run, body={"name": "web", "snapshot": "bad name", "action": "create"})
            with self.assertRaises(lxc_helper.HelperError):
                lxc_helper.snapshot_action(run=fake_run, body={"name": "web", "snapshot": "ok", "action": "shell"})
            lxc_helper.snapshot_action(run=fake_run, body={"name": "web", "snapshot": "before-update", "action": "create"})
        self.assertEqual(calls, [["snapshot", "create", "web", "before-update"]])

    def test_list_keeps_snapshots(self):
        raw = json.dumps(
            [{"name": "web", "type": "container", "snapshots": [{"name": "s1", "created_at": "2026-01-01T00:00:00Z"}], "type": "container"}]
        )

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            return raw

        out = json.loads(lxc_helper.list_containers(run=fake_run))
        self.assertEqual(out[0]["snapshots"][0]["name"], "s1")


class LxcFilesBackupsTemplates(unittest.TestCase):
    def test_files_reject_escape_and_keep_bytes_out_of_argv(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append((args, input, binary))
            if args[0] == "file" and args[1] == "pull":
                dest = args[-1]
                if dest != "-":
                    with open(dest, "wb") as fh:
                        fh.write(b"payload-bytes")
                return b"payload-bytes"
            if args[0] == "query":
                return '["hello.txt"]'
            return ""

        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"XDG_DATA_HOME": tmp}, clear=False):
                with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
                    with patch.object(lxc_helper, "incus_file_type", return_value=("file", 5)):
                        with self.assertRaises(lxc_helper.HelperError):
                            lxc_helper.list_dir(run=fake_run, body={"name": "web", "path": "/root/../etc"})
                        with self.assertRaises(lxc_helper.HelperError):
                            lxc_helper.file_stage(run=fake_run, body={"name": "web", "path": "/root/\0secret"})
                        listed = json.loads(lxc_helper.list_dir(run=fake_run, body={"name": "web", "path": "/root"}))
                        self.assertEqual(listed["entries"][0]["name"], "hello.txt")
                        self.assertEqual(listed["entries"][0]["type"], "file")
                        self.assertTrue(any(args[0] == "query" and "%2Froot" in args[1] for args, _, _ in calls))
                        self.assertFalse(any(args[0] == "exec" for args, _, _ in calls))
                        staged = json.loads(lxc_helper.file_stage(run=fake_run, body={"name": "web", "path": "/root/hello.txt"}))
                        self.assertEqual(staged["dir"], False)
                        self.assertEqual(staged["size"], len(b"payload-bytes"))
                        self.assertRegex(staged["token"], r"^[0-9a-f]{16}$")
                        chunk = json.loads(lxc_helper.file_chunk(body={"token": staged["token"], "offset": 0, "length": staged["size"]}))
                        self.assertEqual(chunk["data"], "cGF5bG9hZC1ieXRlcw==")
                        self.assertTrue(chunk["eof"])
                        lxc_helper.file_drop(body={"token": staged["token"]})
                        self.assertFalse(os.path.exists(os.path.join(tmp, "omarchy-connector", "file-stage", staged["token"])))
                        joined = b" ".join(a.encode() if isinstance(a, str) else a for a in calls[-1][0])
                        self.assertNotIn(b"payload-bytes", joined)
                        lxc_helper.push_file(run=fake_run, body={"name": "web", "path": "/root/up.txt", "data": "eHl6"})
            push = calls[-1]
            self.assertEqual(push[0][:4], ["file", "push", "-", "web/root/up.txt"])
            self.assertIn("--uid", push[0])
            self.assertIn("0", push[0])
            self.assertIn("--mode", push[0])
            self.assertIn("0644", push[0])
            self.assertEqual(push[1], b"xyz")
            self.assertNotIn(b"xyz", b" ".join(a.encode() for a in push[0]))
            with patch.object(lxc_helper, "FILE_LIMIT", 2):
                with self.assertRaises(lxc_helper.HelperError) as big:
                    lxc_helper.push_file(run=fake_run, body={"name": "web", "path": "/root/up.txt", "data": "eHl6"})
                self.assertIn("100 MB", str(big.exception))

    def test_allow_backups_uses_the_root_helper(self):
        self.assertTrue(hasattr(lxc_helper, "allow_backups"))
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append((cmd, list(args)))
            return ""

        out = json.loads(lxc_helper.allow_backups(run=fake_run))
        self.assertEqual(out["ok"], True)
        self.assertEqual(calls[0][0], "sudo")
        self.assertEqual(calls[0][1][:2], ["-n", "/usr/local/libexec/omarchy-server/helper.mjs"])
        self.assertEqual(calls[0][1][-1], "incus-allow-backups")

    def test_export_says_to_rerun_setup_when_the_project_blocks_backups(self):
        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            raise lxc_helper.HelperError('Error: Fetch instance backup file: Project "user-1000" doesn\'t allow for backup creation')

        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"XDG_DATA_HOME": tmp}, clear=False):
                with self.assertRaises(lxc_helper.HelperError) as err:
                    lxc_helper.create_backup(run=fake_run, body={"name": "web", "file": "web--20261126T180000Z.tar.gz"})
        self.assertIn("machines-add-lxc", str(err.exception))

    def test_backups_live_under_the_connector_data_dir(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append(args)
            if args[0] == "export":
                with open(args[2], "wb") as fh:
                    fh.write(b"tar")
            return ""

        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"XDG_DATA_HOME": tmp}, clear=False):
                with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
                    made = json.loads(lxc_helper.create_backup(run=fake_run, body={"name": "web", "file": "web--20261126T180000Z.tar.gz"}))
                    self.assertEqual(made["file"], "web--20261126T180000Z.tar.gz")
                    dest = os.path.join(tmp, "omarchy-connector", "container-backups", made["file"])
                    self.assertTrue(os.path.isfile(dest))
                    self.assertEqual(calls[0][:2], ["export", "web"])
                    self.assertEqual(calls[0][2], dest)
                    self.assertIn("--instance-only", calls[0])
                    rows = json.loads(lxc_helper.list_backups(body={"name": "web"}))
                    self.assertEqual(rows[0]["createdAt"], "2026-11-26T18:00:00Z")
                    self.assertEqual(rows[0]["size"], 3)
                    lxc_helper.restore_backup(run=fake_run, body={"file": made["file"], "as": "web-old"})
                    self.assertEqual(calls[-1][:3], ["import", dest, "web-old"])
                    with self.assertRaises(lxc_helper.HelperError):
                        lxc_helper.delete_backup(body={"file": "../../etc/passwd"})
                    lxc_helper.delete_backup(body={"file": made["file"]})
                    self.assertFalse(os.path.isfile(dest))

    def test_copy_and_templates_use_local_incus_only(self):
        calls = []

        def fake_run(cmd, args, input=None, timeout=120, binary=False):
            calls.append(list(args))
            if args[:3] == ["image", "list", "--format"]:
                return json.dumps(
                    [
                        {
                            "type": "container",
                            "aliases": [{"name": "modc/base"}],
                            "properties": {"os": "Debian", "release": "12", "user.modc.from": "web"},
                            "size": 4,
                            "created_at": "2026-01-01T00:00:00Z",
                        }
                    ]
                )
            return ""

        with patch.object(lxc_helper, "incus_path", return_value="/usr/bin/incus"):
            lxc_helper.copy_instance(run=fake_run, body={"name": "web", "as": "web-2"})
            self.assertEqual(calls[0], ["copy", "web", "web-2", "--instance-only"])
            rows = json.loads(lxc_helper.list_templates(run=fake_run, body={}))
            self.assertEqual(rows[0]["alias"], "modc/base")
            self.assertEqual(rows[0]["name"], "base")
            lxc_helper.publish_template(run=fake_run, body={"name": "web", "template": "saved"})
            publish = next(a for a in calls if a[0] == "publish")
            self.assertTrue(publish[1].startswith("web/modc-template-"))
            self.assertEqual(publish[2:4], ["--alias", "modc/saved"])
            self.assertIn("user.modc.from=web", publish)
            self.assertTrue(any(a[:3] == ["snapshot", "delete", "web"] for a in calls))
            lxc_helper.delete_template(run=fake_run, body={"template": "saved"})
            self.assertEqual(calls[-1], ["image", "delete", "modc/saved"])
            with self.assertRaises(lxc_helper.HelperError):
                lxc_helper.copy_instance(run=fake_run, body={"name": "web", "as": "web-2", "command": "rm -rf /"})


class LxcBackupTransfer(unittest.TestCase):
    def test_backup_chunk_round_trip(self):
        file = "web--20260101T000000Z.tar.gz"
        with tempfile.TemporaryDirectory() as home:
            with patch.dict(os.environ, {"XDG_DATA_HOME": home}):
                folder = os.path.join(home, "omarchy-connector", "container-backups")
                os.makedirs(folder)
                with open(os.path.join(folder, file), "wb") as fh:
                    fh.write(b"abcdef")
                listed = json.loads(lxc_helper.backup_stat(body={"file": file}))
                self.assertEqual(listed["size"], 6)
                chunk = json.loads(lxc_helper.backup_chunk(body={"file": file, "offset": 0, "length": 4}))
                self.assertEqual(base64.b64decode(chunk["data"]), b"abcd")
        with tempfile.TemporaryDirectory() as home:
            with patch.dict(os.environ, {"XDG_DATA_HOME": home}):
                lxc_helper.backup_put(body={"file": file, "offset": 0, "data": base64.b64encode(b"abcd").decode("ascii")})
                with open(os.path.join(home, "omarchy-connector", "container-backups", file), "rb") as fh:
                    self.assertEqual(fh.read(), b"abcd")


class LxcMigrateProbe(unittest.TestCase):
    def test_migrate_probe_allows_a_paused_copy(self):
        report = json.loads(lxc_helper.migrate_probe())
        self.assertIs(report["ok"], True)


if __name__ == "__main__":
    unittest.main()