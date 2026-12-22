#!/usr/bin/env python3
"""release_scan.py - refuse to publish a release artifact that carries anything of Kawai's or anything secret.

Standard library only; used by scripts/release_build.mjs before it signs update.json:

    python3 -I scripts/release_scan.py --sys <CAx9_P06.SYS> --apk <phone.apk> --zip <OpenGrand-win-x64.zip>

What fails (one line per finding, exit status 1; a missing --sys file is exit status 2, never a silent skip):

  name     an entry whose name looks like vendor material or a secret anywhere in the archive: *.SYS, *.c79, *.c79u,
           *.kwm, *.pem, *.key, ota_key*, CA79NOR*, dist-kwm/, appUI, panelui/, uiloader, secrets/
  layout   the web build (APK assets/www/, zip resources/app/): a file that is not one of its own (RE_WEB: app, score
           engine, audio worker and models, score library, licenses), a score or picture that the library's index.json does
           not list, a member of a compressed score that is not MusicXML, or missing license files (MUST_HAVE).
           APK: an asset outside assets/www/.
           Desktop zip: OpenGrand.exe not at the top; resources/ holding anything but app.asar and app/<web build files>;
           app.asar holding anything but package.json and src/*.{cjs,html,js}
  content  the leakcheck.py text rules (home paths, PEM blocks, unlisted 64-hex strings, private IPs, MACs, the vendor's
           bundle-crypto names, private-notes references, personal names) on every text file of the web build (the
           scores inside their .mxl included) and of app.asar, with scripts/leakcheck.allow
  stock    a 16-byte run shared with the stock system file (leakcheck.py StockIndex) in the web build files, app.asar's
           files and the APK's classes*.dex / AndroidManifest.xml / resources.arsc
Two files of the web build are third-party binaries copied as they are; they pass by their SHA-256 (UPSTREAM).
The Electron / Chromium runtime files of the desktop zip are only name-checked: they are the upstream binaries.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import struct
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import leakcheck as lc  # noqa: E402

RE_BAD_NAME = re.compile(
    r"\.(sys|c79|c79u|kwm|pem|key)$|(^|/)ota_key|(^|/)ca79nor|(^|/)dist-kwm(/|$)|appui|(^|/)panelui(/|$)|uiloader|(^|/)secrets(/|$)",
    re.I)
# the files of result/app/dist (scripts/build.mjs), path by path: a new kind of file needs a line here
RE_WEB = re.compile("^(" + "|".join((
    r"index\.html|app-[A-Z0-9]{8}\.js(\.map)?|styles-[A-Z0-9]{8}\.css|icon-[a-z0-9-]+\.png|manifest\.webmanifest|sw\.js",
    r"score-(engine|verovio|worker)-[A-Z0-9]{8}\.js|score-engine\.(LICENSE\.txt|verovio-package\.json)",
    r"audio-worker-[A-Z0-9]{8}\.js|audio-ort-[A-Z0-9]{8}\.wasm",
    r"audio-models/(models\.json|NOTICE\.txt|basic-pitch\.(onnx|LICENSE\.txt|NOTICE\.txt)|transkun(-heads)?\.onnx)",
    r"score-samples/minuet_g\.musicxml",
    r"score-library/(index\.json|NOTICE|SOURCES\.md)",
    r"score-library/(mutopia|nifc|beyer|opentiles)/(?P<mxl>[a-z0-9-]+)\.mxl|score-library/incipits/(?P<svg>[a-z0-9-]+)\.svg",
    r"licenses/(NOTICE|GPL-3\.0|LICENSE-EXCEPTION|LGPL-3\.0|Apache-2\.0|(android|onnxruntime|verovio)-parts)\.txt",
)) + ")$")
# the two engines the web build copies from npm packages as they are: sha256 of the package's file. Only these exact bytes
# skip the content rules (they share chance runs and tables with the stock file, like any large binary). A new package
# version fails until its digest is put here and in leakcheck.allow, from the file in node_modules.
UPSTREAM = {
    "score-verovio": "50939c8976c90992c9e20521424d9128066daa0b219ca86bad1578f2dc6eb013",  # verovio 6.4.1 dist/verovio-module.mjs
    "audio-ort": "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",  # onnxruntime-web 1.31.1 dist/ort-wasm-simd-threaded.wasm
}
# Emscripten's made-up home folder, in the ONNX Runtime loader inside audio-worker-*.js: not a path of anyone's machine
EMSCRIPTEN_HOME = b'HOME:"/ho' + b'me/web_user"'
LIBRARY_INDEX = "score-library/index.json"
MUST_HAVE = ("index.html", "licenses/NOTICE.txt", "licenses/GPL-3.0.txt", "score-library/NOTICE", "audio-models/NOTICE.txt")
RE_MXL_MEMBER = re.compile(r"^(mimetype|META-INF/container\.xml|[A-Za-z0-9_-]+\.(musicxml|xml))$")
RE_ASAR_FILE = re.compile(r"^(package\.json|src/[A-Za-z0-9_.-]+\.(cjs|html|js))$")
TRIVIAL_MAX = 96
TEXT_EXT = (".js", ".map", ".html", ".css", ".json", ".webmanifest", ".cjs", ".txt", ".md", ".svg", ".xml", ".musicxml")


class Scan:
    def __init__(self, sys_path: str):
        with open(sys_path, "rb") as f:
            self.stock = lc.StockIndex(f.read())
        self.sys_path = sys_path
        root = lc.repo_root()
        self.allow = lc.Allow(os.path.join(root, lc.ALLOW_FILE))
        lc.RE_PERSONAL = lc.load_personal()
        self.findings: list[tuple[str, str, str, str]] = []
        self.files = 0

    def add(self, where: str, cat: str, text: str):
        self.findings.append((where, "-", cat, text))

    def name(self, label: str, name: str):
        if RE_BAD_NAME.search(name):
            self.add(f"{label}!{name}", "name", "looks like vendor material or a secret")

    def content(self, label: str, name: str, buf: bytes, text: bool):
        self.files += 1
        rel = f"{label}!{name}"
        if text:
            lc.scan_text(rel, buf.decode("utf-8", "replace"), self.allow, self.findings)
        for off, length, soff in self.stock.scan(buf):
            for d, n, kind in lc.stock_findings(buf[off:off + length], self.allow):
                if kind == "binary" and trivial(buf[off + d:off + d + n]):
                    continue
                self.findings.append((rel, f"0x{off + d:x}", "stock", f"{n} bytes ({kind}) identical to the stock file @0x{soff + d:x}"))


def is_text(name: str) -> bool:
    return name.endswith(TEXT_EXT) or name.endswith("/NOTICE")


def scan_web(s: Scan, label: str, prefix: str, z: zipfile.ZipFile, names: list[str]):
    """The web build inside an archive, `names` relative to `prefix`: allowed paths only, every score and picture named in
    the library's index, the license files there, and the content rules on each file and inside each compressed score."""
    ids: set[str] = set()
    if LIBRARY_INDEX in names:
        try:
            ids = {p["id"] for p in json.loads(z.read(prefix + LIBRARY_INDEX))["pieces"]}
        except (ValueError, KeyError, TypeError):
            s.add(f"{label}!{prefix}{LIBRARY_INDEX}", "layout", "not a readable score list")
    for f in MUST_HAVE:
        if f not in names:
            s.add(label, "layout", f"{prefix}{f} missing (web build not packaged, or without its license files)")
    for sub in names:
        n = prefix + sub
        m = RE_WEB.fullmatch(sub)
        if not m:
            s.add(f"{label}!{n}", "layout", "not a file of the web build")
            continue
        piece = m["mxl"] or m["svg"]
        if piece and piece not in ids:
            s.add(f"{label}!{n}", "layout", "a score that is not in the library's list")
        data = z.read(n)
        if hashlib.sha256(data).hexdigest() == UPSTREAM.get(sub.rsplit("-", 1)[0]):
            s.files += 1
            continue
        if sub.startswith("audio-worker-"):
            data = data.replace(EMSCRIPTEN_HOME, b'HOME:""')
        s.content(label, n, data, is_text(sub))
        if m["mxl"]:
            scan_mxl(s, f"{label}!{n}", data)


