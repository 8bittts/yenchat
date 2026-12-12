#!/usr/bin/env python3
"""Check that no path name in an app is in composed Unicode form.

Usage: verify-decomposed-paths.py <app>

The release image is HFS+, which stores an accented name decomposed (NFD), and
so does macOS tar. A code signature seals the bytes of each name, so an app
signed with a composed name verifies in the build folder and is invalid on the
image and after a copy from it. The signing phase
(finalize-build-phases/03-sign.sh) runs this check before the first signature.

Prints the count and each composed path, and exits 1. A missing app, a folder it
cannot read and an empty scan are failures too.
"""

import os
import sys
import unicodedata


def fail_to_read(error):
    raise error


def path_names(app):
    """Every path below the app, with the name that the path ends in."""
    for folder, folders, files in os.walk(app, onerror=fail_to_read):
        for name in folders + files:
            yield os.path.relpath(os.path.join(folder, name), app), name


def main(arguments):
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    if len(arguments) != 1:
        print("ERROR: expected the app")
        return 1
    app = arguments[0]
    if not os.path.isdir(app):
        print(f"ERROR: no app folder at {app}")
        return 1
    try:
        paths = list(path_names(app))
    except OSError as error:
        print(f"ERROR: could not read {error.filename}: {error.strerror}")
        return 1
    if not paths:
        print(f"ERROR: no path to check in {app}")
        return 1
    composed = sorted(path for path, name in paths if unicodedata.normalize("NFD", name) != name)
    if composed:
        print(
            f"ERROR: {len(composed)} composed path names; "
            "a copy from the release image would break the signature"
        )
        for path in composed:
            print(f"  {path}")
        return 1
    print(f"Verified path names: {len(paths)} paths, none composed.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
