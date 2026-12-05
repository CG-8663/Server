"""A container console on a joined computer is a fixed incus command. The message cannot choose it."""
import json
import os
import time
import unittest
from unittest import mock

import agent


class LxcConsoleArgv(unittest.TestCase):
    def test_console_and_shell_are_fixed_incus_commands(self):
        self.assertEqual(agent.lxc_console_argv("modc-probe", "console"), ["incus", "console", "modc-probe"])
        self.assertEqual(
            agent.lxc_console_argv("modc-probe", "shell"),
            ["incus", "exec", "modc-probe", "--env", "TERM=xterm-256color", "--", "su", "-l"],
        )

    def test_a_command_in_the_message_is_ignored(self):
        argv = agent.lxc_channel_argv({"name": "web", "mode": "console", "command": "rm -rf /"})
        self.assertEqual(argv, ["incus", "console", "web"])
        joined = " ".join(argv)
        self.assertNotIn("rm", joined)
        self.assertNotIn("command", joined)

    def test_a_bad_name_or_mode_is_refused(self):
        with self.assertRaises(RuntimeError):
            agent.lxc_console_argv("../etc", "console")
        with self.assertRaises(RuntimeError):
            agent.lxc_console_argv("Web", "console")
        with self.assertRaises(RuntimeError):
            agent.lxc_console_argv("web", "pty")


class LxcGuestExecCall(unittest.TestCase):
    def test_guest_exec_is_json_for_the_helper_and_drops_a_command(self):
        seen = {}

        def spawn(argv, stdin=None):
            seen["argv"] = argv
            seen["stdin"] = stdin
            return "", '{"ok": true}'

        agent.lxc_call(
            "lxc-guest-exec",
            {"name": "web", "path": "bash", "args": ["-lc", "id"], "command": "rm -rf /", "input": "pem"},
            {"containers": True},
            spawn=spawn,
        )
        self.assertIn("guest-exec", seen["argv"])
        body = json.loads(seen["stdin"])
        self.assertEqual(body["name"], "web")
        self.assertEqual(body["path"], "bash")
        self.assertEqual(body["args"], ["-lc", "id"])
        self.assertEqual(body["input"], "pem")
        self.assertNotIn("command", body)
        self.assertNotIn("rm", json.dumps(body))


class LxcParityVerbs(unittest.TestCase):
    def test_new_verbs_are_json_and_drop_a_command(self):
        names = (
            "lxc-first-setup",
            "lxc-config",
            "lxc-add-port",
            "lxc-remove-port",
            "lxc-snapshot",
            "lxc-list-dir",
            "lxc-file-tool",
            "lxc-file-stage",
            "lxc-file-chunk",
            "lxc-file-drop",
            "lxc-push-file",
            "lxc-backups",
            "lxc-backup",
            "lxc-restore-backup",
            "lxc-delete-backup",
            "lxc-copy",
            "lxc-publish",
            "lxc-delete-template",
            "lxc-templates",
            "lxc-disk-add",
        )
        for name in names:
            self.assertIn(name, agent.LXC_ACTIONS)
            verb = agent.LXC_ACTIONS[name]
            self.assertIn(verb, agent._LXC_JSON)
            self.assertEqual(agent._LXC_POSITIONALS[verb], ())
        seen = {}

        def spawn(argv, stdin=None):
            seen["argv"] = argv
            seen["stdin"] = stdin
            return "", '{"ok": true}'

        agent.lxc_call(
            "lxc-first-setup",
            {
                "name": "web",
                "password": "correct horse",
                "sshKey": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq chris@laptop",
                "command": "rm -rf /",
            },
            {"containers": True},
            spawn=spawn,
        )
        self.assertEqual(seen["argv"][-1], "first-setup")
        self.assertNotIn("correct horse", " ".join(seen["argv"]))
        body = json.loads(seen["stdin"])
        self.assertEqual(body["password"], "correct horse")
        self.assertNotIn("command", body)
        self.assertNotIn("rm", json.dumps(body))
        agent.lxc_call(
            "lxc-config",
            {"name": "web", "set": {"limits.cpu": "1"}, "command": "incus delete web"},
            {"containers": True},
            spawn=spawn,
        )
        config = json.loads(seen["stdin"])
        self.assertEqual(config["set"]["limits.cpu"], "1")
        self.assertNotIn("command", config)
        self.assertNotIn("delete", json.dumps(config))

    def test_long_lxc_verbs_get_thirty_minutes(self):
        completed = mock.Mock(returncode=0, stdout="{}", stderr="")
        with mock.patch.object(agent.subprocess, "run", return_value=completed) as run:
            for verb in ("backup", "restore-backup", "copy", "publish", "push-file"):
                agent._lxc_spawn(["python", "lxc-helper.py", verb], stdin="{}")
            agent._lxc_spawn(["python", "lxc-helper.py", "start", "web"], stdin=None)
            timeouts = [c.kwargs["timeout"] for c in run.call_args_list]
        self.assertEqual(timeouts[:5], [30 * 60] * 5)
        self.assertEqual(timeouts[5], 2 * 60)


class LxcConsoleShell(unittest.TestCase):
    def test_shell_execs_the_argv_it_was_given(self):
        conn = mock.Mock()
        conn.ws.send_binary = lambda *a, **k: None
        sh = agent.Shell(conn, 1, 80, 24, argv=["/bin/sleep", "30"])
        try:
            cmdline = ""
            for _ in range(50):
                try:
                    with open(f"/proc/{sh.pid}/cmdline", "rb") as fh:
                        raw = fh.read()
                except OSError:
                    raw = b""
                cmdline = raw.replace(b"\x00", b" ").decode()
                if "sleep" in cmdline:
                    break
                time.sleep(0.05)
            self.assertIn("/bin/sleep", cmdline)
            self.assertNotIn("bash", cmdline)
        finally:
            if not sh.closed:
                sh.close()
            for _ in range(20):
                try:
                    os.kill(sh.pid, 0)
                except ProcessLookupError:
                    break
                time.sleep(0.05)


if __name__ == "__main__":
    unittest.main()