def scan_mxl(s: Scan, label: str, data: bytes):
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as x:
            for n in x.namelist():
                if n.endswith("/"):
                    continue
                if not RE_MXL_MEMBER.fullmatch(n):
                    s.add(f"{label}!{n}", "layout", "unexpected file inside a compressed score")
                    continue
                s.content(label, n, x.read(n), True)
    except zipfile.BadZipFile:
        s.add(label, "layout", "not a compressed MusicXML file")


def trivial(run: bytes) -> bool:
    """A shared binary run with no vendor content in it: mostly 00 / FF padding, or a table whose every 2nd or 4th byte
    is one constant (UTF-16 text, counting u16 / u32 tables). Such runs turn up in any large binary (seen in classes.dex,
    resources.arsc and a PNG, all <= 69 bytes); leakcheck.py proper would need a byte-exact allowlist entry, which changes
    every build. Runs longer than TRIVIAL_MAX always count: a long shared pointer or data table is vendor content."""
    if len(run) > TRIVIAL_MAX:
        return False
    if sum(1 for c in run if c in (0x00, 0xFF)) * 2 >= len(run):
        return True
    for k in (2, 4):
        for j in range(k):
            if len(set(run[j::k])) == 1:
                return True
    return False


def scan_apk(s: Scan, path: str):
    label = os.path.basename(path)
    www = "assets/www/"
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        for n in names:
            s.name(label, n)
            if n.startswith("assets/"):
                if not n.startswith(www):
                    s.add(f"{label}!{n}", "layout", "an asset outside assets/www/")
            elif re.match(r"^classes\d*\.dex$|^AndroidManifest\.xml$|^resources\.arsc$", n):
                s.content(label, n, z.read(n), False)
        scan_web(s, label, www, z, [n[len(www):] for n in names if n.startswith(www) and not n.endswith("/")])


