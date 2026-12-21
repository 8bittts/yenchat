#!/usr/bin/env python3
"""Snapshot native source-test inputs outside macOS protected folders."""
import hashlib
import json
from pathlib import Path
import shutil
import sys


OVERLAYS = "yen-terminal/overlays/macos/Sources"
# The folders whose Swift sources yen-app/YEN.xcodeproj compiles.
HOST_SOURCES = ("yen-app/inherited/macos/Sources", OVERLAYS)
# The folder OverlayTokenLintTests scans for every source of the app.
ALL_SOURCES = "yen-terminal/ghostty/macos/Sources"
OTHER_INPUTS = (
    "_docs/12-commands.md", "_docs/13-desktop-features.md",
    "yen-terminal/ghostty/src/config/Config.zig",
)


def inputs(root):
    """Map each path of the snapshot to the file it copies."""
    result = {name: root / name for name in OTHER_INPUTS}
    for folder in HOST_SOURCES:
        swift = sorted((root / folder).rglob("*.swift"))
        if not swift:
            raise ValueError(f"no Swift source under {folder}")
        for path in swift:
            relative = path.relative_to(root / folder)
            if f"{ALL_SOURCES}/{relative}" in result:
                raise ValueError(f"{relative} is in both source folders")
            result[f"{ALL_SOURCES}/{relative}"] = path
            # YEN's own sources, for lints that must not read upstream files.
            if folder == OVERLAYS:
                result[f"{OVERLAYS}/{relative}"] = path
    return result


def digests(files):
    result = {}
    for name, path in files.items():
        data = path.read_bytes()
        if not data:
            raise ValueError(f"empty source fixture: {name}")
        result[name] = hashlib.sha256(data).hexdigest()
    return result


def copied(destination, manifest):
    files = {str(p.relative_to(destination)): p for p in destination.rglob("*") if p.is_file() and p != manifest}
    return digests(files)


def run(mode, root, destination):
    sources = inputs(root)
    expected = digests(sources)
    manifest = destination / "manifest.json"
    if mode == "prepare":
        if any(destination.iterdir()):
            raise ValueError("fixture destination must be empty")
        for relative, source in sources.items():
            target = destination / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        manifest.write_text(json.dumps(expected, sort_keys=True))
    elif mode != "verify":
        raise ValueError("expected prepare or verify")
    if json.loads(manifest.read_text()) != expected or copied(destination, manifest) != expected:
        raise ValueError("native source fixtures differ from the current checkout")
    print(f"RECEIPT gate=native-source-fixtures mode={mode} files={len(expected)} result=PASS")


if __name__ == "__main__":
    try:
        run(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
    except (OSError, ValueError, IndexError) as error:
        print(f"native source fixtures: {error}", file=sys.stderr)
        sys.exit(1)
