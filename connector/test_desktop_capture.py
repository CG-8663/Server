"""Which program shows a computer's screen, and the next one when that program exits."""
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import agent  # noqa: E402


def _facts(**over):
    base = {"platform": "linux", "wayland": False, "x11": False, "compositor": "", "tools": []}
    base.update(over)
    return base


class CaptureOrder(unittest.TestCase):
    def test_hyprland_prefers_wayvnc_then_the_portal_and_not_xwayland(self):
        plans = agent.choose_desktop_captures(_facts(wayland=True, x11=True, compositor="hyprland", tools=["wayvnc", "x11vnc", "ffmpeg", "gst-launch-1.0"]))
        self.assertEqual([p["kind"] for p in plans], ["wlroots", "portal"])

    def test_gnome_is_the_portal_only(self):
        plans = agent.choose_desktop_captures(_facts(wayland=True, x11=True, compositor="gnome", tools=["x11vnc", "ffmpeg", "gst-launch-1.0"]))
        self.assertEqual([p["kind"] for p in plans], ["portal"])

    def test_a_real_x11_session_uses_x11vnc_then_ffmpeg(self):
        only_vnc = agent.choose_desktop_captures(_facts(x11=True, tools=["x11vnc"]))
        self.assertEqual([p["kind"] for p in only_vnc], ["x11", "software"])
        self.assertTrue(only_vnc[0]["ok"])
        self.assertFalse(only_vnc[1]["ok"])
        self.assertIn("ffmpeg", only_vnc[1]["why"])

        both = agent.choose_desktop_captures(_facts(x11=True, tools=["x11vnc", "ffmpeg"]))
        self.assertEqual([(p["kind"], p["ok"], p["tool"]) for p in both], [("x11", True, "x11vnc"), ("software", True, "ffmpeg")])

        report = agent.desktop_report(agent.choose_desktop_captures(_facts(x11=True, tools=["ffmpeg"])))
        self.assertEqual(report, {"kind": "software", "ok": True, "why": ""})
        neither = agent.desktop_report(agent.choose_desktop_captures(_facts(x11=True, tools=[])))
        self.assertEqual(neither["kind"], "x11")
        self.assertFalse(neither["ok"])
        self.assertIn("x11vnc", neither["why"])

    def test_ffmpeg_on_x11_copies_the_framebuffer_without_a_gpu_encoder(self):
        with mock.patch.object(agent, "_x_display", return_value=":1"), mock.patch.object(agent, "_xauthority", return_value="/tmp/xauth-test"):
            env = agent._capture_env({"kind": "software", "tool": "ffmpeg"})
        self.assertEqual(env["DISPLAY"], ":1")
        self.assertEqual(env["XAUTHORITY"], "/tmp/xauth-test")
        with mock.patch.dict(os.environ, {"DISPLAY": ":1"}):
            cmd = agent._ffmpeg_command("software")
        self.assertEqual(cmd, [
            "ffmpeg", "-hide_banner", "-loglevel", "info", "-f", "x11grab", "-draw_mouse", "1",
            "-framerate", "8", "-i", ":1", "-pix_fmt", "bgr0", "-f", "rawvideo", "pipe:1",
        ])
        self.assertNotIn("vaapi", " ".join(cmd))
        self.assertNotIn("hwaccel", " ".join(cmd))
        argv = agent.capture_argv({"kind": "software", "ok": True, "why": "", "tool": "ffmpeg"}, "/run/user/1/omarchy-connector/vnc.sock")
        self.assertEqual(argv[-3:], ["/run/user/1/omarchy-connector/vnc.sock", "software", "ffmpeg"])
        self.assertEqual(argv[0], sys.executable)

    def test_a_mac_uses_ffmpeg_and_windows_stays_on_tightvnc(self):
        self.assertEqual(agent.choose_desktop_captures(_facts(platform="darwin", tools=["ffmpeg"]))[0]["kind"], "macos")
        windows = agent.choose_desktop_captures(_facts(platform="windows", tools=["ffmpeg"]))
        self.assertNotIn("windows", [p["kind"] for p in windows])
        with mock.patch.object(agent, "IS_WINDOWS", True), mock.patch.object(agent, "tightvnc_settings", return_value={"port": 5900}):
            self.assertEqual(agent.desktop_kind(), {"kind": "tightvnc", "ok": True, "why": ""})

    def test_nobody_signed_in(self):
        report = agent.desktop_report(agent.choose_desktop_captures(_facts()))
        self.assertEqual(report["kind"], "none")
        self.assertFalse(report["ok"])
        self.assertIn("signed in", report["why"])

    def test_install_offers_wayvnc_when_nothing_on_hyprland_can_start(self):
        report = agent.desktop_report(agent.choose_desktop_captures(_facts(wayland=True, compositor="hyprland", tools=[])))
        self.assertEqual(report["kind"], "wlroots")
        self.assertFalse(report["ok"])
        self.assertIn("wayvnc", report["why"])

    def test_a_guest_is_qemu_only(self):
        plans = agent.choose_desktop_captures({"role": "guest", "platform": "linux", "wayland": True, "x11": True, "compositor": "hyprland", "tools": ["wayvnc", "ffmpeg", "x11vnc"]})
        self.assertEqual(plans, [{"kind": "qemu", "ok": True, "why": "", "tool": ""}])

    def test_the_next_plan_skips_one_that_already_failed(self):
        plans = agent.choose_desktop_captures(_facts(wayland=True, compositor="sway", tools=["wayvnc", "gst-launch-1.0"]))
        self.assertEqual(agent.next_capture_plan(plans, ["wlroots"])["kind"], "portal")
        self.assertIsNone(agent.next_capture_plan(plans, ["wlroots", "portal"]))

    def test_opening_a_guest_does_not_start_desktop_capture(self):
        conn = agent.Connection({"abilities": {"vms": True, "desktop": True}})
        with mock.patch.object(conn, "_open_guest_vnc") as guest, mock.patch.object(agent, "vnc_start") as start:
            conn.handle({"op": "open", "ch": 1, "kind": "vnc", "guest": "abcd1234"})
        guest.assert_called_once()
        start.assert_not_called()


