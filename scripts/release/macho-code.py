#!/usr/bin/env python3
"""Compare Mach-O files by what a code signature does not change.

codesign writes the signature at the end of each architecture slice. It also
changes the size of the signature and of __LINKEDIT in the slice's load
commands, and the slice table of a universal file. The code digest of a slice
is the SHA-256 of every other byte of it.

Usage:
  macho-code.py thin <file>                 the digest of a thin arm64 file
  macho-code.py pins <framework>            the digests of a framework's executables, as JSON
  macho-code.py sparkle <pins.json> <app>   Sparkle's executables against their pins

A file that does not have exactly this shape fails: a slice that is not 64-bit,
a slice with no signature or with bytes after it, and data between two slices.
`sparkle` prints one line per issue and exits 1, or prints its counts.
_docs/04-security.md -> Sparkle Executable Pins owns the rule.
"""

import hashlib
import json
import os
import re
import struct
import sys

THIN = 0xFEEDFACF
FAT = 0xCAFEBABE
ARCHITECTURES = {0x01000007: "x86_64", 0x0100000C: "arm64"}
# Thin and universal, 32-bit and 64-bit, in both byte orders.
MAGICS = {
    bytes.fromhex(m)
    for m in (
        "feedface cefaedfe feedfacf cffaedfe cafebabe bebafeca cafebabf bfbafeca"
    ).split()
}
FRAMEWORK = "Contents/Frameworks/Sparkle.framework"
LC_SEGMENT_64 = 0x19
LC_CODE_SIGNATURE = 0x1D


class Refused(Exception):
    """The file does not have the shape this check can judge."""


def slice_code(data):
    """(architecture, digest) of one thin 64-bit Mach-O image."""
    data = bytearray(data)
    magic, cpu, _, _, commands = struct.unpack_from("<5I", data)
    if magic != THIN:
        raise Refused("not a thin 64-bit Mach-O file")
    if cpu not in ARCHITECTURES:
        raise Refused(f"unknown architecture {cpu:#x}")
    offset, signatures = 32, []
    for _ in range(commands):
        command, size = struct.unpack_from("<2I", data, offset)
        if command == LC_CODE_SIGNATURE:
            signatures.append(struct.unpack_from("<2I", data, offset + 8))
            struct.pack_into("<I", data, offset + 12, 0)
        elif command == LC_SEGMENT_64 and data[offset + 8 : offset + 24].rstrip(b"\0") == b"__LINKEDIT":
            struct.pack_into("<Q", data, offset + 32, 0)  # vmsize
            struct.pack_into("<Q", data, offset + 48, 0)  # filesize
        offset += size
    if len(signatures) != 1:
        raise Refused(f"{len(signatures)} signatures, expected one")
    start, length = signatures[0]
    if start + length != len(data):
        raise Refused("the signature does not end the file")
    return ARCHITECTURES[cpu], hashlib.sha256(data[:start]).hexdigest()


def slices(data):
    """{architecture: digest} of a thin or universal file."""
    if struct.unpack_from(">I", data)[0] != FAT:
        return dict([slice_code(data)])
    count = struct.unpack_from(">I", data, 4)[0]
    end, found = 8 + 20 * count, {}
    for index in range(count):
        cpu, _, offset, size, _ = struct.unpack_from(">5I", data, 8 + 20 * index)
        if offset < end or data[end:offset].strip(b"\0"):
            raise Refused("data between two slices")
        end = offset + size
        arch, digest = slice_code(data[offset:end])
        if arch != ARCHITECTURES.get(cpu) or arch in found:
            raise Refused("the slice table does not name its slices")
        found[arch] = digest
    if end != len(data):
        raise Refused("data after the last slice")
    return found


def read_slices(path):
    with open(path, "rb") as handle:
        data = handle.read()
    try:
        return slices(data)
    except struct.error:
        raise Refused("a truncated Mach-O file") from None


def read_pins(path):
    """{path in the framework: {architecture: digest}}; a pin of nothing is refused."""
    with open(path, encoding="utf-8") as handle:
        files = json.load(handle)["files"]
    if not isinstance(files, dict) or not files:
        raise Refused("no Sparkle executable is pinned")
    for name, pinned in files.items():
        if not pinned or not all(re.fullmatch("[0-9a-f]{64}", d) for d in pinned.values()):
            raise Refused(f"no digest is pinned for {name}")
    return files


def walk_failed(error):
    raise error


def bundled_machos(framework):
    """Every regular Mach-O file of the framework, by its path in it."""
    found = set()
    for folder, _, names in os.walk(framework, onerror=walk_failed):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.islink(path):
                continue
            with open(path, "rb") as handle:
                if handle.read(4) in MAGICS:
                    found.add(os.path.relpath(path, framework))
    return found


def file_issues(path, name, pinned):
    try:
        code = read_slices(path)
    except Refused as error:
        return [f"Cannot read the code of Sparkle's {name}: {error}"]
    if sorted(code) != sorted(pinned):
        return [f"Sparkle's {name} holds {' '.join(sorted(code))}, pinned {' '.join(sorted(pinned))}"]
    return [
        f"Sparkle's {name} differs from its package pin ({arch})"
        for arch in sorted(pinned)
        if code[arch] != pinned[arch]
    ]


def sparkle(pins_path, app):
    pins = read_pins(pins_path)
    framework = os.path.join(app, FRAMEWORK)
    bundled = bundled_machos(framework)
    issues = [f"Sparkle executable is missing: {n}" for n in sorted(set(pins) - bundled)]
    issues += [f"Sparkle executable has no pin: {n}" for n in sorted(bundled - set(pins))]
    for name in sorted(set(pins) & bundled):
        issues += file_issues(os.path.join(framework, name), name, pins[name])
    if issues:
        print("\n".join(issues))
        return 1
    print(f"sparkle_files={len(pins)} sparkle_slices={sum(len(p) for p in pins.values())}")
    return 0


def main(args):
    if len(args) == 2 and args[0] == "thin":
        code = read_slices(args[1])
        if list(code) != ["arm64"]:
            raise Refused("not a thin arm64 file")
        print(code["arm64"])
        return 0
    if len(args) == 2 and args[0] == "pins":
        names = sorted(bundled_machos(args[1]))
        print(json.dumps({n: read_slices(os.path.join(args[1], n)) for n in names}, sort_keys=True))
        return 0
    if len(args) == 3 and args[0] == "sparkle":
        return sparkle(args[1], args[2])
    raise Refused("usage: macho-code.py thin <file> | pins <framework> | sparkle <pins.json> <app>")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (Refused, OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"{type(error).__name__}: {error}")
        sys.exit(1)
