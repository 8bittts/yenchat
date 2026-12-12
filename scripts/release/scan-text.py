#!/usr/bin/env python3
"""Find the upstream name in every app file that no other scan reads.

scripts/13-scan-artifact-fingerprints.sh passes the files its other scans read,
so each regular file of the app is read by exactly one of them. The name may
stand only where text-allowances.json says, and as often as it says:

  {"path", "reason", "holds": [{"text", "count"}]}
      the file holds each text exactly `count` times, and the name nowhere else
  {"path", "reason", "same_as"}
      the file is byte for byte the tracked file `same_as`

An allowance for a file the app does not have covers nothing and is no finding.

Usage: scan-text.py <app> <repo root> <allowances.json> <list> <name> <regex> ...
  <list> holds the files to leave out, each path ended by a NUL.
Prints "<category><TAB><path>[:<line>]<TAB><sample>" per finding, then
"END<TAB><files read>". Without the END line the scan did not finish.
_docs/04-security.md -> Upstream Name in Text Files owns the rule.
"""

import json
import os
import re
import sys


def read_allowances(path):
    """{bundle path: allowance}; an empty or malformed list is refused."""
    with open(path, encoding="utf-8") as handle:
        entries = json.load(handle)["allowances"]
    if not isinstance(entries, list) or not entries:
        raise ValueError("the allowance list is empty")
    allowances = {}
    for entry in entries:
        name = entry["path"]
        if name in allowances or not entry["reason"].strip():
            raise ValueError(f"a second allowance or no reason for {name}")
        if ("holds" in entry) == ("same_as" in entry):
            raise ValueError(f"{name} needs either holds or same_as")
        for held in entry.get("holds", []):
            if not held["text"].strip() or "\n" in held["text"] or held["count"] < 1:
                raise ValueError(f"{name} holds an allowance that covers nothing")
        allowances[name] = entry
    return allowances


def plain(data):
    """The bytes with UTF-16 text readable as ASCII."""
    return data.replace(b"\0", b"")


def mask(data, allowance, root):
    """(data without the allowed texts, what does not hold of the allowance)."""
    if allowance is None:
        return data, []
    if "same_as" in allowance:
        with open(os.path.join(root, allowance["same_as"]), "rb") as handle:
            if plain(handle.read()) == data:
                return b"", []
        return b"", [f"differs from {allowance['same_as']}"]
    issues = []
    for held in allowance["holds"]:
        text = held["text"].encode()
        count = data.count(text)
        if count != held["count"]:
            issues.append(f"holds an allowed text {count} times, not {held['count']}: {held['text']}")
        data = data.replace(text, b" " * len(text))
    return data, issues


def matches(data, patterns):
    """(pattern name, line number, line) for each line a pattern is in."""
    for name, pattern in patterns:
        seen = set()
        for match in pattern.finditer(data):
            start = data.rfind(b"\n", 0, match.start()) + 1
            if start in seen:
                continue
            seen.add(start)
            end = data.find(b"\n", match.end())
            line = data[start : end if end >= 0 else len(data)]
            yield name, data.count(b"\n", 0, start) + 1, line


def emit(category, place, sample):
    clean = re.sub(r"[\t\r\n]+", " ", sample).strip()
    print(f"{category}\t{place}\t{clean[:240]}")


def scan_file(path, name, allowance, root, patterns):
    with open(path, "rb") as handle:
        data = plain(handle.read())
    rest, issues = mask(data, allowance, root)
    for issue in issues:
        emit("text:allowance", name, issue)
    for pattern, line, text in matches(rest, patterns):
        emit(f"text:{pattern}", f"{name}:{line}", text.decode("utf-8", "replace"))


def walk_failed(error):
    raise error


def app_files(app):
    for folder, _, names in os.walk(app, onerror=walk_failed):
        for name in names:
            path = os.path.join(folder, name)
            if not os.path.islink(path):
                yield path


def main(args):
    app, root, allowance_path, list_path, *rest = args
    patterns = [(n, re.compile(r.encode())) for n, r in zip(rest[::2], rest[1::2])]
    if not patterns or len(rest) % 2:
        raise ValueError("no pattern to search for")
    allowances = read_allowances(allowance_path)
    with open(list_path, "rb") as handle:
        left_out = {os.path.normpath(os.fsdecode(p)) for p in handle.read().split(b"\0") if p}
    count = 0
    for path in sorted(app_files(app)):
        if os.path.normpath(path) in left_out:
            continue
        name = os.path.relpath(path, app)
        scan_file(path, name, allowances.get(name), root, patterns)
        count += 1
    print(f"END\t{count}")


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="backslashreplace")
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, KeyError, TypeError, AttributeError, re.error) as error:
        print(f"scan-text.py: {type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
