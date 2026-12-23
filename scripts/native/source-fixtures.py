#!/usr/bin/env python3
"""Snapshot the documents that native tests read, outside macOS protected folders."""
import hashlib
import json
from pathlib import Path
import shutil
import sys


INPUTS = ("_docs/12-commands.md", "_docs/13-desktop-features.md")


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
    sources = {name: root / name for name in INPUTS}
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
