#!/usr/bin/env python3
"""Remove one native target from an Xcode project the way Xcode lays it out.

Removed with the target: its configuration list and configurations, its build
phases and their build files, its product reference, the build files that
embed that product, every copy phase left holding only those files, the
proxies and dependencies that point at the target, and its membership
exception sets. Every reference to a removed object goes with it.

Exit 1 when the target is absent but the project still names it, or when a
removed object is still referenced afterwards; the file is then unchanged.
"""

import re
import sys

ID = r"[0-9A-F]{24}"
ENTRY_START = re.compile(rf"^\t\t({ID})(?: /\*.*?\*/)? = \{{")


def fail(message):
    print(f"  ERROR: {message}")
    sys.exit(1)


def objects_of(text):
    """Each top-level object: id -> (start, end, body) by character offsets."""
    begin = text.find("\tobjects = {\n")
    end = text.find("\n\t};\n\trootObject")
    if begin < 0 or end < 0:
        fail("no objects section")
    out = {}
    pos = begin + len("\tobjects = {\n")
    lines = text[pos:end + 1].splitlines(keepends=True)
    i = 0
    while i < len(lines):
        line = lines[i]
        m = ENTRY_START.match(line)
        if not m:
            pos += len(line)
            i += 1
            continue
        start = pos
        if line.rstrip("\n").endswith("};"):
            body = line
        else:
            j = i
            body = ""
            while j < len(lines):
                body += lines[j]
                if lines[j] == "\t\t};\n":
                    break
                j += 1
            else:
                fail(f"object {m.group(1)} has no end")
            i = j
        pos = start + len(body)
        out[m.group(1)] = (start, pos, body)
        i += 1
    return out


def field(body, key):
    m = re.search(rf"\b{key} = ({ID})\b", body)
    return m.group(1) if m else None


def list_ids(body, key):
    m = re.search(rf"\b{key} = \((.*?)\);", body, re.S)
    return re.findall(ID, m.group(1)) if m else []


def isa(body):
    m = re.search(r"\bisa = (\w+);", body)
    return m.group(1) if m else None


def names_target(text, name):
    esc = re.escape(name)
    return re.search(rf"remoteInfo = {esc};|/\* {esc} \*/|\bname = {esc};", text) is not None


def main():
    if len(sys.argv) != 3 or not sys.argv[2]:
        print("usage: remove-pbxproj-target.py <project.pbxproj> <target name>", file=sys.stderr)
        return 2
    path, name = sys.argv[1], sys.argv[2]
    with open(path, "r", encoding="utf-8", errors="surrogateescape") as handle:
        text = handle.read()

    objects = objects_of(text)
    targets = [
        oid for oid, (_, _, body) in objects.items()
        if isa(body) == "PBXNativeTarget" and re.search(rf"\bname = {re.escape(name)};", body)
    ]
    if not targets:
        if names_target(text, name):
            fail(f"no native target named {name}, but the project still names it")
        print(f"    Target {name} already absent")
        return 0
    if len(targets) > 1:
        fail(f"{len(targets)} native targets named {name}")
    target = targets[0]
    tbody = objects[target][2]

    removed = {target}
    product = field(tbody, "productReference")
    config_list = field(tbody, "buildConfigurationList")
    for oid in (product, config_list):
        if oid:
            removed.add(oid)
    if config_list in objects:
        removed.update(list_ids(objects[config_list][2], "buildConfigurations"))
    for phase in list_ids(tbody, "buildPhases"):
        removed.add(phase)
        if phase in objects:
            removed.update(list_ids(objects[phase][2], "files"))
    for oid, (_, _, body) in objects.items():
        kind = isa(body)
        if kind == "PBXBuildFile" and product and field(body, "fileRef") == product:
            removed.add(oid)
        elif kind == "PBXContainerItemProxy" and field(body, "remoteGlobalIDString") == target:
            removed.add(oid)
        elif kind in ("PBXTargetDependency", "PBXFileSystemSynchronizedBuildFileExceptionSet") \
                and field(body, "target") == target:
            removed.add(oid)
    for oid, (_, _, body) in objects.items():
        files = list_ids(body, "files")
        if isa(body) == "PBXCopyFilesBuildPhase" and files and all(f in removed for f in files):
            removed.add(oid)

    out = text
    for oid in sorted(removed, key=lambda o: objects[o][0] if o in objects else -1, reverse=True):
        if oid in objects:
            start, end, _ = objects[oid]
            out = out[:start] + out[end:]
    alt = "|".join(sorted(removed))
    out = re.sub(rf"^\t+(?:{alt})(?: /\*.*?\*/)?,\n", "", out, flags=re.M)
    out = re.sub(rf"(?:{alt})(?: /\*.*?\*/)?, ", "", out)
    out = re.sub(rf"^(\t+)(?:{alt})(?: /\*.*?\*/)? = \{{\n.*?^\1\}};\n", "", out, flags=re.M | re.S)

    out = re.sub(r"^/\* Begin (\w+) section \*/\n/\* End \1 section \*/\n\n?", "", out, flags=re.M)
    out = out.replace("exceptions = (); ", "")

    left = sorted(oid for oid in removed if oid in out)
    if left:
        fail(f"still referenced after removal: {', '.join(left)}")
    if out.count("{") != out.count("}") or out.count("(") != out.count(")"):
        fail("unbalanced project after removal")

    with open(path, "w", encoding="utf-8", errors="surrogateescape") as handle:
        handle.write(out)
    print(f"    Removed target {name}: {len(removed)} objects")
    return 0


if __name__ == "__main__":
    sys.exit(main())
