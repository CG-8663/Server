"""The Windows tray icon: what it says, its picture, and its notices. The Windows calls themselves
need Windows; everything they show is worked out here, so it runs anywhere."""
import importlib.util
import os
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("agent", os.path.join(HERE, "agent.py"))
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)

ON = {"connected": True, "paused": False, "server": "https://192.168.25.80:7780", "serverHost": "192.168.25.80"}


class Tray(unittest.TestCase):
    def test_it_says_connected_paused_or_trying(self):
        v = agent.tray_view(ON, {"screen": 0, "terminal": 0})
        self.assertEqual(v["mood"], "connected")
        self.assertEqual(v["line"], "Connected to My Own Data Center · 192.168.25.80")
        self.assertEqual(v["tip"], "Connected to My Own Data Center · 192.168.25.80")
        self.assertFalse(v["dot"])
        self.assertEqual(v["pause"], "Pause connection")
        self.assertEqual(v["server"], "https://192.168.25.80:7780")
        v = agent.tray_view({**ON, "paused": True, "connected": False}, {})
        self.assertEqual((v["mood"], v["pause"]), ("paused", "Resume connection"))
        self.assertIn("can’t reach this PC", v["line"])
        v = agent.tray_view({**ON, "connected": False}, {})
        self.assertEqual(v["mood"], "offline")
        self.assertIn("Not connected", v["line"])

    def test_it_shows_who_is_using_this_pc(self):
        v = agent.tray_view(ON, {"screen": 1, "terminal": 2})
        self.assertTrue(v["dot"])
        self.assertEqual(v["busy"], "192.168.25.80 is seeing this screen and using a terminal here")
        self.assertIn(v["busy"], v["tip"])
        self.assertLessEqual(len(agent.tray_view({**ON, "serverHost": "x" * 200}, {"screen": 1})["tip"]), 127, "Windows keeps 127 characters")

    def test_a_notice_when_sharing_or_a_terminal_starts_and_when_sharing_ends(self):
        self.assertEqual(agent.tray_notice({"screen": 0}, {"screen": 1}, "Nobilis")[0], "Your screen is being shared")
        self.assertEqual(agent.tray_notice({"screen": 1}, {"screen": 0}, "Nobilis")[0], "Screen sharing ended")
        self.assertEqual(agent.tray_notice({"terminal": 0}, {"terminal": 1}, "Nobilis")[0], "A terminal is open on this PC")
        self.assertIsNone(agent.tray_notice({"screen": 1}, {"screen": 1}, "Nobilis"))

    def test_the_icon_is_a_tile_in_the_states_colour_with_a_red_dot_when_used(self):
        size = 32
        px = agent.tray_icon_pixels("connected", False, size)
        self.assertEqual(len(px), size * size * 4)

        def at(p, x, y):
            i = (y * size + x) * 4
            return tuple(p[i:i + 4])

        self.assertEqual(at(px, 0, 0)[3], 0, "rounded corner, see-through")
        self.assertEqual(at(px, 16, 8), (0x4A, 0xDC, 0x3D, 0xFF), "a green bar (BGRA)")
        self.assertEqual(at(px, 16, 12), (0x1E, 0x1C, 0x1C, 0xFF), "the dark tile between bars")
        self.assertEqual(at(agent.tray_icon_pixels("paused", False, size), 16, 8)[:3], (0xA0, 0x9A, 0x9A))
        self.assertEqual(at(agent.tray_icon_pixels("connected", True, size), 25, 6)[:3], (0x3A, 0x45, 0xFF), "the red dot")

    def test_activity_counts_screens_and_terminals_still_open(self):
        screen = agent.WinBuiltinScreen.__new__(agent.WinBuiltinScreen)
        screen.closed = False
        shell = agent.Shell.__new__(agent.Shell)
        shell.closed = False
        gone = agent.Shell.__new__(agent.Shell)
        gone.closed = True

        class Conn:
            channels = {1: screen, 2: shell, 3: gone, 4: object()}

        self.assertEqual(agent.local_activity(Conn()), {"screen": 1, "terminal": 1})
        with mock.patch.dict(agent._local, {"conn": None}):
            self.assertEqual(agent.local_activity(), {"screen": 0, "terminal": 0})

    def test_only_on_windows_and_can_be_turned_off(self):
        self.assertIsNone(agent.start_windows_tray({}), "not on this computer")
        with mock.patch.object(agent, "IS_WINDOWS", True):
            self.assertIsNone(agent.start_windows_tray({"tray": False}))
            with mock.patch.object(agent.WinTray, "run", side_effect=OSError("no desktop")), mock.patch.object(agent, "log") as logged:
                t = agent.start_windows_tray({})
                t.join(2)
            self.assertIn("tray:", logged.call_args[0][0], "a tray that fails is noted, and the connector carries on")


if __name__ == "__main__":
    unittest.main()
