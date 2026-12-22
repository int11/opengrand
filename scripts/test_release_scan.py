#!/usr/bin/env python3
"""Tests of release_scan.py on small made-up archives: python3 -I scripts/test_release_scan.py

No Kawai file and no build needed: the "stock file" is made up too.
"""
import hashlib
import io
import json
import os
import struct
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import release_scan as rs  # noqa: E402

STOCK = bytes((i * 73 + (i >> 8) * 151 + 29) & 0xFF for i in range(4096))


def mxl(**extra: bytes) -> bytes:
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("META-INF/container.xml", "<container/>")
        z.writestr("score.musicxml", "<score-partwise/>")
        for n, d in extra.items():
            z.writestr(n.replace("__", "."), d)
    return b.getvalue()


def web() -> dict[str, bytes]:
    """One file of every kind the web build has."""
    return {
        "index.html": b"<!doctype html>", "app-0A1B2C3D.js": b"1", "app-0A1B2C3D.js.map": b"{}", "styles-0A1B2C3D.css": b"a{}",
        "icon-192.png": b"png", "icon-maskable-512.png": b"png", "manifest.webmanifest": b"{}", "sw.js": b"1",
        "score-engine-0A1B2C3D.js": b"1", "score-verovio-0A1B2C3D.js": b"1", "score-worker-0A1B2C3D.js": b"1",
        "score-engine.LICENSE.txt": b"LGPL", "score-engine.verovio-package.json": b"{}",
        "audio-worker-0A1B2C3D.js": b"1", "audio-ort-0A1B2C3D.wasm": b"\0asm",
        "audio-models/models.json": b"[]", "audio-models/NOTICE.txt": b"n", "audio-models/basic-pitch.onnx": b"m",
        "audio-models/basic-pitch.LICENSE.txt": b"l", "audio-models/basic-pitch.NOTICE.txt": b"n",
        "score-samples/minuet_g.musicxml": b"<score-partwise/>",
        "score-library/index.json": json.dumps({"pieces": [{"id": "mutopia-one-1"}]}).encode(),
        "score-library/NOTICE": b"n", "score-library/SOURCES.md": b"s",
        "score-library/mutopia/mutopia-one-1.mxl": mxl(), "score-library/incipits/mutopia-one-1.svg": b"<svg/>",
        "licenses/NOTICE.txt": b"n", "licenses/GPL-3.0.txt": b"g", "licenses/LICENSE-EXCEPTION.txt": b"e",
        "licenses/LGPL-3.0.txt": b"l", "licenses/Apache-2.0.txt": b"a", "licenses/verovio-parts.txt": b"v",
        "licenses/onnxruntime-parts.txt": b"o", "licenses/android-parts.txt": b"a",
    }


def asar(files: dict[str, bytes]) -> bytes:
    tree: dict = {"files": {}}
    data = b""
    for p, d in files.items():
        node = tree
        *dirs, leaf = p.split("/")
        for x in dirs:
            node = node["files"].setdefault(x, {"files": {}})
        node["files"][leaf] = {"offset": str(len(data)), "size": len(d)}
        data += d
    j = json.dumps(tree).encode()
    pad = j + b"\0" * (-len(j) % 4)
    return struct.pack("<IIII", 4, len(pad) + 8, len(pad) + 4, len(j)) + pad + data


