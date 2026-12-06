"""Snapshot a tree and report what changed since the last snapshot.

Used by trace-overlays.sh after every traced step. A file whose size, inode,
modification time or change time moved is hashed again, and it is reported
only when its content (or its symlink target) differs, so a rewrite that
leaves the bytes alone is not counted as a change.

Usage: python3 -I trace-snapshot.py <tree> <state-file> <step> <trace-file>
       python3 -I trace-snapshot.py --init <tree> <state-file>
"""

import hashlib
import json
import os
import sys


def walk(tree):
    out = {}
    for root, dirs, files in os.walk(tree, followlinks=False):
        names = list(files)
        for d in list(dirs):
            if os.path.islink(os.path.join(root, d)):
                names.append(d)
                dirs.remove(d)
        for name in names:
            path = os.path.join(root, name)
            rel = os.path.relpath(path, tree)
            st = os.lstat(path)
            out[rel] = [st.st_size, st.st_ino, st.st_mtime_ns, st.st_ctime_ns]
    return out


def digest(path):
    if os.path.islink(path):
        return "link:" + os.readlink(path)
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def snapshot(tree, old):
    stats = walk(tree)
    state = {}
    for rel, stat in stats.items():
        prev = old.get(rel)
        if prev and prev["stat"] == stat:
            state[rel] = prev
        else:
            state[rel] = {"stat": stat, "sha": digest(os.path.join(tree, rel))}
    return state


def main():
    if sys.argv[1] == "--init":
        tree, state_file = sys.argv[2], sys.argv[3]
        with open(state_file, "w") as f:
            json.dump(snapshot(tree, {}), f)
        return
    tree, state_file, step, trace = sys.argv[1:5]
    with open(state_file) as f:
        old = json.load(f)
    new = snapshot(tree, old)
    lines = []
    for rel in sorted(set(old) | set(new)):
        if rel not in new:
            lines.append(f"DEL\t{step}\t{rel}\t{old[rel]['sha']}\t-")
        elif rel not in old:
            lines.append(f"ADD\t{step}\t{rel}\t-\t{new[rel]['sha']}")
        elif old[rel]["sha"] != new[rel]["sha"]:
            lines.append(f"MOD\t{step}\t{rel}\t{old[rel]['sha']}\t{new[rel]['sha']}")
    with open(trace, "a") as f:
        for line in lines:
            f.write(line + "\n")
    with open(state_file, "w") as f:
        json.dump(new, f)


main()