class CaptureFailover(unittest.TestCase):
    def setUp(self):
        self._saved = dict(agent._vnc)
        agent._vnc.update(proc=None, users=0, stop_at=None, failed=[], failed_until=0.0, stopping=False, kind="")

    def tearDown(self):
        proc = agent._vnc.get("proc")
        agent._vnc["stopping"] = True
        agent._vnc["proc"] = None
        agent._vnc["users"] = 0
        if proc and proc.poll() is None:
            proc.kill()
            proc.wait(timeout=2)
        agent._vnc.update(self._saved)
        agent._vnc["proc"] = None
        agent._vnc["users"] = 0

    def _fake(self, directory, name, body):
        path = os.path.join(directory, name)
        with open(path, "w") as fh:
            fh.write(
                "#!/usr/bin/env python3\nimport sys, socket, time\nargs = sys.argv[1:]\n"
                "def sock():\n"
                "    if '--unix-socket' in args: return args[args.index('--unix-socket') + 1]\n"
                "    if '-unixsock' in args: return args[args.index('-unixsock') + 1]\n"
                "    return args[-1]\n" + body
            )
        os.chmod(path, 0o755)

    def _plans(self):
        return [
            {"kind": "wlroots", "ok": True, "why": "", "tool": "wayvnc"},
            {"kind": "x11", "ok": True, "why": "", "tool": "x11vnc"},
        ]

    def test_an_immediate_exit_starts_the_next_program(self):
        with tempfile.TemporaryDirectory() as directory:
            self._fake(directory, "wayvnc", "print('ERROR: Failed to connect to the Wayland display', file=sys.stderr)\nsys.exit(1)\n")
            self._fake(directory, "x11vnc", "s = socket.socket(socket.AF_UNIX); s.bind(sock()); s.listen(1); time.sleep(30)\n")
            runtime = os.path.join(directory, "run")
            os.makedirs(runtime)
            sock = os.path.join(runtime, "omarchy-connector", "vnc.sock")
            env = dict(os.environ, PATH=directory + os.pathsep + os.environ.get("PATH", ""))
            with mock.patch.dict(os.environ, env, clear=False), mock.patch.object(agent, "RUNTIME", runtime), mock.patch.object(agent, "VNC_SOCK", sock), mock.patch.object(agent, "choose_desktop_captures", return_value=self._plans()):
                agent.vnc_start()
            self.assertEqual(agent._vnc["kind"], "x11")
            self.assertIn("wlroots", agent._vnc["failed"])
            self.assertTrue(os.path.exists(sock))

    def test_a_program_that_dies_mid_stream_is_not_started_again(self):
        with tempfile.TemporaryDirectory() as directory:
            self._fake(directory, "wayvnc", "s = socket.socket(socket.AF_UNIX); s.bind(sock()); s.listen(1); time.sleep(30)\n")
            self._fake(directory, "x11vnc", "s = socket.socket(socket.AF_UNIX); s.bind(sock()); s.listen(1); time.sleep(30)\n")
            runtime = os.path.join(directory, "run")
            os.makedirs(runtime)
            sock = os.path.join(runtime, "omarchy-connector", "vnc.sock")
            env = dict(os.environ, PATH=directory + os.pathsep + os.environ.get("PATH", ""))
            with mock.patch.dict(os.environ, env, clear=False), mock.patch.object(agent, "RUNTIME", runtime), mock.patch.object(agent, "VNC_SOCK", sock), mock.patch.object(agent, "choose_desktop_captures", return_value=self._plans()):
                agent.vnc_start()
                self.assertEqual(agent._vnc["kind"], "wlroots")
                proc = agent._vnc["proc"]
                proc.kill()
                proc.wait(timeout=2)
                agent.vnc_start()
            self.assertEqual(agent._vnc["kind"], "x11")
            self.assertIn("wlroots", agent._vnc["failed"])
            self.assertNotEqual(agent._vnc["proc"], proc)


