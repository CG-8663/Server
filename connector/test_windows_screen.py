"""The Windows screen without TightVNC: the connector's own VNC server, with a stand-in for the
Windows picture and input, so it runs anywhere. A small ZRLE reader here checks that what the viewer
gets draws the same picture."""
import importlib.util
import os
import struct
import threading
import time
import unittest
import zlib
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("agent", os.path.join(HERE, "agent.py"))
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


def picture(w, h, colour=(10, 20, 30)):
    """BGRx bytes of one colour (given as R, G, B)."""
    r, g, b = colour
    return bytearray(bytes([b, g, r, 0]) * (w * h))


def paint(px, w, x, y, colour):
    r, g, b = colour
    i = (y * w + x) * 4
    px[i:i + 4] = bytes([b, g, r, 0])


class Viewer:
    """Reads what RfbScreen sends, like noVNC: RGBx pixels, ZRLE through one zlib stream."""

    def __init__(self):
        self.data = bytearray()
        self.lock = threading.Lock()
        self.z = zlib.decompressobj()
        self.screen = None
        self.size = None

    def send(self, b):
        with self.lock:
            self.data += b

    def take(self, n, wait=2.0):
        end = time.monotonic() + wait
        while time.monotonic() < end:
            with self.lock:
                if len(self.data) >= n:
                    part = bytes(self.data[:n])
                    del self.data[:n]
                    return part
            time.sleep(0.005)
        raise AssertionError("nothing more came")

    def pending(self):
        with self.lock:
            return len(self.data)

    def update(self, red_first=True):
        """One FramebufferUpdate, as a list of (x, y, w, h, encoding, RGB rows or size)."""
        head = self.take(4)
        assert head[0] == 0, head
        rects = []
        for _ in range(struct.unpack(">H", head[2:4])[0]):
            x, y, w, h, enc = struct.unpack(">HHHHi", self.take(12))
            if enc == agent.ENC_DESKTOP_SIZE:
                self.size = (w, h)
                rects.append((x, y, w, h, enc, None))
            elif enc == agent.ENC_RAW:
                raw = self.take(w * h * 4)
                rects.append((x, y, w, h, enc, [tuple(raw[i:i + 3]) for i in range(0, len(raw), 4)]))
            else:
                assert enc == agent.ENC_ZRLE
                n = struct.unpack(">I", self.take(4))[0]
                data = self.z.decompress(self.take(n))
                pixels = {}
                at = 0
                for ty in range(y, y + h, 64):
                    th = min(64, y + h - ty)
                    for tx in range(x, x + w, 64):
                        tw = min(64, x + w - tx)
                        sub = data[at]
                        at += 1
                        if sub == 1:
                            c = tuple(data[at:at + 3])
                            at += 3
                            tile = [c] * (tw * th)
                        else:
                            assert sub == 0
                            tile = [tuple(data[at + i:at + i + 3]) for i in range(0, tw * th * 3, 3)]
                            at += tw * th * 3
                        for i, c in enumerate(tile):
                            pixels[(tx + i % tw, ty + i // tw)] = c
                assert at == len(data)
                rects.append((x, y, w, h, enc, [pixels[(x + i % w, y + i // w)] for i in range(w * h)]))
        return rects


def open_screen(frames, encodings=(agent.ENC_ZRLE, agent.ENC_DESKTOP_SIZE), red_first=True, **kw):
    """A screen already through the handshake, with the viewer's pixel format and encodings set."""
    v = Viewer()
    got = {"pointer": [], "key": []}
    it = iter(frames)
    last = {}

    def grab():
        try:
            last["f"] = next(it)
        except StopIteration:
            pass
        return last.get("f")

    s = agent.RfbScreen(v.send, grab, pointer=lambda *a: got["pointer"].append(a), key=lambda *a: got["key"].append(a), min_gap=0.0, **kw)
    v.screen = s
    assert v.take(12) == b"RFB 003.008\n"
    s.feed(b"RFB 003.008\n")
    assert v.take(2) == b"\x01\x01"
    s.feed(b"\x01")
    assert v.take(4) == b"\x00\x00\x00\x00"
    s.feed(b"\x01")
    w, h, pf, n = struct.unpack(">HH16sI", v.take(24))
    name = v.take(n)
    # noVNC's pixel format: 32 bits, red at 0, green at 8, blue at 16 (R, G, B, x in memory).
    shifts = (0, 8, 16) if red_first else (16, 8, 0)
    s.feed(b"\x00\x00\x00\x00" + struct.pack(">BBBBHHHBBB3x", 32, 24, 0, 1, 255, 255, 255, *shifts))
    s.feed(struct.pack(">BxH", 2, len(encodings)) + b"".join(struct.pack(">i", e) for e in encodings))
    s.start()
    return s, v, got, (w, h, name)


def ask(s, incremental=True, w=0, h=0):
    s.feed(struct.pack(">BBHHHH", 3, 1 if incremental else 0, 0, 0, w, h))


class WindowsScreen(unittest.TestCase):
    def test_the_viewer_gets_the_whole_picture_then_only_what_changed(self):
        w, h = 150, 70  # not a multiple of 64, so the edge squares are smaller
        first = picture(w, h, (200, 100, 50))
        second = bytearray(first)
        paint(second, w, 130, 66, (1, 2, 3))  # bottom-right square only
        s, v, _, (sw, sh, name) = open_screen([(w, h, bytes(first)), (w, h, bytes(first)), (w, h, bytes(second))])
        try:
            self.assertEqual((sw, sh, name), (w, h, b"Windows"))
            ask(s, incremental=False, w=w, h=h)
            rects = v.update()
            got = {}
            for (x, y, rw, rh, enc, px) in rects:
                self.assertEqual(enc, agent.ENC_ZRLE)
                for i, c in enumerate(px):
                    got[(x + i % rw, y + i // rw)] = c
            self.assertEqual(len(got), w * h)
            self.assertEqual(set(got.values()), {(200, 100, 50)}, "red, green, blue in the order the viewer asked for")
            # Nothing changed: nothing is sent until something does.
            ask(s)
            rects = v.update()
            self.assertEqual([(x, y, rw, rh) for (x, y, rw, rh, *_rest) in rects], [(128, 64, 22, 6)])
            self.assertIn((1, 2, 3), rects[0][5])
            ask(s)
            time.sleep(0.15)
            self.assertEqual(v.pending(), 0, "a still screen sends nothing")
        finally:
            s.close()

    def test_a_viewer_without_zrle_gets_raw_pixels_in_its_own_order(self):
        w, h = 8, 4
        s, v, _, _ = open_screen([(w, h, bytes(picture(w, h, (9, 8, 7))))], encodings=(agent.ENC_RAW,), red_first=False)
        try:
            ask(s, incremental=False)
            ((x, y, rw, rh, enc, px),) = v.update()
            self.assertEqual((x, y, rw, rh, enc), (0, 0, w, h, agent.ENC_RAW))
            # Blue first (B, G, R in memory), as that viewer asked.
            self.assertEqual(set(px), {(7, 8, 9)})
        finally:
            s.close()

    def test_a_new_screen_size_is_told_first(self):
        s, v, _, _ = open_screen([(64, 64, bytes(picture(64, 64))), (64, 64, bytes(picture(64, 64))), (100, 50, bytes(picture(100, 50, (5, 5, 5))))])
        try:
            ask(s, incremental=False)
            v.update()
            ask(s)
            rects = v.update()
            self.assertEqual(rects[0][4], agent.ENC_DESKTOP_SIZE)
            self.assertEqual(v.size, (100, 50))
            covered = sum(rw * rh for (_x, _y, rw, rh, enc, _p) in rects if enc != agent.ENC_DESKTOP_SIZE)
            self.assertEqual(covered, 100 * 50, "then the whole new picture")
        finally:
            s.close()

    def test_mouse_and_keys_go_straight_through(self):
        s, v, got, _ = open_screen([(10, 10, bytes(picture(10, 10)))])
        try:
            s.feed(struct.pack(">BBHH", 5, 1, 3, 7) + struct.pack(">BBxxI", 4, 1, 0x61) + struct.pack(">BBxxI", 4, 0, 0x61))
            self.assertEqual(got["pointer"], [(1, 3, 7)])
            self.assertEqual(got["key"], [(True, 0x61), (False, 0x61)])
            # Clipboard text from the viewer is read and set aside; a message split in two still parses.
            msg = struct.pack(">BxxxI", 6, 5) + b"hello" + struct.pack(">BBHH", 5, 0, 1, 1)
            s.feed(msg[:6])
            s.feed(msg[6:])
            self.assertEqual(got["pointer"][-1], (0, 1, 1))
        finally:
            s.close()

    def test_odd_colours_and_unknown_messages_are_refused(self):
        s, _, _, _ = open_screen([(4, 4, bytes(picture(4, 4)))])
        try:
            with self.assertRaises(RuntimeError):
                s.feed(b"\x00\x00\x00\x00" + struct.pack(">BBBBHHHBBB3x", 16, 16, 0, 1, 31, 63, 31, 11, 5, 0))
        finally:
            s.close()
        s, _, _, _ = open_screen([(4, 4, bytes(picture(4, 4)))])
        try:
            with self.assertRaises(RuntimeError):
                s.feed(b"\x09")
        finally:
            s.close()

    def test_keys_letters_type_as_themselves_and_shortcuts_as_keys(self):
        held = set()
        self.assertEqual(agent.plan_key(True, 0x61, held), ("char", "a"))
        self.assertEqual(agent.plan_key(True, 0x20AC + 0x01000000, held), ("char", "€"))
        self.assertEqual(agent.plan_key(True, 0xFF0D, held), ("vk", 0x0D, False))
        self.assertEqual(agent.plan_key(True, 0xFF51, held), ("vk", 0x25, True), "arrows are extended keys")
        self.assertEqual(agent.plan_key(True, 0xFFC9, held), ("vk", 0x7B, False), "F12")
        self.assertEqual(agent.plan_key(True, 0xFFE3, held), ("vk", 0xA2, False))
        self.assertEqual(agent.plan_key(True, 0x63, held), ("shortcut", "c"), "Ctrl+C presses C, it doesn't type c")
        agent.plan_key(False, 0xFFE3, held)
        self.assertEqual(held, set())
        self.assertIsNone(agent.plan_key(True, 0xFE03, held), "a key Windows has no match for is skipped")

    def test_tightvnc_first_when_it_works_otherwise_the_connector_shares_the_screen(self):
        class Conn:
            def send(self, msg):
                pass

        made = []

        def builtin(conn, ch):
            made.append(ch)
            return "builtin"

        self.assertEqual(agent.open_windows_screen(Conn(), 1, settings=None, builtin=builtin), "builtin")
        with mock.patch.object(agent, "tightvnc_settings", return_value=None):
            self.assertEqual(agent.open_windows_screen(Conn(), 2, builtin=builtin), "builtin")
        with mock.patch.object(agent, "WinScreen", side_effect=RuntimeError("TightVNC isn’t running")):
            self.assertEqual(agent.open_windows_screen(Conn(), 3, settings={"port": 5900, "password": b"x"}, builtin=builtin), "builtin")
        with mock.patch.object(agent, "WinScreen", return_value="tightvnc"):
            self.assertEqual(agent.open_windows_screen(Conn(), 4, settings={"port": 5900, "password": b"x"}, builtin=builtin), "tightvnc")
        self.assertEqual(made, [1, 2, 3])

    def test_windows_reports_its_screen_ready_without_tightvnc(self):
        with mock.patch.object(agent, "IS_WINDOWS", True), mock.patch.object(agent, "tightvnc_settings", return_value=None), mock.patch.object(agent, "windows_screen_ready", return_value=True):
            self.assertEqual(agent.desktop_kind(), {"kind": "windows", "ok": True, "why": ""})
        with mock.patch.object(agent, "IS_WINDOWS", True), mock.patch.object(agent, "tightvnc_settings", return_value=None), mock.patch.object(agent, "windows_screen_ready", return_value=False):
            self.assertFalse(agent.desktop_kind()["ok"])
        self.assertFalse(agent.windows_screen_ready(), "not on this (non-Windows) computer")

    def test_the_channel_passes_the_viewer_through_and_closes_cleanly(self):
        sent = []

        class WS:
            def send_binary(self, b):
                sent.append(b)

        class Conn:
            ws = WS()
            msgs = []

            def send(self, msg):
                self.msgs.append(msg)

        class Grab:
            origin = (0, 0, 16, 16)
            closed = False

            def grab(self):
                return (16, 16, bytes(picture(16, 16)))

            def close(self):
                Grab.closed = True

        class Inputs:
            origin = None
            moves = []

            def pointer(self, *a):
                self.moves.append(a)

            def key(self, *a):
                pass

        conn = Conn()
        ch = agent.WinBuiltinScreen(conn, 7, grab=Grab(), inputs=Inputs())
        self.assertEqual(sent[0], struct.pack(">I", 7) + b"RFB 003.008\n")
        ch.write(b"RFB 003.008\n")
        ch.write(b"\x01\x01")
        ch.write(struct.pack(">BBHH", 5, 0, 2, 2))
        self.assertEqual(Inputs.moves, [(0, 2, 2)])
        ch.write(b"\x09")  # nonsense: the channel ends, saying why
        self.assertTrue(ch.closed)
        self.assertTrue(Grab.closed)
        self.assertEqual(conn.msgs[-1]["op"], "closed")


if __name__ == "__main__":
    unittest.main()