def asar_files(buf: bytes) -> dict[str, bytes]:
    """Files of an Electron asar archive: {path: bytes}. Layout: pickle(u32 4, u32 header size) + pickle(u32, u32 json
    length, json) + file data at offset 8 + header size."""
    header_size = struct.unpack_from("<I", buf, 4)[0]
    json_len = struct.unpack_from("<I", buf, 12)[0]
    header = json.loads(buf[16:16 + json_len])
    base = 8 + header_size
    out: dict[str, bytes] = {}

    def walk(node: dict, prefix: str):
        for k, v in node.get("files", {}).items():
            p = f"{prefix}{k}"
            if "files" in v:
                walk(v, p + "/")
            elif v.get("unpacked"):
                out[p] = b""
            else:
                off = base + int(v["offset"])
                out[p] = buf[off:off + int(v["size"])]
    walk(header, "")
    return out


def scan_zip(s: Scan, path: str):
    label = os.path.basename(path)
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if "OpenGrand.exe" not in names:
            s.add(label, "layout", "OpenGrand.exe is not at the top of the zip (the updater needs it there)")
        for n in names:
            s.name(label, n)
            if not n.startswith("resources/") or n.endswith("/"):
                continue
            sub = n[len("resources/"):]
            if sub == "app.asar":
                files = asar_files(z.read(n))
                if "package.json" not in files or not any(f.startswith("src/") for f in files):
                    s.add(f"{label}!{n}", "layout", "app.asar does not hold the desktop shell")
                for f, data in files.items():
                    s.name(f"{label}!{n}", f)
                    if not RE_ASAR_FILE.fullmatch(f):
                        s.add(f"{label}!{n}!{f}", "layout", "not a file of the desktop shell (src/, package.json)")
                        continue
                    s.content(f"{label}!{n}", f, data, True)
            elif not sub.startswith("app/"):
                s.add(f"{label}!{n}", "layout", "unexpected file in resources/ (only app.asar and the web build)")
        web = "resources/app/"
        scan_web(s, label, web, z, [n[len(web):] for n in names if n.startswith(web) and not n.endswith("/")])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--sys", required=True, help="Kawai's stock system file (CAx9_P06.SYS) for the overlap scan")
    ap.add_argument("--apk", action="append", default=[])
    ap.add_argument("--zip", action="append", default=[])
    a = ap.parse_args()
    if not os.path.isfile(a.sys):
        print(f"release_scan: {a.sys} not found - the stock-overlap scan is required for a release", file=sys.stderr)
        return 2
    s = Scan(a.sys)
    for p in a.apk:
        scan_apk(s, p)
    for p in a.zip:
        scan_zip(s, p)
    for where, at, cat, text in s.findings:
        print(f"{where}:{at}: [{cat}] {text}")
    print(f"release_scan: {s.files} files scanned, {len(s.findings)} findings", file=sys.stderr)
    return 1 if s.findings else 0


if __name__ == "__main__":
    sys.exit(main())