class ReleaseScan(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.sys = os.path.join(self.tmp.name, "stock.bin")
        with open(self.sys, "wb") as f:
            f.write(STOCK)

    def tearDown(self):
        self.tmp.cleanup()

    def pack(self, files: dict[str, bytes]) -> str:
        p = os.path.join(self.tmp.name, "a.zip")
        with zipfile.ZipFile(p, "w") as z:
            for n, d in files.items():
                z.writestr(n, d)
        return p

    def apk(self, change: dict, extra: dict | None = None) -> list[str]:
        w = {k: v for k, v in {**web(), **change}.items() if v is not None}
        s = rs.Scan(self.sys)
        rs.scan_apk(s, self.pack({**{f"assets/www/{k}": v for k, v in w.items()}, "classes.dex": b"dex", **(extra or {})}))
        return [f"{c}: {w} {t}" for w, _, c, t in s.findings]

    def zip(self, change: dict, extra: dict | None = None) -> list[str]:
        w = {k: v for k, v in {**web(), **change}.items() if v is not None}
        s = rs.Scan(self.sys)
        shell = asar({"package.json": b"{}", "src/main.cjs": b"1", "src/converters.cjs": b"1"})
        rs.scan_zip(s, self.pack({"OpenGrand.exe": b"MZ", "resources/app.asar": shell,
                                  **{f"resources/app/{k}": v for k, v in w.items()}, **(extra or {})}))
        return [f"{c}: {w} {t}" for w, _, c, t in s.findings]

    def both(self, change: dict, cat: str, what: str):
        for f in (self.apk, self.zip):
            got = f(change)
            self.assertTrue(any(x.startswith(cat) and what in x for x in got), f"{f.__name__}: {got}")

    def test_a_whole_build_passes(self):
        self.assertEqual(self.apk({}), [])
        self.assertEqual(self.zip({}), [])

    def test_files_that_are_not_of_the_build(self):
        for name in ("notes.txt", "app.js", "score-engine-0A1B2C3D.js.bak", "score-other-0A1B2C3D.js", "sub/index.html",
                     "audio-models/other.onnx", "audio-models/basic-pitch.json", "score-library/raw/a.ly",
                     "score-library/mutopia/a.pdf", "score-library/held/mutopia-one-1.mxl", "score-library/incipits/deep/a.svg",
                     "score-library/../x.mxl", "score-samples/other.musicxml", "licenses/extra.txt", "index.html\n"):
            self.both({name: b"x"}, "layout", "not a file of the web build")

    def test_scores_outside_the_list(self):
        self.both({"score-library/mutopia/mutopia-two.mxl": mxl()}, "layout", "not in the library's list")
        self.both({"score-library/incipits/mutopia-two.svg": b"<svg/>"}, "layout", "not in the library's list")

    def test_inside_a_compressed_score(self):
        one = "score-library/mutopia/mutopia-one-1.mxl"
        self.both({one: mxl(scan__pdf=b"x")}, "layout", "inside a compressed score")
        self.both({one: mxl(other__xml=b"made in /" + b"home/somebody/scores")}, "homepath", "other.xml")
        self.both({one: b"not a zip"}, "layout", "not a compressed MusicXML")

    def test_license_files_are_required(self):
        for f in rs.MUST_HAVE:
            self.both({f: None}, "layout", f"{f} missing")

    def test_vendor_names_and_bytes(self):
        self.both({"score-library/CAx9_P06.SYS": b"x"}, "name", "vendor material")
        self.both({"audio-models/basic-pitch.onnx": b"m" + STOCK[100:260]}, "stock", "identical to the stock file")
        self.both({"audio-ort-0A1B2C3D.wasm": STOCK[1000:1100]}, "stock", "identical to the stock file")

    def test_upstream_engine_only_by_its_exact_bytes(self):
        engine = b"engine " + STOCK[200:300]
        real = dict(rs.UPSTREAM)
        rs.UPSTREAM["audio-ort"] = hashlib.sha256(engine).hexdigest()
        try:
            self.assertEqual(self.apk({"audio-ort-0A1B2C3D.wasm": engine}), [])
            self.both({"audio-ort-0A1B2C3D.wasm": engine + b"!"}, "stock", "identical to the stock file")
            self.both({"score-verovio-0A1B2C3D.js": engine}, "stock", "identical to the stock file")
        finally:
            rs.UPSTREAM.clear()
            rs.UPSTREAM.update(real)

    def test_emscripten_home_only(self):
        w = "audio-worker-0A1B2C3D.js"
        self.assertEqual(self.zip({w: b'a={USER:"web_user",' + rs.EMSCRIPTEN_HOME + b"}"}), [])
        self.both({w: rs.EMSCRIPTEN_HOME + b' "/ho' + b'me/somebody/x"'}, "homepath", "somebody")

    def test_outside_the_web_build(self):
        self.assertTrue(any("outside assets/www" in x for x in self.apk({}, {"assets/other/a.txt": b"x"})))
        self.assertTrue(any("unexpected file in resources/" in x for x in self.zip({}, {"resources/extra.dat": b"x"})))


if __name__ == "__main__":
    unittest.main()
