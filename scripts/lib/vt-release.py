"""Unpack the signed libghostty-vt source release that the app and zmx pin.

Usage: python3 -I vt-release.py <vt-inputs.json> <release folder> <out> [--fetch]

Reads the signed checksum list and the two source archives from the release
folder. Nothing is unpacked unless the list has the pinned digest and a valid
signature of the pinned key, and both archives have the digest of the pin and
of the list. Every check reads a private copy, so a file that changes later
changes nothing. The result is <out>/engine and <out>/packages, the folder that
`zig build --system` reads.

--fetch first downloads a file that the folder does not have.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

RELEASES = "https://release.files.ghostty.org/libghostty-vt"
SUMS = "SHA256SUMS"


def digest(path):
    with open(path, "rb") as file:
        return hashlib.sha256(file.read()).hexdigest()


def expect(path, wanted):
    if not re.fullmatch(r"[0-9a-f]{64}", wanted or ""):
        sys.exit(f"ERROR: no pinned digest for {os.path.basename(path)}")
    if digest(path) != wanted:
        sys.exit(f"ERROR: {os.path.basename(path)} does not have its pinned digest")


def fetch(version, folder, names):
    os.makedirs(folder, exist_ok=True)
    for name in names:
        path = os.path.join(folder, name)
        if os.path.exists(path):
            continue
        part = f"{path}.{os.getpid()}"
        url = f"{RELEASES}/{version}/{name}"
        print(f"  Downloading {name}...", file=sys.stderr)
        command = ["curl", "-fsSL", "--proto", "=https", "--retry", "3", "-o", part, url]
        if subprocess.run(command).returncode != 0:
            sys.exit(f"ERROR: could not download {url}")
        os.replace(part, path)


def verify(pin, folder, names):
    for name in names:
        if not os.path.isfile(os.path.join(folder, name)):
            sys.exit(f"ERROR: release file missing: {name}")
    signed = pin["signed"][SUMS]
    sums = os.path.join(folder, SUMS)
    expect(sums, signed["sha256"])
    expect(f"{sums}.minisig", signed["signature"])
    check = ["minisign", "-V", "-q", "-P", pin["publicKey"], "-m", sums, "-x", f"{sums}.minisig"]
    if subprocess.run(check, stdout=sys.stderr).returncode != 0:
        sys.exit(f"ERROR: {SUMS} has no valid signature of the pinned key")
    with open(sums) as file:
        listed = dict(reversed(line.split()) for line in file.read().splitlines())
    for name in names[2:]:
        expect(os.path.join(folder, name), pin["source"].get(name))
        if listed.get(name) != pin["source"][name]:
            sys.exit(f"ERROR: {SUMS} lists another digest for {name}")


def unpack(archive, top, out):
    with tempfile.TemporaryDirectory(dir=os.path.dirname(out)) as folder:
        subprocess.run(["tar", "-xzf", archive, "-C", folder], check=True)
        if os.listdir(folder) != [top]:
            sys.exit(f"ERROR: {os.path.basename(archive)} does not hold {top}")
        os.rename(os.path.join(folder, top), out)


def main(args):
    download = "--fetch" in args
    args = [arg for arg in args if arg != "--fetch"]
    pin_path, folder, out = args
    with open(pin_path) as file:
        pin = json.load(file)
    version = pin["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        sys.exit(f"ERROR: not a release version: {version}")
    source, packages = f"libghostty-vt-{version}", f"libghostty-vt-{version}-deps"
    names = [SUMS, f"{SUMS}.minisig", f"{source}.tar.gz", f"{packages}.tar.gz"]
    if download:
        fetch(version, folder, names)
    os.makedirs(out)
    with tempfile.TemporaryDirectory(dir=out) as copy:
        for name in names:
            if os.path.isfile(os.path.join(folder, name)):
                shutil.copyfile(os.path.join(folder, name), os.path.join(copy, name))
        verify(pin, copy, names)
        unpack(os.path.join(copy, names[2]), source, os.path.join(out, "engine"))
        unpack(os.path.join(copy, names[3]), packages, os.path.join(out, "packages"))


main(sys.argv[1:])
