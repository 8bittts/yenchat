#!/usr/bin/env python3
"""Check the theme files of a built YEN.app against their two sources.

Usage: verify-bundled-themes.py <bundled themes> <upstream themes> <YEN themes> <bundled curated manifest>

The bundle holds every theme the engine build installs, so `theme = <name>`
works for each name Ghostty bundles, and YEN's own themes
(scripts/lib/bundle-resource-phases/01-themes.sh). Only the curated copies may
differ from the upstream file, because the phase raises their contrast.

An accented name ships decomposed (NFD), as the HFS+ release image stores it: the
signature seals the name's bytes, so a composed name fails after the copy.

Prints one "ERROR: ..." line per failure and exits 1. A missing folder and an
empty source are failures, never an empty check that passes.
"""

import os
import sys
import unicodedata

# A bundle path must not carry the upstream name; 01-themes.sh renames this file.
SHIPPED_AS = {"Ghostty Default Style Dark": "YEN Default Style Dark"}


def shipped_name(name):
    return unicodedata.normalize("NFD", SHIPPED_AS.get(name, name))


def theme_names(folder):
    return {name for name in os.listdir(folder) if name != ".DS_Store"}


def read_bytes(folder, name):
    with open(os.path.join(folder, name), "rb") as theme:
        return theme.read()


def curated_names(manifest):
    with open(manifest, encoding="utf-8") as lines:
        entries = [line.strip() for line in lines]
    return {shipped_name(entry) for entry in entries if entry and not entry.startswith("#")}


def theme_errors(bundle, upstream, custom, curated):
    bundled = theme_names(bundle)
    sources = {shipped_name(name): name for name in theme_names(upstream)}
    own = {shipped_name(name) for name in theme_names(custom)}
    if not sources:
        yield "no upstream theme to check"
    if not own:
        yield "no YEN theme to check"
    if not curated:
        yield "no curated theme to check"
    known = own | set(sources)
    for name in sorted(curated - known):
        yield f"curated theme from no known source: {name}"
    for name in sorted(bundled - known):
        yield f"theme from no known source: {name}"
    for name in sorted(known - bundled):
        yield f"theme missing from the bundle: {name}"
    for name in sorted(known & bundled):
        data = read_bytes(bundle, name)
        if not data:
            yield f"theme is empty: {name}"
        elif name not in curated and name not in own and data != read_bytes(upstream, sources[name]):
            yield f"theme differs from its upstream file: {name}"


def main(arguments):
    if len(arguments) != 4:
        print("ERROR: expected the bundled, upstream and YEN theme folders and the curated manifest")
        return 1
    bundle, upstream, custom, manifest = arguments
    missing = [folder for folder in (bundle, upstream, custom) if not os.path.isdir(folder)]
    for folder in missing:
        print(f"ERROR: theme folder missing: {folder}")
    if not os.path.isfile(manifest):
        print(f"ERROR: curated manifest missing: {manifest}")
        return 1
    if missing:
        return 1
    curated = curated_names(manifest)
    errors = list(theme_errors(bundle, upstream, custom, curated))
    for error in errors:
        print(f"ERROR: {error}")
    if errors:
        return 1
    counts = len(theme_names(upstream)), len(theme_names(custom)), len(curated)
    print(
        f"Verified bundled themes: {len(theme_names(bundle))} "
        f"({counts[0]} upstream, {counts[1]} YEN, {counts[2]} curated)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