class PictureRelay(unittest.TestCase):
    def test_a_second_request_repeats_the_last_picture(self):
        pump = agent.FramePump()
        pump.put((1, 1, b"\x01\x02\x03\x04"))
        left, right = socket.socketpair()
        left.settimeout(2)
        box = []

        def serve():
            try:
                agent.serve_vnc_client(right, pump, first_wait=1)
            except Exception as exc:
                box.append(exc)
            finally:
                try:
                    right.close()
                except OSError:
                    pass

        threading.Thread(target=serve, daemon=True).start()
        self.assertEqual(left.recv(12), b"RFB 003.008\n")
        left.sendall(b"RFB 003.008\n")
        self.assertEqual(left.recv(2), b"\x01\x01")
        left.sendall(b"\x01")
        self.assertEqual(left.recv(4), b"\x00\x00\x00\x00")
        left.sendall(b"\x01")
        self.assertEqual(len(left.recv(24)), 24)  # size, pixel format, name length
        self.assertEqual(left.recv(7), b"desktop")

        def frame():
            left.sendall(b"\x03" + b"\x00" * 9)
            header = left.recv(16)
            self.assertEqual(len(header), 16)
            return left.recv(4)

        self.assertEqual(frame(), b"\x01\x02\x03\x04")
        self.assertEqual(frame(), b"\x01\x02\x03\x04")
        pump.put((1, 1, b"\x05\x06\x07\x08"))
        self.assertEqual(frame(), b"\x05\x06\x07\x08")
        left.close()

    def test_a_limited_capture_names_itself_for_the_viewer(self):
        pump = agent.FramePump()
        pump.put((1, 1, b"\x00\x00\x00\x00"))
        left, right = socket.socketpair()
        left.settimeout(2)

        def serve():
            try:
                agent.serve_vnc_client(right, pump, first_wait=1, name=b"software")
            except Exception:
                pass
            finally:
                try:
                    right.close()
                except OSError:
                    pass

        threading.Thread(target=serve, daemon=True).start()
        self.assertEqual(left.recv(12), b"RFB 003.008\n")
        left.sendall(b"RFB 003.008\n")
        self.assertEqual(left.recv(2), b"\x01\x01")
        left.sendall(b"\x01")
        self.assertEqual(left.recv(4), b"\x00\x00\x00\x00")
        left.sendall(b"\x01")
        self.assertEqual(len(left.recv(24)), 24)
        self.assertEqual(left.recv(8), b"software")
        left.close()

    def test_capture_size_from_ffmpeg_or_gstreamer(self):
        self.assertEqual(agent.parse_capture_size("Stream #0:0: Video: rawvideo, 1920x1080, 8 fps"), (1920, 1080))
        self.assertEqual(agent.parse_capture_size("width=(int)1280, height=(int)720"), (1280, 720))
        self.assertIsNone(agent.parse_capture_size("nothing here"))

    def test_a_still_picture_stays_up_and_a_dead_capture_ends_the_relay(self):
        script = "import sys, time\nsys.stderr.write('Video: 10x10\\n')\nsys.stderr.flush()\nsys.stdout.buffer.write(b'\\x00' * 400)\nsys.stdout.buffer.flush()\ntime.sleep(30)\n"
        with tempfile.TemporaryDirectory() as directory:
            runtime = os.path.join(directory, "run")
            os.makedirs(runtime)
            sock = os.path.join(runtime, "omarchy-connector", "vnc.sock")
            held = {}

            def start(kind, tool):
                proc = subprocess.Popen([sys.executable, "-c", script], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                held["proc"] = proc
                return proc, None

            codes = []

            def run():
                try:
                    agent.serve_desktop(sock, "macos", "ffmpeg")
                except SystemExit as exc:
                    codes.append(exc.code)

            with mock.patch.object(agent, "RUNTIME", runtime), mock.patch.object(agent, "_start_capture", side_effect=start):
                thread = threading.Thread(target=run, daemon=True)
                thread.start()
                try:
                    deadline = time.time() + 3
                    while time.time() < deadline and not os.path.exists(sock):
                        time.sleep(0.05)
                    time.sleep(0.4)
                    self.assertTrue(thread.is_alive())
                    self.assertTrue(os.path.exists(sock))
                    held["proc"].kill()
                    thread.join(3)
                finally:
                    proc = held.get("proc")
                    if proc and proc.poll() is None:
                        proc.kill()
                    thread.join(3)
            self.assertFalse(thread.is_alive())
            self.assertEqual(codes, [1])

    def test_desktop_serve_rejects_a_socket_outside_its_runtime(self):
        with self.assertRaises(SystemExit) as caught:
            agent.main(["desktop-serve", "/tmp/not-ours.sock", "macos", "ffmpeg"])
        self.assertEqual(caught.exception.code, 2)


class PortalMessages(unittest.TestCase):
    def test_dict_entries_align_from_the_start_of_the_message(self):
        _sig, raw = agent._dict_body((("handle_token", "modcabc"),))
        self.assertEqual(raw[4:8], b"\x00\x00\x00\x00")
        self.assertEqual(struct.unpack_from("<I", raw, 8)[0], len("handle_token"))
        payload, body_at = agent.dbus_method_call(1, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.Peer", "Ping", (_sig, raw))
        self.assertEqual(body_at % 8, 0)
        self.assertEqual(payload[0:1], b"l")

    def test_a_session_path_does_not_shift_the_options(self):
        session = "/org/freedesktop/portal/desktop/session/s" + "ab"
        body = agent._portal_call_body(session, None, (("types", 1), ("cursor_mode", 1)))
        path, pos = agent._parse_one(body, 0, "o", "<", 0)
        values, _end = agent._parse_one(body, pos, "a{sv}", "<", 0)
        self.assertEqual(path, session)
        self.assertEqual(values, {"types": 1, "cursor_mode": 1})
        key_at = body.find(b"types\x00")
        self.assertEqual((key_at - 4) % 8, 0)

    def test_peer_ping_on_the_session_bus(self):
        try:
            sock = agent.dbus_connect()
        except (OSError, RuntimeError):
            self.skipTest("no session bus")
        sock.settimeout(2)
        try:
            reply = agent.dbus_call(sock, 2, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.Peer", "Ping", None)
        except (OSError, RuntimeError) as exc:
            self.skipTest("session bus did not answer Ping: %s" % exc)
        finally:
            sock.close()
        self.assertEqual(reply["type"], 2)


if __name__ == "__main__":
    unittest.main()
