#!/usr/bin/env python3
"""A background image that fails to decode warns, as an unreadable file does."""

import sys

MARKER = "error decoding background image file"


def replacement(indent: str, kind: str, fn: str) -> str:
    inner = indent + "    "
    body = indent + "        "
    return (
        f"{indent}.{kind} => {fn}.decode(self.alloc, contents) catch |err| {{\n"
        f"{inner}log.warn(\n"
        f'{body}"{MARKER} \\"{{s}}\\": {{}},",\n'
        f"{body}.{{ path, err }},\n"
        f"{inner});\n"
        f"{inner}break :load_background;\n"
        f"{indent}}},"
    )


def main() -> None:
    path = sys.argv[1]
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    if MARKER in text:
        print("background image decode already warns (idempotent skip)")
        return
    out = text
    for kind, fn in (("png", "wuffs.png"), ("jpeg", "wuffs.jpeg")):
        needle = f".{kind} => try {fn}.decode(self.alloc, contents),"
        at = out.find(needle)
        if at < 0:
            print(f"background image decode anchor not found: {kind}", file=sys.stderr)
            sys.exit(1)
        line_start = out.rfind("\n", 0, at) + 1
        indent = out[line_start:at]
        out = out[:line_start] + replacement(indent, kind, fn) + out[at + len(needle) :]
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(out)
    print("Background image decode errors warn and continue")


if __name__ == "__main__":
    main()
