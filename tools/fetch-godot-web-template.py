#!/usr/bin/env python3
"""Fetch one Godot web export template without downloading the whole template archive.

Godot ships every export template in a single .tpz (a zip of about 1.35 GB). Albert World
needs exactly one member of it, templates/web_nothreads_release.zip (a few tens of MB).
GitHub release assets honour HTTP Range requests, so this reads the zip's central directory
from the tail of the file, finds that member, and fetches only its bytes.

Stdlib only, so it runs in a slim build stage and in CI without pip.

  python3 tools/fetch-godot-web-template.py --version 4.8-stable --out DIR
      [--member templates/web_nothreads_release.zip] [--url URL]

Writes DIR/<basename of member>. Exit code is non-zero on any failure, so a Docker build
stops instead of exporting a broken world.
"""

import argparse
import os
import struct
import sys
import urllib.request
import zlib

EOCD_SIG = b"PK\x05\x06"
ZIP64_LOCATOR_SIG = b"PK\x06\x07"
ZIP64_EOCD_SIG = b"PK\x06\x06"
CDIR_SIG = b"PK\x01\x02"
LOCAL_SIG = b"PK\x03\x04"
TAIL_BYTES = 128 * 1024


def default_url(version):
    return (
        "https://github.com/godotengine/godot/releases/download/"
        f"{version}/Godot_v{version}_export_templates.tpz"
    )


def request(url, start=None, end=None):
    req = urllib.request.Request(url, headers={"User-Agent": "albert-build"})
    if start is not None:
        req.add_header("Range", f"bytes={start}-{end}")
    return urllib.request.urlopen(req, timeout=120)


def total_size(url):
    # A 1-byte ranged GET is more reliable than HEAD across redirects to object storage:
    # the Content-Range header carries the full length.
    with request(url, 0, 0) as r:
        cr = r.headers.get("Content-Range", "")
        if r.status != 206 or "/" not in cr:
            raise SystemExit("server does not honour Range requests; cannot fetch one member")
        return int(cr.rsplit("/", 1)[1])


def fetch(url, start, length):
    if length <= 0:
        return b""
    with request(url, start, start + length - 1) as r:
        if r.status != 206:
            raise SystemExit(f"expected 206 for a ranged read, got {r.status}")
        data = r.read()
    if len(data) != length:
        raise SystemExit(f"short read: wanted {length} bytes, got {len(data)}")
    return data


def central_directory(url, size):
    tail_len = min(TAIL_BYTES, size)
    tail_start = size - tail_len
    tail = fetch(url, tail_start, tail_len)
    i = tail.rfind(EOCD_SIG)
    if i < 0:
        raise SystemExit("end of central directory not found; not a zip?")
    (_, _, _, _, entries, cd_size, cd_off, _) = struct.unpack("<4sHHHHIIH", tail[i : i + 22])
    # Zip64: the classic fields saturate at 0xFFFF / 0xFFFFFFFF and the real values live in
    # the zip64 record that the locator just before the EOCD points to.
    if cd_off == 0xFFFFFFFF or cd_size == 0xFFFFFFFF or entries == 0xFFFF:
        j = tail.rfind(ZIP64_LOCATOR_SIG, 0, i)
        if j < 0:
            raise SystemExit("zip64 locator missing")
        (z64_off,) = struct.unpack("<Q", tail[j + 8 : j + 16])
        rec = fetch(url, z64_off, 56)
        if rec[:4] != ZIP64_EOCD_SIG:
            raise SystemExit("zip64 end record not found")
        entries, cd_size, cd_off = struct.unpack("<QQQ", rec[32:56])
    return fetch(url, cd_off, cd_size), entries


def find_member(cdir, name):
    pos = 0
    want = name.encode("utf-8")
    while pos + 46 <= len(cdir):
        if cdir[pos : pos + 4] != CDIR_SIG:
            raise SystemExit("corrupt central directory")
        (method,) = struct.unpack("<H", cdir[pos + 10 : pos + 12])
        (crc, csize, usize) = struct.unpack("<III", cdir[pos + 16 : pos + 28])
        (nlen, xlen, clen) = struct.unpack("<HHH", cdir[pos + 28 : pos + 34])
        (local_off,) = struct.unpack("<I", cdir[pos + 42 : pos + 46])
        fname = cdir[pos + 46 : pos + 46 + nlen]
        extra = cdir[pos + 46 + nlen : pos + 46 + nlen + xlen]
        if fname == want:
            # Zip64 extended info carries, in order, only the fields that saturated.
            k = 0
            while k + 4 <= len(extra):
                (tag, ln) = struct.unpack("<HH", extra[k : k + 4])
                if tag == 0x0001:
                    body = extra[k + 4 : k + 4 + ln]
                    vals = list(struct.unpack("<" + "Q" * (ln // 8), body[: (ln // 8) * 8]))
                    if usize == 0xFFFFFFFF and vals:
                        usize = vals.pop(0)
                    if csize == 0xFFFFFFFF and vals:
                        csize = vals.pop(0)
                    if local_off == 0xFFFFFFFF and vals:
                        local_off = vals.pop(0)
                k += 4 + ln
            return {"method": method, "crc": crc, "csize": csize, "usize": usize, "off": local_off}
        pos += 46 + nlen + xlen + clen
    return None


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--version", default="4.8-stable")
    ap.add_argument("--member", default="templates/web_nothreads_release.zip")
    ap.add_argument("--url", default=None)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    url = a.url or default_url(a.version)

    size = total_size(url)
    cdir, _ = central_directory(url, size)
    m = find_member(cdir, a.member)
    if not m:
        raise SystemExit(f"{a.member} is not in {url}")
    head = fetch(url, m["off"], 30)
    if head[:4] != LOCAL_SIG:
        raise SystemExit("local header signature mismatch")
    (nlen, xlen) = struct.unpack("<HH", head[26:30])
    data = fetch(url, m["off"] + 30 + nlen + xlen, m["csize"])
    if m["method"] == 0:
        out = data
    elif m["method"] == 8:
        out = zlib.decompress(data, -15)
    else:
        raise SystemExit(f"unsupported compression method {m['method']}")
    if len(out) != m["usize"] or (zlib.crc32(out) & 0xFFFFFFFF) != m["crc"]:
        raise SystemExit("size or CRC mismatch; refusing to write a corrupt template")

    os.makedirs(a.out, exist_ok=True)
    dest = os.path.join(a.out, os.path.basename(a.member))
    tmp = dest + ".part"
    with open(tmp, "wb") as f:
        f.write(out)
    os.replace(tmp, dest)
    print(f"{dest} ({len(out)} bytes, read {m['csize'] + len(cdir) + TAIL_BYTES} of {size})")


if __name__ == "__main__":
    try:
        main()
    except urllib.error.URLError as e:
        sys.exit(f"download failed: {e}")
